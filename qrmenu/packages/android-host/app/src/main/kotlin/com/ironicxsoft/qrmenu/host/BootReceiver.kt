package com.ironicxsoft.qrmenu.host

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/** Spec Section 8, rule 5: the server starts by itself after the phone restarts (or the app updates). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED && !action.endsWith(".QUICKBOOT_POWERON")) return
        val prefs = Prefs(context)
        if (!prefs.autostart || !prefs.serverWanted) return
        try {
            ServerService.start(context)
        } catch (e: Exception) {
            // Android refused to start it from the background: the owner opens the app once
            Log.e(ServerService.TAG, "autostart after $action failed", e)
            Notifications.alert(context, "autostart", "QR Menu server did not start", "Open QR Menu Server once to start it.")
        }
    }
}
