package com.ironicxsoft.qrmenu.server.routes

import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.Emit
import com.ironicxsoft.qrmenu.server.License
import com.ironicxsoft.qrmenu.server.core.BillCalc
import com.ironicxsoft.qrmenu.server.repo.Bills
import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.Crypto
import com.ironicxsoft.qrmenu.server.core.Ids
import com.ironicxsoft.qrmenu.server.core.Limits
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.bool
import com.ironicxsoft.qrmenu.server.core.list
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.longOrNull
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import com.ironicxsoft.qrmenu.server.print.Jobs
import com.ironicxsoft.qrmenu.server.repo.MenuRepo
import com.ironicxsoft.qrmenu.server.repo.Misc
import com.ironicxsoft.qrmenu.server.repo.Orders
import com.ironicxsoft.qrmenu.server.repo.SettingsRepo
import com.ironicxsoft.qrmenu.server.repo.Tables
import java.security.MessageDigest

/** Customer endpoints: menu, join table session, place order, my orders, call staff (port of routes/public.ts). */
object PublicRoutes {
    private fun safeEqual(a: String, b: String) = MessageDigest.isEqual(a.toByteArray(), b.toByteArray())

    fun customerToken(ctx: Ctx, tableId: String, sessionId: String?): Pair<String, Long> {
        val now = ctx.clock.now()
        val exp = now + if (sessionId != null) Limits.customerSessionTtlMs else Limits.customerJoinTtlMs
        val payload = obj("typ" to "cust", "tid" to tableId, "sid" to sessionId, "iat" to now, "exp" to exp)
        return Crypto.signToken(ctx.secret, payload) to exp
    }

    private fun assertDeviceAllowed(a: HandlerArgs) {
        Misc.touchDevice(a.ctx, a.deviceId, "customer", a.ip)
        val d = Misc.getDeviceRow(a.ctx.db, a.deviceId)
        if (d != null && d.bool("blocked")) throw ApiError("DEVICE_BLOCKED", "This phone has been blocked by the staff")
    }

