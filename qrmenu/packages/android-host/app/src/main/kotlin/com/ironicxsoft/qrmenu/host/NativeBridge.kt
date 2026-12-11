package com.ironicxsoft.qrmenu.host

import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject

/**
 * window.QRMenuNative for the web screens inside the app (same names as the Staff app's
 * bridge, see packages/web/src/lib/sound.ts). Only our own pages on 127.0.0.1 are loaded.
 */
class NativeBridge(private val activity: MainActivity) {
    @JavascriptInterface
    fun vibrate(patternJson: String) {
        val pattern = try {
            val a = JSONArray(patternJson)
            LongArray(a.length()) { a.optLong(it, 0).coerceIn(0, 5000) }
        } catch (_: Exception) {
            longArrayOf(200)
        }
        if (pattern.isEmpty()) return
        val vibrator = if (Build.VERSION.SDK_INT >= 31) {
            activity.getSystemService(VibratorManager::class.java)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            activity.getSystemService(Vibrator::class.java)
        } ?: return
        // the web pattern starts with "on"; Android's starts with "off"
        vibrator.vibrate(VibrationEffect.createWaveform(longArrayOf(0) + pattern, -1))
    }

    @JavascriptInterface
    fun notify(title: String, body: String) {
        Notifications.alert(activity, null, title.take(100), body.take(300))
    }

    @JavascriptInterface
    fun appVersion(): String = BuildConfig.VERSION_NAME

    /** a download from the web (backup, CSV report): saved and offered for sharing */
    @JavascriptInterface
    fun saveFile(name: String, mime: String, base64: String): String = activity.saveExport(name, mime, base64)

    /** paired Bluetooth devices for Admin > Printers: [{"name": "...", "address": "AA:BB:..."}] */
    @JavascriptInterface
    fun bluetoothPrinters(): String {
        if (!AndroidPlatform.hasBluetoothPermission(activity)) activity.runOnUiThread { activity.askBluetoothPermission() }
        val out = JSONArray()
        for ((name, address) in AndroidPlatform.pairedDevices(activity)) out.put(JSONObject().put("name", name).put("address", address))
        return out.toString()
    }
}
