package com.ironicxsoft.qrmenu.host

import android.annotation.SuppressLint
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import com.ironicxsoft.qrmenu.server.Backup
import com.ironicxsoft.qrmenu.server.QrMenuServer
import com.ironicxsoft.qrmenu.server.ServerConfig
import com.ironicxsoft.qrmenu.server.core.Crypto
import java.io.File
import java.net.BindException
import java.util.concurrent.CopyOnWriteArraySet

/**
 * The restaurant server (spec Section 8): the Kotlin/Ktor server on port 8080 inside a
 * foreground service with a persistent notification, a partial wake lock and a
 * high-performance Wi-Fi lock, so it keeps serving with the screen off all day.
 */
class ServerService : Service() {
    enum class State { STARTING, RUNNING, FAILED, STOPPED }

    @Volatile var state = State.STARTING
        private set
    @Volatile var server: QrMenuServer? = null
        private set
    @Volatile var error: String? = null
        private set
    @Volatile var hostStatus: Map<String, Any?>? = null
        private set
    @Volatile var testApi = false
        private set
    @Volatile var startedAt = 0L
        private set

    private lateinit var worker: HandlerThread
    private lateinit var handler: Handler
    private var monitor: HostMonitor? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var lowLatencyLock: WifiManager.WifiLock? = null
    private var startRequested = false

