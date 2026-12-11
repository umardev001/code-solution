package com.ironicxsoft.qrmenu.server.routes

import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.Emit
import com.ironicxsoft.qrmenu.server.License
import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.Contract
import com.ironicxsoft.qrmenu.server.core.Crypto
import com.ironicxsoft.qrmenu.server.core.Limits
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.Rules
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.bool
import com.ironicxsoft.qrmenu.server.core.list
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.map
import com.ironicxsoft.qrmenu.server.core.notFound
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import com.ironicxsoft.qrmenu.server.print.Jobs
import com.ironicxsoft.qrmenu.server.repo.Bills
import com.ironicxsoft.qrmenu.server.repo.MenuRepo
import com.ironicxsoft.qrmenu.server.repo.Misc
import com.ironicxsoft.qrmenu.server.repo.Orders
import com.ironicxsoft.qrmenu.server.repo.SettingsRepo
import com.ironicxsoft.qrmenu.server.repo.Tables

/** Staff endpoints: PIN login, tables, orders (kitchen / waiter), calls, devices, out-of-stock (port of routes/staff.ts). */
object StaffRoutes {
    fun permissionsOf(role: String): List<String> = Contract.permissions.filter { role in it.value }.keys.toList()

    private fun loadOrderOr404(ctx: Ctx, id: String): Row = Orders.getOrderRow(ctx.db, id) ?: throw notFound("Order")

    /** expire stale calls and tell the screens */
    fun runCallExpiry(ctx: Ctx) {
        val expired = Misc.expireCalls(ctx)
        val tables = LinkedHashSet<String>()
        for (c in expired) {
            Emit.call(ctx, c, "call.updated")
            tables.add(c.str("table_id"))
        }
        for (t in tables) Emit.table(ctx, t)
    }

    /** a session with nothing billable left (all rejected/cancelled) frees its table */
    fun closeEmptySession(ctx: Ctx, sessionId: String?, userId: String): Row? {
        if (sessionId == null) return null
        if (Bills.activeBillForSession(ctx.db, sessionId) != null) return null
        val s = Tables.getSessionRow(ctx.db, sessionId) ?: return null
        if (s["status"] == "closed") return null
        if (Orders.sessionHasBillableOrActive(ctx.db, sessionId)) return null
        return Tables.closeSessionRow(ctx, s, userId)
    }

    /** A paid takeaway / delivery ticket closes once all its food is handed over. */
    private fun closePaidTicket(ctx: Ctx, sessionId: String?, userId: String): Row? {
        if (sessionId == null) return null
        val s = Tables.getSessionRow(ctx.db, sessionId) ?: return null
        if (s["kind"] == "dine_in" || s["status"] == "closed") return null
        val bill = Bills.activeBillForSession(ctx.db, sessionId) ?: return null
        if (bill["status"] != "paid") return null
        if (Orders.sessionActiveOrderCount(ctx.db, sessionId) > 0) return null
        return Tables.closeSessionRow(ctx, s, userId)
    }

    /** Events after a transfer / merge: every moved order (new table label on the kitchen), both tables, bill. */
    private fun moveAfter(ctx: Ctx, sessionId: String, fromTableId: String, toTableId: String) {
        for (r in ctx.db.all("SELECT id FROM orders WHERE session_id = ?", sessionId)) Emit.order(ctx, r.str("id"), "order.updated")
        Emit.session(ctx, sessionId)
        Emit.table(ctx, fromTableId)
        Emit.table(ctx, toTableId)
        Bills.activeBillForSession(ctx.db, sessionId)?.let { Emit.bill(ctx, it.str("id")) }
    }

