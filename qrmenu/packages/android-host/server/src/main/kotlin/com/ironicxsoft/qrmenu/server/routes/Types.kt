package com.ironicxsoft.qrmenu.server.routes

import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.CustomerAuth
import com.ironicxsoft.qrmenu.server.StaffAuth
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.asMap
import java.io.File

/** What a handler can set besides the JSON result (headers, status, raw bytes). */
class Reply {
    var status: Int? = null
    val headers = LinkedHashMap<String, String>()
    var raw: ByteArray? = null
    var rawFile: File? = null
    var contentType: String? = null
    var sent = false

    fun header(k: String, v: String): Reply { headers[k] = v; return this }
    fun type(t: String): Reply { contentType = t; return this }
    fun code(n: Int): Reply { status = n; return this }

    /** answer with these bytes instead of JSON (null = empty body) */
    fun send(bytes: ByteArray?) { raw = bytes; sent = true }

    fun sendFile(f: File) { rawFile = f; sent = true }
}

class HandlerArgs(
    val ctx: Ctx,
    val params: Map<String, String>,
    /** validated by the endpoint's schema before the handler runs */
    val query: JMap,
    val body: Any?,
    val staff: StaffAuth?,
    val customer: CustomerAuth?,
    /** X-Device-Id of the phone (or ip:<address> when missing) */
    val deviceId: String,
    val ip: String,
    val reply: Reply,
    private val headerOf: (String) -> String?,
) {
    fun header(name: String): String? = headerOf(name)
    val b: JMap get() = body.asMap()
    fun p(name: String): String = params[name] ?: error("missing path param $name")
    fun requireStaff(): StaffAuth = staff ?: error("staff auth missing")
    fun requireCustomer(): CustomerAuth = customer ?: error("customer auth missing")
}

typealias Handler = suspend (HandlerArgs) -> Any?
