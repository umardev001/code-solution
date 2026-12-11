package com.ironicxsoft.qrmenu.server

import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.Contract
import com.ironicxsoft.qrmenu.server.core.Db
import com.ironicxsoft.qrmenu.server.core.Ids
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.Migrations
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.util.Calendar
import java.util.zip.CRC32
import java.util.zip.Deflater
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream

/**
 * Backups (spec Section 9), the same .qrbackup format as the PC server: a zip of
 * manifest.json + qrmenu.db (a consistent copy made with VACUUM INTO) + uploads/.
 * A backup from the PC restores on the phone and the other way round.
 *
 * Android rules (spec Section 8): automatic every 2 hours and at every day close, in the
 * app's own storage, the last 30 kept; the Owner shares one with the "Share backup" button
 * and restores from a picked file.
 */
object Backup {
    private const val DB_ENTRY = "qrmenu.db"
    private const val MANIFEST_ENTRY = "manifest.json"
    private const val UPLOADS_PREFIX = "uploads/"
    /** a restore never unpacks more than this (protects against zip bombs) */
    private const val MAX_UNPACKED_BYTES = 2L * 1024 * 1024 * 1024
    const val APP_VERSION_FILE = "app-version.txt"

    val EXT: String get() = Contract.backup.str("ext")
    val KEEP: Int get() = Contract.backup.long("keep").toInt()
    val AUTO_EVERY_MS: Long get() = Contract.backup.long("autoEveryMs")
    val MAX_BYTES: Long get() = Contract.backup.long("maxBytes")
    private val NAME_RE by lazy { Regex(Contract.backup.str("nameRe")) }
    private val SAFE_UPLOAD = Regex("^uploads/(?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]+$")

    /** set by the Android app ("android"); the PC test runner says "jvm" */
    @Volatile var hostName: String = "android"

    fun backupsDir(dataDir: File) = File(dataDir, "backups")

    private fun pad(n: Int, w: Int = 2) = n.toString().padStart(w, '0')

    /** qrmenu-YYYYMMDD-HHMMSS-<reason>.qrbackup in local time */
    private fun backupName(dir: File, now: Long, reason: String): String {
        val c = Calendar.getInstance().apply { timeInMillis = now }
        val stamp = "${c.get(Calendar.YEAR)}${pad(c.get(Calendar.MONTH) + 1)}${pad(c.get(Calendar.DAY_OF_MONTH))}-" +
            "${pad(c.get(Calendar.HOUR_OF_DAY))}${pad(c.get(Calendar.MINUTE))}${pad(c.get(Calendar.SECOND))}"
        var name = "qrmenu-$stamp-$reason$EXT"
        var n = 2
        while (File(dir, name).exists()) name = "qrmenu-$stamp-${n++}-$reason$EXT"
        return name
    }

    class Parsed(val createdAt: Long, val reason: String)

    fun parseName(name: String): Parsed? {
        val m = NAME_RE.matchEntire(name) ?: return null
        val date = m.groupValues[1]
        val time = m.groupValues[2]
        val c = Calendar.getInstance()
        c.clear()
        c.set(date.substring(0, 4).toInt(), date.substring(4, 6).toInt() - 1, date.substring(6, 8).toInt(), time.substring(0, 2).toInt(), time.substring(2, 4).toInt(), time.substring(4, 6).toInt())
        val extra = m.groupValues[3].ifEmpty { "0" }.toLong()
        return Parsed(c.timeInMillis + extra, m.groupValues[4])
    }

    private fun dto(name: String, size: Long): MutableMap<String, Any?> {
        val p = parseName(name)!!
        return obj("name" to name, "size" to size, "created_at" to p.createdAt, "reason" to p.reason)
    }

    /** Backups in a folder, newest first. */
    fun listFiles(dir: File): List<Map<String, Any?>> {
        val names = dir.list() ?: return emptyList()
        val out = ArrayList<Map<String, Any?>>()
        for (name in names) {
            if (parseName(name) == null) continue
            val f = File(dir, name)
            if (!f.isFile) continue
            out.add(dto(name, f.length()))
        }
        return out.sortedWith { a, b ->
            val c = (b["created_at"] as Long).compareTo(a["created_at"] as Long)
            if (c != 0) c else (b["name"] as String).compareTo(a["name"] as String)
        }
    }

    /** Keep the newest `keep` backups; only files with our name pattern are touched. */
    fun rotate(dir: File, keep: Int = KEEP): List<String> {
        val removed = ArrayList<String>()
        for (b in listFiles(dir).drop(keep)) {
            File(dir, b["name"] as String).delete()
            removed.add(b["name"] as String)
        }
        return removed
    }

