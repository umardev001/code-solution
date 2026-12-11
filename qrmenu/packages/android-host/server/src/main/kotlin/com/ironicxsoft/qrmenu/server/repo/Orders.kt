package com.ironicxsoft.qrmenu.server.repo

import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.BillCalc
import com.ironicxsoft.qrmenu.server.core.Db
import com.ironicxsoft.qrmenu.server.core.Ids
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.bool
import com.ironicxsoft.qrmenu.server.core.list
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.longOrNull
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull

/** Orders (port of repo/orders.ts). Prices always come from the database. */
object Orders {
    fun toOrderItem(r: Row) = obj(
        "id" to r["id"],
        "item_id" to r["item_id"],
        "name_en" to r["name_snapshot"],
        "name_ur" to r["name_ur_snapshot"],
        "variant" to r.strOrNull("variant_snapshot")?.let { JsonIO.parse(it) },
        "addons" to JsonIO.parse(r.str("addons_json")),
        "unit_price" to r["unit_price"],
        "qty" to r["qty"],
        "note" to r["note"],
        "line_total" to r["line_total"],
        "cancelled" to r.bool("cancelled"),
        "cancel_reason" to r["cancel_reason"],
        "station" to (r["station"] ?: ""),
        "ready_at" to r["ready_at"],
    )

    fun getOrderRow(db: Db, id: String): Row? = db.get("SELECT * FROM orders WHERE id = ?", id)

    /** order rows -> API orders, loading items, table labels and staff names in bulk */
    fun toOrders(db: Db, rows: List<Row>): List<MutableMap<String, Any?>> {
        if (rows.isEmpty()) return emptyList()
        val ids = rows.map { it.str("id") }
        val items = HashMap<String, MutableList<MutableMap<String, Any?>>>()
        for (chunk in ids.chunked(500)) {
            val itemRows = db.all("SELECT * FROM order_items WHERE order_id IN (${chunk.joinToString(",") { "?" }}) ORDER BY sort", *chunk.toTypedArray())
            for (ir in itemRows) items.getOrPut(ir.str("order_id")) { ArrayList() }.add(toOrderItem(ir))
        }
        val labels = db.all("SELECT id, label FROM tables").associate { it.str("id") to it.str("label") }
        val names = db.all("SELECT id, name FROM users").associate { it.str("id") to it.str("name") }
        val customers = HashMap<String, String?>()
        fun customerOf(r: Row): String? {
            val sid = r.strOrNull("session_id")
            if (r["type"] == "dine_in" || sid == null) return null
            return customers.getOrPut(sid) { db.get("SELECT customer_name FROM table_sessions WHERE id = ?", sid)?.strOrNull("customer_name")?.ifEmpty { null } }
        }
        return rows.map { r ->
            val its = items[r.str("id")] ?: emptyList<MutableMap<String, Any?>>()
            val tableId = r.strOrNull("table_id")
            val createdBy = r.strOrNull("created_by")
            obj(
                "id" to r["id"],
                "session_id" to r["session_id"],
                "table_id" to tableId,
                "table_label" to tableId?.let { labels[it] },
                "business_day_id" to r["business_day_id"],
                "day_no" to r["day_no"],
                "source" to r["source"],
                "type" to r["type"],
                "status" to r["status"],
                "is_addon" to r.bool("is_addon"),
                "note" to r["note"],
                "created_by" to createdBy,
                "created_by_name" to createdBy?.let { names[it] },
                "device_id" to r["device_id"],
                "created_at" to r["created_at"],
                "accepted_at" to r["accepted_at"],
                "ready_at" to r["ready_at"],
                "served_at" to r["served_at"],
                "updated_at" to r["updated_at"],
                "cancel_reason" to r["cancel_reason"],
                "cancelled_by" to r["cancelled_by"],
                "customer_name" to customerOf(r),
                "items" to its,
                "total" to its.sumOf { if (it["cancelled"] == true) 0L else it["line_total"] as Long },
            )
        }
    }

    fun getOrder(db: Db, id: String): MutableMap<String, Any?>? = getOrderRow(db, id)?.let { toOrders(db, listOf(it))[0] }

    fun toPublicOrder(o: JMap) = obj(
        "id" to o["id"], "day_no" to o["day_no"], "status" to o["status"], "is_addon" to o["is_addon"], "note" to o["note"],
        "created_at" to o["created_at"], "accepted_at" to o["accepted_at"], "ready_at" to o["ready_at"], "served_at" to o["served_at"],
        "updated_at" to o["updated_at"], "cancel_reason" to o["cancel_reason"], "items" to o["items"], "total" to o["total"],
    )

