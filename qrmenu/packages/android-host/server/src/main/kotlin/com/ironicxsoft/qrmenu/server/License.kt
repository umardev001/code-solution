package com.ironicxsoft.qrmenu.server

import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.Contract
import com.ironicxsoft.qrmenu.server.core.Db
import com.ironicxsoft.qrmenu.server.core.Ed25519
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.longOrNull
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import java.io.File
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Licensing + trial (port of server-node/src/license.ts). Works without internet:
 *  - The app shows a device code (hash of ANDROID_ID on a phone).
 *  - IronicXsoft signs a license for that code with a private key that never leaves their PC.
 *    The app holds only the Ed25519 public key.
 *  - 14 day trial with every feature. When the trial or the license is over, NEW ORDERS stop;
 *    bills, payments, backups and reports keep working.
 *  - A clock moved backwards does not give more days: the highest time seen is used.
 * The phone server is Version A: a Lite or a Pro license runs it.
 */
object License {
    private const val DAY_MS = 24L * 60 * 60 * 1000
    private const val PLATFORM = "android"
    private val ACCEPTED_EDITIONS = listOf("lite", "pro")
    private val DEVICE_RE = Regex("^QRM-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$")
    private val DAY_RE = Regex("^\\d{4}-\\d{2}-\\d{2}$")

    private val trialDays: Long get() = Contract.license.long("trialDays")
    private val keyPrefix: String get() = Contract.license.str("keyPrefix")

    // ------------------------------------------------------------ device code
    private const val B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

    /** "QRM-XXXX-XXXX-XXXX": first 60 bits of SHA-256("qrmenu-device:" + raw id), base32. Same as the PC server. */
    fun deviceCodeFrom(raw: String): String {
        val h = MessageDigest.getInstance("SHA-256").digest("qrmenu-device:${raw.trim().lowercase()}".toByteArray(Charsets.UTF_8))
        val out = StringBuilder()
        var bits = 0
        var value = 0
        for (b in h) {
            value = (value shl 8) or (b.toInt() and 0xff)
            bits += 8
            while (bits >= 5 && out.length < 12) {
                out.append(B32[(value ushr (bits - 5)) and 31])
                bits -= 5
            }
            value = value and ((1 shl bits) - 1)
            if (out.length >= 12) break
        }
        return "QRM-${out.substring(0, 4)}-${out.substring(4, 8)}-${out.substring(8, 12)}"
    }

    private fun rawDeviceId(ctx: Ctx): String {
        ctx.platform.deviceId()?.takeIf { it.isNotBlank() }?.let { return it }
        for (f in listOf("/etc/machine-id", "/var/lib/dbus/machine-id")) {
            try {
                val id = File(f).takeIf { it.isFile }?.readText()?.trim()
                if (!id.isNullOrEmpty()) return "linux:$id"
            } catch (_: Exception) {
            }
        }
        // last resort: a random id kept next to the database (not inside it, so a restored backup keeps this device's id)
        val file = File(ctx.config.dataDir, "device-id.txt")
        if (file.isFile) return "file:${file.readText().trim()}"
        ctx.config.dataDir.mkdirs()
        val id = UUID.randomUUID().toString()
        file.writeText(id)
        return "file:$id"
    }

    @Volatile private var cachedCode: Pair<File, String>? = null
    fun deviceCode(ctx: Ctx): String {
        val c = cachedCode
        if (c != null && c.first == ctx.config.dataDir) return c.second
        val code = deviceCodeFrom(rawDeviceId(ctx))
        cachedCode = ctx.config.dataDir to code
        return code
    }

    // ------------------------------------------------------------ keys and signatures
    /** Test API only: extra public keys the contract tests sign with. */
    val testKeys = CopyOnWriteArrayList<String>()

    private fun trustedKeys(): List<ByteArray> =
        (listOf(Contract.license.strOrNull("publicKey") ?: "") + testKeys).filter { it.isNotEmpty() }.mapNotNull {
            try {
                Base64.getDecoder().decode(it).takeIf { k -> k.size == 32 }
            } catch (_: Exception) {
                null
            }
        }

    private fun b64url(s: String): ByteArray = Base64.getDecoder().decode(
        s.replace('-', '+').replace('_', '/').let { t -> t + "=".repeat((4 - t.length % 4) % 4) },
    )

    /** a checked key never changes: its result is kept (signature checks are slow in plain Kotlin) */
    private val verified = ConcurrentHashMap<String, JMap>()

