package com.ironicxsoft.qrmenu.server.repo

import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.core.Db
import com.ironicxsoft.qrmenu.server.core.Ids
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.Rules
import com.ironicxsoft.qrmenu.server.core.long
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

    /** Open a new session on a table (first order). Caller must be inside a transaction. */
    fun openSession(ctx: Ctx, table: Row, waiterId: String?): Row {
        val now = ctx.clock.now()
        val id = Ids.ulid(now)
        ctx.db.run(
            "INSERT INTO table_sessions (id, table_id, opened_at, status, session_code, guests, waiter_id) VALUES (?, ?, ?, 'open', ?, NULL, ?)",
            id, table["id"], now, Ids.shortCode(4), waiterId,
        )
        ctx.db.run("UPDATE tables SET status = 'occupied', current_session_id = ? WHERE id = ?", id, table["id"])
        return getSessionRow(ctx.db, id)!!
    }

    /** Close a session and free its table. Caller must be inside a transaction. */
    fun closeSessionRow(ctx: Ctx, session: Row, userId: String?): Row {
        val now = ctx.clock.now()
        ctx.db.run("UPDATE table_sessions SET status = 'closed', closed_at = ?, closed_by = ? WHERE id = ?", now, userId, session["id"])
        ctx.db.run("UPDATE tables SET status = 'free', current_session_id = NULL WHERE id = ? AND current_session_id = ?", session["table_id"], session["id"])
        ctx.db.run("UPDATE call_requests SET status = 'expired', done_at = ? WHERE table_id = ? AND status = 'open'", now, session["table_id"])
        return getSessionRow(ctx.db, session.str("id"))!!
    }

    /** a session on this table was closed at/after `since` (an old join token is then stale) */
    fun sessionClosedSince(db: Db, tableId: String, since: Long): Boolean =
        db.get("SELECT 1 FROM table_sessions WHERE table_id = ? AND closed_at IS NOT NULL AND closed_at >= ? LIMIT 1", tableId, since) != null
}
