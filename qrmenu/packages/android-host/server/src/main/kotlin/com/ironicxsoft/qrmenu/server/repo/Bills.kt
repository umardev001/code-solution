package com.ironicxsoft.qrmenu.server.repo

import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.core.BillCalc
import com.ironicxsoft.qrmenu.server.core.Db
import com.ironicxsoft.qrmenu.server.core.Ids
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.Money
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.Rules
import com.ironicxsoft.qrmenu.server.core.asList
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.bool
import com.ironicxsoft.qrmenu.server.core.list
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.longOrNull
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull

/** Bills, payments, business-day totals (port of repo/bills.ts). All money is integer paisa. */
object Bills {
    fun ratesFrom(s: Row) = obj(
        "tax_rate_bp" to s["tax_rate_bp"],
        "tax_inclusive" to s.bool("tax_inclusive"),
        "tax_on_service_charge" to s.bool("tax_on_service_charge"),
        "service_charge_bp" to s["service_charge_bp"],
        "rounding" to s["rounding"],
    )

    fun ratesSettings(rates: JMap) = BillCalc.Settings(
        taxRateBp = rates.long("tax_rate_bp"),
        taxInclusive = rates["tax_inclusive"] == true,
        taxOnServiceCharge = rates["tax_on_service_charge"] == true,
        serviceChargeBp = rates.long("service_charge_bp"),
        rounding = rates.long("rounding"),
    )

    fun getBillRow(db: Db, id: String): Row? = db.get("SELECT * FROM bills WHERE id = ?", id)

    /** the open or paid bill of a session (void bills are history) */
    fun activeBillForSession(db: Db, sessionId: String): Row? =
        db.get("SELECT * FROM bills WHERE session_id = ? AND status IN ('open','paid') ORDER BY created_at DESC LIMIT 1", sessionId)

    fun billableOrderRows(db: Db, sessionId: String): List<Row> =
        db.all(
            "SELECT * FROM orders WHERE session_id = ? AND status IN (${Rules.BILLABLE_ORDER_STATUSES.joinToString(",") { "?" }}) ORDER BY created_at, day_no",
            sessionId, *Rules.BILLABLE_ORDER_STATUSES.toTypedArray(),
        )

    /** same item + size + add-ons + price from several orders become one bill line */
    fun mergeLines(orders: List<JMap>): List<MutableMap<String, Any?>> {
        val map = LinkedHashMap<String, MutableMap<String, Any?>>()
        for (o in orders) {
            for (it0 in o.list("items")) {
                val it = it0.asMap()
                if (it["cancelled"] == true) continue
                val addons = it.list("addons").map { a -> a.asMap() }
                val addonKey = addons.map { a -> "${a["id"]}x${a["qty"]}" }.sorted().joinToString(",")
                val variant = it["variant"]?.asMap()
                val key = "${it["item_id"]}|${variant?.get("id") ?: ""}|$addonKey|${it["unit_price"]}"
                val line = map[key]
                if (line != null) {
                    line["qty"] = (line["qty"] as Long) + it.long("qty")
                    line["amount"] = (line["amount"] as Long) + it.long("line_total")
                } else {
                    map[key] = obj(
                        "item_id" to it["item_id"],
                        "name_en" to it["name_en"],
                        "name_ur" to it["name_ur"],
                        "variant_en" to variant?.get("name_en"),
                        "variant_ur" to (variant?.get("name_ur") as? String)?.ifEmpty { null },
                        "addons" to addons.map { a -> obj("name_en" to a["name_en"], "name_ur" to a["name_ur"], "qty" to a["qty"]) },
                        "qty" to it.long("qty"),
                        "unit_price" to it["unit_price"],
                        "amount" to it.long("line_total"),
                    )
                }
            }
        }
        return map.values.toList()
    }

    class Draft(val orders: List<JMap>, val lines: List<JMap>, val breakdown: Map<String, Any?>, val rates: JMap, val orderType: String)

    /** lines and totals of a session for a discount (prices from the order snapshots = from the database) */
    fun draftBill(db: Db, sessionId: String, rates: JMap, discount: BillCalc.Discount?): Draft {
        val orders = Orders.toOrders(db, billableOrderRows(db, sessionId))
        val lines = mergeLines(orders)
        val subtotal = lines.sumOf { it["amount"] as Long }
        val orderType = orders.firstOrNull()?.get("type") as? String ?: "dine_in"
        val breakdown = BillCalc.calculate(subtotal, discount, orderType, ratesSettings(rates))
        return Draft(orders, lines, breakdown, rates, orderType)
    }

