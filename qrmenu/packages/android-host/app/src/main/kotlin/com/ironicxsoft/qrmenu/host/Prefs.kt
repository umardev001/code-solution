package com.ironicxsoft.qrmenu.host

import android.content.Context
import java.util.Locale

/** Small settings of the host app itself (the restaurant data lives in the server's database). */
class Prefs(context: Context) {
    private val sp = context.applicationContext.getSharedPreferences("qrmenu-host", Context.MODE_PRIVATE)

    /** the owner wants the server on: it starts again after a restart (spec Section 8, rule 5) */
    var serverWanted: Boolean
        get() = sp.getBoolean("server_wanted", true)
        set(v) = sp.edit().putBoolean("server_wanted", v).apply()

    var autostart: Boolean
        get() = sp.getBoolean("autostart", true)
        set(v) = sp.edit().putBoolean("autostart", v).apply()

    /** the IP address printed on the QR cards (rule 7: warn when the phone's IP changes) */
    var qrIp: String?
        get() = sp.getString("qr_ip", null)
        set(v) = sp.edit().putString("qr_ip", v).apply()

    /** language of the native screens: "en" or "ur" */
    var lang: String
        get() = sp.getString("lang", null) ?: if (Locale.getDefault().language == "ur") "ur" else "en"
        set(v) = sp.edit().putString("lang", v).apply()

    var firstRunDone: Boolean
        get() = sp.getBoolean("first_run_done", false)
        set(v) = sp.edit().putBoolean("first_run_done", v).apply()

    /** debug builds only: the /api/v1/__test__ endpoints for the contract tests */
    var testApi: Boolean
        get() = sp.getBoolean("test_api", false)
        set(v) = sp.edit().putBoolean("test_api", v).apply()

    /** the phone-setup checklist (rule 4), ticked by the owner */
    fun checkDone(key: String): Boolean = sp.getBoolean("check_$key", false)
    fun setCheckDone(key: String, done: Boolean) = sp.edit().putBoolean("check_$key", done).apply()
}
