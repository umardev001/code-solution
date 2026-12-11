package com.ironicxsoft.qrmenu.server.core

/** Small business rules shared with the web UI (packages/shared/src/menu-helpers.ts). */
object Rules {
    const val MAX_ITEMS_PER_ORDER = 30
    val ACTIVE_ORDER_STATUSES = listOf("pending_approval", "new", "preparing", "ready")
    val BILLABLE_ORDER_STATUSES = listOf("new", "preparing", "ready", "served")
    val KITCHEN_STATUSES = listOf("new", "preparing", "ready")

    fun canTransition(from: String, to: String): Boolean = Contract.statusTransitions[from]?.contains(to) == true

    /** cashier can cancel until "new", after "preparing" only manager/owner */
    fun canCancel(role: String, status: String): Boolean = when (status) {
        "pending_approval", "new" -> role == "owner" || role == "manager" || role == "cashier"
        "preparing", "ready" -> role == "owner" || role == "manager"
        else -> false
    }

    private fun escapeWifi(v: String) = v.replace(Regex("([\\\\;,:\"])"), "\\\\$1")

    /** WIFI:T:WPA;S:<name>;P:<password>;; */
    fun wifiQrString(ssid: String, password: String, type: String): String? {
        if (ssid.isBlank()) return null
        if (type == "nopass" || password.isEmpty()) return "WIFI:T:nopass;S:${escapeWifi(ssid)};;"
        return "WIFI:T:$type;S:${escapeWifi(ssid)};P:${escapeWifi(password)};;"
    }

    /** http://192.168.1.10/t/5?k=<qr_token> */
    fun menuUrl(serverUrl: String, tableLabel: String, qrToken: String): String {
        val base = serverUrl.replace(Regex("/+$"), "")
        return "$base/t/${encodeURIComponent(tableLabel)}?k=${encodeURIComponent(qrToken)}"
    }

    fun pickLang(en: String, ur: String?, lang: String): String = if (lang == "ur" && !ur.isNullOrBlank()) ur else en
}

/** JavaScript encodeURIComponent */
fun encodeURIComponent(s: String): String {
    val sb = StringBuilder()
    for (b in s.toByteArray(Charsets.UTF_8)) {
        val c = b.toInt() and 0xff
        val ch = c.toChar()
        if (c < 128 && (ch.isLetterOrDigit() || ch in "-_.!~*'()")) sb.append(ch)
        else sb.append('%').append("0123456789ABCDEF"[c shr 4]).append("0123456789ABCDEF"[c and 15])
    }
    return sb.toString()
}

/** "2" before "10", like localeCompare(..., { numeric: true }) */
fun naturalCompare(a: String, b: String): Int {
    val re = Regex("\\d+|\\D+")
    val pa = re.findAll(a).map { it.value }.toList()
    val pb = re.findAll(b).map { it.value }.toList()
    for (i in 0 until minOf(pa.size, pb.size)) {
        val x = pa[i]
        val y = pb[i]
        val c = if (x[0].isDigit() && y[0].isDigit()) {
            val n = x.trimStart('0').length.compareTo(y.trimStart('0').length)
            if (n != 0) n else x.trimStart('0').compareTo(y.trimStart('0'))
        } else {
            x.compareTo(y, ignoreCase = true)
        }
        if (c != 0) return c
    }
    val n = pa.size.compareTo(pb.size)
    return if (n != 0) n else a.compareTo(b)
}

/** JavaScript String.prototype.slice(0, n) on UTF-16 units, safe for short strings */
fun String.take80(n: Int = 80): String = if (length <= n) this else substring(0, n)
