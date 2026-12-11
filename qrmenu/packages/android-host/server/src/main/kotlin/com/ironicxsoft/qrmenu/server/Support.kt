package com.ironicxsoft.qrmenu.server

import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.Contract
import com.ironicxsoft.qrmenu.server.core.Ids
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import com.ironicxsoft.qrmenu.server.repo.Misc
import com.ironicxsoft.qrmenu.server.repo.Printers
import com.ironicxsoft.qrmenu.server.repo.SettingsRepo
import com.ironicxsoft.qrmenu.server.routes.AdminRoutes
import com.ironicxsoft.qrmenu.server.routes.Handler
import com.ironicxsoft.qrmenu.server.routes.HandlerArgs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * Phase 6 (pilot): the server's error log, kept in memory and in <data>/logs/errors.jsonl
 * (moved to errors.1.jsonl at 1 MB). Port of server-node/src/errorlog.ts.
 */
class ErrorLog(dataDir: File?) {
    private val entries = ArrayList<Map<String, Any?>>()
    val file: File? = dataDir?.let { File(File(it, "logs"), "errors.jsonl") }

    init {
        val f = file
        if (f != null && f.isFile) {
            try {
                for (l in f.readLines().filter { it.isNotBlank() }.takeLast(KEEP)) {
                    val e = JsonIO.parse(l) as? Map<*, *> ?: continue
                    if (e["at"] is Number && e["message"] is String) {
                        entries.add(obj("at" to (e["at"] as Number).toLong(), "level" to (e["level"] as? String ?: "error"), "where" to (e["where"] as? String ?: ""), "message" to e["message"]))
                    }
                }
            } catch (_: Exception) {
                entries.clear() // a broken log must never stop the server
            }
        }
    }

    @Synchronized
    fun add(where: String, err: Any?, level: String = "error", at: Long = System.currentTimeMillis()): Map<String, Any?> {
        val e = obj("at" to at, "level" to level, "where" to where.take(120), "message" to describe(err))
        entries.add(e)
        if (entries.size > KEEP) entries.subList(0, entries.size - KEEP).clear()
        val f = file
        if (f != null) {
            try {
                f.parentFile.mkdirs()
                if (f.isFile && f.length() > MAX_FILE) {
                    val old = File(f.parentFile, "errors.1.jsonl")
                    old.delete()
                    f.renameTo(old)
                }
                f.appendText(JsonIO.stringify(e) + "\n")
            } catch (_: Exception) {
                // storage full: the in-memory copy is still shown
            }
        }
        return e
    }

    /** newest first */
    @Synchronized
    fun newest(n: Int): List<Map<String, Any?>> = entries.takeLast(n).reversed()

    @Synchronized
    fun all(): List<Map<String, Any?>> = ArrayList(entries)

    @Synchronized
    fun clear() = entries.clear()

    /** the log files as they are on disk (for the support zip) */
    fun files(): List<Pair<String, ByteArray>> {
        val f = file ?: return emptyList()
        return listOf(File(f.parentFile, "errors.1.jsonl"), f).filter { it.isFile }.mapNotNull { x ->
            try { x.name to x.readBytes() } catch (_: Exception) { null }
        }
    }

    companion object {
        const val KEEP = 200
        const val MAX_FILE = 1024L * 1024
        const val MAX_MESSAGE = 500

        fun describe(err: Any?): String {
            var s = when (err) {
                is Throwable -> {
                    val name = err.javaClass.simpleName
                    val base = if (err.message != null) (if (name == "Exception" || name == "RuntimeException" || name == "IllegalStateException") err.message!! else "$name: ${err.message}") else name
                    val at = err.stackTrace.firstOrNull { it.className.startsWith("com.ironicxsoft.") }
                    if (at?.fileName != null) "$base (at ${at.fileName}:${at.lineNumber})" else base
                }
                is String -> err
                null -> "null"
                else -> err.toString()
            }
            if (s.length > MAX_MESSAGE) s = s.take(MAX_MESSAGE - 1) + "…"
            return s
        }
    }
}

/** record an error with the server's clock (tests move the clock) */
fun logError(ctx: Ctx, where: String, err: Any?, level: String = "error") {
    ctx.errors.add(where, err, level, ctx.clock.now())
}

/** Phase 6: the last update-feed check (port of server-node/src/update.ts) */
class UpdateState {
    @Volatile var info: Map<String, Any?>? = null
    /** test only: answer with this feed instead of the internet */
    @Volatile var testFeed: Map<String, Any?>? = null
    @Volatile var testConfigured: Boolean? = null
}

/**
 * Phase 6 (spec "Selling → Support" and "Updates"). The support zip holds no PINs, tokens,
 * license key, secret.key, WiFi password or customer phone numbers.
 */