    fun names(db: Db): Map<String, String> = db.all("SELECT id, name FROM users").associate { it.str("id") to it.str("name") }

    fun toPayment(r: Row, userNames: Map<String, String>): Map<String, Any?> {
        val tendered = r.longOrNull("tendered")
        val amount = r.long("amount")
        return obj(
            "id" to r["id"], "bill_id" to r["bill_id"], "method" to r["method"], "amount" to amount, "tendered" to tendered,
            "change" to (if (tendered != null && tendered > amount) tendered - amount else 0L),
            "reference" to r["reference"], "received_by" to r["received_by"],
            "received_by_name" to r.strOrNull("received_by")?.let { userNames[it] },
            "created_at" to r["created_at"],
        )
    }

    fun paymentRows(db: Db, billId: String): List<Row> = db.all("SELECT * FROM payments WHERE bill_id = ? ORDER BY created_at, id", billId)

    fun toBill(db: Db, r: Row): MutableMap<String, Any?> {
        val userNames = names(db)
        val payments = paymentRows(db, r.str("id")).map { toPayment(it, userNames) }
        val paid = payments.sumOf { it["amount"] as Long }
        val orderIds = JsonIO.parse(r.str("order_ids_json")).asList().map { it as String }
        val nos = if (orderIds.isNotEmpty()) {
            db.all("SELECT id, day_no, created_by, source FROM orders WHERE id IN (${orderIds.joinToString(",") { "?" }})", *orderIds.toTypedArray())
        } else emptyList()
        val byId = nos.associateBy { it.str("id") }
        val session = r.strOrNull("session_id")?.let { Tables.getSessionRow(db, it) }
        val waiterId = session?.strOrNull("waiter_id")
            ?: orderIds.mapNotNull { byId[it] }.find { it["source"] == "waiter" }?.strOrNull("created_by")
        val label = r.strOrNull("table_id")?.let { db.get("SELECT label FROM tables WHERE id = ?", it)?.strOrNull("label") }
        val total = r.long("total")
        val tax = r.long("tax")
        val taxIncluded = r.long("tax_included")
        return obj(
            "id" to r["id"],
            "bill_no" to r["bill_no"],
            "session_id" to r["session_id"],
            "table_id" to r["table_id"],
            "table_label" to label,
            "business_day_id" to r["business_day_id"],
            "order_type" to r["order_type"],
            "order_ids" to orderIds,
            "order_nos" to orderIds.mapNotNull { byId[it]?.get("day_no") },
            "status" to r["status"],
            "lines" to JsonIO.parse(r.str("lines_json")),
            "rates" to JsonIO.parse(r.str("rates_json")),
            "subtotal" to r["subtotal"],
            "discount_type" to r["discount_type"],
            "discount_value" to r["discount_value"],
            "discount_amount" to r["discount_amount"],
            "net_subtotal" to r.long("subtotal") - r.long("discount_amount"),
            "service_charge" to r["service_charge"],
            "tax" to tax,
            "tax_included" to taxIncluded,
            "tax_added" to tax - taxIncluded,
            "gross_total" to r["gross_total"],
            "rounding" to r["rounding"],
            "total" to total,
            "discount_reason" to r["discount_reason"],
            "discount_by" to r["discount_by"],
            "waiter_name" to waiterId?.let { userNames[it] },
            "created_by" to r["created_by"],
            "created_by_name" to r.strOrNull("created_by")?.let { userNames[it] },
            "created_at" to r["created_at"],
            "updated_at" to r["updated_at"],
            "printed_count" to r["printed_count"],
            "paid_at" to r["paid_at"],
            "void_reason" to r["void_reason"],
            "payments" to payments,
            "paid" to paid,
            "balance" to maxOf(0L, total - paid),
        )
    }

    fun getBill(db: Db, id: String): MutableMap<String, Any?>? = getBillRow(db, id)?.let { toBill(db, it) }

