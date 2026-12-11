package com.ironicxsoft.qrmenu.server.print

import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.Money
import com.ironicxsoft.qrmenu.server.core.asList
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.list
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.longOrNull
import com.ironicxsoft.qrmenu.server.core.map
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import java.time.Instant
import java.time.ZoneOffset

/**
 * Slip layouts (spec Section 12): KOT, customer bill, printer test, day report, drawer.
 * Port of packages/shared/src/slip.ts: the same blocks, so a print job made by either
 * server looks the same on paper.
 */
object Slips {
    val PAPER_DOTS = mapOf(58 to 384, 80 to 576)

    val PAYMENT_METHOD_LABELS = linkedMapOf(
        "cash" to ("Cash" to "نقد"),
        "card" to ("Card" to "کارڈ"),
        "jazzcash" to ("JazzCash" to "جاز کیش"),
        "easypaisa" to ("Easypaisa" to "ایزی پیسہ"),
        "bank" to ("Bank transfer" to "بینک ٹرانسفر"),
    )

    private fun pad2(n: Int) = n.toString().padStart(2, '0')

    /** "11-12-2026 09:41 PM" in the given time zone (minutes east of UTC) */
    fun formatSlipTime(ms: Long, utcOffsetMinutes: Long): String {
        val d = Instant.ofEpochMilli(ms + utcOffsetMinutes * 60_000).atZone(ZoneOffset.UTC)
        val h = d.hour
        val h12 = if (h % 12 == 0) 12 else h % 12
        return "${pad2(d.dayOfMonth)}-${pad2(d.monthValue)}-${d.year} ${pad2(h12)}:${pad2(d.minute)} ${if (h < 12) "AM" else "PM"}"
    }

    /** 123450 -> "1,234.50" */
    fun slipAmount(paisa: Long): String = Money.format(paisa, "").replace(Regex("\\s+"), "")

    fun slipNames(en: String, ur: String?, lang: String): List<String> {
        val u = (ur ?: "").trim()
        if (lang == "en" || u.isEmpty()) return listOf(en)
        if (lang == "ur") return listOf(u)
        return listOf(en, u)
    }

    private fun pct(bp: Long) = "${Money.bpToPercentString(bp)}%"

    // ---- block builders (optional keys are left out, like undefined in JSON) ----
    fun text(text: String, size: String? = null, bold: Boolean? = null, align: String? = null, invert: Boolean? = null): JMap =
        linkedMapOf<String, Any?>("t" to "text", "text" to text).apply {
            size?.let { put("size", it) }; bold?.let { put("bold", it) }; align?.let { put("align", it) }; invert?.let { put("invert", it) }
        }

    fun col(text: String, w: Double, align: String? = null): JMap = linkedMapOf<String, Any?>("text" to text, "w" to w).apply { align?.let { put("align", it) } }

    fun row(cols: List<JMap>, size: String? = null, bold: Boolean? = null): JMap =
        linkedMapOf<String, Any?>("t" to "row").apply { size?.let { put("size", it) }; bold?.let { put("bold", it) }; put("cols", cols) }

    fun line(style: String) = linkedMapOf<String, Any?>("t" to "line", "style" to style)
    fun space(h: Int) = linkedMapOf<String, Any?>("t" to "space", "h" to h)

    private fun doc(kind: String, paper: Int, title: String, blocks: List<JMap>, cut: Boolean = true, drawer: Boolean = false) =
        linkedMapOf<String, Any?>("v" to 1, "kind" to kind, "paper" to paper, "title" to title, "blocks" to blocks, "cut" to cut, "drawer" to drawer)

    fun kotWhere(order: JMap): String {
        order.strOrNull("table_label")?.let { return "TABLE $it" }
        return if (order["type"] == "delivery") "DELIVERY" else "TAKEAWAY"
    }

