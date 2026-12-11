package com.ironicxsoft.qrmenu.server.repo

import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.Crypto
import com.ironicxsoft.qrmenu.server.core.Db
import com.ironicxsoft.qrmenu.server.core.Ids
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.Limits
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.bool
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.longOrNull
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.take80

/** Calls, devices, audit log, business days and users (port of repo/misc.ts). */
object Misc {
    // ---------------- audit log ----------------
    fun audit(ctx: Ctx, userId: String?, action: String, entity: String, entityId: String?, details: Any? = emptyMap<String, Any?>()) {
        val now = ctx.clock.now()
        ctx.db.run(
            "INSERT INTO audit_log (id, at, user_id, action, entity, entity_id, details_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
            Ids.ulid(now), now, userId, action, entity, entityId, JsonIO.stringify(details ?: emptyMap<String, Any?>()),
        )
    }

    // ---------------- business days ----------------
    fun currentBusinessDay(db: Db): Row? = db.get("SELECT * FROM business_days WHERE closed_at IS NULL ORDER BY opened_at DESC LIMIT 1")

    /** the open business day, opening one automatically if needed */
    fun ensureBusinessDay(ctx: Ctx, userId: String?): Row {
        currentBusinessDay(ctx.db)?.let { return it }
        val now = ctx.clock.now()
        val id = Ids.ulid(now)
        ctx.db.run("INSERT INTO business_days (id, opened_at, opened_by) VALUES (?, ?, ?)", id, now, userId)
        return ctx.db.get("SELECT * FROM business_days WHERE id = ?", id)!!
    }

    // ---------------- calls ----------------
    fun toCall(db: Db, r: Row): Map<String, Any?> {
        val label = db.get("SELECT label FROM tables WHERE id = ?", r["table_id"])?.get("label")
        return obj(
            "id" to r["id"],
            "table_id" to r["table_id"],
            "table_label" to (label ?: "?"),
            "session_id" to r["session_id"],
            "type" to r["type"],
            "status" to r["status"],
            "created_at" to r["created_at"],
            "done_at" to r["done_at"],
            "done_by" to r["done_by"],
        )
    }

    fun getCallRow(db: Db, id: String): Row? = db.get("SELECT * FROM call_requests WHERE id = ?", id)

    /** calls not handled within 10 minutes expire by themselves; returns the expired calls */
    fun expireCalls(ctx: Ctx): List<Row> {
        val cutoff = ctx.clock.now() - Limits.callExpireMs
        val rows = ctx.db.all("SELECT * FROM call_requests WHERE status = 'open' AND created_at <= ?", cutoff)
        if (rows.isEmpty()) return emptyList()
        val now = ctx.clock.now()
        ctx.db.run("UPDATE call_requests SET status = 'expired', done_at = ? WHERE status = 'open' AND created_at <= ?", now, cutoff)
        return rows.map { LinkedHashMap(it).apply { put("status", "expired"); put("done_at", now) } }
    }

    // ---------------- devices ----------------
    fun touchDevice(ctx: Ctx, id: String, kind: String, ip: String, name: String = ""): Row {
        val now = ctx.clock.now()
        ctx.db.run(
            """INSERT INTO devices (id, name, kind, last_seen, ip, blocked, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)
               ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen, ip = excluded.ip,
                 name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE devices.name END,
                 kind = CASE WHEN excluded.kind = 'staff' THEN 'staff' ELSE devices.kind END""",
            id, name.take80(), kind, now, ip, now,
        )
        return ctx.db.get("SELECT * FROM devices WHERE id = ?", id)!!
    }

    fun getDeviceRow(db: Db, id: String): Row? = db.get("SELECT * FROM devices WHERE id = ?", id)

    fun toDevice(r: Row, online: Set<String>) = obj(
        "id" to r["id"], "name" to r["name"], "kind" to r["kind"], "last_seen" to r["last_seen"], "ip" to r["ip"],
        "blocked" to r.bool("blocked"), "online" to online.contains(r.str("id")),
    )

    // ---------------- users ----------------
    fun getUserRow(db: Db, id: String): Row? = db.get("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL", id)

    fun toUser(r: Row, now: Long) = obj(
        "id" to r["id"], "name" to r["name"], "role" to r["role"], "active" to r.bool("active"), "created_at" to r["created_at"],
        "locked_until" to r.longOrNull("locked_until")?.takeIf { it > now },
    )

    val ROLE_ORDER = mapOf("owner" to 0, "manager" to 1, "cashier" to 2, "waiter" to 3, "kitchen" to 4)

    fun activeOwnerCount(db: Db): Long = db.long("SELECT COUNT(*) n FROM users WHERE role = 'owner' AND active = 1 AND deleted_at IS NULL")

    /** PIN check with the lock rule (5 wrong PINs lock the user for 5 minutes) */
    fun checkPinOrLock(ctx: Ctx, user: Row, pin: String) {
        val now = ctx.clock.now()
        val locked = user.longOrNull("locked_until")
        if (locked != null && locked > now) {
            throw ApiError("USER_LOCKED", "Too many wrong PINs. Try again in 5 minutes.", obj("locked_until" to locked))
        }
        if (!Crypto.verifyPin(pin, user.str("pin_hash"))) {
            val attempts = user.long("failed_attempts") + 1
            if (attempts >= Limits.pinMaxAttempts) {
                val until = now + Limits.pinLockMs
                ctx.db.run("UPDATE users SET failed_attempts = 0, locked_until = ? WHERE id = ?", until, user["id"])
                audit(ctx, null, "auth.locked", "user", user.str("id"), obj("attempts" to attempts))
                throw ApiError("USER_LOCKED", "Too many wrong PINs. Try again in 5 minutes.", obj("locked_until" to until))
            }
            ctx.db.run("UPDATE users SET failed_attempts = ?, locked_until = NULL WHERE id = ?", attempts, user["id"])
            throw ApiError("INVALID_PIN", "Wrong PIN", obj("attempts_left" to Limits.pinMaxAttempts - attempts))
        }
        if (user.long("failed_attempts") > 0 || locked != null) ctx.db.run("UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?", user["id"])
    }
}