    private fun startOfToday(): Long =
        java.time.LocalDate.now().atStartOfDay(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli()

    val handlers: Map<String, Handler> = mapOf(
        // ---------------- auth ----------------
        "authStaff" to { a ->
            val rows = a.ctx.db.all("SELECT id, name, role FROM users WHERE active = 1 AND deleted_at IS NULL")
                .sortedWith(compareBy<Row> { Misc.ROLE_ORDER[it.str("role")] ?: 9 }.thenComparator { x, y -> x.str("name").compareTo(y.str("name"), ignoreCase = true) })
            obj("staff" to rows)
        },

        "authLogin" to { a ->
            val ctx = a.ctx
            val now = ctx.clock.now()
            val user = Misc.getUserRow(ctx.db, a.b.str("user_id"))
            if (user == null || !user.bool("active")) throw notFound("User")
            Misc.checkPinOrLock(ctx, user, a.b.str("pin"))
            val exp = now + Limits.staffTokenTtlMs
            val payload = obj("typ" to "staff", "uid" to user["id"], "role" to user["role"], "tv" to user["token_version"], "iat" to now, "exp" to exp)
            obj(
                "token" to Crypto.signToken(ctx.secret, payload),
                "expires_at" to exp,
                "user" to obj("id" to user["id"], "name" to user["name"], "role" to user["role"]),
                "permissions" to permissionsOf(user.str("role")),
            )
        },

        "authMe" to { a ->
            val s = a.requireStaff()
            obj("user" to obj("id" to s.id, "name" to s.name, "role" to s.role), "permissions" to permissionsOf(s.role), "expires_at" to s.exp, "pin_is_default" to s.pinIsDefault)
        },

        // ---------------- tables ----------------
        "tablesList" to { a ->
            runCallExpiry(a.ctx)
            obj("tables" to Tables.listTables(a.ctx.db))
        },

        "sessionClose" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val s = Tables.getSessionRow(ctx.db, a.p("id")) ?: throw notFound("Session")
            if (s["status"] == "closed") throw ApiError("SESSION_CLOSED", "Session is already closed")
            val sid = s.str("id")
            val active = Orders.sessionActiveOrderCount(ctx.db, sid)
            if (active > 0) throw ApiError("ACTIVE_ORDERS", "$active order(s) are still in progress", obj("active_orders" to active))
            if (Bills.billableOrderRows(ctx.db, sid).isNotEmpty()) {
                val bill = Bills.activeBillForSession(ctx.db, sid)
                if (bill == null || bill["status"] != "paid") throw ApiError("BILL_UNPAID", if (bill != null) "Bill #${bill["bill_no"]} is not paid yet" else "Make the bill and take payment first")
            }
            val closed = ctx.db.tx {
                val row = Tables.closeSessionRow(ctx, s, staff.id)
                Misc.audit(ctx, staff.id, "session.close", "session", sid, obj("table_id" to s["table_id"]))
                row
            }
            Emit.session(ctx, closed.str("id"))
            Emit.table(ctx, closed.strOrNull("table_id"))
            obj("session" to Tables.toSession(closed), "table" to closed.strOrNull("table_id")?.let { Tables.getTable(ctx.db, it) })
        },

        "tableTransfer" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val from = Tables.getTableRow(ctx.db, a.p("id")) ?: throw notFound("Table")
            val to = Tables.getTableRow(ctx.db, a.b.str("to_table_id")) ?: throw notFound("Table")
            val r = ctx.db.tx {
                val res = Tables.transferSession(ctx, from, to)
                Misc.audit(ctx, staff.id, "table.transfer", "session", res.session.str("id"), obj("from" to from["label"], "to" to to["label"], "orders" to res.moved))
                res
            }
            moveAfter(ctx, r.session.str("id"), from.str("id"), to.str("id"))
            obj(
                "session" to Tables.toSession(r.session),
                "from_table" to Tables.getTable(ctx.db, from.str("id")),
                "to_table" to Tables.getTable(ctx.db, to.str("id")),
                "moved_orders" to r.moved,
            )
        },