    val handlers: Map<String, Handler> = mapOf(
        "ping" to { a -> obj("ok" to true, "server_time" to a.ctx.clock.now(), "version" to a.ctx.config.version, "app" to "IronicXsoft QR Menu") },

        "publicMenu" to { a ->
            val ctx = a.ctx
            val settings = SettingsRepo.row(ctx.db)
            val langs = SettingsRepo.languages(settings)
            val q = a.query.strOrNull("lang")
            val lang = if (q != null && q in langs) q else settings.str("default_lang")
            val etag = "W/\"menu-${settings["menu_version"]}-$lang\""
            a.reply.header("ETag", etag)
            a.reply.header("Cache-Control", "no-cache")
            if (a.header("if-none-match") == etag) {
                a.reply.code(304).send(null)
                null
            } else {
                obj(
                    "restaurant" to SettingsRepo.restaurantInfo(settings),
                    "lang" to lang,
                    "categories" to MenuRepo.listCategories(ctx.db, activeOnly = true, lang = lang),
                    "items" to MenuRepo.listItems(ctx.db, lang = lang, publicOnly = true, includeUnavailable = settings.bool("show_unavailable_items")),
                    "version" to settings["menu_version"].toString(),
                    "server_time" to ctx.clock.now(),
                )
            }
        },

        "sessionJoin" to { a ->
            val ctx = a.ctx
            val table = Tables.findTable(ctx.db, a.b.str("table")) ?: throw ApiError("NOT_FOUND", "Table not found")
            if (!safeEqual(table.str("qr_token"), a.b.str("qr_token"))) {
                throw ApiError("INVALID_QR", "This QR code is not valid for this table. Please scan the QR on your table.")
            }
            assertDeviceAllowed(a)
            val session = table.strOrNull("current_session_id")?.let { Tables.getSessionRow(ctx.db, it) }
            val sid = if (session != null && session["status"] == "open") session.str("id") else null
            val (token, exp) = customerToken(ctx, table.str("id"), sid)
            obj("session_token" to token, "expires_at" to exp, "table" to obj("id" to table["id"], "label" to table["label"]), "session_id" to sid)
        },

        "publicOrderCreate" to { a -> createOrder(a) },

        "publicOrders" to { a ->
            val cust = a.requireCustomer()
            val sessionId = cust.session?.strOrNull("id")
            val rows = if (sessionId != null) a.ctx.db.all("SELECT * FROM orders WHERE session_id = ? ORDER BY created_at", sessionId) else emptyList()
            obj(
                "session_id" to sessionId,
                "table" to obj("id" to cust.table["id"], "label" to cust.table["label"]),
                "orders" to Orders.toOrders(a.ctx.db, rows).map { Orders.toPublicOrder(it) },
            )
        },

        "publicBill" to { a ->
            val ctx = a.ctx
            val cust = a.requireCustomer()
            val settings = SettingsRepo.row(ctx.db)
            val sid = cust.session?.strOrNull("id")
            val bill = sid?.let { Bills.activeBillForSession(ctx.db, it) }
            if (bill != null) {
                val b = Bills.toBill(ctx.db, bill)
                obj(
                    "status" to if (b["status"] == "paid") "paid" else "printed",
                    "bill_no" to b["bill_no"],
                    "lines" to b["lines"],
                    "breakdown" to obj(
                        "subtotal" to b["subtotal"], "discount_type" to b["discount_type"], "discount_value" to b["discount_value"],
                        "discount_amount" to b["discount_amount"], "net_subtotal" to b["net_subtotal"], "service_charge" to b["service_charge"],
                        "tax" to b["tax"], "tax_included" to b["tax_included"], "tax_added" to b["tax_added"], "gross_total" to b["gross_total"],
                        "rounding" to b["rounding"], "total" to b["total"],
                    ),
                    "paid" to b["paid"],
                    "balance" to b["balance"],
                    "currency" to settings["currency"],
                    "orders" to (b["order_ids"] as List<*>).size,
                )
            } else {
                // still ordering: what the bill would be now (approved orders, no discount)
                val rates = Bills.ratesFrom(settings)
                val draft = sid?.let { Bills.draftBill(ctx.db, it, rates, null) }
                val breakdown = draft?.breakdown ?: BillCalc.calculate(0, null, "dine_in", Bills.ratesSettings(rates))
                obj(
                    "status" to if (draft != null && draft.orders.isNotEmpty()) "running" else "empty",
                    "bill_no" to null,
                    "lines" to (draft?.lines ?: emptyList<Any>()),
                    "breakdown" to breakdown,
                    "paid" to 0L,
                    "balance" to breakdown["total"],
                    "currency" to settings["currency"],
                    "orders" to (draft?.orders?.size ?: 0),
                )
            }
        },

        "publicCallCreate" to { a ->
            val ctx = a.ctx
            val cust = a.requireCustomer()
            assertDeviceAllowed(a)
            val now = ctx.clock.now()
            val type = a.b.str("type")
            val open = ctx.db.get("SELECT * FROM call_requests WHERE table_id = ? AND type = ? AND status = 'open' LIMIT 1", cust.table["id"], type)
            if (open != null) {
                obj("call" to Misc.toCall(ctx.db, open))
            } else {
                if (ctx.limits.callsPerHour > 0) {
                    val n = ctx.db.long("SELECT COUNT(*) n FROM call_requests WHERE device_id = ? AND created_at > ?", a.deviceId, now - 3_600_000)
                    if (n >= ctx.limits.callsPerHour) throw ApiError("RATE_LIMITED", "Too many calls from this phone. Please wait.", obj("retry_after_ms" to 3_600_000))
                }
                val id = Ids.ulid(now)
                ctx.db.run(
                    "INSERT INTO call_requests (id, table_id, session_id, type, status, created_at, device_id) VALUES (?, ?, ?, ?, 'open', ?, ?)",
                    id, cust.table["id"], cust.session?.get("id") ?: cust.table["current_session_id"], type, now, a.deviceId,
                )
                val row = Misc.getCallRow(ctx.db, id)!!
                Emit.call(ctx, row, "call.created")
                Emit.table(ctx, cust.table.str("id"))
                obj("call" to Misc.toCall(ctx.db, row))
            }
        },
    )

