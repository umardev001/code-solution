package com.ironicxsoft.qrmenu.host

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent

object Notifications {
    const val SERVER_CHANNEL = "server"
    const val ALERT_CHANNEL = "alerts"
    const val SERVER_ID = 1
    private const val ALERT_BASE_ID = 100
    @Volatile private var nextAlertId = ALERT_BASE_ID

    fun createChannels(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        val server = NotificationChannel(SERVER_CHANNEL, "Server", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shows while the QR Menu server is running"
            setShowBadge(false)
        }
        val alerts = NotificationChannel(ALERT_CHANNEL, "Alerts", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Battery low, IP address changed, new orders and calls"
            enableVibration(true)
        }
        nm.createNotificationChannel(server)
        nm.createNotificationChannel(alerts)
    }

    private fun openApp(context: Context): PendingIntent {
        val i = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
        return PendingIntent.getActivity(context, 0, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** the persistent notification of the foreground service (spec Section 8, rule 1) */
    fun server(context: Context, title: String, text: String): Notification =
        Notification.Builder(context, SERVER_CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_server)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setOngoing(true)
            .setShowWhen(false)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setContentIntent(openApp(context))
            .apply { if (android.os.Build.VERSION.SDK_INT >= 31) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE) }
            .build()

    /** a one-off alert; the same key replaces the earlier alert of that kind */
    fun alert(context: Context, key: String?, title: String, text: String) {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        val n = Notification.Builder(context, ALERT_CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_server)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setAutoCancel(true)
            .setContentIntent(openApp(context))
            .build()
        val id = if (key != null) ALERT_BASE_ID + (key.hashCode() and 0xff) else 1000 + (nextAlertId++ % 1000)
        try {
            nm.notify(id, n)
        } catch (_: SecurityException) {
            // notifications not allowed (Android 13+): the Server screen shows the warning
        }
    }

    fun cancelAlert(context: Context, key: String) {
        context.getSystemService(NotificationManager::class.java)?.cancel(ALERT_BASE_ID + (key.hashCode() and 0xff))
    }
}