    /**
     * Kitchen slip: big table + order number, ADD-ON / CANCEL heading, qty x item, variant,
     * add-ons, notes inverted, no prices. heading: "ADD-ON", "CANCEL", "" (none) or null (auto).
     */
    fun kot(paper: Int, lang: String, order: JMap, items: List<JMap>, printerName: String, heading: String?, utcOffset: Long): JMap {
        val b = ArrayList<JMap>()
        val where = kotWhere(order)
        b.add(row(listOf(col(where, 0.64), col("#${order["day_no"]}", 0.36, "right")), "xl", true))
        val by = if (order["source"] == "qr") "QR" else (order.strOrNull("created_by_name") ?: "Staff")
        b.add(row(listOf(col(formatSlipTime(order.long("created_at"), utcOffset), 0.6), col(by, 0.4, "right")), "sm"))
        val head = when (heading) {
            null -> if (order["is_addon"] == true) "ADD-ON" else null
            "" -> null
            else -> heading
        }
        if (head != null) {
            b.add(space(4))
            b.add(text(if (head == "ADD-ON") "ADD-ON  اضافی" else "CANCEL  منسوخ", "lg", true, "center", true))
        }
        b.add(line("solid"))
        var count = 0L
        items.forEachIndexed { idx, it ->
            count += it.long("qty")
            if (idx > 0) b.add(line("dashed"))
            val nm = slipNames(it.str("name_en"), it.strOrNull("name_ur"), lang)
            b.add(row(listOf(col("${it["qty"]} x", 0.17), col(nm[0], 0.83)), "lg", true))
            for (extra in nm.drop(1)) b.add(row(listOf(col("", 0.17), col(extra, 0.83, "right")), "lg"))
            it["variant"]?.asMap()?.let { v ->
                b.add(row(listOf(col("", 0.17), col(slipNames(v.str("name_en"), v.strOrNull("name_ur"), lang).joinToString(" / "), 0.83)), "md", true))
            }
            for (a0 in it.list("addons")) {
                val a = a0.asMap()
                val n = slipNames(a.str("name_en"), a.strOrNull("name_ur"), lang).joinToString(" / ")
                val q = a.long("qty")
                b.add(row(listOf(col("", 0.17), col("+ $n${if (q > 1) " x$q" else ""}", 0.83)), "md"))
            }
            val note = (it.strOrNull("note") ?: "").trim()
            if (note.isNotEmpty()) b.add(text(note, "md", true, null, true))
        }
        val orderNote = (order.strOrNull("note") ?: "").trim()
        if (orderNote.isNotEmpty()) {
            b.add(line("solid"))
            b.add(text("NOTE: $orderNote", "md", true, null, true))
        }
        b.add(line("solid"))
        b.add(row(listOf(col(printerName, 0.6), col("$count item${if (count == 1L) "" else "s"}", 0.4, "right")), "sm"))
        return doc("kot", paper, "${if (head == "CANCEL") "CANCEL " else ""}KOT #${order["day_no"]} $where", b)
    }

    class Restaurant(val name: String, val nameUr: String, val address: String, val phone: String, val ntn: String, val footer: String, val hasLogo: Boolean)

    private fun header(b: MutableList<JMap>, r: Restaurant, lang: String) {
        if (r.hasLogo) b.add(linkedMapOf("t" to "logo"))
        b.add(text(r.name, "lg", true, "center"))
        if (lang != "en" && r.nameUr.trim().isNotEmpty()) b.add(text(r.nameUr.trim(), "md", null, "center"))
        if (r.address.trim().isNotEmpty()) b.add(text(r.address.trim(), "sm", null, "center"))
        val contact = listOf(
            if (r.phone.trim().isNotEmpty()) "Ph: ${r.phone.trim()}" else "",
            if (r.ntn.trim().isNotEmpty()) "NTN: ${r.ntn.trim()}" else "",
        ).filter { it.isNotEmpty() }.joinToString("   ")
        if (contact.isNotEmpty()) b.add(text(contact, "sm", null, "center"))
    }