    val qrDataDir: File get() = File(filesDir, "qrmenu")

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        worker = HandlerThread("qrmenu-host").apply { start() }
        handler = Handler(worker.looper)
        goForeground()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // every startForegroundService() must be answered with startForeground() within seconds
        goForeground()
        if (!startRequested || state == State.FAILED) {
            startRequested = true
            val prefs = Prefs(this)
            prefs.serverWanted = true
            // test API only for this start, never remembered: a restart is always a normal server
            val wantTestApi = BuildConfig.DEBUG && intent?.getBooleanExtra(EXTRA_TEST_API, false) == true
            handler.post { startServer(wantTestApi, 1) }
        }
        return START_STICKY
    }

    private fun startServer(withTestApi: Boolean, attempt: Int) {
        state = State.STARTING
        changed()
        var s: QrMenuServer? = null
        try {
            acquireLocks()
            val installedAt = try {
                packageManager.getPackageInfo(packageName, 0).lastUpdateTime
            } catch (_: Exception) {
                System.currentTimeMillis()
            }
            val config = ServerConfig(
                dataDir = qrDataDir,
                host = "0.0.0.0",
                port = PORT,
                web = AssetWebFiles(assets, installedAt),
                testApi = withTestApi,
                logger = true,
                version = BuildConfig.VERSION_NAME,
            )
            Backup.hostName = "android"
            // SQLite's own temp files: Android has no /tmp, use the app's cache folder
            try {
                android.system.Os.setenv("SQLITE_TMPDIR", cacheDir.absolutePath, true)
            } catch (e: Exception) {
                Log.w(TAG, "SQLITE_TMPDIR: $e")
            }
            s = QrMenuServer(config, AndroidPlatform(applicationContext))
            s.log = { Log.i(TAG, it) }
            s.start()
            server = s
            testApi = withTestApi
            error = null
            startedAt = System.currentTimeMillis()
            state = State.RUNNING
            monitor = HostMonitor(this, s, handler) { status ->
                hostStatus = status
                updateNotification()
                changed()
            }.also { it.start() }
            updateNotification()
            changed()
            Log.i(TAG, "QR Menu server on port $PORT (test API: $withTestApi)")
        } catch (e: Throwable) {
            Log.e(TAG, "server start failed (attempt $attempt)", e)
            try {
                s?.close()
            } catch (_: Throwable) {
                // half started
            }
            server = null
            error = describe(e)
            if (attempt < 3) {
                // e.g. the old server of a quick stop/start still holds the port
                changed()
                handler.postDelayed({ startServer(withTestApi, attempt + 1) }, 3000L * attempt)
                return
            }
            state = State.FAILED
            releaseLocks()
            updateNotification()
            changed()
            val tr = Tr(Prefs(this).lang)
            Notifications.alert(this, "start-failed", tr("alert_start_failed"), error ?: "")
        }
    }

    private fun describe(e: Throwable): String {
        var c: Throwable? = e
        while (c != null) {
            if (c is BindException) return Tr(Prefs(this).lang)("port_busy", "port" to PORT)
            c = c.cause
        }
        return e.message ?: e.javaClass.simpleName
    }

    override fun onDestroy() {
        instance = null
        monitor?.stop()
        monitor = null
        val s = server
        server = null
        state = State.STOPPED
        // closing waits for the database: not on the main thread
        if (s != null) {
            Thread({
                try {
                    s.close()
                } catch (e: Throwable) {
                    Log.w(TAG, "close: $e")
                }
            }, "qrmenu-stop").start()
        }
        releaseLocks()
        worker.quitSafely()
        changed()
        super.onDestroy()
    }

    // ---------------- notification (rule 1) ----------------

    private fun notificationParts(): Pair<String, String> {
        val tr = Tr(Prefs(this).lang)
        return when (state) {
            State.RUNNING -> {
                val host = hostStatus
                val ips = (host?.get("ip_addresses") as? List<*>)?.map { it.toString() } ?: Network.lanAddresses()
                val parts = ArrayList<String>()
                parts.add(if (ips.isEmpty()) tr("no_network") else "http://${ips.first()}:$PORT")
                if (host?.get("battery_low") == true) parts.add(tr("warn_battery", "pct" to host["battery_pct"]))
                if (host?.get("ip_changed") == true) parts.add(tr("alert_ip_title"))
                if (testApi) parts.add("TEST API")
                "QR Menu server chal raha hai" to parts.joinToString(" · ")
            }
            State.STARTING -> "QR Menu server shuru ho raha hai…" to (error ?: "")
            State.FAILED, State.STOPPED -> "QR Menu server band hai" to (error ?: "")
        }
    }

    private fun goForeground() {
        val (title, text) = notificationParts()
        val n = Notifications.server(this, title, text)
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(Notifications.SERVER_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(Notifications.SERVER_ID, n)
        }
    }

    private fun updateNotification() {
        val (title, text) = notificationParts()
        try {
            getSystemService(NotificationManager::class.java)?.notify(Notifications.SERVER_ID, Notifications.server(this, title, text))
        } catch (_: SecurityException) {
            // notifications not allowed
        }
    }

    // ---------------- locks (rule 2) ----------------

    @SuppressLint("WakelockTimeout") // held for as long as the server runs, released in onDestroy
    private fun acquireLocks() {
        if (wakeLock == null) {
            wakeLock = getSystemService(PowerManager::class.java)?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "QRMenu:server")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        }
        val wm = applicationContext.getSystemService(WifiManager::class.java) ?: return
        if (wifiLock == null) {
            // keeps the Wi-Fi radio fully on with the screen off
            @Suppress("DEPRECATION")
            wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "QRMenu:wifi")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        }
        if (lowLatencyLock == null && Build.VERSION.SDK_INT >= 29) {
            // lower latency while the screen is on (Android 10+)
            lowLatencyLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, "QRMenu:wifi-low-latency")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        }
    }

    private fun releaseLocks() {
        for (l in listOf(wifiLock, lowLatencyLock)) {
            try {
                if (l?.isHeld == true) l.release()
            } catch (_: Exception) {
                // already released
            }
        }
        wifiLock = null
        lowLatencyLock = null
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
            // already released
        }
        wakeLock = null
    }

    // ---------------- for the Server screen ----------------

    class Snapshot(
        val state: State,
        val error: String?,
        val ips: List<String>,
        val host: Map<String, Any?>?,
        val staff: List<String>,
        val customers: Int,
        val backups: List<Map<String, Any?>>,
        val testApi: Boolean,
        val startedAt: Long,
    )

    /** call from a background thread */
    fun snapshot(): Snapshot {
        val clients = server?.ctx?.hub?.clients?.toList().orEmpty()
        val staff = clients.filter { it.kind == "staff" }.map { "${it.role ?: "staff"} · ${it.deviceId ?: "-"}" }.sorted()
        val customers = clients.count { it.kind != "staff" }
        return Snapshot(state, error, Network.lanAddresses(), hostStatus, staff, customers, Backup.listFiles(Backup.backupsDir(qrDataDir)), testApi, startedAt)
    }

    private fun running(): QrMenuServer = server ?: throw IllegalStateException(Tr(Prefs(this).lang)("server_not_running"))

    /** a new backup now; returns its file name (background thread) */
    fun backupNow(): String {
        val s = running()
        return s.onDb { Backup.create(s.ctx, "manual") }["name"] as String
    }

    /** replace all data with a backup file (background thread) */
    fun restore(file: File): Map<String, Any?> {
        val s = running()
        return s.onDb { Backup.restore(s.ctx, file) }
    }

    fun verifyOwnerPin(pin: String): Boolean {
        val s = running()
        return s.onDb {
            s.ctx.db.all("SELECT pin_hash FROM users WHERE role = 'owner' AND active = 1 AND deleted_at IS NULL")
                .any { Crypto.verifyPin(pin, it["pin_hash"] as String) }
        }
    }

    /** the owner says the QR cards now carry the new IP (rule 7) */
    fun acceptCurrentIp() {
        Prefs(this).qrIp = Network.lanAddresses().firstOrNull()
        monitor?.refreshSoon()
    }

    companion object {
        const val TAG = "QRMenuHost"
        /** spec Section 8, rule 6 */
        const val PORT = 8080
        /** debug builds: adb shell am start-foreground-service -n com.ironicxsoft.qrmenu.host/.ServerService --ez test_api true */
        const val EXTRA_TEST_API = "test_api"

        @Volatile var instance: ServerService? = null
            private set

        private val listeners = CopyOnWriteArraySet<() -> Unit>()
        fun addListener(l: () -> Unit) = listeners.add(l)
        fun removeListener(l: () -> Unit) = listeners.remove(l)
        private fun changed() {
            for (l in listeners) {
                try {
                    l()
                } catch (e: Exception) {
                    Log.w(TAG, "listener: $e")
                }
            }
        }

        fun start(context: Context) {
            context.startForegroundService(Intent(context, ServerService::class.java))
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, ServerService::class.java))
        }
    }
}