        "tableMerge" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val from = Tables.getTableRow(ctx.db, a.p("id")) ?: throw notFound("Table")
            val into = Tables.getTableRow(ctx.db, a.b.str("into_table_id")) ?: throw notFound("Table")
            val r = ctx.db.tx {
                val res = Tables.mergeSessions(ctx, from, into, staff.id)
                Misc.audit(
                    ctx, staff.id, "table.merge", "session", res.target.str("id"),
                    obj("from" to from["label"], "into" to into["label"], "orders" to res.moved, "closed_session" to res.source["id"]),
                )
                res
            }
            // customer phones of the merged table now follow the other session
            ctx.hub.moveSession(r.source.str("id"), r.target.str("id"))
            Emit.session(ctx, r.source.str("id"))
            moveAfter(ctx, r.target.str("id"), from.str("id"), into.str("id"))
            obj(
                "session" to Tables.toSession(r.target),
                "from_table" to Tables.getTable(ctx.db, from.str("id")),
                "to_table" to Tables.getTable(ctx.db, into.str("id")),
                "moved_orders" to r.moved,
            )
        },

        "sessionsList" to { a ->
            val ctx = a.ctx
            val kinds = when (val k = a.query.strOrNull("kind")) {
                "takeaway", "delivery", "dine_in" -> listOf(k)
                "all" -> listOf("dine_in", "takeaway", "delivery")
                else -> listOf("takeaway", "delivery")
            }
            val since = if (a.query["status"] == "today") (Misc.currentBusinessDay(ctx.db)?.long("opened_at") ?: startOfToday()) else null
            obj("sessions" to Tables.listSessionSummaries(ctx.db, kinds, since))
        },

        // ---------------- orders ----------------
        "ordersList" to { a ->
            val ctx = a.ctx
            val q = a.query
            val where = ArrayList<String>()
            val args = ArrayList<Any?>()
            val day = q.strOrNull("day") ?: "current"
            var empty = false
            if (day == "current") {
                val d = Misc.currentBusinessDay(ctx.db)
                if (d == null) empty = true else { where.add("business_day_id = ?"); args.add(d["id"]) }
            } else if (day != "all") {
                where.add("business_day_id = ?"); args.add(day)
            }
            if (empty) {
                obj("orders" to emptyList<Any>(), "server_time" to ctx.clock.now())
            } else {
                q.strOrNull("status")?.takeIf { it.isNotEmpty() }?.let { st ->
                    val statuses = st.split(',')
                    where.add("status IN (${statuses.joinToString(",") { "?" }})"); args.addAll(statuses)
                }
                if (q.containsKey("since")) { where.add("updated_at > ?"); args.add(q["since"]) }
                q.strOrNull("session_id")?.takeIf { it.isNotEmpty() }?.let { where.add("session_id = ?"); args.add(it) }
                q.strOrNull("table_id")?.takeIf { it.isNotEmpty() }?.let { where.add("table_id = ?"); args.add(it) }
                q.strOrNull("station")?.takeIf { it.isNotEmpty() }?.let {
                    where.add("id IN (SELECT order_id FROM order_items WHERE station = ? COLLATE NOCASE)"); args.add(it)
                }
                args.add(q["limit"] ?: 300L)
                // newest N, returned oldest first (kitchen reads top to bottom)
                val rows = ctx.db.all(
                    "SELECT * FROM (SELECT * FROM orders ${if (where.isNotEmpty()) "WHERE " + where.joinToString(" AND ") else ""} ORDER BY created_at DESC LIMIT ?) ORDER BY created_at",
                    *args.toTypedArray(),
                )
                obj("orders" to Orders.toOrders(ctx.db, rows), "server_time" to ctx.clock.now())
            }
        },

        "orderGet" to { a -> obj("order" to (Orders.getOrder(a.ctx.db, a.p("id")) ?: throw notFound("Order"))) },

        "orderCreate" to { a -> orderCreate(a) },

        "orderApprove" to { a ->
            val ctx = a.ctx
            val o = loadOrderOr404(ctx, a.p("id"))
            if (o["status"] != "pending_approval") throw ApiError("INVALID_STATUS_TRANSITION", "Order is ${o["status"]}, not waiting for approval")
            val staff = a.requireStaff()
            val now = ctx.clock.now()
            ctx.db.tx {
                ctx.db.run("UPDATE orders SET status = 'new', accepted_at = ?, accepted_by = ?, updated_at = ? WHERE id = ?", now, staff.id, now, o["id"])
                Jobs.queueKots(ctx, o.str("id"))
            }
            ctx.printer.kick()
            Emit.order(ctx, o.str("id"), "order.updated")
            Emit.table(ctx, o.strOrNull("table_id"))
            obj("order" to Orders.getOrder(ctx.db, o.str("id")))
        },

        "orderReject" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val o = loadOrderOr404(ctx, a.p("id"))
            if (o["status"] != "pending_approval") throw ApiError("INVALID_STATUS_TRANSITION", "Order is ${o["status"]}, not waiting for approval")
            val now = ctx.clock.now()
            val reason = a.b.str("reason")
            val closed = ctx.db.tx {
                ctx.db.run("UPDATE orders SET status = 'rejected', cancel_reason = ?, cancelled_by = ?, updated_at = ? WHERE id = ?", reason, staff.id, now, o["id"])
                Misc.audit(ctx, staff.id, "order.reject", "order", o.str("id"), obj("reason" to reason, "day_no" to o["day_no"]))
                closeEmptySession(ctx, o.strOrNull("session_id"), staff.id)
            }
            Emit.order(ctx, o.str("id"), "order.updated")
            if (closed != null) Emit.session(ctx, closed.str("id"))
            Emit.table(ctx, o.strOrNull("table_id"))
            obj("order" to Orders.getOrder(ctx.db, o.str("id")))
        },

        "orderStatus" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val target = a.b.str("status")
            val needed = if (target == "served") "orders.serve" else "orders.kitchen_status"
            if (!Contract.can(staff.role, needed)) throw ApiError("FORBIDDEN", "Your role cannot mark orders $target")
            val o = loadOrderOr404(ctx, a.p("id"))
            val from = o.str("status")
            if (from == target) {
                obj("order" to Orders.getOrder(ctx.db, o.str("id")))
            } else {
                if (!Rules.canTransition(from, target)) throw ApiError("INVALID_STATUS_TRANSITION", "Cannot change $from to $target", obj("from" to from, "to" to target))
                val now = ctx.clock.now()
                val closed = ctx.db.tx {
                    when (target) {
                        "preparing" -> {
                            ctx.db.run("UPDATE orders SET status = 'preparing', ready_at = NULL, updated_at = ? WHERE id = ?", now, o["id"])
                            // back from "ready": the item ticks go too
                            if (from == "ready") ctx.db.run("UPDATE order_items SET ready_at = NULL WHERE order_id = ?", o["id"])
                            null
                        }
                        "ready" -> {
                            ctx.db.run("UPDATE orders SET status = 'ready', ready_at = ?, updated_at = ? WHERE id = ?", now, now, o["id"])
                            ctx.db.run("UPDATE order_items SET ready_at = ? WHERE order_id = ? AND ready_at IS NULL AND cancelled = 0", now, o["id"])
                            null
                        }
                        else -> {
                            ctx.db.run("UPDATE orders SET status = 'served', served_at = ?, served_by = ?, updated_at = ? WHERE id = ?", now, staff.id, now, o["id"])
                            closePaidTicket(ctx, o.strOrNull("session_id"), staff.id)
                        }
                    }
                }
                Emit.order(ctx, o.str("id"), "order.updated")
                if (closed != null) Emit.session(ctx, closed.str("id"))
                else if (o["session_id"] != null && o["table_id"] == null) Emit.session(ctx, o.strOrNull("session_id"))
                Emit.table(ctx, o.strOrNull("table_id"))
                obj("order" to Orders.getOrder(ctx.db, o.str("id")))
            }
        },

        "orderCancel" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val o = loadOrderOr404(ctx, a.p("id"))
            val from = o.str("status")
            if (from !in listOf("pending_approval", "new", "preparing", "ready")) throw ApiError("INVALID_STATUS_TRANSITION", "A $from order cannot be cancelled")
            if (!Rules.canCancel(staff.role, from)) throw ApiError("FORBIDDEN", "Only a Manager or Owner can cancel an order after cooking started")
            BillingRoutes.assertBillChangeable(ctx, o.strOrNull("session_id"))
            val now = ctx.clock.now()
            val reason = a.b.str("reason")
            var billId: String? = null
            val kotSent = from in listOf("new", "preparing", "ready")
            val closed = ctx.db.tx {
                val before = Orders.getOrder(ctx.db, o.str("id"))!!
                ctx.db.run("UPDATE orders SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, updated_at = ? WHERE id = ?", reason, staff.id, now, o["id"])
                Misc.audit(ctx, staff.id, "order.cancel", "order", o.str("id"), obj("reason" to reason, "from_status" to from, "day_no" to o["day_no"], "amount" to before["total"]))
                // the kitchen already has the KOT: tell it to stop (spec Section 12, CANCEL KOT)
                if (kotSent) Jobs.queueKots(ctx, o.str("id"), "CANCEL", before.list("items").map { it.asMap() }.filter { it["cancelled"] != true })
                o.strOrNull("session_id")?.let { billId = BillingRoutes.refreshOpenBill(ctx, it, staff.id) }
                closeEmptySession(ctx, o.strOrNull("session_id"), staff.id)
            }
            ctx.printer.kick()
            billId?.let { Emit.bill(ctx, it) }
            Emit.order(ctx, o.str("id"), "order.cancelled")
            if (closed != null) Emit.session(ctx, closed.str("id"))
            Emit.table(ctx, o.strOrNull("table_id"))
            obj("order" to Orders.getOrder(ctx.db, o.str("id")))
        },

        "orderItemReady" to { a ->
            val ctx = a.ctx
            val o = loadOrderOr404(ctx, a.p("id"))
            val item = Orders.getOrderItemRow(ctx.db, o.str("id"), a.p("item_id")) ?: throw notFound("Order item")
            if (item.bool("cancelled")) throw ApiError("CONFLICT", "This item was cancelled")
            val st = o.str("status")
            if (st !in listOf("new", "preparing", "ready")) throw ApiError("INVALID_STATUS_TRANSITION", "The order is $st", obj("status" to st))
            val now = ctx.clock.now()
            val ready = a.b["ready"] == true
            ctx.db.tx {
                ctx.db.run("UPDATE order_items SET ready_at = ? WHERE id = ?", if (ready) (item["ready_at"] ?: now) else null, item["id"])
                Orders.syncOrderWithItems(ctx, Orders.getOrderRow(ctx.db, o.str("id"))!!)
            }
            Emit.order(ctx, o.str("id"), "order.updated")
            Emit.table(ctx, o.strOrNull("table_id"))
            if (o["session_id"] != null && o["table_id"] == null) Emit.session(ctx, o.strOrNull("session_id"))
            obj("order" to Orders.getOrder(ctx.db, o.str("id")))
        },

        "orderItemCancel" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val o = loadOrderOr404(ctx, a.p("id"))
            val oid = o.str("id")
            val item = Orders.getOrderItemRow(ctx.db, oid, a.p("item_id")) ?: throw notFound("Order item")
            if (item.bool("cancelled")) throw ApiError("CONFLICT", "This item is already cancelled")
            val st = o.str("status")
            if (st !in listOf("pending_approval", "new", "preparing", "ready")) throw ApiError("INVALID_STATUS_TRANSITION", "An item of a $st order cannot be cancelled")
            if (!Rules.canCancel(staff.role, st)) throw ApiError("FORBIDDEN", "Only a Manager or Owner can cancel after cooking started")
            BillingRoutes.assertBillChangeable(ctx, o.strOrNull("session_id"))
            val left = ctx.db.long("SELECT COUNT(*) n FROM order_items WHERE order_id = ? AND cancelled = 0", oid)
            val now = ctx.clock.now()
            val reason = a.b.str("reason")
            val kotSent = st in listOf("new", "preparing", "ready")
            var billId: String? = null
            val closed = ctx.db.tx {
                ctx.db.run("UPDATE order_items SET cancelled = 1, cancel_reason = ?, cancelled_by = ?, cancelled_at = ? WHERE id = ?", reason, staff.id, now, item["id"])
                Misc.audit(
                    ctx, staff.id, "order.item_cancel", "order", oid,
                    obj("reason" to reason, "item" to item["name_snapshot"], "qty" to item["qty"], "amount" to item["line_total"], "from_status" to st, "day_no" to o["day_no"]),
                )
                if (kotSent) Jobs.queueKots(ctx, oid, "CANCEL", listOf(Orders.toOrderItem(Orders.getOrderItemRow(ctx.db, oid, item.str("id"))!!)))
                if (left <= 1) {
                    // last item gone: the whole order is cancelled
                    ctx.db.run("UPDATE orders SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, updated_at = ? WHERE id = ?", reason, staff.id, now, oid)
                } else if (kotSent) {
                    Orders.syncOrderWithItems(ctx, Orders.getOrderRow(ctx.db, oid)!!)
                } else {
                    ctx.db.run("UPDATE orders SET updated_at = ? WHERE id = ?", now, oid)
                }
                o.strOrNull("session_id")?.let { sid -> billId = BillingRoutes.refreshOpenBill(ctx, sid, staff.id) }
                if (left <= 1) closeEmptySession(ctx, o.strOrNull("session_id"), staff.id) else null
            }
            ctx.printer.kick()
            billId?.let { Emit.bill(ctx, it) }
            Emit.order(ctx, oid, if (left <= 1) "order.cancelled" else "order.updated")
            if (closed != null) Emit.session(ctx, closed.str("id"))
            else if (o["session_id"] != null && o["table_id"] == null) Emit.session(ctx, o.strOrNull("session_id"))
            Emit.table(ctx, o.strOrNull("table_id"))
            obj("order" to Orders.getOrder(ctx.db, oid))
        },

        "stationsList" to { a ->
            val rows = a.ctx.db.all("SELECT DISTINCT station FROM categories WHERE station <> '' ORDER BY station COLLATE NOCASE")
            obj("stations" to rows.map { it.str("station") })
        },

        // ---------------- calls ----------------
        "callsList" to { a ->
            val ctx = a.ctx
            runCallExpiry(ctx)
            val rows = if (a.query["status"] == "all") ctx.db.all("SELECT * FROM call_requests ORDER BY created_at DESC LIMIT 100")
            else ctx.db.all("SELECT * FROM call_requests WHERE status = 'open' ORDER BY created_at")
            obj("calls" to rows.map { Misc.toCall(ctx.db, it) })
        },

        "callDone" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val c = Misc.getCallRow(ctx.db, a.p("id")) ?: throw notFound("Call")
            if (c["status"] == "open") {
                ctx.db.run("UPDATE call_requests SET status = 'done', done_by = ?, done_at = ? WHERE id = ?", staff.id, ctx.clock.now(), c["id"])
                Emit.callById(ctx, c.str("id"), "call.updated")
                Emit.table(ctx, c.str("table_id"))
            }
            obj("call" to Misc.toCall(ctx.db, Misc.getCallRow(ctx.db, c.str("id"))!!))
        },

        // ---------------- out of stock ----------------
        "itemsList" to { a -> obj("items" to MenuRepo.listItems(a.ctx.db, lang = a.query.strOrNull("lang") ?: "en", publicOnly = true, includeUnavailable = true)) },

        "itemAvailability" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val row = MenuRepo.getItemRow(ctx.db, a.p("id")) ?: throw notFound("Item")
            val available = a.b["available"] == true
            if (row.bool("available") != available) {
                ctx.db.tx {
                    ctx.db.run("UPDATE items SET available = ?, updated_at = ? WHERE id = ?", if (available) 1 else 0, ctx.clock.now(), row["id"])
                    SettingsRepo.bumpMenuVersion(ctx.db)
                    Misc.audit(ctx, staff.id, if (available) "item.in_stock" else "item.out_of_stock", "item", row.str("id"), obj("name" to row["name_en"]))
                }
                Emit.menu(ctx, "availability", row.str("id"), available)
            }
            obj("item" to MenuRepo.getItem(ctx.db, row.str("id")))
        },

        // ---------------- devices ----------------
        "devicesList" to { a ->
            val online = a.ctx.hub.onlineDeviceIds()
            obj("devices" to a.ctx.db.all("SELECT * FROM devices ORDER BY last_seen DESC LIMIT 300").map { Misc.toDevice(it, online) })
        },
        "deviceBlock" to { a -> setBlocked(a.ctx, a.p("id"), true, a.requireStaff().id) },
        "deviceUnblock" to { a -> setBlocked(a.ctx, a.p("id"), false, a.requireStaff().id) },
    )

    private fun orderCreate(a: HandlerArgs): Any {
        val ctx = a.ctx
        val staff = a.requireStaff()
        val body = a.b
        val tableId = body.strOrNull("table_id")
        // an open takeaway / delivery ticket gets more food
        val ticketId = body.strOrNull("session_id")
        val ticket = ticketId?.let { Tables.getSessionRow(ctx.db, it) }
        if (ticketId != null) {
            if (ticket == null) throw notFound("Session")
            if (ticket["kind"] == "dine_in") throw ApiError("VALIDATION_ERROR", "session_id is for takeaway / delivery tickets; use table_id", obj("field" to "session_id"))
            if (tableId != null) throw ApiError("VALIDATION_ERROR", "A takeaway / delivery ticket has no table", obj("field" to "table_id"))
            val t = body.strOrNull("type")
            if (t != null && t != ticket["kind"]) throw ApiError("VALIDATION_ERROR", "This ticket is ${ticket["kind"]}", obj("field" to "type"))
            if (ticket["status"] == "closed") throw ApiError("SESSION_CLOSED", "This ticket is already closed")
            if (ticket["status"] != "open") throw ApiError("SESSION_CLOSED", "The bill of this ticket is already made")
        }
        val type = ticket?.strOrNull("kind") ?: body.strOrNull("type") ?: if (tableId != null) "dine_in" else "takeaway"
        if (type == "dine_in" && tableId == null) throw ApiError("VALIDATION_ERROR", "Dine-in order needs a table", obj("field" to "table_id"))
        if (type != "dine_in" && tableId != null) throw ApiError("VALIDATION_ERROR", "A takeaway / delivery order has no table", obj("field" to "table_id"))
        val customer = body.map("customer")
        if (type == "delivery" && ticket == null && (customer.strOrNull("phone")?.trim().isNullOrEmpty() || customer.strOrNull("address")?.trim().isNullOrEmpty())) {
            throw ApiError("VALIDATION_ERROR", "Delivery needs the customer phone and address", obj("field" to "customer"))
        }
        val table = tableId?.let { Tables.getTableRow(ctx.db, it) }
        if (tableId != null && table == null) throw notFound("Table")
        val clientOrderId = body.strOrNull("client_order_id")
        if (clientOrderId != null) {
            val existing = if (table != null) ctx.db.get("SELECT * FROM orders WHERE table_id = ? AND client_order_id = ?", table["id"], clientOrderId)
            else ctx.db.get("SELECT * FROM orders WHERE table_id IS NULL AND client_order_id = ? AND created_by = ?", clientOrderId, staff.id)
            if (existing != null) return obj("order" to Orders.toOrders(ctx.db, listOf(existing))[0])
        }
        License.assertCanOrder(ctx)
        val lines = Orders.priceLines(ctx.db, body.list("items"))
        var openedSession: String? = null
        val order = ctx.db.tx {
            var session: Row? = null
            var isAddon = false
            if (type != "dine_in") {
                if (ticket != null) {
                    session = Tables.getSessionRow(ctx.db, ticket.str("id"))!!
                    if (session["status"] != "open") throw ApiError("SESSION_CLOSED", "The bill of this ticket is already made")
                    isAddon = Orders.sessionHasBillableOrActive(ctx.db, session.str("id"))
                } else {
                    session = Tables.openSession(ctx, null, null, type, customer)
                    openedSession = session.str("id")
                }
            } else if (table != null) {
                val fresh = Tables.getTableRow(ctx.db, table.str("id"))!!
                session = fresh.strOrNull("current_session_id")?.let { Tables.getSessionRow(ctx.db, it) }
                if (session == null || session["status"] == "closed") {
                    session = Tables.openSession(ctx, fresh, if (staff.role == "waiter") staff.id else null)
                    openedSession = session.str("id")
                } else {
                    isAddon = Orders.sessionHasBillableOrActive(ctx.db, session.str("id"))
                }
                if (session["status"] != "open") throw ApiError("SESSION_CLOSED", "Bill already printed for this table")
            }
            val day = Misc.ensureBusinessDay(ctx, null)
            val row = Orders.insertOrder(
                ctx,
                Orders.InsertOrder(
                    sessionId = session?.strOrNull("id"), tableId = table?.strOrNull("id"), businessDayId = day.str("id"),
                    source = if (staff.role == "waiter") "waiter" else "counter", type = type, status = "new", isAddon = isAddon,
                    note = body.strOrNull("note")?.trim() ?: "", createdBy = staff.id, deviceId = null, clientOrderId = clientOrderId, lines = lines,
                ),
            )
            Jobs.queueKots(ctx, row.str("id"))
            row
        }
        ctx.printer.kick()
        openedSession?.let { Emit.session(ctx, it) }
        Emit.order(ctx, order.str("id"), "order.created")
        Emit.table(ctx, order.strOrNull("table_id"))
        return obj("order" to Orders.getOrder(ctx.db, order.str("id")))
    }

    private fun setBlocked(ctx: Ctx, id: String, blocked: Boolean, userId: String): Any {
        val d = Misc.getDeviceRow(ctx.db, id) ?: throw notFound("Device")
        if (d["kind"] != "customer") throw ApiError("FORBIDDEN", "Only customer phones can be blocked")
        ctx.db.run("UPDATE devices SET blocked = ? WHERE id = ?", if (blocked) 1 else 0, id)
        Misc.audit(ctx, userId, if (blocked) "device.block" else "device.unblock", "device", id, emptyMap<String, Any?>())
        return obj("device" to Misc.toDevice(Misc.getDeviceRow(ctx.db, id)!!, ctx.hub.onlineDeviceIds()))
    }

    @Suppress("unused") private fun keep(r: Row) = r.long("x")
}
