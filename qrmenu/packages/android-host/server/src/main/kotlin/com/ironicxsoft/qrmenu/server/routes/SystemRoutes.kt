package com.ironicxsoft.qrmenu.server.routes

import com.ironicxsoft.qrmenu.server.Backup
import com.ironicxsoft.qrmenu.server.BackupState
import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.Emit
import com.ironicxsoft.qrmenu.server.License
import com.ironicxsoft.qrmenu.server.RuntimeLimits
import com.ironicxsoft.qrmenu.server.Seed
import com.ironicxsoft.qrmenu.server.UpdateState
import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.Crypto
import com.ironicxsoft.qrmenu.server.core.Ids
import com.ironicxsoft.qrmenu.server.core.Limits
import com.ironicxsoft.qrmenu.server.core.asList
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.bool
import com.ironicxsoft.qrmenu.server.core.list
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.longOrNull
import com.ironicxsoft.qrmenu.server.core.map
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import com.ironicxsoft.qrmenu.server.print.PrintQueue
import com.ironicxsoft.qrmenu.server.print.SendOptions
import com.ironicxsoft.qrmenu.server.repo.Misc
import com.ironicxsoft.qrmenu.server.repo.SettingsRepo
import java.io.File

/** Backup / restore (Owner), first-start setup wizard and the test-only API (port of system.ts + test.ts). */
object SystemRoutes {
    private val LOOPBACK = setOf("127.0.0.1", "::1", "::ffff:127.0.0.1", "0:0:0:0:0:0:0:1")

    /** The wizard runs only on the server device itself: localhost, or one of its own LAN addresses. */
    fun isServerDevice(ctx: Ctx, ip: String): Boolean {
        if (ip in LOOPBACK) return true
        val plain = ip.removePrefix("::ffff:")
        return plain in ctx.platform.lanAddresses()
    }

    fun setupDone(ctx: Ctx) = SettingsRepo.row(ctx.db).long("setup_done") == 1L

    private fun fileHeaders(reply: Reply, name: String) {
        reply.header("content-disposition", "attachment; filename=\"$name\"")
        reply.header("cache-control", "no-store")
        reply.type("application/octet-stream")
    }

    val handlers: Map<String, Handler> = mapOf(
        // ---------------- backup / restore ----------------
        "adminBackupDownload" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val b = Backup.create(ctx, "manual")
            Misc.audit(ctx, staff.id, "backup.create", "backup", b["name"] as String, obj("size" to b["size"], "download" to true))
            fileHeaders(a.reply, b["name"] as String)
            a.reply.sendFile(Backup.fileOf(ctx, b["name"] as String))
            null
        },

        "adminBackupsList" to { a -> Backup.response(a.ctx) },

        "adminBackupCreate" to { a ->
            val staff = a.requireStaff()
            val backup = Backup.create(a.ctx, "manual")
            Misc.audit(a.ctx, staff.id, "backup.create", "backup", backup["name"] as String, obj("size" to backup["size"]))
            obj("backup" to backup)
        },

        "adminBackupFolder" to { a ->
            val staff = a.requireStaff()
            val folder = a.b.str("extra_folder")
            Backup.setExtraFolder(a.ctx, folder)
            Misc.audit(a.ctx, staff.id, "backup.folder", "settings", "1", obj("extra_folder" to folder))
            Backup.response(a.ctx)
        },

        "adminBackupGet" to { a ->
            val name = a.p("name")
            val f = Backup.fileOf(a.ctx, name)
            fileHeaders(a.reply, name)
            a.reply.sendFile(f)
            null
        },

        "adminRestore" to { a ->
            val staff = a.requireStaff()
            val file = a.body as File?
            if (file == null || file.length() == 0L) throw ApiError("BACKUP_INVALID", "The backup file is empty")
            val r = Backup.restore(a.ctx, file)
            val m = r["restored"].asMap()
            // logged in the restored database, so the history shows who restored it and from what
            Misc.audit(a.ctx, null, "backup.restore", "backup", null, obj("by" to staff.name, "from" to m["created_at"], "reason" to m["reason"], "safety_backup" to r["safety_backup"]))
            r
        },