    private fun walk(dir: File, base: File = dir, out: MutableList<String> = ArrayList()): List<String> {
        val list = dir.listFiles() ?: return out
        for (f in list.sortedBy { it.name }) {
            if (f.isDirectory) walk(f, base, out)
            else if (f.isFile) out.add(f.relativeTo(base).invariantSeparatorsPath)
        }
        return out
    }

    private fun count(db: Db, table: String): Long = try { db.long("SELECT COUNT(*) AS n FROM $table") } catch (_: Exception) { 0 }

    private fun manifestFor(db: Db, now: Long, reason: String, appVersion: String): Map<String, Any?> {
        val restaurant = try { db.get("SELECT restaurant_name FROM settings WHERE id = 1")?.strOrNull("restaurant_name") ?: "" } catch (_: Exception) { "" }
        return obj(
            "app" to Contract.backup.str("appName"),
            "format" to Contract.backup.long("format"),
            "schema_version" to db.userVersion,
            "created_at" to now,
            "reason" to reason,
            "host" to hostName,
            "app_version" to appVersion,
            "restaurant_name" to restaurant,
            "counts" to obj("orders" to count(db, "orders"), "bills" to count(db, "bills"), "items" to count(db, "items"), "users" to count(db, "users")),
        )
    }

    /** A consistent copy of the live database (works in WAL mode while orders keep coming). */
    private fun snapshotDb(db: Db, tmpDir: File): File {
        tmpDir.mkdirs()
        val tmp = File(tmpDir, ".snapshot-${Ids.randomToken(12)}.db")
        db.exec("VACUUM INTO '${tmp.absolutePath.replace("'", "''")}'")
        return tmp
    }

    class Source(val db: Db, val dataDir: File, val uploadsDir: File, val now: Long, val appVersion: String)

    private fun putStored(zip: ZipOutputStream, name: String, data: ByteArray, time: Long) {
        val e = ZipEntry(name)
        e.method = ZipEntry.STORED
        e.size = data.size.toLong()
        e.compressedSize = data.size.toLong()
        e.crc = CRC32().also { it.update(data) }.value
        e.time = time
        zip.putNextEntry(e)
        zip.write(data)
        zip.closeEntry()
    }

    /** Write the .qrbackup into `out`; returns the manifest. */
    fun build(src: Source, reason: String, out: File): Map<String, Any?> {
        val manifest = manifestFor(src.db, src.now, reason, src.appVersion)
        val snap = snapshotDb(src.db, backupsDir(src.dataDir))
        try {
            ZipOutputStream(out.outputStream().buffered()).use { zip ->
                zip.setLevel(6)
                val m = ZipEntry(MANIFEST_ENTRY).apply { time = src.now }
                zip.putNextEntry(m)
                zip.write(prettyJson(manifest).toByteArray(Charsets.UTF_8))
                zip.closeEntry()
                val d = ZipEntry(DB_ENTRY).apply { time = src.now; method = ZipEntry.DEFLATED }
                zip.putNextEntry(d)
                snap.inputStream().use { it.copyTo(zip, 64 * 1024) }
                zip.closeEntry()
                // photos are already compressed: store them as they are
                for (rel in walk(src.uploadsDir)) putStored(zip, UPLOADS_PREFIX + rel, File(src.uploadsDir, rel).readBytes(), src.now)
            }
        } finally {
            snap.delete()
        }
        return manifest
    }

    private fun prettyJson(v: Map<String, Any?>): String = JsonIO.stringify(v)

    /** Write a backup into <data>/backups (temp file + rename) and rotate. */
    fun writeFile(src: Source, reason: String): Map<String, Any?> {
        val dir = backupsDir(src.dataDir)
        dir.mkdirs()
        val name = backupName(dir, src.now, reason)
        val tmp = File(dir, ".$name.tmp")
        try {
            build(src, reason, tmp)
            if (!tmp.renameTo(File(dir, name))) throw IllegalStateException("cannot rename backup file")
        } finally {
            tmp.delete()
        }
        rotate(dir)
        return dto(name, File(dir, name).length())
    }

    private fun extraFolderOf(ctx: Ctx): String =
        try { ctx.db.get("SELECT backup_extra_dir FROM settings WHERE id = 1")?.strOrNull("backup_extra_dir") ?: "" } catch (_: Exception) { "" }

    private fun copyToExtra(ctx: Ctx, name: String) {
        val extra = extraFolderOf(ctx)
        if (extra.isEmpty()) {
            ctx.backup.extraError = null
            return
        }
        try {
            val dir = File(extra)
            dir.mkdirs()
            File(backupsDir(ctx.config.dataDir), name).copyTo(File(dir, name), overwrite = true)
            rotate(dir)
            ctx.backup.extraError = null
        } catch (e: Exception) {
            ctx.backup.extraError = "Could not copy to $extra: ${e.message}"
            if (ctx.config.logger) System.err.println("[backup] ${ctx.backup.extraError}")
            logError(ctx, "backup", ctx.backup.extraError, "warn")
        }
    }

    private fun source(ctx: Ctx) = Source(ctx.db, ctx.config.dataDir, ctx.uploadsDir, ctx.clock.now(), ctx.config.version)

    private fun totalChanges(db: Db): Long = db.long("SELECT total_changes() AS n")

    /** Make a backup now: backups folder + extra folder. */
    fun create(ctx: Ctx, reason: String): Map<String, Any?> {
        val changes = totalChanges(ctx.db)
        val b = writeFile(source(ctx), reason)
        ctx.backup.lastAt = b["created_at"] as Long
        ctx.backup.lastChanges = changes
        copyToExtra(ctx, b["name"] as String)
        return b
    }

    /** Like create, but never throws (day close must not fail because storage is full). */
    fun tryBackup(ctx: Ctx, reason: String): Map<String, Any?>? = try {
        create(ctx, reason)
    } catch (e: Exception) {
        if (ctx.config.logger) System.err.println("[backup] $reason backup failed: $e")
        logError(ctx, "backup ($reason)", e)
        null
    }

    /** Called every minute: a backup when the last one is 2 hours old and something changed since. */
    fun runAuto(ctx: Ctx): Map<String, Any?>? {
        val now = ctx.clock.now()
        if (ctx.backup.lastAt == null) ctx.backup.lastAt = listFiles(backupsDir(ctx.config.dataDir)).firstOrNull()?.get("created_at") as Long?
        val last = ctx.backup.lastAt
        if (last != null && now - last < AUTO_EVERY_MS) return null
        if (ctx.backup.lastChanges >= 0 && totalChanges(ctx.db) == ctx.backup.lastChanges) return null
        if (last == null && count(ctx.db, "orders") == 0L && count(ctx.db, "items") == 0L) return null // nothing to keep yet
        return tryBackup(ctx, "auto")
    }

    fun response(ctx: Ctx): Map<String, Any?> {
        val dir = backupsDir(ctx.config.dataDir)
        val backups = listFiles(dir)
        return obj(
            "backups" to backups,
            "folder" to dir.absolutePath,
            "extra_folder" to extraFolderOf(ctx),
            "extra_error" to ctx.backup.extraError,
            "keep" to KEEP.toLong(),
            "auto_every_ms" to AUTO_EVERY_MS,
            "last_backup_at" to backups.firstOrNull()?.get("created_at"),
        )
    }

    fun fileOf(ctx: Ctx, name: String): File {
        if (parseName(name) == null) throw ApiError("NOT_FOUND", "Backup not found")
        val f = File(backupsDir(ctx.config.dataDir), name)
        if (!f.isFile) throw ApiError("NOT_FOUND", "Backup not found")
        return f
    }

    /** Owner sets the second backup folder (on Android: e.g. an SD card folder). It must be a full path we can write to. */
    fun setExtraFolder(ctx: Ctx, folder: String) {
        if (folder.isNotEmpty()) {
            val dir = File(folder)
            if (!dir.isAbsolute) throw ApiError("BACKUP_FOLDER", "Give the full folder path, e.g. /sdcard/QRMenuBackups")
            try {
                dir.mkdirs()
                val probe = File(dir, ".qrmenu-write-test-${Ids.randomToken(8)}")
                probe.writeText("ok")
                if (!probe.delete()) throw IllegalStateException("cannot delete test file")
            } catch (e: Exception) {
                throw ApiError("BACKUP_FOLDER", "Cannot write to this folder: ${e.message}")
            }
        }
        ctx.db.run("UPDATE settings SET backup_extra_dir = ? WHERE id = 1", folder)
        ctx.backup.extraError = null
        val newest = listFiles(backupsDir(ctx.config.dataDir)).firstOrNull()
        if (folder.isNotEmpty() && newest != null) copyToExtra(ctx, newest["name"] as String)
    }

    // ---------------- restore ----------------

    class Inspected(val manifest: JMap, val dbFile: File, val uploads: Map<String, File>, val workDir: File) {
        fun cleanup() = workDir.deleteRecursively()
    }

    private fun copyLimited(input: InputStream, out: File, budget: LongArray) {
        out.outputStream().buffered().use { o ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                budget[0] -= n
                if (budget[0] < 0) throw IllegalStateException("backup unpacks too large")
                o.write(buf, 0, n)
            }
        }
    }