object Support {
    private const val TIMEOUT_MS = 4000
    private const val RETRY_FAILED_MS = 30 * 60_000L
    private const val FEEDBACK_KEEP = 1000
    private val VERSION = Regex("^v?(\\d+)\\.(\\d+)\\.(\\d+)(?:-([0-9A-Za-z.-]+))?$")
    private val WEB_LINK = Regex("^https?://[^\\s\"'<>]+$", RegexOption.IGNORE_CASE)

    fun feedUrl(): String = (System.getenv("QRMENU_UPDATE_URL") ?: (Contract.release["updateUrl"] as? String ?: "")).trim()

    private fun checkHours(): Long = (Contract.release["checkHours"] as? Number)?.toLong() ?: 6L

    private fun configured(ctx: Ctx): Boolean = ctx.update.testConfigured ?: (feedUrl() != "")

    private fun empty(ctx: Ctx, configured: Boolean) = obj(
        "current" to ctx.config.version, "configured" to configured, "latest" to null, "available" to false, "released" to null,
        "notes_en" to "", "notes_ur" to "", "url" to null, "checked_at" to null, "error" to null,
    )

    /** what we know now, without asking the internet */
    fun cachedUpdate(ctx: Ctx): Map<String, Any?> {
        val c = configured(ctx)
        val info = ctx.update.info ?: return empty(ctx, c)
        return LinkedHashMap(info).apply { this["current"] = ctx.config.version; this["configured"] = c }
    }

    /** "1.2.3" > "1.2.3-rc.1" > "1.2.2". Not a version: null. */
    fun compareVersions(a: String, b: String): Int? {
        val x = VERSION.find(a.trim()) ?: return null
        val y = VERSION.find(b.trim()) ?: return null
        for (i in 1..3) {
            val p = x.groupValues[i].toLong()
            val q = y.groupValues[i].toLong()
            if (p != q) return if (p < q) -1 else 1
        }
        val px = x.groups[4]?.value
        val py = y.groups[4]?.value
        if (px == py) return 0
        if (px == null) return 1
        if (py == null) return -1
        val sx = px.split('.')
        val sy = py.split('.')
        for (i in 0 until maxOf(sx.size, sy.size)) {
            if (i >= sx.size) return -1
            if (i >= sy.size) return 1
            val nx = sx[i].toLongOrNull()?.takeIf { sx[i].all(Char::isDigit) }
            val ny = sy[i].toLongOrNull()?.takeIf { sy[i].all(Char::isDigit) }
            if (nx != null && ny != null) {
                if (nx != ny) return if (nx < ny) -1 else 1
            } else if (sx[i] != sy[i]) return if (sx[i] < sy[i]) -1 else 1
        }
        return 0
    }

    suspend fun checkUpdate(ctx: Ctx, force: Boolean): Map<String, Any?> {
        val now = ctx.clock.now()
        val cached = ctx.update.info
        val checkedAt = cached?.get("checked_at") as? Long
        if (!force && cached != null && checkedAt != null) {
            val age = now - checkedAt
            val keep = if (cached["error"] != null) RETRY_FAILED_MS else checkHours() * 3600_000L
            if (age in 0 until keep) return cachedUpdate(ctx)
        }
        val info = fetchUpdate(ctx)
        if (info["configured"] == true) ctx.update.info = info
        return info
    }