    /** label + amount row; on 58 mm the label gets more room and the big TOTAL steps down a size */
    private fun paperRow(label: String, amount: String, bold: Boolean? = null, size: String? = null, paper: Int): JMap {
        val narrow = paper == 58
        val big = size == "xl"
        val lw = if (!narrow) 0.6 else if (big) 0.4 else 0.66
        return row(listOf(col(label, lw), col(amount, 1 - lw, "right")), if (narrow) (if (big) "lg" else "sm") else (size ?: "md"), bold)
    }

    fun bill(paper: Int, lang: String, restaurant: Restaurant, bill: JMap, utcOffset: Long, copy: Boolean, printedAt: Long?): JMap {
        val wide = paper == 80
        val b = ArrayList<JMap>()
        fun totalRow(label: String, amount: String, bold: Boolean? = null, size: String? = null) = paperRow(label, amount, bold, size, paper)
        header(b, restaurant, lang)
        b.add(line("solid"))
        if (bill["status"] == "void") b.add(text("VOID", "xl", true, "center", true))
        if (copy) b.add(text("COPY", "md", true, "center", true))
        b.add(
            row(
                listOf(
                    col("Bill # ${bill["bill_no"]}", if (wide) 0.45 else 0.35),
                    col(formatSlipTime(printedAt ?: bill.long("created_at"), utcOffset), if (wide) 0.55 else 0.65, "right"),
                ),
                if (wide) "md" else "sm", true,
            ),
        )
        val where = bill.strOrNull("table_label")?.let { "Table $it" } ?: if (bill["order_type"] == "delivery") "Delivery" else "Takeaway"
        b.add(row(listOf(col(where, 0.4), col("Order # ${bill.list("order_nos").joinToString(", ")}", 0.6, "right")), "sm"))
        b.add(
            row(
                listOf(
                    col(bill.strOrNull("waiter_name")?.let { "Waiter: $it" } ?: "", 0.5),
                    col(bill.strOrNull("created_by_name")?.let { "Cashier: $it" } ?: "", 0.5, "right"),
                ),
                "sm",
            ),
        )
        b.add(line("solid"))
        fun cols(name: String, qty: String, rate: String, amount: String): List<JMap> =
            if (wide) listOf(col(name, 0.5), col(qty, 0.1, "right"), col(rate, 0.18, "right"), col(amount, 0.22, "right"))
            else listOf(col(name, 0.58), col(qty, 0.12, "right"), col(amount, 0.3, "right"))
        b.add(row(cols("Item", "Qty", "Rate", "Amount"), "sm", true))
        b.add(line("dashed"))
        for (l0 in bill.list("lines")) {
            val l = l0.asMap()
            val nm = slipNames(l.str("name_en"), l.strOrNull("name_ur"), lang)
            val variantEn = l.strOrNull("variant_en")
            val variant = if (variantEn != null && variantEn.isNotEmpty()) slipNames(variantEn, l.strOrNull("variant_ur"), if (lang == "both") "en" else lang)[0] else null
            b.add(row(cols(if (variant != null) "${nm[0]} ($variant)" else nm[0], "${l["qty"]}", slipAmount(l.long("unit_price")), slipAmount(l.long("amount"))), "md"))
            if (nm.size > 1) {
                val vu = l.strOrNull("variant_ur")
                b.add(row(listOf(col(if (!vu.isNullOrEmpty()) "${nm[1]} ($vu)" else nm[1], if (wide) 0.5 else 0.58, "right"), col("", if (wide) 0.5 else 0.42)), "sm"))
            }
            for (a0 in l.list("addons")) {
                val a = a0.asMap()
                val an = slipNames(a.str("name_en"), a.strOrNull("name_ur"), if (lang == "both") "en" else lang)[0]
                val q = a.long("qty")
                b.add(row(listOf(col("  + $an${if (q > 1) " x$q" else ""}", 1.0)), "sm"))
            }
        }
        val rates = bill.map("rates")
        b.add(line("solid"))
        b.add(totalRow("Subtotal", slipAmount(bill.long("subtotal"))))
        if (bill.long("discount_amount") > 0) {
            b.add(totalRow(if (bill["discount_type"] == "percent") "Discount (${pct(bill.long("discount_value"))})" else "Discount", "-${slipAmount(bill.long("discount_amount"))}"))
        }
        if (bill.long("service_charge") > 0) b.add(totalRow("Service charge (${pct(rates.long("service_charge_bp"))})", slipAmount(bill.long("service_charge"))))
        if (rates["tax_inclusive"] == true) {
            if (bill.long("tax_added") > 0) b.add(totalRow("Tax on service (${pct(rates.long("tax_rate_bp"))})", slipAmount(bill.long("tax_added"))))
        } else if (bill.long("tax") > 0) {
            b.add(totalRow("Tax (${pct(rates.long("tax_rate_bp"))})", slipAmount(bill.long("tax"))))
        }
        if (bill.long("rounding") != 0L) b.add(totalRow("Rounding", slipAmount(bill.long("rounding")), size = "sm"))
        b.add(line("double"))
        b.add(totalRow("TOTAL", "Rs ${slipAmount(bill.long("total"))}", true, "xl"))
        if (rates["tax_inclusive"] == true && bill.long("tax_included") > 0) {
            b.add(totalRow("Incl. tax (${pct(rates.long("tax_rate_bp"))})", slipAmount(bill.long("tax_included")), size = "sm"))
        }
        val payments = bill.list("payments")
        if (payments.isNotEmpty()) {
            b.add(line("dashed"))
            for (p0 in payments) {
                val p = p0.asMap()
                val ref = p.strOrNull("reference") ?: ""
                val label = (PAYMENT_METHOD_LABELS[p.str("method")]?.first ?: p.str("method")) + (if (ref.isNotEmpty()) " ($ref)" else "")
                b.add(totalRow(label, slipAmount(p.long("amount"))))
                val tendered = p.longOrNull("tendered")
                if (tendered != null && tendered > p.long("amount")) {
                    b.add(totalRow("  Received", slipAmount(tendered), size = "sm"))
                    b.add(totalRow("  Change", slipAmount(p.long("change")), size = "sm"))
                }
            }
            if (bill.long("balance") > 0) b.add(totalRow("Balance due", slipAmount(bill.long("balance")), true))
            if (bill["status"] == "paid") b.add(text("PAID", "lg", true, "center"))
        }
        b.add(line("solid"))
        b.add(text(if (lang == "en") "Thank you!" else "Shukriya!  شکریہ", "md", true, "center"))
        if (restaurant.footer.trim().isNotEmpty()) b.add(text(restaurant.footer.trim(), "sm", null, "center"))
        return doc("bill", paper, "Bill #${bill["bill_no"]}${if (copy) " (copy)" else ""}", b)
    }