    /** Check a backup file and unpack it into a work folder, without touching the live data. */
    fun inspect(file: File, workParent: File): Inspected {
        val work = File(workParent, ".restore-${Ids.randomToken(12)}")
        work.mkdirs()
        try {
            var manifestBytes: ByteArray? = null
            var dbFile: File? = null
            val uploads = LinkedHashMap<String, File>()
            try {
                ZipFile(file).use { zip ->
                    val budget = longArrayOf(MAX_UNPACKED_BYTES)
                    var n = 0
                    for (e in zip.entries()) {
                        val name = e.name
                        if (e.isDirectory || name.endsWith("/")) continue
                        when {
                            name == MANIFEST_ENTRY -> {
                                val bytes = zip.getInputStream(e).use { s -> ByteArrayOutputStream().also { s.copyTo(it) }.toByteArray() }
                                if (bytes.size > 1_000_000) throw IllegalStateException("manifest too big")
                                manifestBytes = bytes
                            }
                            name == DB_ENTRY -> {
                                val f = File(work, "restore.db")
                                zip.getInputStream(e).use { copyLimited(it, f, budget) }
                                dbFile = f
                            }
                            name.startsWith(UPLOADS_PREFIX) -> {
                                if (!SAFE_UPLOAD.matches(name) || name.split('/').any { it == ".." || it == "." }) {
                                    throw ApiError("BACKUP_INVALID", "Unsafe file name in backup: $name")
                                }
                                val f = File(work, "u${n++}")
                                zip.getInputStream(e).use { copyLimited(it, f, budget) }
                                uploads[name.removePrefix(UPLOADS_PREFIX)] = f
                            }
                        }
                    }
                }
            } catch (e: ApiError) {
                throw e
            } catch (e: Exception) {
                throw ApiError("BACKUP_INVALID", "This is not a QR Menu backup file (or the file is damaged)")
            }
            if (manifestBytes == null || dbFile == null) throw ApiError("BACKUP_INVALID", "This is not a QR Menu backup file")
            val manifest: JMap = try {
                val m = JsonIO.parse(String(manifestBytes!!, Charsets.UTF_8)).asMap()
                check(validManifest(m))
                m
            } catch (e: Exception) {
                throw ApiError("BACKUP_INVALID", "The backup file has no valid manifest")
            }
            if (manifest.long("schema_version") > Migrations.latest) {
                throw ApiError(
                    "BACKUP_TOO_NEW", "This backup was made by a newer version of QR Menu. Update this app first.",
                    obj("schema_version" to manifest["schema_version"], "supported" to Migrations.latest),
                )
            }
            return Inspected(manifest, dbFile!!, uploads, work)
        } catch (e: Exception) {
            work.deleteRecursively()
            throw e
        }
    }

