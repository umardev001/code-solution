package com.ironicxsoft.qrmenu.host

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings

/**
 * Spec Section 8, rules 3 and 4: Chinese-brand phones (Xiaomi, Oppo, Vivo, Realme, Infinix...)
 * kill background apps unless the owner switches on autostart and turns off battery saving
 * for the app. These open the right settings screen where we know it.
 */
object PhoneSetup {
    val brand: String = "${Build.MANUFACTURER} ${Build.MODEL}".trim()
    private val maker = Build.MANUFACTURER.lowercase()

    /** brands with their own autostart switch */
    val hasAutostartSetting: Boolean = listOf(
        "xiaomi", "redmi", "poco", "oppo", "realme", "oneplus", "vivo", "iqoo", "infinix", "tecno", "itel",
        "huawei", "honor", "asus", "letv", "meizu",
    ).any { maker.contains(it) }

    private val AUTOSTART = listOf(
        "com.miui.securitycenter" to "com.miui.permcenter.autostart.AutoStartManagementActivity",
        "com.coloros.safecenter" to "com.coloros.safecenter.permission.startup.StartupAppListActivity",
        "com.coloros.safecenter" to "com.coloros.safecenter.startupapp.StartupAppListActivity",
        "com.oplus.safecenter" to "com.oplus.safecenter.permission.startup.StartupAppListActivity",
        "com.oppo.safe" to "com.oppo.safe.permission.startup.StartupAppListActivity",
        "com.vivo.permissionmanager" to "com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
        "com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity",
        "com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager",
        "com.transsion.phonemaster" to "com.cyin.himgr.autostart.AutoStartActivity",
        "com.huawei.systemmanager" to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
        "com.huawei.systemmanager" to "com.huawei.systemmanager.optimize.process.ProtectActivity",
        "com.hihonor.systemmanager" to "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
        "com.oneplus.security" to "com.oneplus.security.chainlaunch.view.ChainLaunchAppListActivity",
        "com.asus.mobilemanager" to "com.asus.mobilemanager.autostart.AutoStartActivity",
        "com.meizu.safe" to "com.meizu.safe.permission.SmartBGActivity",
        "com.letv.android.letvsafe" to "com.letv.android.letvsafe.AutobootManageActivity",
    )

    fun ignoringBatteryOptimizations(activity: Activity): Boolean =
        activity.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(activity.packageName) == true

    /** rule 3: the system dialog "Let app always run in background?" */
    fun askBatteryExemption(activity: Activity) {
        if (ignoringBatteryOptimizations(activity)) return
        @Suppress("BatteryLife") // a server must run all day: this is the documented exemption case
        val ask = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${activity.packageName}"))
        if (!tryStart(activity, ask)) tryStart(activity, Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
    }

    fun openAutostart(activity: Activity) {
        for ((pkg, cls) in AUTOSTART) {
            if (tryStart(activity, Intent().setComponent(ComponentName(pkg, cls)))) return
        }
        openAppDetails(activity)
    }

    fun openAppDetails(activity: Activity) {
        tryStart(activity, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${activity.packageName}")))
    }

    fun openNotificationSettings(activity: Activity) {
        val i = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
        if (!tryStart(activity, i)) openAppDetails(activity)
    }

    fun openBluetoothSettings(activity: Activity) {
        tryStart(activity, Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
    }

    private fun tryStart(activity: Activity, intent: Intent): Boolean = try {
        activity.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
    } catch (_: Exception) {
        // ActivityNotFoundException, or SecurityException for a non-exported OEM screen
        false
    }
}
