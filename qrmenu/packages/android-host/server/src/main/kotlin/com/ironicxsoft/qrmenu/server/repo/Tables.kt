package com.ironicxsoft.qrmenu.server.repo

import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.Db
import com.ironicxsoft.qrmenu.server.core.Ids
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.Rules
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.longOrNull
import com.ironicxsoft.qrmenu.server.core.naturalCompare
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull

/** Tables and table sessions (port of server-node/src/repo/tables.ts). */
object Tables {
    fun toSession(r: Row) = obj(
        "id" to r["id"],
        "table_id" to r["table_id"],
        "opened_at" to r["opened_at"],
        "closed_at" to r["closed_at"],
        "status" to r["status"],
        "session_code" to r["session_code"],
        "guests" to r["guests"],
        "waiter_id" to r["waiter_id"],
        "kind" to (r["kind"] ?: "dine_in"),
        "customer_name" to (r["customer_name"] ?: ""),
        "customer_phone" to (r["customer_phone"] ?: ""),
        "customer_address" to (r["customer_address"] ?: ""),
        "merged_into" to r["merged_into"],
    )

    fun getTableRow(db: Db, id: String): Row? = db.get("SELECT * FROM tables WHERE id = ? AND deleted_at IS NULL", id)

    /** by id or by the label printed in /t/<label> */
    fun findTable(db: Db, idOrLabel: String): Row? =
        getTableRow(db, idOrLabel) ?: db.get("SELECT * FROM tables WHERE label = ? COLLATE NOCASE AND deleted_at IS NULL", idOrLabel)

    fun getSessionRow(db: Db, id: String): Row? = db.get("SELECT * FROM table_sessions WHERE id = ?", id)

    private class Counts(val openCalls: Map<String, Long>, val pending: Map<String, Long>, val active: Map<String, Long>)

    private fun loadCounts(db: Db, tableId: String? = null): Counts {
        val args: Array<Any?> = if (tableId != null) arrayOf(tableId) else arrayOf()
        fun toMap(rows: List<Row>) = rows.associate { it.str("table_id") to it.long("n") }
        return Counts(
            toMap(db.all("SELECT table_id, COUNT(*) n FROM call_requests WHERE status = 'open' ${if (tableId != null) "AND table_id = ?" else ""} GROUP BY table_id", *args)),
            toMap(
                db.all(
                    """SELECT o.table_id, COUNT(*) n FROM orders o JOIN tables t ON t.id = o.table_id AND t.current_session_id = o.session_id
                       WHERE o.status = 'pending_approval' ${if (tableId != null) "AND o.table_id = ?" else ""} GROUP BY o.table_id""",
                    *args,
                ),
            ),
            toMap(
                db.all(
                    """SELECT o.table_id, COUNT(*) n FROM orders o JOIN tables t ON t.id = o.table_id AND t.current_session_id = o.session_id
                       WHERE o.status IN ('pending_approval','new','preparing','ready') ${if (tableId != null) "AND o.table_id = ?" else ""} GROUP BY o.table_id""",
                    *args,
                ),
            ),
        )
    }

    private fun toTable(db: Db, r: Row, counts: Counts): MutableMap<String, Any?> {
        val session = r.strOrNull("current_session_id")?.let { getSessionRow(db, it) }
        val id = r.str("id")
        val openCalls = counts.openCalls[id] ?: 0L
        val pending = counts.pending[id] ?: 0L
        return obj(
            "id" to id,
            "label" to r["label"],
            "area" to r["area"],
            "seats" to r["seats"],
            "sort" to r["sort"],
            "status" to r["status"],
            "attention" to (openCalls > 0 || pending > 0),
            "current_session_id" to r["current_session_id"],
            "session" to session?.let { toSession(it) },
            "open_calls" to openCalls,
            "pending_approval" to pending,
            "active_orders" to (counts.active[id] ?: 0L),
        )
    }

    private val natural = Comparator<Row> { a, b ->
        val s = a.long("sort").compareTo(b.long("sort"))
        if (s != 0) s else naturalCompare(a.str("label"), b.str("label"))
    }

    fun listTables(db: Db): List<Map<String, Any?>> {
        val rows = db.all("SELECT * FROM tables WHERE deleted_at IS NULL").sortedWith(natural)
        val counts = loadCounts(db)
        return rows.map { toTable(db, it, counts) }
    }

    fun getTable(db: Db, id: String): Map<String, Any?>? = getTableRow(db, id)?.let { toTable(db, it, loadCounts(db, id)) }

    fun toAdminTable(db: Db, r: Row, serverUrl: String): Map<String, Any?> =
        toTable(db, r, loadCounts(db, r.str("id"))).also {
            it["qr_token"] = r["qr_token"]
            it["menu_url"] = Rules.menuUrl(serverUrl, r.str("label"), r.str("qr_token"))
        }