        "adminBackupRestore" to { a ->
            val staff = a.requireStaff()
            val name = a.p("name")
            val src = Backup.fileOf(a.ctx, name)
            // restore from a copy: the restore itself makes a new backup and may rotate the original away
            val copy = File(a.ctx.config.dataDir, ".restore-src-${Ids.randomToken(8)}${Backup.EXT}")
            try {
                src.copyTo(copy, overwrite = true)
                val r = Backup.restore(a.ctx, copy)
                Misc.audit(a.ctx, null, "backup.restore", "backup", name, obj("by" to staff.name, "from" to r["restored"].asMap()["created_at"], "safety_backup" to r["safety_backup"]))
                r
            } finally {
                copy.delete()
            }
        },

        // ---------------- first-start setup wizard ----------------
        "setupStatus" to { a -> obj("needed" to !setupDone(a.ctx), "allowed" to isServerDevice(a.ctx, a.ip)) },

        "setupComplete" to { a -> setupComplete(a) },

        // ---------------- test-only ----------------
        "testReset" to { a ->
            val ctx = a.ctx
            val body = a.b
            ctx.clock.reset()
            Seed.wipeData(ctx)
            Backup.backupsDir(ctx.config.dataDir).deleteRecursively()
            ctx.backup = BackupState()
            ctx.hostStatus = null
            ctx.errors.clear()
            ctx.update = UpdateState()
            ctx.limits = RuntimeLimits()
            val limits = body.map("limits")
            limits.longOrNull("order_interval_ms")?.let { ctx.limits.orderIntervalMs = it }
            limits.longOrNull("calls_per_hour")?.let { ctx.limits.callsPerHour = it }
            ctx.printer.clear()
            val retry = limits.longOrNull("print_retry_ms")
            ctx.printer.retryBaseMs = retry ?: PrintQueue.DEFAULT_PRINT_RETRY_MS
            ctx.printer.sendOptions = if (retry != null) SendOptions(connectTimeoutMs = 1500, statusTimeoutMs = 1000) else SendOptions()
            // a fresh 14 day trial from now
            License.touch(ctx)
            when (body["seed"]) {
                "empty" -> obj("users" to emptyList<Any>(), "tables" to emptyList<Any>(), "categories" to emptyList<Any>(), "items" to emptyList<Any>())
                "fresh" -> {
                    // like the very first start of a new install: Owner with PIN 1234, setup wizard needed
                    Seed.ensureOwner(ctx, "1234")
                    val owner = ctx.db.get("SELECT id, name FROM users WHERE role = 'owner'")!!
                    obj(
                        "users" to listOf(obj("id" to owner["id"], "name" to owner["name"], "role" to "owner", "pin" to "1234")),
                        "tables" to emptyList<Any>(), "categories" to emptyList<Any>(), "items" to emptyList<Any>(),
                    )
                }
                else -> Seed.seedDemo(ctx)
            }
        },

