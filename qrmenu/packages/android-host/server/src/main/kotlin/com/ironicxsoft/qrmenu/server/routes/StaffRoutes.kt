package com.ironicxsoft.qrmenu.server.routes

import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.Emit
import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.Contract
import com.ironicxsoft.qrmenu.server.core.Crypto
import com.ironicxsoft.qrmenu.server.core.Limits
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.Rules
import com.ironicxsoft.qrmenu.server.core.bool
import com.ironicxsoft.qrmenu.server.core.list
import com.ironicxsoft.qrmenu.server.core.long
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
            Emit.table(ctx, closed.str("table_id"))
            obj("session" to Tables.toSession(closed), "table" to Tables.getTable(ctx.db, closed.str("table_id")))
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
            val now = ctx.clock.now()
            ctx.db.tx {
                ctx.db.run("UPDATE orders SET status = 'new', accepted_at = ?, updated_at = ? WHERE id = ?", now, now, o["id"])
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
                when (target) {
                    "preparing" -> ctx.db.run("UPDATE orders SET status = 'preparing', ready_at = NULL, updated_at = ? WHERE id = ?", now, o["id"])
                    "ready" -> ctx.db.run("UPDATE orders SET status = 'ready', ready_at = ?, updated_at = ? WHERE id = ?", now, now, o["id"])
                    "served" -> ctx.db.run("UPDATE orders SET status = 'served', served_at = ?, updated_at = ? WHERE id = ?", now, now, o["id"])
                }
                Emit.order(ctx, o.str("id"), "order.updated")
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
            val closed = ctx.db.tx {
                ctx.db.run("UPDATE orders SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, updated_at = ? WHERE id = ?", reason, staff.id, now, o["id"])
                Misc.audit(ctx, staff.id, "order.cancel", "order", o.str("id"), obj("reason" to reason, "from_status" to from, "day_no" to o["day_no"]))
                o.strOrNull("session_id")?.let { billId = BillingRoutes.refreshOpenBill(ctx, it, staff.id) }
                closeEmptySession(ctx, o.strOrNull("session_id"), staff.id)
            }
            billId?.let { Emit.bill(ctx, it) }
            Emit.order(ctx, o.str("id"), "order.cancelled")
            if (closed != null) Emit.session(ctx, closed.str("id"))
            Emit.table(ctx, o.strOrNull("table_id"))
            obj("order" to Orders.getOrder(ctx.db, o.str("id")))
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
        val type = body.strOrNull("type") ?: if (tableId != null) "dine_in" else "takeaway"
        if (type == "dine_in" && tableId == null) throw ApiError("VALIDATION_ERROR", "Dine-in order needs a table", obj("field" to "table_id"))
        val table = tableId?.let { Tables.getTableRow(ctx.db, it) }
        if (tableId != null && table == null) throw notFound("Table")
        val clientOrderId = body.strOrNull("client_order_id")
        if (clientOrderId != null && table != null) {
            val existing = ctx.db.get("SELECT * FROM orders WHERE table_id = ? AND client_order_id = ?", table["id"], clientOrderId)
            if (existing != null) return obj("order" to Orders.toOrders(ctx.db, listOf(existing))[0])
        }
        val lines = Orders.priceLines(ctx.db, body.list("items"))
        var openedSession: String? = null
        val order = ctx.db.tx {
            var session: Row? = null
            var isAddon = false
            if (table != null && type == "dine_in") {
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