    class PricedLine(val item: Row, val variant: Row?, val addons: List<Pair<Row, Long>>, val qty: Long, val note: String, val unitPrice: Long, val lineTotal: Long)

    /**
     * Validate order lines against the database and price them. Prices ALWAYS come from
     * the database, never from the phone (spec Section 11).
     */
    fun priceLines(db: Db, lines: List<Any?>, maxTotalQty: Long? = null): List<PricedLine> {
        val ls = lines.map { it.asMap() }
        val totalQty = ls.sumOf { it.long("qty") }
        if (maxTotalQty != null && totalQty > maxTotalQty) {
            throw ApiError("TOO_MANY_ITEMS", "An order can have at most $maxTotalQty items", obj("max" to maxTotalQty, "got" to totalQty))
        }
        val unavailable = ArrayList<Map<String, Any?>>()
        val priced = ArrayList<PricedLine>()
        for ((idx, line) in ls.withIndex()) {
            val item = db.get("SELECT i.*, c.active AS category_active FROM items i JOIN categories c ON c.id = i.category_id WHERE i.id = ?", line["item_id"])
            if (item == null) {
                unavailable.add(obj("item_id" to line["item_id"], "name" to null))
                continue
            }
            if (!item.bool("available") || !item.bool("category_active")) {
                unavailable.add(obj("item_id" to item["id"], "name" to item["name_en"]))
                continue
            }
            val nameEn = item.str("name_en")
            val variants = db.all("SELECT * FROM item_variants WHERE item_id = ?", item["id"])
            var variant: Row? = null
            val variantId = line.strOrNull("variant_id")
            if (variants.isNotEmpty()) {
                if (variantId.isNullOrEmpty()) throw ApiError("VALIDATION_ERROR", "Choose a size for $nameEn", obj("line" to idx, "item_id" to item["id"], "field" to "variant_id"))
                variant = variants.find { it["id"] == variantId }
                    ?: throw ApiError("VALIDATION_ERROR", "Size does not belong to $nameEn", obj("line" to idx, "field" to "variant_id"))
            } else if (!variantId.isNullOrEmpty()) {
                throw ApiError("VALIDATION_ERROR", "$nameEn has no sizes", obj("line" to idx, "field" to "variant_id"))
            }
            val addonRows = db.all("SELECT * FROM item_addons WHERE item_id = ?", item["id"])
            val addons = ArrayList<Pair<Row, Long>>()
            val seen = HashSet<String>()
            for (a0 in line.list("addons")) {
                val a = a0.asMap()
                val row = addonRows.find { it["id"] == a["addon_id"] }
                    ?: throw ApiError("VALIDATION_ERROR", "Add-on does not belong to $nameEn", obj("line" to idx, "addon_id" to a["addon_id"]))
                if (!seen.add(row.str("id"))) throw ApiError("VALIDATION_ERROR", "Add-on listed twice", obj("line" to idx, "addon_id" to row["id"]))
                if (!row.bool("available")) {
                    unavailable.add(obj("item_id" to item["id"], "name" to "$nameEn + ${row["name_en"]}", "addon_id" to row["id"]))
                    continue
                }
                if (a.long("qty") > row.long("max_qty")) throw ApiError("VALIDATION_ERROR", "${row["name_en"]}: at most ${row["max_qty"]}", obj("line" to idx, "addon_id" to row["id"]))
                addons.add(row to a.long("qty"))
            }
            val unit = BillCalc.lineUnitPrice(item.long("base_price"), variant?.long("price"), addons.map { it.first.long("price") to it.second })
            val qty = line.long("qty")
            priced.add(PricedLine(item, variant, addons, qty, line.strOrNull("note")?.trim() ?: "", unit, BillCalc.lineTotal(unit, qty)))
        }
        if (unavailable.isNotEmpty()) throw ApiError("ITEM_UNAVAILABLE", "Some items are out of stock", obj("items" to unavailable))
        return priced
    }

    class InsertOrder(
        val sessionId: String?,
        val tableId: String?,
        val businessDayId: String,
        val source: String,
        val type: String,
        val status: String,
        val isAddon: Boolean,
        val note: String,
        val createdBy: String?,
        val deviceId: String?,
        val clientOrderId: String?,
        val lines: List<PricedLine>,
    )