    fun listAdminTables(db: Db, serverUrl: String): List<Map<String, Any?>> {
        val rows = db.all("SELECT * FROM tables WHERE deleted_at IS NULL").sortedWith(natural)
        val counts = loadCounts(db)
        return rows.map { r ->
            toTable(db, r, counts).also {
                it["qr_token"] = r["qr_token"]
                it["menu_url"] = Rules.menuUrl(serverUrl, r.str("label"), r.str("qr_token"))
            }
        }
    }

    /**
     * Open a new session: on a table (first order), or a takeaway / delivery ticket with no table
     * (ticketKind + customer). Caller must be inside a transaction.
     */
    fun openSession(ctx: Ctx, table: Row?, waiterId: String?, ticketKind: String? = null, customer: JMap? = null): Row {
        val now = ctx.clock.now()
        val id = Ids.ulid(now)
        ctx.db.run(
            """INSERT INTO table_sessions (id, table_id, opened_at, status, session_code, guests, waiter_id, kind, customer_name, customer_phone, customer_address)
               VALUES (?, ?, ?, 'open', ?, NULL, ?, ?, ?, ?, ?)""",
            id, table?.get("id"), now, Ids.shortCode(4), waiterId, ticketKind ?: "dine_in",
            customer?.strOrNull("name")?.trim() ?: "", customer?.strOrNull("phone")?.trim() ?: "", customer?.strOrNull("address")?.trim() ?: "",
        )
        if (table != null) ctx.db.run("UPDATE tables SET status = 'occupied', current_session_id = ? WHERE id = ?", id, table["id"])
        return getSessionRow(ctx.db, id)!!
    }

    /** Close a session and free its table. Caller must be inside a transaction. */
    fun closeSessionRow(ctx: Ctx, session: Row, userId: String?): Row {
        val now = ctx.clock.now()
        ctx.db.run("UPDATE table_sessions SET status = 'closed', closed_at = ?, closed_by = ? WHERE id = ?", now, userId, session["id"])
        if (session["table_id"] != null) {
            ctx.db.run("UPDATE tables SET status = 'free', current_session_id = NULL WHERE id = ? AND current_session_id = ?", session["table_id"], session["id"])
            // calls of a finished session are no longer relevant
            ctx.db.run("UPDATE call_requests SET status = 'expired', done_at = ? WHERE table_id = ? AND status = 'open'", now, session["table_id"])
        }
        return getSessionRow(ctx.db, session.str("id"))!!
    }

    /** a session on this table was closed at/after `since` (an old join token is then stale) */
    fun sessionClosedSince(db: Db, tableId: String, since: Long): Boolean =
        db.get("SELECT 1 FROM table_sessions WHERE table_id = ? AND closed_at IS NOT NULL AND closed_at >= ? LIMIT 1", tableId, since) != null

    // ------------------------------------------------------------ transfer / merge (Phase 5)
    private fun liveSession(ctx: Ctx, table: Row): Row? {
        val s = table.strOrNull("current_session_id")?.let { getSessionRow(ctx.db, it) }
        return if (s != null && s["status"] != "closed") s else null
    }

    class Transferred(val session: Row, val moved: Int)

    /**
     * Move a table's open session (orders, bill, open calls) to a free table. The session id stays
     * the same, so customer phones keep working and follow it. Caller must be inside a transaction.
     */
    fun transferSession(ctx: Ctx, from: Row, to: Row): Transferred {
        if (from["id"] == to["id"]) throw ApiError("VALIDATION_ERROR", "Choose another table", obj("field" to "to_table_id"))
        val s = liveSession(ctx, from) ?: throw ApiError("CONFLICT", "Table ${from["label"]} has no running session to move")
        if (liveSession(ctx, to) != null) throw ApiError("TABLE_OCCUPIED", "Table ${to["label"]} is occupied. Use \"merge\" to join the two tables.")
        ctx.db.run("UPDATE table_sessions SET table_id = ? WHERE id = ?", to["id"], s["id"])
        val moved = ctx.db.run("UPDATE orders SET table_id = ?, updated_at = ? WHERE session_id = ?", to["id"], ctx.clock.now(), s["id"])
        ctx.db.run("UPDATE bills SET table_id = ? WHERE session_id = ?", to["id"], s["id"])
        ctx.db.run("UPDATE call_requests SET table_id = ? WHERE table_id = ? AND status = 'open'", to["id"], from["id"])
        ctx.db.run("UPDATE tables SET status = ?, current_session_id = ? WHERE id = ?", if (from["status"] == "free") "occupied" else from["status"], s["id"], to["id"])
        ctx.db.run("UPDATE tables SET status = 'free', current_session_id = NULL WHERE id = ?", from["id"])
        return Transferred(getSessionRow(ctx.db, s.str("id"))!!, moved)
    }

    class Merged(val source: Row, val target: Row, val moved: Int)

