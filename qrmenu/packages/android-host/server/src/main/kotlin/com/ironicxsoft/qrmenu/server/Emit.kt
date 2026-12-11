package com.ironicxsoft.qrmenu.server

import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.repo.Bills
import com.ironicxsoft.qrmenu.server.repo.Misc
import com.ironicxsoft.qrmenu.server.repo.Orders
import com.ironicxsoft.qrmenu.server.repo.Printers
import com.ironicxsoft.qrmenu.server.repo.Tables

/** Load fresh data and push WebSocket events after a transaction commits (port of emit.ts). */
object Emit {
    fun order(ctx: Ctx, orderId: String, type: String) {
        val order = Orders.getOrder(ctx.db, orderId) ?: return
        ctx.hub.emit(type, order, sessionId = order["session_id"] as String?, customerData = Orders.toPublicOrder(order))
    }

    fun table(ctx: Ctx, tableId: String?) {
        if (tableId == null) return
        Tables.getTable(ctx.db, tableId)?.let { ctx.hub.emit("table.updated", it) }
    }

    fun session(ctx: Ctx, sessionId: String?) {
        if (sessionId == null) return
        val s = Tables.getSessionRow(ctx.db, sessionId) ?: return
        ctx.hub.emit("session.updated", Tables.toSession(s), sessionId = s["id"] as String)
    }

    fun call(ctx: Ctx, call: Row?, type: String) {
        if (call == null) return
        ctx.hub.emit(type, Misc.toCall(ctx.db, call))
    }

    fun callById(ctx: Ctx, id: String, type: String) = call(ctx, Misc.getCallRow(ctx.db, id), type)

    fun menu(ctx: Ctx, reason: String, itemId: String? = null, available: Boolean? = null) {
        val v = ctx.db.get("SELECT menu_version FROM settings WHERE id = 1")!!.long("menu_version")
        val data = obj("reason" to reason, "version" to v.toString())
        if (itemId != null) data["item_id"] = itemId
        if (available != null) data["available"] = available
        ctx.hub.emit("menu.updated", data)
    }

    fun printer(ctx: Ctx, printerId: String) {
        val row = Printers.getPrinterRow(ctx.db, printerId) ?: return
        ctx.hub.emit("printer.status", Printers.toPrinter(ctx.db, row))
    }

    fun bill(ctx: Ctx, billId: String) {
        Bills.getBill(ctx.db, billId)?.let { ctx.hub.emit("bill.updated", it) }
    }

    /**
     * Android host: battery / IP of the server phone (spec Section 8). Sent to every staff
     * screen when something other than the time changed.
     */
    fun hostStatus(ctx: Ctx, status: Map<String, Any?>) {
        val old = ctx.hostStatus
        ctx.hostStatus = status
        if (old != null && old.filterKeys { it != "updated_at" } == status.filterKeys { it != "updated_at" }) return
        ctx.hub.emit("host.status", status)
    }
}