    /** write a draft into a bill row (new bill or revision of an unpaid one); caller: inside a transaction */
    fun saveBill(
        ctx: Ctx,
        existing: Row?,
        sessionId: String,
        tableId: String?,
        businessDayId: String,
        draft: Draft,
        discountReason: String?,
        discountBy: String?,
        userId: String,
    ): Row {
        val now = ctx.clock.now()
        val b = draft.breakdown
        val hasDiscount = (b["discount_amount"] as Long) > 0
        val fields = linkedMapOf<String, Any?>(
            "subtotal" to b["subtotal"],
            "discount_type" to b["discount_type"],
            "discount_value" to b["discount_value"],
            "discount_amount" to b["discount_amount"],
            "service_charge" to b["service_charge"],
            "tax" to b["tax"],
            "tax_included" to b["tax_included"],
            "gross_total" to b["gross_total"],
            "rounding" to b["rounding"],
            "total" to b["total"],
            "order_type" to draft.orderType,
            "lines_json" to JsonIO.stringify(draft.lines),
            "order_ids_json" to JsonIO.stringify(draft.orders.map { it["id"] }),
            "rates_json" to JsonIO.stringify(draft.rates),
            "discount_reason" to if (hasDiscount) discountReason else null,
            "discount_by" to if (hasDiscount) discountBy else null,
            "updated_at" to now,
        )
        if (existing != null) {
            ctx.db.run(
                """UPDATE bills SET subtotal = @subtotal, discount_type = @discount_type, discount_value = @discount_value, discount_amount = @discount_amount,
                     service_charge = @service_charge, tax = @tax, tax_included = @tax_included, gross_total = @gross_total, rounding = @rounding, total = @total,
                     order_type = @order_type, lines_json = @lines_json, order_ids_json = @order_ids_json, rates_json = @rates_json,
                     discount_reason = @discount_reason, discount_by = @discount_by, updated_at = @updated_at WHERE id = @id""",
                fields + ("id" to existing["id"]),
            )
            return getBillRow(ctx.db, existing.str("id"))!!
        }
        // bill number: continuous all year, never reset (spec Section 5)
        val billNo = (ctx.db.get("SELECT MAX(bill_no) n FROM bills")?.longOrNull("n") ?: 0L) + 1
        val id = Ids.ulid(ctx.clock.now())
        ctx.db.run(
            """INSERT INTO bills (id, session_id, bill_no, subtotal, discount_type, discount_value, discount_amount, service_charge, tax, tax_included, gross_total,
                 rounding, total, status, printed_count, created_by, created_at, business_day_id, table_id, order_type, lines_json, order_ids_json, rates_json,
                 discount_reason, discount_by, updated_at)
               VALUES (@id, @session_id, @bill_no, @subtotal, @discount_type, @discount_value, @discount_amount, @service_charge, @tax, @tax_included, @gross_total,
                 @rounding, @total, 'open', 0, @created_by, @created_at, @business_day_id, @table_id, @order_type, @lines_json, @order_ids_json, @rates_json,
                 @discount_reason, @discount_by, @updated_at)""",
            fields + mapOf("id" to id, "session_id" to sessionId, "bill_no" to billNo, "created_by" to userId, "created_at" to now, "business_day_id" to businessDayId, "table_id" to tableId),
        )
        return getBillRow(ctx.db, id)!!
    }

    // ---------------- totals (day close, reports) ----------------
    val PAYMENT_METHODS = listOf("cash", "card", "jazzcash", "easypaisa", "bank")