    /** Parse and check a license key. Throws LICENSE_INVALID with a reason the owner can read. */
    fun parseLicenseKey(key: String): JMap {
        val k = key.replace(Regex("\\s+"), "")
        verified[k]?.let { return it }
        if (!k.startsWith(keyPrefix)) throw ApiError("LICENSE_INVALID", "This is not a QR Menu license key (it starts with QRM1.)")
        val parts = k.substring(keyPrefix.length).split('.')
        if (parts.size != 2 || parts[0].isEmpty() || parts[1].isEmpty()) throw ApiError("LICENSE_INVALID", "License key is incomplete. Copy the whole key again.")
        val payloadBytes: ByteArray
        val sig: ByteArray
        try {
            payloadBytes = b64url(parts[0])
            sig = b64url(parts[1])
        } catch (_: IllegalArgumentException) {
            throw ApiError("LICENSE_INVALID", "License key is not valid (signature check failed). Copy the whole key again.")
        }
        val keys = trustedKeys()
        if (keys.isEmpty()) throw ApiError("LICENSE_INVALID", "This build has no license public key yet (trial only). Run the license tool \"keygen\" and rebuild.")
        if (sig.size != 64 || keys.none { Ed25519.verify(it, payloadBytes, sig) }) {
            throw ApiError("LICENSE_INVALID", "License key is not valid (signature check failed). Copy the whole key again.")
        }
        val json = try {
            JsonIO.parse(payloadBytes.toString(Charsets.UTF_8)).asMap()
        } catch (_: Exception) {
            throw ApiError("LICENSE_INVALID", "License key is damaged")
        }
        if (!validPayload(json)) throw ApiError("LICENSE_INVALID", "License key is from a newer or unknown version")
        verified[k] = json
        return json
    }

    /** same rules as LicensePayloadSchema (strict) */
    private fun validPayload(p: JMap): Boolean {
        val keys = setOf("v", "id", "device", "edition", "tables", "expires", "features", "customer", "issued")
        if (!keys.containsAll(p.keys) || !p.keys.containsAll(keys)) return false
        if ((p["v"] as? Number)?.toLong() != 1L) return false
        val id = p["id"] as? String ?: return false
        if (id.length < 4 || id.length > 40) return false
        if (!DEVICE_RE.matches(p["device"] as? String ?: return false)) return false
        if (p["edition"] !in listOf("lite", "pro")) return false
        val tables = p["tables"] as? Long ?: return false
        if (tables < 0 || tables > 10000) return false
        val exp = p["expires"]
        if (exp != null && (exp !is String || !DAY_RE.matches(exp))) return false
        val features = p["features"] as? List<*> ?: return false
        if (features.size > 50 || features.any { it !is String || it.length > 40 }) return false
        val customer = p["customer"] as? String ?: return false
        if (customer.length > 120) return false
        return DAY_RE.matches(p["issued"] as? String ?: return false)
    }

    // ------------------------------------------------------------ state (settings.license_json)
    private fun readState(db: Db): MutableMap<String, Any?> {
        val raw = db.get("SELECT license_json FROM settings WHERE id = 1")?.strOrNull("license_json") ?: "{}"
        return try {
            LinkedHashMap(JsonIO.parse(raw).asMap())
        } catch (_: Exception) {
            LinkedHashMap()
        }
    }

    private fun writeState(db: Db, st: Map<String, Any?>) {
        db.run("UPDATE settings SET license_json = ? WHERE id = 1", JsonIO.stringify(st))
    }

    /** Start the trial clock on first use and remember the highest time seen. Writes at most once a minute. */
    fun touch(ctx: Ctx) {
        val st = readState(ctx.db)
        val now = ctx.clock.now()
        var changed = false
        if (st.longOrNull("trial_started_at") == null) {
            st["trial_started_at"] = now
            changed = true
        }
        val last = st.longOrNull("last_seen_at")
        if (last == null || now > last + 60_000) {
            st["last_seen_at"] = maxOf(now, last ?: 0L)
            changed = true
        }
        if (changed) writeState(ctx.db, st)
    }

    private fun endOfUtcDay(iso: String): Long =
        java.time.LocalDate.parse(iso).atTime(23, 59, 59, 999_000_000).toInstant(java.time.ZoneOffset.UTC).toEpochMilli()

    private fun daysLeft(end: Long, now: Long): Long = maxOf(0L, Math.ceil((end - now).toDouble() / DAY_MS).toLong())

    private class Computed(val status: MutableMap<String, Any?>, val payload: JMap?, val state: Map<String, Any?>)

