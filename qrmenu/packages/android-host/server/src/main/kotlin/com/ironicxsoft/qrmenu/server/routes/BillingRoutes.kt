package com.ironicxsoft.qrmenu.server.routes

import com.ironicxsoft.qrmenu.server.Backup
import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.Emit
import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.BillCalc
import com.ironicxsoft.qrmenu.server.core.Contract
import com.ironicxsoft.qrmenu.server.core.Ids
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.asList
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.longOrNull
import com.ironicxsoft.qrmenu.server.core.map
import com.ironicxsoft.qrmenu.server.core.notFound
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import com.ironicxsoft.qrmenu.server.print.Jobs
import com.ironicxsoft.qrmenu.server.repo.Bills
import com.ironicxsoft.qrmenu.server.repo.Misc
import com.ironicxsoft.qrmenu.server.repo.Printers
import com.ironicxsoft.qrmenu.server.repo.SettingsRepo
import com.ironicxsoft.qrmenu.server.repo.Tables
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset

/** Bills, payments, business day, reports (port of routes/billing.ts). */
object BillingRoutes {
    private fun loadSession(ctx: Ctx, id: String): Row = Tables.getSessionRow(ctx.db, id) ?: throw notFound("Session")
    private fun loadBill(ctx: Ctx, id: String): Row = Bills.getBillRow(ctx.db, id) ?: throw notFound("Bill")

    private fun discountOf(b: Row): BillCalc.Discount? {
        val t = b.strOrNull("discount_type")
        val v = b.longOrNull("discount_value") ?: 0
        return if (t != null && v > 0) BillCalc.Discount(t, v) else null
    }

    private fun sameDiscount(a: BillCalc.Discount?, b: BillCalc.Discount?) = a?.type == b?.type && (a?.value ?: 0) == (b?.value ?: 0)

    private fun countOrders(ctx: Ctx, sessionId: String, statuses: List<String>): Long =
        ctx.db.long("SELECT COUNT(*) n FROM orders WHERE session_id = ? AND status IN (${statuses.joinToString(",") { "?" }})", sessionId, *statuses.toTypedArray())

    private fun discountLimits(ctx: Ctx): JMap = SettingsRepo.discountLimits(SettingsRepo.row(ctx.db))

    /** like JavaScript `${n / 100}`: 1000 -> "10", 1250 -> "12.5" */
    private fun pctNum(bp: Long): String {
        val d = bp / 100.0
        return if (d == Math.floor(d)) d.toLong().toString() else d.toString()
    }

    /**
     * Who allowed this discount. Above the user's limit an Owner (or a Manager within the
     * manager limit) types their PIN (spec Section 4). Wrong PINs count toward the lock.
     */
    private fun authorizeDiscount(ctx: Ctx, a: HandlerArgs, subtotal: Long, discount: BillCalc.Discount, approval: JMap?): Pair<String, String?> {
        val staff = a.requireStaff()
        val requested = BillCalc.discountPercentBp(subtotal, discount)
        val limits = discountLimits(ctx)
        val mine = BillCalc.discountLimitBp(staff.role, limits)
        if (mine == null || requested <= mine) return staff.id to null
        if (approval == null) {
            throw ApiError("DISCOUNT_LIMIT", "Discount is above your limit (${pctNum(mine)}%). Owner PIN is needed.", obj("limit_bp" to mine, "requested_bp" to requested))
        }
        val approver = Misc.getUserRow(ctx.db, approval.str("user_id"))
        if (approver == null || !(approver["active"] == 1L)) throw ApiError("DISCOUNT_LIMIT", "Approver not found", obj("limit_bp" to mine, "requested_bp" to requested))
        Misc.checkPinOrLock(ctx, approver, approval.str("pin"))
        val theirs = BillCalc.discountLimitBp(approver.str("role"), limits)
        if (theirs != null && requested > theirs) {
            throw ApiError("DISCOUNT_LIMIT", "${approver["name"]} can approve only up to ${pctNum(theirs)}%", obj("limit_bp" to theirs, "requested_bp" to requested))
        }
        return approver.str("id") to approver.str("id")
    }

    /** recalculate an unpaid bill after an order of its session was cancelled; void it if nothing is left */
    fun refreshOpenBill(ctx: Ctx, sessionId: String, userId: String): String? {
        val bill = Bills.activeBillForSession(ctx.db, sessionId) ?: return null
        if (bill["status"] != "open") return null
        val rates = JsonIO.parse(bill.str("rates_json")).asMap()
        val draft = Bills.draftBill(ctx.db, sessionId, rates, discountOf(bill))
        val now = ctx.clock.now()
        val billId = bill.str("id")
        if (draft.orders.isEmpty()) {
            ctx.db.run("UPDATE bills SET status = 'void', void_reason = ?, voided_by = ?, updated_at = ? WHERE id = ?", "All orders cancelled", userId, now, billId)
            Misc.audit(ctx, userId, "bill.void", "bill", billId, obj("bill_no" to bill["bill_no"], "reason" to "All orders cancelled"))
            return billId
        }
        Bills.saveBill(ctx, bill, sessionId, bill.strOrNull("table_id"), bill.str("business_day_id"), draft, bill.strOrNull("discount_reason"), bill.strOrNull("discount_by"), userId)
        Misc.audit(ctx, userId, "bill.revise", "bill", billId, obj("bill_no" to bill["bill_no"], "old_total" to bill["total"], "total" to draft.breakdown["total"], "why" to "order cancelled"))
        return billId
    }

    /** throws if the session's bill already has money on it (orders can then no longer change) */
    fun assertBillChangeable(ctx: Ctx, sessionId: String?) {
        if (sessionId == null) return
        val bill = Bills.activeBillForSession(ctx.db, sessionId) ?: return
        if (bill["status"] == "paid") throw ApiError("BILL_PAID", "Bill #${bill["bill_no"]} is already paid")
        if (Bills.paymentRows(ctx.db, bill.str("id")).isNotEmpty()) throw ApiError("BILL_PAID", "Bill #${bill["bill_no"]} already has a payment. A Manager can void it first.")
    }

