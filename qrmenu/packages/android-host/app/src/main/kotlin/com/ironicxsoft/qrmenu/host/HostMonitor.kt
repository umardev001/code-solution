package com.ironicxsoft.qrmenu.host

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.util.Log
import com.ironicxsoft.qrmenu.server.Emit
import com.ironicxsoft.qrmenu.server.QrMenuServer
import com.ironicxsoft.qrmenu.server.repo.SettingsRepo

/**
 * Watches the server phone's battery and network and tells every staff screen
 * (host.status event, spec Section 8 rules 7 and 8):
 *   - battery below 20% and not charging
 *   - the phone's IP is not the one on the QR cards any more
 *   - no Wi-Fi (and no hotspot)
 */
class HostMonitor(
    private val context: Context,
    private val server: QrMenuServer,
    private val handler: Handler,
    private val onChange: (Map<String, Any?>) -> Unit,
) {
    private val prefs = Prefs(context)
    @Volatile private var stopped = false
    private var batteryPct: Int? = null
    private var charging = false
    private var wasLow = false
    private var wasIpChanged = false

    private val batteryReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) {
            val level = i.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
            val scale = i.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
            if (level >= 0 && scale > 0) batteryPct = (level * 100 / scale).coerceIn(0, 100)
            val plugged = i.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0)
            val status = i.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
            charging = plugged != 0 || status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
            refresh()
        }
    }

    private val netCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: android.net.Network) = refreshSoon()
        override fun onLost(network: android.net.Network) = refreshSoon()
        override fun onLinkPropertiesChanged(network: android.net.Network, linkProperties: LinkProperties) = refreshSoon()
    }

    private val refreshTask = Runnable { refresh() }

    /** hotspot changes and some OEM network switches send no callback: look every 30 s too */
    private val poll = object : Runnable {
        override fun run() {
            refresh()
            if (!stopped) handler.postDelayed(this, POLL_MS)
        }
    }

    fun start() {
        val filter = IntentFilter(Intent.ACTION_BATTERY_CHANGED)
        if (Build.VERSION.SDK_INT >= 33) {
            context.registerReceiver(batteryReceiver, filter, null, handler, Context.RECEIVER_NOT_EXPORTED)
        } else {
            context.registerReceiver(batteryReceiver, filter, null, handler)
        }
        try {
            val request = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build()
            context.getSystemService(ConnectivityManager::class.java)?.registerNetworkCallback(request, netCallback, handler)
        } catch (e: Exception) {
            Log.w(ServerService.TAG, "network callback: $e")
        }
        handler.post(poll)
    }

    fun stop() {
        stopped = true
        handler.removeCallbacks(poll)
        handler.removeCallbacks(refreshTask)
        try {
            context.unregisterReceiver(batteryReceiver)
        } catch (_: Exception) {
            // not registered
        }
        try {
            context.getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(netCallback)
        } catch (_: Exception) {
            // not registered
        }
    }

    /** a network change takes a moment to get its address */
    fun refreshSoon() {
        handler.removeCallbacks(refreshTask)
        handler.postDelayed(refreshTask, 1500)
    }

    /** the address on the QR cards: settings.server_url when the owner set one, else the IP saved at setup */
    private fun qrAddress(primary: String?): String? {
        val url = try {
            server.onDb { SettingsRepo.row(server.ctx.db)["server_url"] as? String }
        } catch (_: Exception) {
            null
        }
        if (!url.isNullOrBlank()) {
            val host = try {
                Uri.parse(url.trim()).host
            } catch (_: Exception) {
                null
            }
            // a name such as qrmenu.local does not change with the IP
            return if (host != null && IPV4.matches(host)) host else null
        }
        if (prefs.qrIp == null && primary != null) prefs.qrIp = primary
        return prefs.qrIp
    }

    fun refresh() {
        if (stopped) return
        val ips = Network.lanAddresses()
        val primary = ips.firstOrNull()
        val qrIp = qrAddress(primary)
        val ipChanged = primary != null && qrIp != null && primary != qrIp
        val pct = batteryPct
        val low = pct != null && pct < LOW_BATTERY_PCT && !charging
        val status = linkedMapOf<String, Any?>(
            "platform" to "android",
            "battery_pct" to pct?.toLong(),
            "charging" to charging,
            "battery_low" to low,
            "ip_addresses" to ips,
            "ip_changed" to ipChanged,
            "previous_ip" to if (ipChanged) qrIp else null,
            "wifi_connected" to ips.isNotEmpty(),
            "updated_at" to System.currentTimeMillis(),
        )
        try {
            server.onDb { Emit.hostStatus(server.ctx, status) }
        } catch (e: Exception) {
            Log.w(ServerService.TAG, "host status: $e")
            return
        }
        val tr = Tr(prefs.lang)
        if (low && !wasLow) Notifications.alert(context, "battery", tr("alert_battery_title", "pct" to pct), tr("warn_battery", "pct" to pct))
        if (!low && wasLow) Notifications.cancelAlert(context, "battery")
        if (ipChanged && !wasIpChanged) Notifications.alert(context, "ip", tr("alert_ip_title"), tr("warn_ip", "old" to qrIp, "ip" to primary))
        if (!ipChanged && wasIpChanged) Notifications.cancelAlert(context, "ip")
        wasLow = low
        wasIpChanged = ipChanged
        onChange(status)
    }

    companion object {
        /** spec Section 8, rule 8 */
        const val LOW_BATTERY_PCT = 20
        private const val POLL_MS = 30_000L
        private val IPV4 = Regex("^\\d{1,3}(\\.\\d{1,3}){3}$")
    }
}