        "testHostStatus" to { a ->
            val b = a.b
            val status = obj(
                "platform" to b.str("platform"),
                "battery_pct" to b.longOrNull("battery_pct"),
                "charging" to b.bool("charging"),
                "battery_low" to b.bool("battery_low"),
                "ip_addresses" to b.list("ip_addresses").map { it.toString() },
                "ip_changed" to b.bool("ip_changed"),
                "previous_ip" to b.strOrNull("previous_ip"),
                "wifi_connected" to b.bool("wifi_connected"),
                "updated_at" to a.ctx.clock.now(),
            )
            Emit.hostStatus(a.ctx, status)
            status
        },
        "testClock" to { a -> obj("server_time" to a.ctx.clock.advance(a.b.long("advance_ms"))) },
        "testLicenseKey" to { a ->
            val k = a.b.str("public_key")
            if (k !in License.testKeys) License.testKeys.add(k)
            obj("ok" to true)
        },
    )

    private fun setupComplete(a: HandlerArgs): Any {
        val ctx = a.ctx
        val body = a.b
        if (setupDone(ctx)) throw ApiError("SETUP_DONE", "Setup is already finished. Change things in Admin.")
        if (!isServerDevice(ctx, a.ip)) throw ApiError("FORBIDDEN", "Finish the setup on the server phone itself (open http://localhost:8080/setup there).")
        Seed.ensureOwner(ctx)
        val now = ctx.clock.now()
        val owner = ctx.db.get("SELECT id, name, token_version FROM users WHERE role = 'owner' AND active = 1 AND deleted_at IS NULL ORDER BY created_at LIMIT 1")!!
        val created = ArrayList<String>()
        val pinHash = Crypto.hashPin(body.str("owner_pin"))
        val tables = body.long("tables")
        val printers = body["printers"].asList().map { it.asMap() }
        try {
            ctx.db.tx {
                val s = SettingsRepo.row(ctx.db)
                ctx.db.run(
                    """UPDATE settings SET restaurant_name = ?, restaurant_name_ur = ?, address = ?, phone = ?, wifi_ssid = ?, wifi_password = ?, wifi_type = ?,
                         default_lang = ?, setup_done = 1, updated_at = ?, menu_version = menu_version + 1 WHERE id = 1""",
                    body["restaurant_name"],
                    body.strOrNull("restaurant_name_ur") ?: s["restaurant_name_ur"],
                    body.strOrNull("address") ?: s["address"],
                    body.strOrNull("phone") ?: s["phone"],
                    body.strOrNull("wifi_ssid") ?: s["wifi_ssid"],
                    body.strOrNull("wifi_password") ?: s["wifi_password"],
                    body.strOrNull("wifi_type") ?: s["wifi_type"],
                    body.strOrNull("default_lang") ?: s["default_lang"],
                    now,
                )
                ctx.db.run(
                    "UPDATE users SET name = ?, pin_hash = ?, pin_is_default = 0, failed_attempts = 0, locked_until = NULL, token_version = token_version + 1 WHERE id = ?",
                    body.strOrNull("owner_name") ?: owner["name"], pinHash, owner["id"],
                )
                // tables "1".."N" (labels that already exist are kept)
                val existing = ctx.db.all("SELECT label FROM tables WHERE deleted_at IS NULL").map { it.str("label") }.toSet()
                for (n in 1..tables) {
                    if (n.toString() in existing) continue
                    val id = Ids.ulid(ctx.clock.now())
                    ctx.db.run("INSERT INTO tables (id, label, area, seats, qr_token, status, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, n.toString(), "", 4, Ids.randomToken(16), "free", n, now)
                    created.add(id)
                }
                for (p in printers) {
                    ctx.db.run(
                        "INSERT INTO printers (id, name, connection, address, paper_width, use_for, active, open_drawer, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        Ids.ulid(ctx.clock.now()), p["name"], p["connection"], p.str("address").trim(), p["paper_width"] ?: 80L, p["use_for"] ?: "kitchen",
                        if (p["active"] == false) 0 else 1, if (p["open_drawer"] == true) 1 else 0, now,
                    )
                }
                val menuEmpty = ctx.db.long("SELECT COUNT(*) AS n FROM categories") == 0L
                val sample = body["sample_menu"] == true && menuEmpty
                if (sample) Seed.seedMenu(ctx)
                Misc.audit(
                    ctx, owner.str("id"), "setup.complete", "settings", "1",
                    obj("sample_menu" to sample, "restaurant_name" to body["restaurant_name"], "tables" to tables, "tables_created" to created.size.toLong(), "printers" to printers.size.toLong()),
                )
            }
        } catch (e: Exception) {
            created.clear()
            throw e
        }
        for (id in created) Emit.table(ctx, id)
        Emit.menu(ctx, "settings")

        val user = ctx.db.get("SELECT id, name, role, token_version FROM users WHERE id = ?", owner["id"])!!
        val exp = now + Limits.staffTokenTtlMs
        val payload = obj("typ" to "staff", "uid" to user["id"], "role" to user["role"], "tv" to user["token_version"], "iat" to now, "exp" to exp)
        return obj(
            "token" to Crypto.signToken(ctx.secret, payload),
            "expires_at" to exp,
            "user" to obj("id" to user["id"], "name" to user["name"], "role" to user["role"]),
            "permissions" to StaffRoutes.permissionsOf(user.str("role")),
            "tables_created" to created.size.toLong(),
        )
    }
}