    /**
     * Merge table `from` into table `into`: its orders and open calls join the other session, which
     * gets one bill for everything. Not once a bill was made on either (void it first). Caller must
     * be inside a transaction.
     */
    fun mergeSessions(ctx: Ctx, from: Row, into: Row, userId: String): Merged {
        if (from["id"] == into["id"]) throw ApiError("VALIDATION_ERROR", "Choose another table", obj("field" to "into_table_id"))
        val src = liveSession(ctx, from) ?: throw ApiError("CONFLICT", "Table ${from["label"]} has no running session to merge")
        val dst = liveSession(ctx, into) ?: throw ApiError("CONFLICT", "Table ${into["label"]} is free. Use \"transfer\" to move to a free table.")
        val billed = ctx.db.get("SELECT bill_no FROM bills WHERE session_id IN (?, ?) AND status <> 'void' LIMIT 1", src["id"], dst["id"])
        if (billed != null) {
            throw ApiError("BILL_EXISTS", "Bill #${billed["bill_no"]} is already made. A Manager can void it, then merge.", obj("bill_no" to billed["bill_no"]))
        }
        val now = ctx.clock.now()
        val moved = ctx.db.run("UPDATE orders SET session_id = ?, table_id = ?, updated_at = ? WHERE session_id = ?", dst["id"], into["id"], now, src["id"])
        ctx.db.run("UPDATE call_requests SET table_id = ?, session_id = ? WHERE table_id = ? AND status = 'open'", into["id"], dst["id"], from["id"])
        ctx.db.run("UPDATE table_sessions SET status = 'closed', closed_at = ?, closed_by = ?, merged_into = ? WHERE id = ?", now, userId, dst["id"], src["id"])
        // a void bill of the old session follows it, so the bill history of the table stays complete
        ctx.db.run("UPDATE bills SET session_id = ?, table_id = ? WHERE session_id = ?", dst["id"], into["id"], src["id"])
        ctx.db.run("UPDATE tables SET status = 'free', current_session_id = NULL WHERE id = ?", from["id"])
        if (dst["status"] == "open") ctx.db.run("UPDATE tables SET status = 'occupied' WHERE id = ?", into["id"])
        return Merged(getSessionRow(ctx.db, src.str("id"))!!, getSessionRow(ctx.db, dst.str("id"))!!, moved)
    }

    // ------------------------------------------------------------ takeaway / delivery tickets (Phase 5)
    fun listSessionSummaries(db: Db, kinds: List<String>, since: Long?): List<Map<String, Any?>> {
        val where = arrayListOf("kind IN (${kinds.joinToString(",") { "?" }})")
        val args = ArrayList<Any?>(kinds)
        if (since == null) where.add("status <> 'closed'")
        else {
            where.add("(status <> 'closed' OR closed_at >= ?)")
            args.add(since)
        }
        val rows = db.all("SELECT * FROM table_sessions WHERE ${where.joinToString(" AND ")} ORDER BY opened_at", *args.toTypedArray())
        val labels = db.all("SELECT id, label FROM tables").associate { it.str("id") to it.str("label") }
        return rows.map { r ->
            val sid = r["id"]
            val st = db.get(
                """SELECT MIN(CASE WHEN status NOT IN ('rejected') THEN day_no END) ticket,
                          SUM(CASE WHEN status IN ('pending_approval','new','preparing','ready','served') THEN 1 ELSE 0 END) orders,
                          SUM(CASE WHEN status IN ('pending_approval','new','preparing') THEN 1 ELSE 0 END) active,
                          SUM(CASE WHEN status = 'ready' THEN 1 ELSE 0 END) ready
                     FROM orders WHERE session_id = ?""",
                sid,
            )!!
            val amount = db.long(
                """SELECT COALESCE(SUM(oi.line_total), 0) amount FROM order_items oi JOIN orders o ON o.id = oi.order_id
                    WHERE o.session_id = ? AND oi.cancelled = 0 AND o.status IN ('pending_approval','new','preparing','ready','served')""",
                sid,
            )
            val b = db.get("SELECT id, bill_no, total, status FROM bills WHERE session_id = ? AND status <> 'void' ORDER BY created_at DESC LIMIT 1", sid)
            val paid = if (b != null) db.long("SELECT COALESCE(SUM(amount), 0) paid FROM payments WHERE bill_id = ?", b["id"]) else 0L
            toSession(r).also {
                it["table_label"] = r.strOrNull("table_id")?.let { t -> labels[t] }
                it["ticket_no"] = st.longOrNull("ticket")
                it["orders"] = st.longOrNull("orders") ?: 0L
                it["active_orders"] = st.longOrNull("active") ?: 0L
                it["ready_orders"] = st.longOrNull("ready") ?: 0L
                it["amount"] = amount
                it["bill"] = b?.let { x ->
                    obj("id" to x["id"], "bill_no" to x["bill_no"], "total" to x["total"], "status" to x["status"], "paid" to paid, "balance" to maxOf(0L, x.long("total") - paid))
                }
            }
        }
    }
}