    private val REASONS = setOf("manual", "auto", "day-close", "before-restore", "before-update")

    private fun isInt(v: Any?) = v is Long || v is Int

    /** the same rules as BackupManifestSchema in packages/shared */
    fun validManifest(m: JMap): Boolean {
        val counts = m["counts"] as? Map<*, *> ?: return false
        return m["app"] == Contract.backup.str("appName") &&
            m["format"] == Contract.backup.long("format") &&
            isInt(m["schema_version"]) && (m["schema_version"] as Number).toLong() >= 1 &&
            isInt(m["created_at"]) && (m["created_at"] as Number).toLong() >= 0 &&
            m["reason"] in REASONS &&
            m["host"] is String && m["app_version"] is String && m["restaurant_name"] is String &&
            listOf("orders", "bills", "items", "users").all { isInt(counts[it]) }
    }

    /** Open the backed-up database and check it is a healthy QR Menu database with an Owner. */
    private fun checkDatabase(db: Db) {
        val ok = try { db.pragma("integrity_check") } catch (_: Exception) { null }
        if (ok != "ok") throw ApiError("BACKUP_INVALID", "The database inside the backup is damaged")
        val v = db.userVersion
        if (v < 1) throw ApiError("BACKUP_INVALID", "The backup has no QR Menu database")
        if (v > Migrations.latest) throw ApiError("BACKUP_TOO_NEW", "This backup was made by a newer version of QR Menu. Update this app first.")
        val owners = try {
            db.get("SELECT id FROM settings WHERE id = 1")
            db.long("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1 AND deleted_at IS NULL")
        } catch (_: Exception) {
            throw ApiError("BACKUP_INVALID", "The backup has no QR Menu database")
        }
        if (owners == 0L) throw ApiError("BACKUP_INVALID", "The backup has no active Owner, nobody could log in after a restore")
    }