    fun test(paper: Int, printerName: String, connection: String, address: String, restaurantName: String, at: Long, utcOffset: Long): JMap {
        val b = listOf(
            text("TEST PRINT", "xl", true, "center", true),
            text(restaurantName, "lg", true, "center"),
            line("solid"),
            row(listOf(col("Printer", 0.35), col(printerName, 0.65, "right")), "sm"),
            row(listOf(col("Paper", 0.35), col("$paper mm (${PAPER_DOTS[paper]} dots)", 0.65, "right")), "sm"),
            row(listOf(col("Connection", 0.35), col("$connection $address".trim(), 0.65, "right")), "sm"),
            row(listOf(col("Time", 0.35), col(formatSlipTime(at, utcOffset), 0.65, "right")), "sm"),
            line("dashed"),
            text("English: Chicken Karahi x 2 - Rs 2,600", "md"),
            text("اردو: چکن کڑاہی، کم مرچ، اضافی نان۔ شکریہ!", "lg", null, "right"),
            line("dashed"),
            text("Small text 0123456789", "sm"),
            text("Medium text", "md"),
            text("Large text", "lg", true),
            text("TABLE 5  #27", "xl", true),
            text("نوٹ: پیاز نہ ڈالیں", "md", true, null, true),
            row(listOf(col("Left", 0.33), col("Center", 0.34, "center"), col("Right", 0.33, "right")), "md"),
            line("double"),
            text("If both lines above are clear, this printer is ready.", "sm", null, "center"),
        )
        return doc("test", paper, "Test print: $printerName", b)
    }