    private suspend fun fetchUpdate(ctx: Ctx): Map<String, Any?> {
        val c = configured(ctx)
        val base = empty(ctx, c)
        if (!c) return base
        val checkedAt = ctx.clock.now()
        fun failed(msg: String) = base.apply { this["checked_at"] = checkedAt; this["error"] = msg }
        val raw: Any? = if (ctx.update.testConfigured != null) {
            ctx.update.testFeed ?: return failed("Could not reach the update server (no internet?)")
        } else {
            // network on an IO thread: the database thread keeps serving orders meanwhile
            val text = withContext(Dispatchers.IO) {
                try {
                    val conn = URI(feedUrl()).toURL().openConnection() as HttpURLConnection
                    conn.connectTimeout = TIMEOUT_MS
                    conn.readTimeout = TIMEOUT_MS
                    conn.setRequestProperty("Accept", "application/json")
                    conn.setRequestProperty("Cache-Control", "no-cache")
                    try {
                        if (conn.responseCode !in 200..299) "!The update server answered ${conn.responseCode}"
                        else conn.inputStream.use { String(it.readNBytes(64 * 1024), Charsets.UTF_8) }
                    } finally {
                        conn.disconnect()
                    }
                } catch (_: Exception) {
                    "!Could not reach the update server (no internet?)"
                }
            }
            if (text.startsWith("!")) return failed(text.substring(1))
            try { JsonIO.parse(text) } catch (_: Exception) { return failed("The update file is not valid") }
        }
        val feed = raw as? Map<*, *> ?: return failed("The update file is not valid")
        fun optStr(k: String, max: Int, link: Boolean = false): Pair<Boolean, String?> {
            val v = feed[k] ?: return true to null
            if (v !is String || v.length > max) return false to null
            if (link && !WEB_LINK.matches(v)) return false to null
            return true to v
        }
        val version = feed["version"] as? String
        val fields = mapOf(
            "released" to optStr("released", 40), "notes_en" to optStr("notes_en", 4000), "notes_ur" to optStr("notes_ur", 4000),
            "url_pc" to optStr("url_pc", 500, true), "url_android" to optStr("url_android", 500, true), "url" to optStr("url", 500, true),
        )
        if (version == null || !VERSION.matches(version) || fields.values.any { !it.first }) return failed("The update file is not valid")
        val cmp = compareVersions(version, ctx.config.version)
        return base.apply {
            this["latest"] = version.removePrefix("v")
            this["available"] = cmp != null && cmp > 0
            this["released"] = fields["released"]!!.second
            this["notes_en"] = fields["notes_en"]!!.second ?: ""
            this["notes_ur"] = fields["notes_ur"]!!.second ?: ""
            this["url"] = fields["url_android"]!!.second ?: fields["url"]!!.second
            this["checked_at"] = checkedAt
        }
    }

    private fun toFeedback(r: Map<String, Any?>) = obj(
        "id" to r["id"], "at" to r["at"], "user_id" to r["user_id"], "user_name" to r["user_name"], "user_role" to r["user_role"],
        "category" to r["category"], "text" to r["text"], "screen" to r["screen"], "app_version" to r["app_version"],
    )

    fun listFeedback(ctx: Ctx, limit: Int): List<Map<String, Any?>> =
        ctx.db.all("SELECT * FROM feedback ORDER BY at DESC, id DESC LIMIT ?", limit.toLong()).map { toFeedback(it) }

    private fun localMidnight(ms: Long): Long {
        val zone = ZoneId.systemDefault()
        return LocalDate.ofInstant(Instant.ofEpochMilli(ms), zone).atStartOfDay(zone).toInstant().toEpochMilli()
    }

    fun info(ctx: Ctx, a: HandlerArgs): MutableMap<String, Any?> {
        val now = ctx.clock.now()
        val db = ctx.db
        val pageCount = (db.pragma("page_count") as? Number)?.toLong() ?: 0L
        val pageSize = (db.pragma("page_size") as? Number)?.toLong() ?: 0L
        val lastBackup = ctx.backup.lastAt ?: Backup.listFiles(Backup.backupsDir(ctx.config.dataDir)).firstOrNull()?.get("created_at") as? Long
        return obj(
            "app" to "IronicXsoft QR Menu Server (Version A, Android)",
            "version" to ctx.config.version,
            "platform" to "android",
            "device_code" to License.deviceCode(ctx),
            "license" to License.status(ctx),
            "server_url" to AdminRoutes.resolveServerUrl(ctx, a),
            "ip_addresses" to ctx.platform.lanAddresses(),
            "port" to ctx.port.toLong(),
            "started_at" to ctx.startedAt,
            "uptime_s" to (System.currentTimeMillis() - ctx.startedAt) / 1000,
            "server_time" to now,
            "schema_version" to db.userVersion,
            "db_bytes" to pageCount * pageSize,
            "last_backup_at" to lastBackup,
            "ws_clients" to ctx.hub.clients.size.toLong(),
            "counts" to obj(
                "tables" to db.long("SELECT COUNT(*) n FROM tables WHERE deleted_at IS NULL"),
                "items" to db.long("SELECT COUNT(*) n FROM items"),
                "staff" to db.long("SELECT COUNT(*) n FROM users WHERE deleted_at IS NULL AND active = 1"),
                "orders_today" to db.long("SELECT COUNT(*) n FROM orders WHERE created_at >= ?", localMidnight(now)),
                "printers" to db.long("SELECT COUNT(*) n FROM printers WHERE active = 1"),
            ),
            "errors" to ctx.errors.newest(50),
            "feedback" to listFeedback(ctx, 20),
            "update" to cachedUpdate(ctx),
        )
    }

    private const val README = """IronicXsoft QR Menu: support logs
==================================
support.json     version, license state, device code, server address, counts, newest errors
errors.jsonl     the server's error log, one JSON line per error (errors.1.jsonl = older)
feedback.json    "Report a problem" messages from the staff screens
settings.json    restaurant settings (WiFi password removed)
printers.json    printers and their state
print-jobs.json  the last 100 print jobs (without slip contents)

Not included: staff PINs, login tokens, license key, secret.key, the database, customer phone numbers.
"""