    private fun setSessionBillPrinted(ctx: Ctx, s: Row, on: Boolean) {
        if (s["status"] == "closed") return
        ctx.db.run("UPDATE table_sessions SET status = ? WHERE id = ?", if (on) "bill_printed" else "open", s["id"])
        ctx.db.run("UPDATE tables SET status = ? WHERE id = ? AND current_session_id = ?", if (on) "bill_printed" else "occupied", s["table_id"], s["id"])
    }

    private fun jobOrNull(ctx: Ctx, id: String?): Any? = id?.let { Printers.getJobRow(ctx.db, it) }?.let { Printers.toPrintJob(ctx.db, it) }

    private fun billResponse(ctx: Ctx, billId: String, jobId: String? = null): Map<String, Any?> {
        val bill = Bills.getBill(ctx.db, billId)!!
        val s = (bill["session_id"] as String?)?.let { Tables.getSessionRow(ctx.db, it) }
        return obj("bill" to bill, "session" to s?.let { Tables.toSession(it) }, "print_job" to jobOrNull(ctx, jobId))
    }

    private fun emitAfterBill(ctx: Ctx, billId: String, s: Row?) {
        ctx.printer.kick()
        Emit.bill(ctx, billId)
        if (s != null) {
            Emit.session(ctx, s.str("id"))
            Emit.table(ctx, s.strOrNull("table_id"))
        }
    }

    // ---------------- reports ----------------
    private fun localDayStart(iso: String): Long = LocalDate.parse(iso).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
    private fun localDayEnd(iso: String): Long = LocalDate.parse(iso).plusDays(1).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli() - 1

    private class Range(val dayIds: List<String>, val from: String?, val to: String?)

    /** report range; a Cashier may only see the current business day (spec Section 4) */
    private fun resolveRange(ctx: Ctx, a: HandlerArgs): Range {
        val staff = a.requireStaff()
        val q = a.query
        val allDays = Contract.can(staff.role, "reports.all_days")
        val current = Misc.currentBusinessDay(ctx.db)
        val qFrom = q.strOrNull("from")?.ifEmpty { null }
        val qTo = q.strOrNull("to")?.ifEmpty { null }
        if (qFrom != null || qTo != null) {
            if (!allDays) throw ApiError("FORBIDDEN", "Cashier can see only today's report")
            val from = qFrom ?: qTo!!
            val to = qTo ?: qFrom!!
            if (from > to) throw ApiError("VALIDATION_ERROR", "\"from\" is after \"to\"")
            val rows = ctx.db.all("SELECT id FROM business_days WHERE opened_at BETWEEN ? AND ? ORDER BY opened_at", localDayStart(from), localDayEnd(to))
            return Range(rows.map { it.str("id") }, from, to)
        }
        val day = q.strOrNull("day")
        if (!day.isNullOrEmpty() && day != "current") {
            if (!allDays && day != current?.strOrNull("id")) throw ApiError("FORBIDDEN", "Cashier can see only today's report")
            if (Bills.getDayRow(ctx.db, day) == null) throw notFound("Business day")
            return Range(listOf(day), null, null)
        }
        return Range(if (current != null) listOf(current.str("id")) else emptyList(), null, null)
    }

    private fun rangeDto(r: Range, ctx: Ctx) = obj("day_ids" to r.dayIds, "from" to r.from, "to" to r.to, "utc_offset_minutes" to Printers.utcOffsetMinutes(ctx.clock.now()))

    /** paisa as rupees with 2 decimals for CSV / Excel: 123450 -> 1234.50 */
    fun csvRupees(paisa: Long): String {
        val neg = paisa < 0
        val a = Math.abs(paisa)
        return "${if (neg) "-" else ""}${a / 100}.${(a % 100).toString().padStart(2, '0')}"
    }