    fun dayReport(paper: Int, restaurantName: String, day: JMap, utcOffset: Long): JMap {
        val t = day.map("totals")
        fun tm(ms: Long?) = if (ms == null) "-" else formatSlipTime(ms, utcOffset)
        fun r(label: String, value: String, bold: Boolean? = null, size: String? = null) = paperRow(label, value, bold, size, paper)
        val closedAt = day.longOrNull("closed_at")
        val b = arrayListOf(
            text(if (closedAt != null) "DAY CLOSE  Z-REPORT" else "DAY REPORT (OPEN)", "lg", true, "center", true),
            text(restaurantName, "md", true, "center"),
            line("solid"),
            r("Opened", tm(day.longOrNull("opened_at")), size = "sm"),
            r("  by", day.strOrNull("opened_by_name") ?: "auto", size = "sm"),
            r("Closed", tm(closedAt), size = "sm"),
            r("  by", day.strOrNull("closed_by_name") ?: "-", size = "sm"),
            line("dashed"),
            r("Orders", "${t["orders"]}"),
            r("Cancelled orders", "${t["cancelled_orders"]} (${slipAmount(t.long("cancelled_amount"))})"),
            r("Bills", if (t["first_bill_no"] == null) "0" else "${t["bills"]} (#${t["first_bill_no"]}-${t["last_bill_no"]})"),
            r("Void bills", "${t["void_bills"]}"),
            line("dashed"),
            r("Gross sales", slipAmount(t.long("subtotal"))),
            r("Discount", "-${slipAmount(t.long("discount"))}"),
            r("Service charge", slipAmount(t.long("service_charge"))),
            r("Tax", slipAmount(t.long("tax"))),
            r("Rounding", slipAmount(t.long("rounding"))),
            line("double"),
            r("NET SALES", "Rs ${slipAmount(t.long("total"))}", true, "lg"),
            r("Average bill", slipAmount(t.long("average_bill")), size = "sm"),
            line("dashed"),
            text("Payments", "md", true),
        )
        val payments = t.map("payments")
        for ((m, labels) in PAYMENT_METHOD_LABELS) {
            val v = payments.longOrNull(m) ?: 0L
            if (v > 0 || m == "cash" || m == "card") b.add(r("  ${labels.first}", slipAmount(v)))
        }
        b.add(r("  Total received", slipAmount(t.long("payments_total")), true))
        b.add(line("dashed"))
        b.add(r("Opening cash", slipAmount(t.long("opening_cash"))))
        b.add(r("Cash sales", slipAmount(payments.longOrNull("cash") ?: 0L)))
        b.add(r("Expected in drawer", slipAmount(t.long("cash_expected")), true))
        t.longOrNull("closing_cash")?.let { closing ->
            b.add(r("Counted", slipAmount(closing)))
            val d = t.longOrNull("cash_difference") ?: 0L
            b.add(r(if (d < 0) "SHORT" else if (d > 0) "OVER" else "Difference", slipAmount(d), true))
        }
        if (t.long("unpaid_bills") > 0) b.add(r("Unpaid bills", "${t["unpaid_bills"]} (${slipAmount(t.long("unpaid_amount"))})", true))
        val note = (day.strOrNull("note") ?: "").trim()
        if (note.isNotEmpty()) {
            b.add(line("dashed"))
            b.add(text("Note: $note", "sm"))
        }
        b.add(line("solid"))
        b.add(text("Signature: ____________", "sm"))
        return doc("report", paper, if (closedAt != null) "Day close report" else "Day report", b)
    }

    /** just open the cash drawer (ESC p), nothing printed */
    fun drawer(paper: Int): JMap = doc("drawer", paper, "Open cash drawer", emptyList(), cut = false, drawer = true)

    @Suppress("unused") private fun keep(x: Any?) = x.asList()
}
