package com.ironicxsoft.qrmenu.server

import com.ironicxsoft.qrmenu.server.core.Db
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.Limits
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.print.PrintQueue
import kotlinx.coroutines.CoroutineDispatcher
import java.io.File

/** Server clock. Tests can move it forward (POST /__test__/clock) to check expiry rules. */
class Clock {
    @Volatile private var offset = 0L
    fun now(): Long = System.currentTimeMillis() + offset
    fun advance(ms: Long): Long { offset += ms; return now() }
    fun reset() { offset = 0 }
}

/** 1 byte per pixel, 1 = black (thermal printer dots) */
class Bitmap(val width: Int, val height: Int, val data: ByteArray = ByteArray(width * height))

/** decoded picture, 0xAARRGGBB per pixel */
class Pixels(val width: Int, val height: Int, val argb: IntArray)

/** a piece of slip text in one script (Urdu runs use the Nastaliq font) */
class TextRun(val text: String, val urdu: Boolean, val sizePx: Float, val bold: Boolean)

/**
 * What differs between the Android app and the PC runner. Everything else (the whole
 * API) is the same Kotlin code.
 */
interface Platform {
    val name: String

    /**
     * Decode a JPEG/PNG/WebP (applying the EXIF rotation when the platform can) and scale
     * it to fit inside maxW x maxH without enlarging. null = not a readable image.
     */
    fun decodeImage(bytes: ByteArray, maxW: Int, maxH: Int): Pixels?

    fun encodeJpeg(p: Pixels, quality: Int): ByteArray

    /** Draw wrapped text (mixed Urdu/Latin runs) at most maxWidth wide; 1 = black. */
    fun textBitmap(runs: List<TextRun>, maxWidth: Int, align: String): Bitmap

    /** Bluetooth Classic SPP printer (Android only); throw PrintError when it fails */
    fun sendBluetooth(address: String, data: ByteArray, timeoutMs: Int)

    /** USB printer (Android: not supported, PC: a device path) */
    fun sendUsb(address: String, data: ByteArray)

    /** this device's LAN IPv4 addresses, best first */
    fun lanAddresses(): List<String>

    /** extra status for /system/status (battery etc.), may be empty */
    fun deviceStatus(): JMap = emptyMap()

    /**
     * A stable id of this device for the license device code (Android: "android:" + ANDROID_ID).
     * null = use /etc/machine-id, or a random id saved in the data folder.
     */
    fun deviceId(): String? = null
}

/** Where the built web UI (packages/web/dist) comes from: a folder, or the APK assets. */
interface WebFiles {
    /** bytes of a file such as "index.html" or "assets/app-abc.js", or null */
    fun read(path: String): ByteArray?
    /** last-modified time for ETags (0 when unknown) */
    fun stamp(path: String): Long = 0
}

class DirWebFiles(private val root: File) : WebFiles {
    private val canonicalRoot = root.canonicalFile
    override fun read(path: String): ByteArray? {
        val f = File(canonicalRoot, path).canonicalFile
        if (!f.path.startsWith(canonicalRoot.path + File.separator) || !f.isFile) return null
        return f.readBytes()
    }
    override fun stamp(path: String): Long = File(canonicalRoot, path).lastModified()
}

class ServerConfig(
    /** folder for qrmenu.db, secret.key, uploads/, backups/ */
    val dataDir: File,
    val host: String = "0.0.0.0",
    /** 0 = any free port (tests) */
    val port: Int = 8080,
    val web: WebFiles? = null,
    /** enables /api/v1/__test__ endpoints (never in the release app) */
    val testApi: Boolean = false,
    val logger: Boolean = true,
    val version: String = "0.1.0",
    /** keep the database in memory (unit tests) */
    val inMemory: Boolean = false,
    /** fonts for slips: Poppins-Regular.ttf, Poppins-Bold.ttf, NotoNastaliqUrdu-Variable.ttf */
    val fontsDir: File? = null,
)

class RuntimeLimits(var orderIntervalMs: Long = Limits.orderIntervalMs, var callsPerHour: Long = Limits.callsPerHourPerDevice)

class StaffAuth(val id: String, val name: String, val role: String, val exp: Long, val pinIsDefault: Boolean)

class CustomerAuth(
    val table: Row,
    /** the session this phone belongs to (null = the table had no session when the phone joined) */
    val session: Row?,
    val payload: JMap,
)

/** Everything a request handler needs. */
class Ctx(
    var db: Db,
    val clock: Clock,
    val config: ServerConfig,
    val secret: ByteArray,
    val hub: Hub,
    val platform: Platform,
    /** all database work runs on this one thread, like the Node server's event loop */
    val dbDispatcher: CoroutineDispatcher,
) {
    var limits = RuntimeLimits()
    val startedAt = System.currentTimeMillis()
    @Volatile var port: Int = config.port
    val uploadsDir = File(config.dataDir, "uploads")
    lateinit var printer: PrintQueue
    var backup = BackupState()
    /** Android host: the phone's battery and network (host.status), null on the PC runner */
    @Volatile var hostStatus: Map<String, Any?>? = null
    /** Phase 6: server errors for the Support page (memory + <data>/logs/errors.jsonl) */
    val errors = ErrorLog(if (config.inMemory) null else config.dataDir)
    /** Phase 6: the last update-feed check */
    var update = UpdateState()
}

/** In-memory backup bookkeeping of one running server. */
class BackupState {
    /** time of the newest backup (any reason), read from the folder at start */
    var lastAt: Long? = null
    /** SQLite total_changes() at the last backup: no automatic backup when nothing changed */
    var lastChanges: Long = -1
    var extraError: String? = null
}