    private fun csvCell(v: Any?): String {
        val s = v?.toString() ?: ""
        return if (Regex("[\",\n\r]").containsMatchIn(s)) "\"${s.replace("\"", "\"\"")}\"" else s
    }

    private fun sendCsv(reply: Reply, name: String, rows: List<List<Any?>>): Any? {
        reply.type("text/csv; charset=utf-8")
        reply.header("content-disposition", "attachment; filename=\"$name.csv\"")
        // BOM so Excel opens Urdu text correctly
        val text = "﻿" + rows.joinToString("\r\n") { r -> r.joinToString(",") { csvCell(it) } } + "\r\n"
        reply.send(text.toByteArray(Charsets.UTF_8))
        return null
    }

    private fun inList(ids: List<String>) = "(${ids.joinToString(",") { "?" }.ifEmpty { "''" }})"

    val handlers: Map<String, Handler> = mapOf(
        "billPreview" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val s = loadSession(ctx, a.p("id"))
            val sid = s.str("id")
            val existing = Bills.activeBillForSession(ctx.db, sid)
            val rates = if (existing?.get("status") == "paid") JsonIO.parse(existing.str("rates_json")).asMap() else Bills.ratesFrom(SettingsRepo.row(ctx.db))
            var discount = existing?.let { discountOf(it) }
            val dt = a.query.strOrNull("discount_type")
            if (dt != null && a.query.containsKey("discount_value")) discount = BillCalc.Discount(dt, a.query.long("discount_value"))
            val draft = Bills.draftBill(ctx.db, sid, rates, discount)
            val table = ctx.db.get("SELECT id, label FROM tables WHERE id = ?", s["table_id"])
            obj(
                "session" to Tables.toSession(s),
                "table" to table,
                "orders" to draft.orders,
                "lines" to draft.lines,
                "breakdown" to draft.breakdown,
                "rates" to rates,
                "bill" to existing?.let { Bills.toBill(ctx.db, it) },
                "pending_orders" to countOrders(ctx, sid, listOf("pending_approval")),
                "active_orders" to countOrders(ctx, sid, listOf("new", "preparing", "ready")),
                "discount_limit_bp" to BillCalc.discountLimitBp(staff.role, discountLimits(ctx)),
            )
        },

        "billCreate" to { a -> billCreate(a) },

        "billsList" to { a ->
            val ctx = a.ctx
            val q = a.query
            val where = ArrayList<String>()
            val args = ArrayList<Any?>()
            val day = q.strOrNull("day") ?: "current"
            var none = false
            if (day == "current") {
                val d = Misc.currentBusinessDay(ctx.db)
                if (d == null) none = true else { where.add("business_day_id = ?"); args.add(d["id"]) }
            } else if (day != "all") {
                where.add("business_day_id = ?"); args.add(day)
            }
            if (none) obj("bills" to emptyList<Any>()) else {
                q.strOrNull("status")?.let { where.add("status = ?"); args.add(it) }
                args.add(q["limit"] ?: 200L)
                val rows = ctx.db.all("SELECT * FROM bills ${if (where.isNotEmpty()) "WHERE " + where.joinToString(" AND ") else ""} ORDER BY bill_no DESC LIMIT ?", *args.toTypedArray())
                obj("bills" to rows.map { Bills.toBill(ctx.db, it) })
            }
        },

        "billGet" to { a -> billResponse(a.ctx, loadBill(a.ctx, a.p("id")).str("id")) },

        "paymentCreate" to { a -> paymentCreate(a) },

        "billPrint" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val bill = loadBill(ctx, a.p("id"))
            val billId = bill.str("id")
            val copy = bill.long("printed_count") > 0
            val jobId = ctx.db.tx {
                ctx.db.run("UPDATE bills SET printed_count = printed_count + 1 WHERE id = ?", billId)
                if (copy) Misc.audit(ctx, staff.id, "bill.reprint", "bill", billId, obj("bill_no" to bill["bill_no"], "printed_count" to bill.long("printed_count") + 1))
                Jobs.queueBill(ctx, Bills.toBill(ctx.db, Bills.getBillRow(ctx.db, billId)!!), copy, staff.id)?.strOrNull("id")
            }
            emitAfterBill(ctx, billId, null)
            billResponse(ctx, billId, jobId)
        },

        "billVoid" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val bill = loadBill(ctx, a.p("id"))
            val billId = bill.str("id")
            if (bill["status"] == "paid") throw ApiError("BILL_PAID", "Bill #${bill["bill_no"]} is already paid and cannot be voided")
            if (bill["status"] == "void") throw ApiError("CONFLICT", "Bill #${bill["bill_no"]} is already void")
            if (Bills.paymentRows(ctx.db, billId).isNotEmpty()) throw ApiError("BILL_PAID", "Bill #${bill["bill_no"]} has a payment")
            val s = bill.strOrNull("session_id")?.let { Tables.getSessionRow(ctx.db, it) }
            val reason = a.b.str("reason")
            ctx.db.tx {
                ctx.db.run("UPDATE bills SET status = 'void', void_reason = ?, voided_by = ?, updated_at = ? WHERE id = ?", reason, staff.id, ctx.clock.now(), billId)
                Misc.audit(ctx, staff.id, "bill.void", "bill", billId, obj("bill_no" to bill["bill_no"], "total" to bill["total"], "reason" to reason))
                if (s != null) setSessionBillPrinted(ctx, s, false)
            }
            emitAfterBill(ctx, billId, s)
            billResponse(ctx, billId)
        },

        // ---------------- business day ----------------
        "dayCurrent" to { a ->
            val d = Misc.currentBusinessDay(a.ctx.db)
            obj("day" to d?.let { Bills.toBusinessDay(a.ctx.db, Bills.getDayRow(a.ctx.db, it.str("id"))!!) })
        },

        "daysList" to { a ->
            val rows = a.ctx.db.all("SELECT * FROM business_days ORDER BY opened_at DESC LIMIT ?", a.query["limit"] ?: 60L)
            obj("days" to rows.map { Bills.toBusinessDay(a.ctx.db, it) })
        },

        "dayOpen" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val cash = a.b.longOrNull("opening_cash") ?: 0L
            val cur = Misc.currentBusinessDay(ctx.db)
            val id: String
            if (cur != null) {
                val row = Bills.getDayRow(ctx.db, cur.str("id"))!!
                if (row["opened_by"] != null) throw ApiError("CONFLICT", "The business day is already open. Close it first.", obj("day_id" to row["id"]))
                ctx.db.run("UPDATE business_days SET opened_by = ?, opening_cash = ? WHERE id = ?", staff.id, cash, row["id"])
                id = row.str("id")
            } else {
                id = Misc.ensureBusinessDay(ctx, staff.id).str("id")
                ctx.db.run("UPDATE business_days SET opening_cash = ? WHERE id = ?", cash, id)
            }
            Misc.audit(ctx, staff.id, "day.open", "business_day", id, obj("opening_cash" to cash))
            obj("day" to Bills.toBusinessDay(ctx.db, Bills.getDayRow(ctx.db, id)!!))
        },

        "dayClose" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val cur = Misc.currentBusinessDay(ctx.db) ?: throw ApiError("CONFLICT", "No business day is open")
            val open = ctx.db.all(
                """SELECT t.label, s.kind, (SELECT MIN(day_no) FROM orders o WHERE o.session_id = s.id) ticket
                     FROM table_sessions s LEFT JOIN tables t ON t.id = s.table_id WHERE s.status <> 'closed' ORDER BY t.sort, t.label, s.opened_at""",
            ).map { r -> obj("label" to (r.strOrNull("label") ?: "${if (r["kind"] == "delivery") "Delivery" else "Takeaway"} #${r["ticket"] ?: "?"}")) }
            if (open.isNotEmpty()) {
                val labels = open.map { it.str("label") }
                throw ApiError("OPEN_TABLES", "Tables still open: ${labels.joinToString(", ")}. Take payment or close them first.", obj("tables" to labels))
            }
            val row = Bills.getDayRow(ctx.db, cur.str("id"))!!
            val dayId = row.str("id")
            val now = ctx.clock.now()
            val closingCash = a.b.long("closing_cash")
            val jobId = ctx.db.tx {
                val totals = Bills.dayTotals(ctx.db, row, closingCash)
                ctx.db.run(
                    "UPDATE business_days SET closed_at = ?, closed_by = ?, closing_cash = ?, note = ?, totals_json = ? WHERE id = ?",
                    now, staff.id, closingCash, a.b.strOrNull("note")?.trim() ?: "", JsonIO.stringify(totals), dayId,
                )
                Misc.audit(ctx, staff.id, "day.close", "business_day", dayId, obj("total" to totals["total"], "bills" to totals["bills"], "cash_difference" to totals["cash_difference"]))
                if (a.b["print"] == false) null else Jobs.queueDayReport(ctx, Bills.toBusinessDay(ctx.db, Bills.getDayRow(ctx.db, dayId)!!), staff.id)?.strOrNull("id")
            }
            ctx.printer.kick()
            // spec Section 9: a backup at every day close (never makes the close fail)
            if (!ctx.db.memory) Backup.tryBackup(ctx, "day-close")
            obj("day" to Bills.toBusinessDay(ctx.db, Bills.getDayRow(ctx.db, dayId)!!), "print_job" to jobOrNull(ctx, jobId))
        },

        // ---------------- reports ----------------
        "reportSummary" to { a -> reportSummary(a) },
        "reportItems" to { a -> reportItems(a) },
        "reportHourly" to { a -> reportHourly(a) },
        "reportStaff" to { a -> reportStaff(a) },
        "reportCancellations" to { a -> reportCancellations(a) },
    )

    private fun billCreate(a: HandlerArgs): Any {
        val ctx = a.ctx
        val body = a.b
        val staff = a.requireStaff()
        val s = loadSession(ctx, a.p("id"))
        val sid = s.str("id")
        if (s["status"] == "closed") throw ApiError("SESSION_CLOSED", "This table session is already closed")
        val pending = countOrders(ctx, sid, listOf("pending_approval"))
        if (pending > 0) throw ApiError("ACTIVE_ORDERS", "$pending order(s) are waiting for approval. Approve or reject them first.", obj("pending_orders" to pending))
        val existing = Bills.activeBillForSession(ctx.db, sid)
        if (existing?.get("status") == "paid") throw ApiError("BILL_PAID", "Bill #${existing["bill_no"]} is already paid")
        if (existing != null && Bills.paymentRows(ctx.db, existing.str("id")).isNotEmpty()) throw ApiError("BILL_PAID", "Bill #${existing["bill_no"]} already has a payment. A Manager can void it first.")

        val oldDiscount = existing?.let { discountOf(it) }
        val discount: BillCalc.Discount? = if (!body.containsKey("discount")) oldDiscount else {
            val d = body["discount"]?.asMap()
            if (d != null && d.long("value") > 0) BillCalc.Discount(d.str("type"), d.long("value")) else null
        }
        val draft = Bills.draftBill(ctx.db, sid, Bills.ratesFrom(SettingsRepo.row(ctx.db)), discount)
        if (draft.orders.isEmpty()) throw ApiError("CONFLICT", "Nothing to bill: this table has no served or running orders")

        var discountBy: String? = null
        var approvedBy: String? = null
        val unchanged = existing != null && sameDiscount(oldDiscount, discount)
        val b = draft.breakdown
        if ((b["discount_amount"] as Long) > 0) {
            if (unchanged) discountBy = existing!!.strOrNull("discount_by")
            else {
                val r = authorizeDiscount(ctx, a, b["subtotal"] as Long, discount!!, body["approval"]?.asMap())
                discountBy = r.first
                approvedBy = r.second
            }
        }
        val reason = body.strOrNull("discount_reason")?.trim()?.ifEmpty { null } ?: if (unchanged) existing!!.strOrNull("discount_reason") else null

        val (billId, jobId) = ctx.db.tx {
            val day = Misc.ensureBusinessDay(ctx, null)
            val row = Bills.saveBill(ctx, existing, sid, s.strOrNull("table_id"), existing?.strOrNull("business_day_id") ?: day.str("id"), draft, reason, discountBy, staff.id)
            val rowId = row.str("id")
            if (existing != null) Misc.audit(ctx, staff.id, "bill.revise", "bill", rowId, obj("bill_no" to row["bill_no"], "old_total" to existing["total"], "total" to b["total"]))
            else Misc.audit(ctx, staff.id, "bill.create", "bill", rowId, obj("bill_no" to row["bill_no"], "total" to b["total"], "session_id" to sid))
            if ((b["discount_amount"] as Long) > 0 && !unchanged) {
                Misc.audit(
                    ctx, staff.id, "bill.discount", "bill", rowId,
                    obj("bill_no" to row["bill_no"], "type" to b["discount_type"], "value" to b["discount_value"], "amount" to b["discount_amount"], "reason" to reason, "approved_by" to approvedBy),
                )
            }
            setSessionBillPrinted(ctx, s, true)
            if ((b["total"] as Long) == 0L) {
                // 100% discount: nothing to collect
                ctx.db.run("UPDATE bills SET status = 'paid', paid_at = ?, updated_at = ? WHERE id = ?", ctx.clock.now(), ctx.clock.now(), rowId)
                Tables.closeSessionRow(ctx, Tables.getSessionRow(ctx.db, sid)!!, staff.id)
                Misc.audit(ctx, staff.id, "bill.paid", "bill", rowId, obj("bill_no" to row["bill_no"], "total" to 0))
            }
            var jobId: String? = null
            if (body["print"] != false) {
                ctx.db.run("UPDATE bills SET printed_count = printed_count + 1 WHERE id = ?", rowId)
                jobId = Jobs.queueBill(ctx, Bills.toBill(ctx.db, Bills.getBillRow(ctx.db, rowId)!!), false, staff.id)?.strOrNull("id")
            }
            rowId to jobId
        }
        emitAfterBill(ctx, billId, s)
        return billResponse(ctx, billId, jobId)
    }

    private fun paymentCreate(a: HandlerArgs): Any {
        val ctx = a.ctx
        val body = a.b
        val staff = a.requireStaff()
        val bill = loadBill(ctx, a.p("id"))
        val billId = bill.str("id")
        if (bill["status"] == "paid") throw ApiError("BILL_PAID", "Bill #${bill["bill_no"]} is already paid")
        if (bill["status"] == "void") throw ApiError("CONFLICT", "Bill #${bill["bill_no"]} was voided")
        val paid = Bills.paymentRows(ctx.db, billId).sumOf { it.long("amount") }
        val total = bill.long("total")
        val balance = total - paid
        val amount = body.long("amount")
        val method = body.str("method")
        if (amount > balance) {
            throw ApiError("VALIDATION_ERROR", "Amount is more than the balance due (${csvRupees(balance)}). For cash, put the note given in \"tendered\".", obj("balance" to balance))
        }
        val tendered = body.longOrNull("tendered")
        if (body.containsKey("tendered") && tendered != null) {
            if (method != "cash") throw ApiError("VALIDATION_ERROR", "Only a cash payment has a received amount", obj("field" to "tendered"))
            if (tendered < amount) throw ApiError("VALIDATION_ERROR", "Received cash is less than the amount", obj("field" to "tendered"))
        }
        val s = bill.strOrNull("session_id")?.let { Tables.getSessionRow(ctx.db, it) }
        val now = ctx.clock.now()
        val (paymentId, completed) = ctx.db.tx {
            val id = Ids.ulid(now)
            ctx.db.run(
                "INSERT INTO payments (id, bill_id, method, amount, tendered, reference, received_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                id, billId, method, amount, tendered, body.strOrNull("reference")?.trim() ?: "", staff.id, now,
            )
            Misc.audit(ctx, staff.id, "payment.add", "bill", billId, obj("bill_no" to bill["bill_no"], "method" to method, "amount" to amount))
            val completed = paid + amount == total
            if (completed) {
                ctx.db.run("UPDATE bills SET status = 'paid', paid_at = ?, updated_at = ? WHERE id = ?", now, now, billId)
                Misc.audit(ctx, staff.id, "bill.paid", "bill", billId, obj("bill_no" to bill["bill_no"], "total" to total))
                // paid: session closed and table free, unless food is still coming (paid in advance)
                val fresh = s?.let { Tables.getSessionRow(ctx.db, it.str("id")) }
                if (fresh != null && fresh["status"] != "closed" && countOrders(ctx, fresh.str("id"), listOf("pending_approval", "new", "preparing", "ready")) == 0L) {
                    Tables.closeSessionRow(ctx, fresh, staff.id)
                }
            } else {
                ctx.db.run("UPDATE bills SET updated_at = ? WHERE id = ?", now, billId)
            }
            if (method == "cash") Jobs.queueDrawer(ctx, billId, staff.id)
            id to completed
        }
        emitAfterBill(ctx, billId, s)
        val fullBill = Bills.getBill(ctx.db, billId)!!
        val sNow = s?.let { Tables.getSessionRow(ctx.db, it.str("id")) }
        return obj(
            "bill" to fullBill,
            "payment" to (fullBill["payments"] as List<*>).map { it.asMap() }.first { it["id"] == paymentId },
            "session" to sNow?.let { Tables.toSession(it) },
            "completed" to completed,
        )
    }

    private fun isoMinute(ms: Long?, off: Long): String =
        if (ms == null) "" else Instant.ofEpochMilli(ms + off * 60_000).atZone(ZoneOffset.UTC).let {
            "%04d-%02d-%02d %02d:%02d".format(it.year, it.monthValue, it.dayOfMonth, it.hour, it.minute)
        }

    private fun reportSummary(a: HandlerArgs): Any? {
        val ctx = a.ctx
        val range = resolveRange(ctx, a)
        val ids = range.dayIds
        val args = ids.toTypedArray()
        val totals = Bills.salesTotals(ctx.db, ids)
        val byType = if (ids.isNotEmpty()) ctx.db.all(
            "SELECT order_type type, COUNT(*) bills, COALESCE(SUM(total),0) total FROM bills WHERE status = 'paid' AND business_day_id IN ${inList(ids)} GROUP BY order_type ORDER BY order_type",
            *args,
        ) else emptyList()
        val days = if (ids.isNotEmpty()) ctx.db.all(
            """SELECT d.id, d.opened_at, d.closed_at,
                 (SELECT COUNT(*) FROM bills b WHERE b.business_day_id = d.id AND b.status = 'paid') bills,
                 (SELECT COALESCE(SUM(total),0) FROM bills b WHERE b.business_day_id = d.id AND b.status = 'paid') total
               FROM business_days d WHERE d.id IN ${inList(ids)} ORDER BY d.opened_at""",
            *args,
        ) else emptyList()
        val rangeObj = rangeDto(range, ctx)
        val report = obj("range" to rangeObj, "totals" to totals, "by_type" to byType, "days" to days)
        if (a.query["format"] != "csv") return report
        val off = rangeObj["utc_offset_minutes"] as Long
        val t = totals
        val payments = t.map("payments")
        val title = if (range.from != null || range.to != null) "${range.from} to ${range.to}"
        else if (days.size == 1 && days[0]["closed_at"] != null) "business day opened ${isoMinute(days[0].longOrNull("opened_at"), off)}" else "current day"
        val rows = ArrayList<List<Any?>>()
        rows.add(listOf("IronicXsoft QR Menu - Sales summary", title))
        rows.add(emptyList())
        rows.add(listOf("Metric", "Value"))
        rows.add(listOf("Orders", t["orders"]))
        rows.add(listOf("Cancelled orders", t["cancelled_orders"]))
        rows.add(listOf("Cancelled amount (Rs)", csvRupees(t.long("cancelled_amount"))))
        rows.add(listOf("Bills (paid)", t["bills"]))
        rows.add(listOf("Void bills", t["void_bills"]))
        rows.add(listOf("Gross sales (Rs)", csvRupees(t.long("subtotal"))))
        rows.add(listOf("Discount (Rs)", csvRupees(t.long("discount"))))
        rows.add(listOf("Service charge (Rs)", csvRupees(t.long("service_charge"))))
        rows.add(listOf("Tax (Rs)", csvRupees(t.long("tax"))))
        rows.add(listOf("Rounding (Rs)", csvRupees(t.long("rounding"))))
        rows.add(listOf("Net sales (Rs)", csvRupees(t.long("total"))))
        rows.add(listOf("Average bill (Rs)", csvRupees(t.long("average_bill"))))
        for (m in Bills.PAYMENT_METHODS) rows.add(listOf("Payments: $m (Rs)", csvRupees(payments.long(m))))
        rows.add(listOf("Payments total (Rs)", csvRupees(t.long("payments_total"))))
        rows.add(emptyList())
        rows.add(listOf("Day opened", "Day closed", "Bills", "Net sales (Rs)"))
        for (d in days) rows.add(listOf(isoMinute(d.longOrNull("opened_at"), off), isoMinute(d.longOrNull("closed_at"), off), d["bills"], csvRupees(d.long("total"))))
        return sendCsv(a.reply, "sales-summary", rows)
    }

    // ---------------- Phase 5 reports ----------------
    private val ROLE_RANK = mapOf("owner" to 0, "manager" to 1, "cashier" to 2, "waiter" to 3, "kitchen" to 4)
    private fun pad2(n: Int) = n.toString().padStart(2, '0')
    private fun hourOf(ms: Long): Int = java.time.Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()).hour

    /** cancelled / rejected orders and items, void bills and discounts of these days, oldest first */
    private fun cancelRows(ctx: Ctx, ids: List<String>): List<MutableMap<String, Any?>> {
        val inDays = inList(ids)
        val args = ids.toTypedArray()
        val userNames = ctx.db.all("SELECT id, name FROM users").associate { it.str("id") to it.str("name") }
        val labels = ctx.db.all("SELECT id, label FROM tables").associate { it.str("id") to it.str("label") }
        fun by(id: String?) = arrayOf<Pair<String, Any?>>("by_id" to id, "by_name" to id?.let { userNames[it] })
        val out = ArrayList<MutableMap<String, Any?>>()
        for (o in ctx.db.all(
            """SELECT o.id, o.day_no, o.table_id, o.status, o.updated_at, o.cancel_reason, o.cancelled_by,
                      COALESCE((SELECT SUM(line_total) FROM order_items i WHERE i.order_id = o.id AND i.cancelled = 0), 0) amount,
                      (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id AND i.cancelled = 0) left_items
                 FROM orders o WHERE o.business_day_id IN $inDays AND o.status IN ('cancelled','rejected')""",
            *args,
        )) {
            // an order whose last item was cancelled on its own is already listed item by item
            if (o["status"] == "cancelled" && o.long("left_items") == 0L) continue
            out.add(
                obj(
                    "at" to o["updated_at"], "kind" to if (o["status"] == "rejected") "order_reject" else "order_cancel", "ref" to "Order #${o["day_no"]}",
                    "table_label" to o.strOrNull("table_id")?.let { labels[it] }, "item" to null, "amount" to o.long("amount"), "reason" to o["cancel_reason"],
                    *by(o.strOrNull("cancelled_by")),
                ),
            )
        }
        for (i in ctx.db.all(
            """SELECT i.name_snapshot, i.qty, i.line_total, i.cancel_reason, i.cancelled_by, i.cancelled_at, o.day_no, o.table_id, o.updated_at
                 FROM order_items i JOIN orders o ON o.id = i.order_id
                WHERE o.business_day_id IN $inDays AND i.cancelled = 1""",
            *args,
        )) {
            out.add(
                obj(
                    "at" to (i["cancelled_at"] ?: i["updated_at"]), "kind" to "item_cancel", "ref" to "Order #${i["day_no"]}",
                    "table_label" to i.strOrNull("table_id")?.let { labels[it] }, "item" to "${i["qty"]} x ${i["name_snapshot"]}",
                    "amount" to i.long("line_total"), "reason" to i["cancel_reason"], *by(i.strOrNull("cancelled_by")),
                ),
            )
        }
        for (b in ctx.db.all(
            "SELECT bill_no, table_id, status, total, updated_at, created_at, void_reason, voided_by, discount_amount, discount_reason, discount_by FROM bills WHERE business_day_id IN $inDays",
            *args,
        )) {
            val table = b.strOrNull("table_id")?.let { labels[it] }
            if (b["status"] == "void") {
                out.add(
                    obj(
                        "at" to b["updated_at"], "kind" to "bill_void", "ref" to "Bill #${b["bill_no"]}", "table_label" to table, "item" to null,
                        "amount" to b.long("total"), "reason" to b["void_reason"], *by(b.strOrNull("voided_by")),
                    ),
                )
            } else if (b.long("discount_amount") > 0) {
                out.add(
                    obj(
                        "at" to b["created_at"], "kind" to "discount", "ref" to "Bill #${b["bill_no"]}", "table_label" to table, "item" to null,
                        "amount" to b.long("discount_amount"), "reason" to b["discount_reason"], *by(b.strOrNull("discount_by")),
                    ),
                )
            }
        }
        return out.sortedBy { it["at"] as Long }.toMutableList()
    }

    private fun reportHourly(a: HandlerArgs): Any? {
        val ctx = a.ctx
        val range = resolveRange(ctx, a)
        val ids = range.dayIds
        val orders = LongArray(24)
        val items = LongArray(24)
        val bills = LongArray(24)
        val sales = LongArray(24)
        if (ids.isNotEmpty()) {
            for (o in ctx.db.all(
                """SELECT o.created_at, COALESCE((SELECT SUM(qty) FROM order_items i WHERE i.order_id = o.id AND i.cancelled = 0), 0) items
                     FROM orders o WHERE o.business_day_id IN ${inList(ids)} AND o.status NOT IN ('rejected','cancelled')""",
                *ids.toTypedArray(),
            )) {
                val h = hourOf(o.long("created_at"))
                orders[h]++
                items[h] += o.long("items")
            }
            for (b in ctx.db.all("SELECT paid_at, total FROM bills WHERE status = 'paid' AND business_day_id IN ${inList(ids)}", *ids.toTypedArray())) {
                val h = hourOf(b.long("paid_at"))
                bills[h]++
                sales[h] += b.long("total")
            }
        }
        var busiest: Int? = null
        for (h in 0 until 24) if (orders[h] > 0 && (busiest == null || orders[h] > orders[busiest])) busiest = h
        val hours = (0 until 24).map { h -> obj("hour" to h.toLong(), "orders" to orders[h], "items" to items[h], "bills" to bills[h], "sales" to sales[h]) }
        if (a.query["format"] != "csv") return obj("range" to rangeDto(range, ctx), "hours" to hours, "busiest_hour" to busiest?.toLong())
        val rows = ArrayList<List<Any?>>()
        rows.add(listOf("Hour", "Orders", "Items", "Bills paid", "Sales (Rs)"))
        for (h in 0 until 24) rows.add(listOf("${pad2(h)}:00-${pad2(h)}:59", orders[h], items[h], bills[h], csvRupees(sales[h])))
        rows.add(listOf("TOTAL", orders.sum(), items.sum(), bills.sum(), csvRupees(sales.sum())))
        return sendCsv(a.reply, "hourly-sales", rows)
    }

    private fun reportStaff(a: HandlerArgs): Any? {
        val ctx = a.ctx
        val range = resolveRange(ctx, a)
        val ids = range.dayIds
        val users = ctx.db.all("SELECT id, name, role FROM users").associateBy { it.str("id") }
        val rows = LinkedHashMap<String, MutableMap<String, Any?>>()
        fun row(id: String): MutableMap<String, Any?> = rows.getOrPut(id) {
            val u = users[id]
            obj(
                "user_id" to id, "name" to (u?.strOrNull("name") ?: "Unknown"), "role" to u?.strOrNull("role"),
                "orders" to 0L, "order_amount" to 0L, "approved" to 0L, "served" to 0L, "bills" to 0L, "payments" to 0L, "payments_amount" to 0L,
                "discounts" to 0L, "discount_amount" to 0L, "cancellations" to 0L, "cancelled_amount" to 0L,
            )
        }
        fun MutableMap<String, Any?>.inc(k: String, by: Long) { this[k] = (this[k] as Long) + by }
        if (ids.isNotEmpty()) {
            val inDays = inList(ids)
            val args = ids.toTypedArray()
            val lineSum = "COALESCE((SELECT SUM(line_total) FROM order_items i WHERE i.order_id = o.id AND i.cancelled = 0), 0)"
            for (o in ctx.db.all("SELECT o.created_by, $lineSum amount FROM orders o WHERE o.business_day_id IN $inDays AND o.created_by IS NOT NULL AND o.status NOT IN ('rejected','cancelled')", *args)) {
                row(o.str("created_by")).apply { inc("orders", 1); inc("order_amount", o.long("amount")) }
            }
            for (o in ctx.db.all("SELECT accepted_by u, COUNT(*) n FROM orders WHERE business_day_id IN $inDays AND accepted_by IS NOT NULL GROUP BY accepted_by", *args)) row(o.str("u")).inc("approved", o.long("n"))
            for (o in ctx.db.all("SELECT served_by u, COUNT(*) n FROM orders WHERE business_day_id IN $inDays AND served_by IS NOT NULL GROUP BY served_by", *args)) row(o.str("u")).inc("served", o.long("n"))
            for (b in ctx.db.all("SELECT created_by u, COUNT(*) n FROM bills WHERE business_day_id IN $inDays AND status <> 'void' AND created_by IS NOT NULL GROUP BY created_by", *args)) row(b.str("u")).inc("bills", b.long("n"))
            for (p in ctx.db.all(
                "SELECT p.received_by u, COUNT(*) n, SUM(p.amount) amount FROM payments p JOIN bills b ON b.id = p.bill_id WHERE b.business_day_id IN $inDays AND p.received_by IS NOT NULL GROUP BY p.received_by",
                *args,
            )) row(p.str("u")).apply { inc("payments", p.long("n")); inc("payments_amount", p.long("amount")) }
            for (d in ctx.db.all(
                "SELECT discount_by u, COUNT(*) n, SUM(discount_amount) amount FROM bills WHERE business_day_id IN $inDays AND status <> 'void' AND discount_amount > 0 AND discount_by IS NOT NULL GROUP BY discount_by",
                *args,
            )) row(d.str("u")).apply { inc("discounts", d.long("n")); inc("discount_amount", d.long("amount")) }
            for (c in cancelRows(ctx, ids)) {
                val byId = c["by_id"] as String? ?: continue
                if (c["kind"] != "order_cancel" && c["kind"] != "item_cancel") continue
                row(byId).apply { inc("cancellations", 1); inc("cancelled_amount", c["amount"] as Long) }
            }
        }
        val list = rows.values.sortedWith(
            compareBy<MutableMap<String, Any?>> { ROLE_RANK[(it["role"] as String?) ?: "kitchen"] ?: 9 }.thenComparator { x, y -> (x["name"] as String).compareTo(y["name"] as String, ignoreCase = true) },
        )
        if (a.query["format"] != "csv") return obj("range" to rangeDto(range, ctx), "staff" to list)
        val out = ArrayList<List<Any?>>()
        out.add(listOf("Name", "Role", "Orders taken", "Order amount (Rs)", "QR orders approved", "Orders served", "Bills made", "Payments", "Payments (Rs)", "Discounts", "Discount (Rs)", "Cancellations", "Cancelled (Rs)"))
        for (r in list) {
            out.add(
                listOf(
                    r["name"], r["role"] ?: "", r["orders"], csvRupees(r["order_amount"] as Long), r["approved"], r["served"], r["bills"], r["payments"],
                    csvRupees(r["payments_amount"] as Long), r["discounts"], csvRupees(r["discount_amount"] as Long), r["cancellations"], csvRupees(r["cancelled_amount"] as Long),
                ),
            )
        }
        return sendCsv(a.reply, "staff-report", out)
    }

    private fun reportCancellations(a: HandlerArgs): Any? {
        val ctx = a.ctx
        val range = resolveRange(ctx, a)
        val rows = if (range.dayIds.isNotEmpty()) cancelRows(ctx, range.dayIds) else emptyList()
        val kinds = listOf("order_cancel", "item_cancel", "order_reject", "bill_void", "discount")
        val totals = kinds.map { k ->
            val of = rows.filter { it["kind"] == k }
            obj("kind" to k, "count" to of.size.toLong(), "amount" to of.sumOf { it["amount"] as Long })
        }
        val dto = rangeDto(range, ctx)
        if (a.query["format"] != "csv") return obj("range" to dto, "rows" to rows, "totals" to totals)
        val off = (dto["utc_offset_minutes"] as Number).toLong()
        val fmt = java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(java.time.ZoneOffset.UTC)
        val label = mapOf("order_cancel" to "Order cancelled", "item_cancel" to "Item cancelled", "order_reject" to "Order rejected", "bill_void" to "Bill void", "discount" to "Discount")
        val out = ArrayList<List<Any?>>()
        out.add(listOf("Time", "Type", "Ref", "Table", "Item", "Amount (Rs)", "Reason", "By"))
        for (r in rows) {
            out.add(
                listOf(
                    fmt.format(java.time.Instant.ofEpochMilli((r["at"] as Long) + off * 60_000)), label[r["kind"]], r["ref"], r["table_label"] ?: "", r["item"] ?: "",
                    csvRupees(r["amount"] as Long), r["reason"] ?: "", r["by_name"] ?: "",
                ),
            )
        }
        out.add(emptyList())
        out.add(listOf("Type", "Count", "Amount (Rs)"))
        for (t in totals) out.add(listOf(label[t["kind"]], t["count"], csvRupees(t["amount"] as Long)))
        return sendCsv(a.reply, "cancellations-discounts", out)
    }

    private fun reportItems(a: HandlerArgs): Any? {
        val ctx = a.ctx
        val range = resolveRange(ctx, a)
        val ids = range.dayIds
        val cats = ctx.db.all("SELECT i.id, c.name_en FROM items i JOIN categories c ON c.id = i.category_id").associate { it.str("id") to it.str("name_en") }
        val items = LinkedHashMap<String, MutableMap<String, Any?>>()
        if (ids.isNotEmpty()) {
            for (r in ctx.db.all("SELECT lines_json FROM bills WHERE status = 'paid' AND business_day_id IN ${inList(ids)}", *ids.toTypedArray())) {
                for (l0 in JsonIO.parse(r.str("lines_json")).asList()) {
                    val l = l0.asMap()
                    val variantEn = l.strOrNull("variant_en")
                    val variantUr = l.strOrNull("variant_ur")
                    val key = "${l["item_id"]}|${variantEn ?: ""}"
                    val cur = items.getOrPut(key) {
                        obj(
                            "item_id" to l["item_id"],
                            "name_en" to if (!variantEn.isNullOrEmpty()) "${l["name_en"]} ($variantEn)" else l["name_en"],
                            "name_ur" to if (!variantUr.isNullOrEmpty()) "${l["name_ur"]} ($variantUr)" else l["name_ur"],
                            "category" to (cats[l.str("item_id")] ?: "Other"),
                            "qty" to 0L,
                            "amount" to 0L,
                        )
                    }
                    cur["qty"] = (cur["qty"] as Long) + l.long("qty")
                    cur["amount"] = (cur["amount"] as Long) + l.long("amount")
                }
            }
        }
        val list = items.values.sortedWith { x, y ->
            val c = (y["amount"] as Long).compareTo(x["amount"] as Long)
            if (c != 0) c else (x["name_en"] as String).compareTo(y["name_en"] as String, ignoreCase = true)
        }
        val catMap = LinkedHashMap<String, MutableMap<String, Any?>>()
        for (it in list) {
            val c = catMap.getOrPut(it["category"] as String) { obj("category" to it["category"], "qty" to 0L, "amount" to 0L) }
            c["qty"] = (c["qty"] as Long) + (it["qty"] as Long)
            c["amount"] = (c["amount"] as Long) + (it["amount"] as Long)
        }
        val totalAmount = list.sumOf { it["amount"] as Long }
        val report = obj(
            "range" to rangeDto(range, ctx),
            "items" to list,
            "categories" to catMap.values.sortedByDescending { it["amount"] as Long },
            "total_amount" to totalAmount,
        )
        if (a.query["format"] != "csv") return report
        val rows = ArrayList<List<Any?>>()
        rows.add(listOf("Item", "Urdu", "Category", "Qty", "Amount (Rs)"))
        for (i in list) rows.add(listOf(i["name_en"], i["name_ur"], i["category"], i["qty"], csvRupees(i["amount"] as Long)))
        rows.add(listOf("TOTAL", "", "", list.sumOf { it["qty"] as Long }, csvRupees(totalAmount)))
        return sendCsv(a.reply, "item-sales", rows)
    }
}