    /** Insert an order and its lines (with price snapshots). Caller must be inside a transaction. */
    fun insertOrder(ctx: Ctx, p: InsertOrder): Row {
        val now = ctx.clock.now()
        val dayNo = (ctx.db.get("SELECT MAX(day_no) AS n FROM orders WHERE business_day_id = ?", p.businessDayId)?.longOrNull("n") ?: 0L) + 1
        val id = Ids.ulid(now)
        ctx.db.run(
            """INSERT INTO orders (id, session_id, table_id, business_day_id, day_no, source, type, status, is_addon, note, created_by,
                device_id, client_order_id, created_at, accepted_at, ready_at, served_at, updated_at, cancel_reason, cancelled_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL)""",
            id, p.sessionId, p.tableId, p.businessDayId, dayNo, p.source, p.type, p.status, if (p.isAddon) 1 else 0, p.note, p.createdBy,
            p.deviceId, p.clientOrderId, now, if (p.status == "new") now else null, now,
        )
        p.lines.forEachIndexed { i, l ->
            ctx.db.run(
                """INSERT INTO order_items (id, order_id, item_id, name_snapshot, name_ur_snapshot, variant_snapshot, unit_price, addons_json, qty, note, line_total, sort, station)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                Ids.ulid(now), id, l.item["id"], l.item["name_en"], l.item["name_ur"],
                l.variant?.let { v -> JsonIO.stringify(obj("id" to v["id"], "name_en" to v["name_en"], "name_ur" to v["name_ur"], "price" to v["price"])) },
                l.unitPrice,
                JsonIO.stringify(l.addons.map { (row, qty) -> obj("id" to row["id"], "name_en" to row["name_en"], "name_ur" to row["name_ur"], "price" to row["price"], "qty" to qty) }),
                l.qty, l.note, l.lineTotal, i,
                ctx.db.get("SELECT station FROM categories WHERE id = ?", l.item["category_id"])?.strOrNull("station") ?: "",
            )
        }
        return getOrderRow(ctx.db, id)!!
    }

    fun getOrderItemRow(db: Db, orderId: String, itemId: String): Row? =
        db.get("SELECT * FROM order_items WHERE order_id = ? AND id = ?", orderId, itemId)

    /**
     * Item-level KDS: after a tick the order follows its items. First tick on a "new" order makes it
     * "preparing"; all (not cancelled) items ready makes it "ready"; an un-tick on a ready order takes
     * it back to "preparing". Returns the new status. Caller must be inside a transaction.
     */
    fun syncOrderWithItems(ctx: Ctx, order: Row): String {
        val st = ctx.db.get(
            "SELECT COUNT(*) total, SUM(CASE WHEN ready_at IS NOT NULL THEN 1 ELSE 0 END) ready FROM order_items WHERE order_id = ? AND cancelled = 0",
            order["id"],
        )!!
        val total = st.long("total")
        val ready = st.longOrNull("ready") ?: 0L
        val now = ctx.clock.now()
        val status = order.str("status")
        val next = when {
            total > 0 && ready == total -> "ready"
            ready > 0 || status == "ready" -> "preparing"
            else -> status
        }
        if (next == status) {
            ctx.db.run("UPDATE orders SET updated_at = ? WHERE id = ?", now, order["id"])
            return next
        }
        if (next == "ready") ctx.db.run("UPDATE orders SET status = 'ready', ready_at = ?, updated_at = ? WHERE id = ?", now, now, order["id"])
        else ctx.db.run("UPDATE orders SET status = 'preparing', ready_at = NULL, updated_at = ? WHERE id = ?", now, order["id"])
        return next
    }

    fun sessionHasAcceptedOrder(db: Db, sessionId: String): Boolean =
        db.get("SELECT 1 FROM orders WHERE session_id = ? AND status IN ('new','preparing','ready','served') LIMIT 1", sessionId) != null

    fun sessionHasBillableOrActive(db: Db, sessionId: String): Boolean =
        db.get("SELECT 1 FROM orders WHERE session_id = ? AND status IN ('pending_approval','new','preparing','ready','served') LIMIT 1", sessionId) != null

    fun sessionActiveOrderCount(db: Db, sessionId: String): Long =
        db.long("SELECT COUNT(*) n FROM orders WHERE session_id = ? AND status IN ('pending_approval','new','preparing','ready')", sessionId)
}