    /** sales totals of a set of business days; bill totals count paid bills only */
    fun salesTotals(db: Db, dayIds: List<String>): MutableMap<String, Any?> {
        val payments = linkedMapOf<String, Any?>().apply { PAYMENT_METHODS.forEach { put(it, 0L) } }
        val t = obj(
            "orders" to 0L, "cancelled_orders" to 0L, "cancelled_amount" to 0L, "bills" to 0L, "void_bills" to 0L,
            "subtotal" to 0L, "discount" to 0L, "service_charge" to 0L, "tax" to 0L, "rounding" to 0L, "total" to 0L,
            "payments" to payments, "payments_total" to 0L, "average_bill" to 0L, "unpaid_bills" to 0L, "unpaid_amount" to 0L,
            "first_bill_no" to null, "last_bill_no" to null,
        )
        if (dayIds.isEmpty()) return t
        val args = dayIds.toTypedArray()
        val inList = "(${dayIds.joinToString(",") { "?" }})"
        var orders = 0L
        var cancelled = 0L
        for (r in db.all("SELECT status, COUNT(*) n FROM orders WHERE business_day_id IN $inList GROUP BY status", *args)) {
            if (r.str("status") in Rules.BILLABLE_ORDER_STATUSES) orders += r.long("n")
            if (r["status"] == "cancelled") cancelled += r.long("n")
        }
        t["orders"] = orders
        t["cancelled_orders"] = cancelled
        t["cancelled_amount"] = db.long(
            """SELECT COALESCE(SUM(oi.line_total), 0) s FROM order_items oi JOIN orders o ON o.id = oi.order_id
               WHERE o.business_day_id IN $inList AND o.status = 'cancelled' AND oi.cancelled = 0""",
            *args,
        )
        val paid = db.get(
            """SELECT COUNT(*) n, COALESCE(SUM(subtotal),0) subtotal, COALESCE(SUM(discount_amount),0) discount, COALESCE(SUM(service_charge),0) sc,
                 COALESCE(SUM(tax),0) tax, COALESCE(SUM(rounding),0) rounding, COALESCE(SUM(total),0) total
               FROM bills WHERE business_day_id IN $inList AND status = 'paid'""",
            *args,
        )!!
        t["bills"] = paid.long("n")
        t["subtotal"] = paid.long("subtotal")
        t["discount"] = paid.long("discount")
        t["service_charge"] = paid.long("sc")
        t["tax"] = paid.long("tax")
        t["rounding"] = paid.long("rounding")
        t["total"] = paid.long("total")
        t["void_bills"] = db.long("SELECT COUNT(*) n FROM bills WHERE business_day_id IN $inList AND status = 'void'", *args)
        val unpaid = db.get(
            """SELECT COUNT(*) n, COALESCE(SUM(b.total - COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.bill_id = b.id), 0)), 0) due
               FROM bills b WHERE b.business_day_id IN $inList AND b.status = 'open'""",
            *args,
        )!!
        t["unpaid_bills"] = unpaid.long("n")
        t["unpaid_amount"] = unpaid.long("due")
        var paymentsTotal = 0L
        for (r in db.all(
            """SELECT p.method, SUM(p.amount) s FROM payments p JOIN bills b ON b.id = p.bill_id
               WHERE b.business_day_id IN $inList AND b.status <> 'void' GROUP BY p.method""",
            *args,
        )) {
            payments[r.str("method")] = r.long("s")
            paymentsTotal += r.long("s")
        }
        t["payments_total"] = paymentsTotal
        val range = db.get("SELECT MIN(bill_no) a, MAX(bill_no) b FROM bills WHERE business_day_id IN $inList", *args)!!
        t["first_bill_no"] = range["a"]
        t["last_bill_no"] = range["b"]
        val bills = t["bills"] as Long
        t["average_bill"] = if (bills > 0) Money.mulDivRound(t["total"] as Long, 1, bills) else 0L
        return t
    }

    fun openSessionCount(db: Db): Long = db.long("SELECT COUNT(*) n FROM table_sessions WHERE status <> 'closed'")

    fun dayTotals(db: Db, d: Row, closingCash: Long?): MutableMap<String, Any?> {
        val t = salesTotals(db, listOf(d.str("id")))
        val expected = d.long("opening_cash") + ((t["payments"] as Map<*, *>)["cash"] as Long)
        t["opening_cash"] = d.long("opening_cash")
        t["cash_expected"] = expected
        t["closing_cash"] = closingCash
        t["cash_difference"] = closingCash?.let { it - expected }
        t["open_sessions"] = openSessionCount(db)
        return t
    }

    fun getDayRow(db: Db, id: String): Row? = db.get("SELECT * FROM business_days WHERE id = ?", id)

    fun toBusinessDay(db: Db, r: Row): MutableMap<String, Any?> {
        val userNames = names(db)
        return obj(
            "id" to r["id"],
            "opened_at" to r["opened_at"],
            "opened_by" to r["opened_by"],
            "opened_by_name" to r.strOrNull("opened_by")?.let { userNames[it] },
            "closed_at" to r["closed_at"],
            "closed_by" to r["closed_by"],
            "closed_by_name" to r.strOrNull("closed_by")?.let { userNames[it] },
            "opening_cash" to r["opening_cash"],
            "closing_cash" to r["closing_cash"],
            "note" to r["note"],
            "totals" to if (r["closed_at"] != null && r["totals_json"] != null) JsonIO.parse(r.str("totals_json")) else dayTotals(db, r, r.longOrNull("closing_cash")),
        )
    }
}