    fun zip(ctx: Ctx, a: HandlerArgs): Pair<String, ByteArray> {
        val info = info(ctx, a)
        info["errors"] = ctx.errors.newest(200)
        info["exported_at"] = ctx.clock.now()
        val settings = LinkedHashMap(SettingsRepo.toSettings(SettingsRepo.row(ctx.db))).apply { this["wifi_password"] = "(removed)" }
        val jobs = ctx.db.all(
            """SELECT j.id, j.kind, j.title, j.status, j.attempts, j.last_error, j.created_at, j.updated_at, p.name printer
                 FROM print_jobs j LEFT JOIN printers p ON p.id = j.printer_id ORDER BY j.created_at DESC LIMIT 100""",
        )
        val files = LinkedHashMap<String, ByteArray>()
        fun json(v: Any?) = (JsonIO.stringify(v) + "\n").toByteArray(Charsets.UTF_8)
        files["README.txt"] = README.toByteArray(Charsets.UTF_8)
        files["support.json"] = json(info)
        files["feedback.json"] = json(listFeedback(ctx, FEEDBACK_KEEP))
        files["settings.json"] = json(settings)
        files["printers.json"] = json(Printers.listPrinters(ctx.db))
        files["print-jobs.json"] = json(jobs)
        val onDisk = ctx.errors.files()
        if (onDisk.isNotEmpty()) for ((n, d) in onDisk) files[n] = d
        else files["errors.jsonl"] = ctx.errors.all().joinToString("") { JsonIO.stringify(it) + "\n" }.toByteArray(Charsets.UTF_8)
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { z ->
            z.setLevel(6)
            for ((n, d) in files) {
                z.putNextEntry(ZipEntry(n).apply { time = ctx.clock.now() })
                z.write(d)
                z.closeEntry()
            }
        }
        val stamp = DateTimeFormatter.ofPattern("yyyyMMdd-HHmm").withZone(ZoneId.systemDefault()).format(Instant.ofEpochMilli(ctx.clock.now()))
        return "qrmenu-support-$stamp.zip" to out.toByteArray()
    }

    val handlers: Map<String, Handler> = mapOf(
        "supportInfo" to { a -> info(a.ctx, a) },

        "supportLogs" to { a ->
            val staff = a.requireStaff()
            val (name, data) = zip(a.ctx, a)
            Misc.audit(a.ctx, staff.id, "support.export", "support", null, obj("bytes" to data.size.toLong()))
            a.reply.header("content-disposition", "attachment; filename=\"$name\"")
            a.reply.header("cache-control", "no-store")
            a.reply.type("application/zip")
            a.reply.send(data)
            null
        },

        "feedbackCreate" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val b = a.b
            val now = ctx.clock.now()
            // a stuck finger or a script must not fill the storage: 30 messages an hour per person
            if (ctx.db.long("SELECT COUNT(*) n FROM feedback WHERE user_id = ? AND at > ?", staff.id, now - 3600_000L) >= 30) {
                throw ApiError("RATE_LIMITED", "Too many messages. Please try again later.")
            }
            val row = obj(
                "id" to Ids.ulid(now), "at" to now, "user_id" to staff.id, "user_name" to staff.name, "user_role" to staff.role,
                "category" to b.str("category"), "text" to b.str("text"), "screen" to (b.strOrNull("screen") ?: ""), "app_version" to ctx.config.version,
            )
            ctx.db.tx {
                ctx.db.run(
                    "INSERT INTO feedback (id, at, user_id, user_name, user_role, category, text, screen, app_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    row["id"], row["at"], row["user_id"], row["user_name"], row["user_role"], row["category"], row["text"], row["screen"], row["app_version"],
                )
                ctx.db.run("DELETE FROM feedback WHERE id NOT IN (SELECT id FROM feedback ORDER BY at DESC, id DESC LIMIT ?)", FEEDBACK_KEEP.toLong())
            }
            obj("feedback" to toFeedback(row))
        },

        "updateCheck" to { a -> checkUpdate(a.ctx, a.query["force"] == "1") },

        // ---- test only ----
        "testError" to { a ->
            val b = a.b
            if (b["crash"] == false) {
                logError(a.ctx, "test", b.str("message"), "warn")
                obj("ok" to true)
            } else throw IllegalStateException(b.str("message"))
        },
        "testUpdateFeed" to { a ->
            // the cached answer stays: only a forced or an expired check reads the new feed
            @Suppress("UNCHECKED_CAST")
            a.ctx.update.testFeed = a.b["feed"] as Map<String, Any?>?
            a.ctx.update.testConfigured = (a.b["configured"] as? Boolean) ?: true
            obj("ok" to true)
        },
    )

}