    private fun createOrder(a: HandlerArgs): Any {
        val ctx = a.ctx
        val cust = a.requireCustomer()
        assertDeviceAllowed(a)
        val input = a.b
        val table = cust.table
        val tableId = table.str("id")
        val clientOrderId = input.strOrNull("client_order_id")

        // retry of the same order from the same phone -> same order (never double)
        if (clientOrderId != null) {
            val existing = ctx.db.get("SELECT * FROM orders WHERE table_id = ? AND client_order_id = ?", tableId, clientOrderId)
            val sid = existing?.strOrNull("session_id")
            if (existing != null && sid != null) {
                val (token, exp) = customerToken(ctx, tableId, sid)
                return obj("order" to Orders.toPublicOrder(Orders.toOrders(ctx.db, listOf(existing))[0]), "session_id" to sid, "session_token" to token, "expires_at" to exp)
            }
        }

        // trial / license over: new orders stop (bills and payments keep working)
        License.assertCanOrder(ctx)

        // rate limit: one order per session every 20 s (spec Section 11)
        val sessionForLimit = cust.session?.strOrNull("id") ?: table.strOrNull("current_session_id")
        if (sessionForLimit != null && ctx.limits.orderIntervalMs > 0) {
            val last = ctx.db.get("SELECT MAX(created_at) AS t FROM orders WHERE session_id = ? AND source = 'qr'", sessionForLimit)?.longOrNull("t")
            if (last != null) {
                val wait = last + ctx.limits.orderIntervalMs - ctx.clock.now()
                if (wait > 0) throw ApiError("RATE_LIMITED", "Please wait a few seconds before placing another order", obj("retry_after_ms" to wait))
            }
        }

        val lines = Orders.priceLines(ctx.db, input.list("items"), Limits.maxItemsPerOrder)
        val settings = SettingsRepo.row(ctx.db)

        var openedSession = false
        val (order, session) = ctx.db.tx {
            val freshTable = Tables.getTableRow(ctx.db, tableId)!!
            var session: Row? = cust.session
            if (session == null) {
                // phone joined while the table was free: use the session opened since, or open one now
                session = freshTable.strOrNull("current_session_id")?.let { Tables.getSessionRow(ctx.db, it) }
                if (session == null || session["status"] == "closed") {
                    session = Tables.openSession(ctx, freshTable, null)
                    openedSession = true
                }
            }
            if (session["status"] != "open") throw ApiError("SESSION_CLOSED", "The bill for this table is already printed. Please ask the staff.")
            val sid = session.str("id")
            var status = "new"
            val approval = settings.str("order_approval")
            if (approval == "all") status = "pending_approval"
            else if (approval == "first" && !Orders.sessionHasAcceptedOrder(ctx.db, sid)) status = "pending_approval"
            val isAddon = !openedSession && Orders.sessionHasBillableOrActive(ctx.db, sid)
            val day = Misc.ensureBusinessDay(ctx, null)
            val order = Orders.insertOrder(
                ctx,
                Orders.InsertOrder(
                    sessionId = sid, tableId = tableId, businessDayId = day.str("id"), source = "qr", type = "dine_in", status = status,
                    isAddon = isAddon, note = input.strOrNull("note")?.trim() ?: "", createdBy = null, deviceId = a.deviceId,
                    clientOrderId = clientOrderId, lines = lines,
                ),
            )
            if (status == "new") Jobs.queueKots(ctx, order.str("id"))
            order to session
        }
        ctx.printer.kick()
        val sid = session.str("id")
        if (openedSession) Emit.session(ctx, sid)
        Emit.order(ctx, order.str("id"), "order.created")
        Emit.table(ctx, tableId)
        val (token, exp) = customerToken(ctx, tableId, sid)
        val full = Orders.toOrders(ctx.db, listOf(Orders.getOrderRow(ctx.db, order.str("id"))!!))[0]
        a.reply.header("Location", "/api/v1/public/orders")
        return obj("order" to Orders.toPublicOrder(full), "session_id" to sid, "session_token" to token, "expires_at" to exp)
    }
}