    /** open the data folder's database, migrated to the latest schema */
    fun openDatabase(dataDir: File?): Db {
        val db = Db.open(dataDir)
        try {
            Migrations.migrate(db)
        } catch (e: Exception) {
            db.close()
            throw e
        }
        return db
    }

    /**
     * Replace all data with the backup in `file`. The current data is backed up first
     * ("before-restore"). Runs on the database thread, so no request sees half-restored data.
     */
    suspend fun restore(ctx: Ctx, file: File): Map<String, Any?> {
        val dataDir = ctx.config.dataDir
        dataDir.mkdirs()
        val b = inspect(file, dataDir)
        try {
            var probe: Db? = null
            try {
                probe = Db.openFile(b.dbFile)
                checkDatabase(probe)
                probe.pragma("journal_mode = DELETE")
            } catch (e: ApiError) {
                throw e
            } catch (e: Exception) {
                throw ApiError("BACKUP_INVALID", "The database inside the backup cannot be opened")
            } finally {
                probe?.close()
            }

            val safety = create(ctx, "before-restore")
            ctx.printer.stop()

            // ---- swap ----
            val uploadsDir = ctx.uploadsDir
            val fresh = File(uploadsDir.parentFile, "${uploadsDir.name}.restore-${Ids.randomToken(8)}")
            fresh.mkdirs()
            for ((rel, f) in b.uploads) {
                val target = File(fresh, rel)
                target.parentFile?.mkdirs()
                if (!f.renameTo(target)) f.copyTo(target, overwrite = true)
            }

            if (ctx.db.memory) {
                ctx.db.close()
                val mem = Db.open(null)
                mem.exec("restore from '${b.dbFile.absolutePath.replace("'", "''")}'")
                mem.pragma("foreign_keys = ON")
                Migrations.migrate(mem)
                ctx.db = mem
            } else {
                try { ctx.db.pragma("wal_checkpoint(TRUNCATE)") } catch (_: Exception) { /* closing anyway */ }
                ctx.db.close()
                for (ext in listOf("", "-wal", "-shm")) File(dataDir, Db.DB_FILE + ext).delete()
                if (!b.dbFile.renameTo(File(dataDir, Db.DB_FILE))) {
                    b.dbFile.copyTo(File(dataDir, Db.DB_FILE), overwrite = true)
                }
                ctx.db = openDatabase(dataDir)
            }
            val old = File(uploadsDir.parentFile, "${uploadsDir.name}.old-${Ids.randomToken(8)}")
            if (uploadsDir.exists() && !uploadsDir.renameTo(old)) {
                uploadsDir.listFiles()?.forEach { it.deleteRecursively() }
            }
            if (!fresh.renameTo(uploadsDir)) {
                fresh.copyRecursively(uploadsDir, overwrite = true)
                fresh.deleteRecursively()
            }
            old.deleteRecursively()

            ctx.backup.lastChanges = -1
            ctx.hub.closeAll() // screens reconnect and load the restored data
            ctx.printer.resume()
            return obj("ok" to true, "restored" to b.manifest, "safety_backup" to safety["name"])
        } finally {
            b.cleanup()
        }
    }

    /**
     * Before a database or app update: a "before-update" backup (spec Section 9). Call with
     * the opened (not yet migrated) database.
     */
    fun beforeUpdate(db: Db, config: ServerConfig, uploadsDir: File, now: Long) {
        if (config.inMemory) return
        val oldVersion = db.userVersion
        val versionFile = File(config.dataDir, APP_VERSION_FILE)
        val lastApp = if (versionFile.isFile) versionFile.readText().trim() else ""
        val schemaUpdate = oldVersion > 0 && oldVersion < Migrations.latest
        val appUpdate = oldVersion > 0 && lastApp != "" && lastApp != config.version
        if (schemaUpdate || appUpdate) {
            val b = writeFile(Source(db, config.dataDir, uploadsDir, now, lastApp.ifEmpty { config.version }), "before-update")
            if (config.logger) System.err.println("[qrmenu] Update ${lastApp.ifEmpty { "old" }} -> ${config.version} (database $oldVersion -> ${Migrations.latest}): backup ${b["name"]} made first.")
        }
    }

    fun writeAppVersion(config: ServerConfig) {
        if (config.inMemory) return
        val versionFile = File(config.dataDir, APP_VERSION_FILE)
        val lastApp = if (versionFile.isFile) versionFile.readText().trim() else ""
        if (lastApp != config.version) versionFile.writeText(config.version + "\n")
    }
}