    private fun compute(ctx: Ctx): Computed {
        val state = readState(ctx.db)
        val now = maxOf(ctx.clock.now(), state.longOrNull("last_seen_at") ?: 0L)
        var payload: JMap? = null
        val key = state.strOrNull("key")
        if (key != null) {
            payload = try {
                val p = parseLicenseKey(key)
                // a database restored from another device does not bring its license along
                if (p["device"] == deviceCode(ctx) && p["edition"] in ACCEPTED_EDITIONS) p else null
            } catch (_: ApiError) {
                null
            }
        }
        if (payload != null) {
            val expiresAt = payload.strOrNull("expires")?.let { endOfUtcDay(it) }
            val expired = expiresAt != null && now > expiresAt
            val tables = payload.long("tables")
            return Computed(
                obj(
                    "status" to if (expired) "expired" else "active",
                    "can_order" to !expired,
                    "edition" to payload["edition"],
                    "days_left" to expiresAt?.let { daysLeft(it, now) },
                    "trial_ends_at" to null,
                    "expires_at" to expiresAt,
                    "tables_limit" to if (tables > 0) tables else null,
                    "customer" to (payload.strOrNull("customer")?.ifEmpty { null }),
                ),
                payload, state,
            )
        }
        val start = state.longOrNull("trial_started_at") ?: now
        val trialEnd = start + trialDays * DAY_MS
        val over = now >= trialEnd
        return Computed(
            obj(
                "status" to if (over) "trial_expired" else "trial",
                "can_order" to !over,
                "edition" to null,
                "days_left" to daysLeft(trialEnd, now),
                "trial_ends_at" to trialEnd,
                "expires_at" to null,
                "tables_limit" to null,
                "customer" to null,
            ),
            null, state,
        )
    }

    fun status(ctx: Ctx): Map<String, Any?> = compute(ctx).status

    fun admin(ctx: Ctx): Map<String, Any?> {
        val c = compute(ctx)
        val tablesUsed = ctx.db.long("SELECT COUNT(*) n FROM tables WHERE deleted_at IS NULL")
        return c.status.also {
            it["device_code"] = deviceCode(ctx)
            it["license_id"] = c.payload?.get("id")
            it["features"] = c.payload?.get("features") ?: emptyList<String>()
            it["tables_used"] = tablesUsed
            it["key_configured"] = trustedKeys().isNotEmpty()
            it["platform"] = PLATFORM
            it["accepted_editions"] = ACCEPTED_EDITIONS
            it["activated_at"] = if (c.payload != null) c.state["activated_at"] else null
        }
    }

    /** Check and save a license key. */
    fun activate(ctx: Ctx, key: String): JMap {
        val p = parseLicenseKey(key)
        val code = deviceCode(ctx)
        if (p["device"] != code) {
            throw ApiError("LICENSE_INVALID", "This license is for device ${p["device"]}. This device is $code.", obj("device_code" to code, "license_device" to p["device"]))
        }
        if (p["edition"] !in ACCEPTED_EDITIONS) throw ApiError("LICENSE_INVALID", "A ${p["edition"]} license does not run this server.", obj("edition" to p["edition"]))
        val st = readState(ctx.db)
        val now = maxOf(ctx.clock.now(), st.longOrNull("last_seen_at") ?: 0L)
        val expires = p.strOrNull("expires")
        if (expires != null && now > endOfUtcDay(expires)) throw ApiError("LICENSE_EXPIRED", "This license ended on $expires")
        st["key"] = key.replace(Regex("\\s+"), "")
        st["activated_at"] = ctx.clock.now()
        if (st.longOrNull("trial_started_at") == null) st["trial_started_at"] = ctx.clock.now()
        writeState(ctx.db, st)
        return p
    }

    /** New orders stop when the trial / license is over (bills, payments, backups and reports never stop). */
    fun assertCanOrder(ctx: Ctx) {
        val s = status(ctx)
        if (s["can_order"] == true) return
        throw ApiError(
            "LICENSE_EXPIRED",
            if (s["status"] == "trial_expired") "The 14 day trial has ended. New orders are stopped until a license is activated (Admin > License). Bills and reports still work."
            else "The license has ended. New orders are stopped until a new license is activated (Admin > License). Bills and reports still work.",
            obj("status" to s["status"]),
        )
    }

    /** The license's table limit (none during the trial). */
    fun assertTablesAllowed(ctx: Ctx, adding: Long) {
        val limit = status(ctx)["tables_limit"] as Long? ?: return
        val used = ctx.db.long("SELECT COUNT(*) n FROM tables WHERE deleted_at IS NULL")
        if (used + adding > limit) throw ApiError("LICENSE_LIMIT", "Your license allows $limit tables ($used in use)", obj("limit" to limit, "used" to used))
    }
}
