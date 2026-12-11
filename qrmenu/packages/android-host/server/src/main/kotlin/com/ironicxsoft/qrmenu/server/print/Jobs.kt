package com.ironicxsoft.qrmenu.server.print

import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.bool
import com.ironicxsoft.qrmenu.server.core.list
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.longOrNull
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import com.ironicxsoft.qrmenu.server.repo.Orders
import com.ironicxsoft.qrmenu.server.repo.Printers
import com.ironicxsoft.qrmenu.server.repo.SettingsRepo

/** Builds and queues slips: KOT routing by category printer, bills, test, day report, drawer (port of print/jobs.ts). */
object Jobs {
    private fun slipLang(ctx: Ctx) = SettingsRepo.row(ctx.db).str("slip_lang")

    /**
     * Queue the KOTs of an order that just became "new": every printer gets only the items
     * of its categories; categories without a printer go to the kitchen printer. Call inside
     * the order's transaction so an order is never saved without its KOTs.
     * @param heading "CANCEL" for a cancel slip, null = automatic (ADD-ON for add-on orders)
     */
    fun queueKots(ctx: Ctx, orderId: String, heading: String? = null, onlyItems: List<JMap>? = null): List<Row> {
        val order = Orders.getOrder(ctx.db, orderId) ?: return emptyList()
        val printers = Printers.listPrinterRows(ctx.db).filter { it.bool("active") }.associateBy { it.str("id") }
        if (printers.isEmpty()) return emptyList()
        val fallback = Printers.defaultKitchenPrinter(ctx.db)
        val groups = LinkedHashMap<String, Pair<Row, MutableList<JMap>>>()
        for (it0 in onlyItems ?: order.list("items")) {
            val it = it0.asMap()
            if (it["cancelled"] == true && heading != "CANCEL") continue
            val catPrinterId = ctx.db.get("SELECT c.printer_id FROM items i JOIN categories c ON c.id = i.category_id WHERE i.id = ?", it["item_id"])?.strOrNull("printer_id")
            val target = (catPrinterId?.let { printers[it] }) ?: fallback ?: continue
            groups.getOrPut(target.str("id")) { target to ArrayList() }.second.add(it)
        }
        val lang = slipLang(ctx)
        val h = heading ?: if (order["is_addon"] == true) "ADD-ON" else ""
        return groups.values.map { (printer, items) ->
            val slip = Slips.kot(Printers.paper(printer), lang, order, items, printer.str("name"), h, Printers.utcOffsetMinutes(order.long("created_at")))
            Printers.insertJob(ctx, printer, slip, "order", order.str("id"), order["created_by"] as String?)
        }
    }

    fun restaurant(s: Row) = Slips.Restaurant(
        s.str("restaurant_name"), s.str("restaurant_name_ur"), s.str("address"), s.str("phone"), s.str("ntn"), s.str("bill_footer"), s.strOrNull("logo_path") != null,
    )

    fun queueBill(ctx: Ctx, bill: JMap, copy: Boolean, userId: String?): Row? {
        val printer = Printers.billPrinter(ctx.db) ?: return null
        val s = SettingsRepo.row(ctx.db)
        val now = ctx.clock.now()
        val slip = Slips.bill(Printers.paper(printer), s.str("slip_lang"), restaurant(s), bill, Printers.utcOffsetMinutes(now), copy, now)
        return Printers.insertJob(ctx, printer, slip, "bill", bill.str("id"), userId)
    }

    /** cash drawer on the bill printer (only if the printer has "open drawer" on) */
    fun queueDrawer(ctx: Ctx, billId: String, userId: String?): Row? {
        val printer = Printers.billPrinter(ctx.db) ?: return null
        if (!printer.bool("open_drawer")) return null
        return Printers.insertJob(ctx, printer, Slips.drawer(Printers.paper(printer)), "bill", billId, userId)
    }

    fun queueTest(ctx: Ctx, printer: Row, userId: String?): Row {
        val now = ctx.clock.now()
        val slip = Slips.test(
            Printers.paper(printer), printer.str("name"), printer.str("connection").uppercase(), printer.str("address"),
            SettingsRepo.row(ctx.db).str("restaurant_name"), now, Printers.utcOffsetMinutes(now),
        )
        return Printers.insertJob(ctx, printer, slip, "printer", printer.str("id"), userId)
    }

    fun queueDayReport(ctx: Ctx, day: JMap, userId: String?): Row? {
        val printer = Printers.billPrinter(ctx.db) ?: return null
        val slip = Slips.dayReport(
            Printers.paper(printer), SettingsRepo.row(ctx.db).str("restaurant_name"), day,
            Printers.utcOffsetMinutes(day.longOrNull("closed_at") ?: ctx.clock.now()),
        )
        return Printers.insertJob(ctx, printer, slip, "day", day.str("id"), userId)
    }
}
