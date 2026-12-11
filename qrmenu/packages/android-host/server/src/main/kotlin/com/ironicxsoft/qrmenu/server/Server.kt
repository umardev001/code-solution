package com.ironicxsoft.qrmenu.server

import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.Contract
import com.ironicxsoft.qrmenu.server.core.Crypto
import com.ironicxsoft.qrmenu.server.core.Endpoint
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.Limits
import com.ironicxsoft.qrmenu.server.core.Validator
import com.ironicxsoft.qrmenu.server.core.asList
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import com.ironicxsoft.qrmenu.server.print.PrintQueue
import com.ironicxsoft.qrmenu.server.repo.Misc
import com.ironicxsoft.qrmenu.server.repo.Tables
import com.ironicxsoft.qrmenu.server.routes.AdminRoutes
import com.ironicxsoft.qrmenu.server.routes.BillingRoutes
import com.ironicxsoft.qrmenu.server.routes.Handler
import com.ironicxsoft.qrmenu.server.routes.HandlerArgs
import com.ironicxsoft.qrmenu.server.routes.PrintingRoutes
import com.ironicxsoft.qrmenu.server.routes.PublicRoutes
import com.ironicxsoft.qrmenu.server.routes.Reply
import com.ironicxsoft.qrmenu.server.routes.StaffRoutes
import com.ironicxsoft.qrmenu.server.routes.SystemRoutes
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.OutgoingContent
import io.ktor.http.withCharset
import io.ktor.server.application.Application
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.request.receiveChannel
import io.ktor.server.request.uri
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.response.respondBytes
import io.ktor.server.response.respondFile
import io.ktor.server.response.respondText
import io.ktor.server.routing.RoutingCall
import io.ktor.server.routing.get
import io.ktor.server.routing.method
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import io.ktor.server.websocket.WebSockets
import io.ktor.server.websocket.pingPeriod
import io.ktor.server.websocket.timeout
import io.ktor.server.websocket.webSocket
import io.ktor.utils.io.ByteReadChannel
import io.ktor.utils.io.readAvailable
import io.ktor.websocket.CloseReason
import io.ktor.websocket.Frame
import io.ktor.websocket.close
import io.ktor.websocket.readText
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExecutorCoroutineDispatcher
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.sqlite.SQLiteErrorCode
import org.sqlite.SQLiteException
import java.io.File
import java.util.concurrent.Executors
import kotlin.time.Duration.Companion.seconds

/**
 * Version A server (spec Section 8): the same HTTP + WebSocket contract as the PC server,
 * on Ktor CIO. Routes are generated from the shared contract table (contract.json), so every
 * endpoint gets the same auth, role check and validation as packages/server-node.
 */
class QrMenuServer(val config: ServerConfig, platform: Platform) {
    val ctx: Ctx
    private val dispatcher: ExecutorCoroutineDispatcher
    private val scope: CoroutineScope
    private var engine: EmbeddedServer<*, *>? = null
    private val timers = ArrayList<Job>()
    @Volatile private var closed = false

    /** print a line to the log (Android: Logcat) */
    var log: (String) -> Unit = { System.err.println(it) }

    init {
        val clock = Clock()
        val uploadsDir = File(config.dataDir, "uploads")
        val db = com.ironicxsoft.qrmenu.server.core.Db.open(if (config.inMemory) null else config.dataDir)
        try {
            Backup.beforeUpdate(db, config, uploadsDir, clock.now())
            com.ironicxsoft.qrmenu.server.core.Migrations.migrate(db)
        } catch (e: Exception) {
            db.close()
            throw e
        }
        Backup.writeAppVersion(config)
        dispatcher = Executors.newSingleThreadExecutor { r -> Thread(r, "qrmenu-db").apply { isDaemon = true } }.asCoroutineDispatcher()
        scope = CoroutineScope(SupervisorJob() + dispatcher)
        ctx = Ctx(db, clock, config, Crypto.loadSecret(if (config.inMemory) null else config.dataDir), Hub(clock), platform, dispatcher)
        ctx.printer = PrintQueue(ctx)
        runBlocking(dispatcher) { License.touch(ctx) }
        val created = runBlocking(dispatcher) { Seed.ensureOwner(ctx) }
        if (created && config.logger) log("[qrmenu] First start: created user \"Owner\" with PIN 1234. Change it in Admin > Staff.")
    }

    companion object {
        private val HANDLERS: Map<String, Handler> by lazy {
            PublicRoutes.handlers + StaffRoutes.handlers + BillingRoutes.handlers + PrintingRoutes.handlers + AdminRoutes.handlers + SystemRoutes.handlers + Support.handlers
        }
        private const val JSON_LIMIT = 64 * 1024L
        private val DEVICE_ID = Regex("^[A-Za-z0-9_-]{8,64}$")
        private val IMAGE_TYPES = setOf("image/jpeg", "image/png", "image/webp")
        private val FILE_TYPES = setOf("application/octet-stream", "application/zip", "application/x-zip-compressed")
        private val JSON_TYPE = ContentType.Application.Json.withCharset(Charsets.UTF_8)

        val MIME = mapOf(
            "html" to "text/html; charset=utf-8", "js" to "text/javascript; charset=utf-8", "mjs" to "text/javascript; charset=utf-8",
            "css" to "text/css; charset=utf-8", "json" to "application/json; charset=utf-8", "webmanifest" to "application/manifest+json",
            "svg" to "image/svg+xml", "png" to "image/png", "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "webp" to "image/webp",
            "ico" to "image/x-icon", "woff2" to "font/woff2", "woff" to "font/woff", "ttf" to "font/ttf", "txt" to "text/plain; charset=utf-8",
            "map" to "application/json; charset=utf-8", "wasm" to "application/wasm", "mp3" to "audio/mpeg", "wav" to "audio/wav",
        )

        fun mimeOf(path: String) = MIME[path.substringAfterLast('.', "").lowercase()] ?: "application/octet-stream"

        fun errorBody(code: String, message: String, details: Any? = null): String {
            val e = obj("code" to code, "message" to message)
            if (details != null) e["details"] = details
            return JsonIO.stringify(obj("error" to e))
        }
    }

    // ---------------- auth ----------------

    private fun staffFromToken(token: String): StaffAuth {
        val p = Crypto.verifyToken(ctx.secret, token, ctx.clock.now())
        if (p["typ"] != "staff") throw ApiError("UNAUTHORIZED", "Staff login required")
        val user = Misc.getUserRow(ctx.db, p.str("uid"))
        if (user == null || user.long("active") != 1L || user.long("token_version") != p.long("tv")) {
            throw ApiError("UNAUTHORIZED", "Your login has ended. Please log in again.")
        }
        return StaffAuth(user.str("id"), user.str("name"), user.str("role"), p.long("exp"), user.long("pin_is_default") == 1L)
    }

    /** Customer token -> table + session. A closed session makes the token useless (spec Section 11). */
    private fun customerFromToken(token: String): CustomerAuth {
        val p = Crypto.verifyToken(ctx.secret, token, ctx.clock.now())
        if (p["typ"] != "cust") throw ApiError("UNAUTHORIZED", "Scan the table QR code first")
        val table = Tables.getTableRow(ctx.db, p.str("tid")) ?: throw ApiError("SESSION_CLOSED", "This table no longer exists. Please scan the QR again.")
        var session: Map<String, Any?>? = null
        var tableNow = table
        val sid = p.strOrNull("sid")
        if (sid != null) {
            session = Tables.getSessionRow(ctx.db, sid)
            // table merged into another one: the phones follow the session they were merged into
            var hops = 0
            while (session != null && session["status"] == "closed" && session["merged_into"] != null && hops < 5) {
                session = Tables.getSessionRow(ctx.db, session.str("merged_into"))
                hops++
            }
            if (session == null || session["status"] == "closed") throw ApiError("SESSION_CLOSED", "This table session has ended. Please scan the QR again.")
            // table transferred: the session (and the phones) moved to another table
            val st = session.strOrNull("table_id")
            if (st != null && st != table["id"]) tableNow = Tables.getTableRow(ctx.db, st) ?: table
        } else {
            if (Tables.sessionClosedSince(ctx.db, table.str("id"), p.long("iat"))) throw ApiError("SESSION_CLOSED", "This table session has ended. Please scan the QR again.")
            val current = table.strOrNull("current_session_id")?.let { Tables.getSessionRow(ctx.db, it) }
            if (current != null && current["status"] != "closed") session = current
        }
        return CustomerAuth(tableNow, session, p)
    }

    private fun authenticate(ep: Endpoint, authorization: String?): Pair<StaffAuth?, CustomerAuth?> {
        if (ep.auth == "none") return null to null
        val token = Crypto.bearer(authorization)
            ?: throw ApiError("UNAUTHORIZED", if (ep.auth == "staff") "Staff login required" else "Scan the table QR code first")
        if (ep.auth == "staff") {
            val staff = staffFromToken(token)
            if (ep.permissions.isNotEmpty() && ep.permissions.none { Contract.can(staff.role, it) }) {
                throw ApiError("FORBIDDEN", "Your role is not allowed to do this")
            }
            return staff to null
        }
        return null to customerFromToken(token)
    }

    // ---------------- validation: the zod refinements JSON Schema cannot say ----------------

    private val ISO_DATE = Regex("^\\d{4}-\\d{2}-\\d{2}$")

    private fun realDate(s: String): Boolean = try {
        val (y, m, d) = s.split('-').map { it.toInt() }
        java.time.LocalDate.of(y, m, d)
        true
    } catch (_: Exception) {
        false
    }

    private fun refinements(ep: Endpoint, where: String, v: JMap): List<Pair<String, String>> {
        val out = ArrayList<Pair<String, String>>()
        if (where == "query" && (ep.id.startsWith("report") || ep.id == "adminAudit")) {
            for (k in listOf("from", "to")) {
                val s = v.strOrNull(k) ?: continue
                if (ISO_DATE.matches(s) && !realDate(s)) out.add(k to "not a real date")
            }
        }
        if (where != "body") return out
        when (ep.id) {
            "adminPrinterCreate" -> PrintingRoutes.printerAddressProblem(v.str("connection"), v.str("address"))?.let { out.add("address" to it) }
            "setupComplete" -> {
                if (v["owner_pin"] == "1234") out.add("owner_pin" to "Choose a PIN other than 1234")
                v["printers"].asList().forEachIndexed { i, p ->
                    val m = p.asMap()
                    PrintingRoutes.printerAddressProblem(m.str("connection"), m.str("address"))?.let { out.add("printers.$i.address" to it) }
                }
            }
            "billCreate" -> {
                val d = v["discount"]
                if (d is Map<*, *> && d["type"] == "percent" && ((d["value"] as? Number)?.toLong() ?: 0) > 10000) out.add("discount.value" to "Percent discount is at most 100%")
            }
            "paymentCreate" -> if (v.long("amount") <= 0) out.add("amount" to "Amount must be more than 0")
        }
        return out
    }

    private fun parseWith(ep: Endpoint, schema: JMap, data: Any?, where: String, coerce: Boolean): Any? {
        val clean = Validator.validate(schema, data, where, coerce)
        val extra = refinements(ep, where, clean.asMap())
        if (extra.isNotEmpty()) {
            throw ApiError("VALIDATION_ERROR", "Invalid $where", obj("where" to where, "issues" to extra.map { obj("path" to it.first, "message" to it.second) }))
        }
        return clean
    }

    // ---------------- request bodies ----------------

    private class TooLarge : Exception()

    private suspend fun readLimited(ch: ByteReadChannel, limit: Long): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(16 * 1024)
        var total = 0L
        while (true) {
            val n = ch.readAvailable(buf, 0, buf.size)
            if (n < 0) break
            if (n == 0) { if (ch.isClosedForRead) break else continue }
            total += n
            if (total > limit) throw TooLarge()
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }

    private suspend fun readToFile(ch: ByteReadChannel, limit: Long, f: File) {
        f.outputStream().buffered().use { o ->
            val buf = ByteArray(64 * 1024)
            var total = 0L
            while (true) {
                val n = ch.readAvailable(buf, 0, buf.size)
                if (n < 0) break
                if (n == 0) { if (ch.isClosedForRead) break else continue }
                total += n
                if (total > limit) throw TooLarge()
                o.write(buf, 0, n)
            }
        }
    }

    /** what a body parser made of the request: like Fastify's content-type parsers */
    private class Body(val value: Any?, val tempFile: File? = null)

    private suspend fun readBody(call: ApplicationCall, ep: Endpoint): Body {
        val rawType = call.request.headers[HttpHeaders.ContentType]
        val length = call.request.headers[HttpHeaders.ContentLength]?.toLongOrNull()
        val chunked = call.request.headers[HttpHeaders.TransferEncoding] != null
        val hasBody = (length != null && length > 0) || chunked
        if (rawType == null || !hasBody) {
            if (rawType != null && rawType.substringBefore(';').trim().lowercase() == "application/json" && length == 0L) {
                throw ApiError("VALIDATION_ERROR", "Body cannot be empty when content-type is set to 'application/json'")
            }
            return Body(null)
        }
        val type = rawType.substringBefore(';').trim().lowercase()
        val ch = call.receiveChannel()
        when {
            type == "application/json" || type.endsWith("+json") -> {
                val limit = JSON_LIMIT
                if (length != null && length > limit) throw TooLarge()
                val bytes = readLimited(ch, limit)
                if (bytes.isEmpty()) throw ApiError("VALIDATION_ERROR", "Body cannot be empty when content-type is set to 'application/json'")
                val parsed = try { JsonIO.parse(String(bytes, Charsets.UTF_8)) } catch (_: Exception) {
                    throw ApiError("VALIDATION_ERROR", "Body is not valid JSON")
                }
                return Body(parsed)
            }
            type == "text/plain" -> {
                if (length != null && length > JSON_LIMIT) throw TooLarge()
                return Body(String(readLimited(ch, JSON_LIMIT), Charsets.UTF_8))
            }
            type in IMAGE_TYPES -> {
                val limit = Limits.imageMaxBytes
                if (length != null && length > limit) throw TooLarge()
                return Body(readLimited(ch, limit))
            }
            type in FILE_TYPES -> {
                val limit = Backup.MAX_BYTES
                if (length != null && length > limit) throw TooLarge()
                if (ep.bodyKind == "file") {
                    config.dataDir.mkdirs()
                    val f = File.createTempFile(".upload-", ".tmp", config.dataDir)
                    try {
                        readToFile(ch, limit, f)
                    } catch (e: Throwable) {
                        f.delete()
                        throw e
                    }
                    return Body(f, f)
                }
                return Body(readLimited(ch, minOf(limit, 8L * 1024 * 1024)))
            }
            else -> throw ApiError("UNSUPPORTED_MEDIA_TYPE", "Unsupported content type")
        }
    }

    // ---------------- responses ----------------

    private suspend fun sendError(call: ApplicationCall, e: Throwable, ep: Endpoint? = null) {
        val (status, text) = when {
            e is ApiError -> e.status to errorBody(e.code, e.message, e.details)
            e is TooLarge -> 413 to errorBody("PAYLOAD_TOO_LARGE", "Request body too large")
            isUniqueViolation(e) -> 409 to errorBody("CONFLICT", "Already exists")
            else -> {
                log("[qrmenu] ${call.request.httpMethod.value} ${call.request.uri} failed: ${e.stackTraceToString()}")
                val where = if (ep != null) "${ep.method} ${Contract.apiPrefix}${ep.path}" else "${call.request.httpMethod.value} ${call.request.path()}"
                logError(ctx, where, e)
                500 to errorBody("INTERNAL", "Something went wrong on the server")
            }
        }
        call.respondText(text, JSON_TYPE, HttpStatusCode.fromValue(status))
    }

    private fun isUniqueViolation(e: Throwable): Boolean {
        var c: Throwable? = e
        while (c != null) {
            if (c is SQLiteException && c.resultCode == SQLiteErrorCode.SQLITE_CONSTRAINT_UNIQUE) return true
            c = c.cause
        }
        return false
    }

    private suspend fun handle(call: RoutingCall, ep: Endpoint, handler: Handler) {
        var temp: File? = null
        try {
            val body = readBody(call, ep)
            temp = body.tempFile
            val reply = Reply()
            val headers = call.request.headers
            val ip = call.request.local.remoteAddress
            val result = withContext(dispatcher) {
                val (staff, customer) = authenticate(ep, headers[HttpHeaders.Authorization])
                val params = LinkedHashMap<String, String>()
                for (name in call.parameters.names()) {
                    val v = call.parameters[name] ?: ""
                    if (v.isEmpty() || v.length > 64) throw ApiError("VALIDATION_ERROR", "Invalid $name")
                    params[name] = v
                }
                val query: JMap = if (ep.query != null) {
                    val raw = LinkedHashMap<String, Any?>()
                    for (name in call.request.queryParameters.names()) raw[name] = call.request.queryParameters[name]
                    parseWith(ep, ep.query, raw, "query", true).asMap()
                } else emptyMap()
                val value: Any? = when (ep.bodyKind) {
                    "image" -> body.value as? ByteArray ?: throw ApiError("UNSUPPORTED_MEDIA_TYPE", "Send the image as image/jpeg, image/png or image/webp")
                    "file" -> body.value as? File ?: throw ApiError("UNSUPPORTED_MEDIA_TYPE", "Send the file as application/octet-stream")
                    else -> if (ep.body != null) parseWith(ep, ep.body, body.value ?: emptyMap<String, Any?>(), "body", false) else null
                }
                val rawDevice = headers[Contract.deviceIdHeader]
                val deviceId = if (rawDevice != null && DEVICE_ID.matches(rawDevice)) rawDevice else "ip:$ip"
                handler(HandlerArgs(ctx, params, query, value, staff, customer, deviceId, ip, reply) { headers[it] })
            }
            // the Staff app's connect page (another origin) checks servers with /ping
            if (ep.id == "ping") call.response.header(HttpHeaders.AccessControlAllowOrigin, "*")
            for ((k, v) in reply.headers) call.response.header(k, v)
            if (reply.sent) {
                val status = HttpStatusCode.fromValue(reply.status ?: ep.status)
                val type = reply.contentType?.let { ContentType.parse(it) }
                val file = reply.rawFile
                when {
                    file != null -> {
                        call.response.status(status)
                        call.respondFile(file)
                    }
                    reply.raw != null -> call.respondBytes(reply.raw!!, type, status)
                    else -> call.respond(status, EmptyContent(status))
                }
                return
            }
            call.respondText(JsonIO.stringify(result), JSON_TYPE, HttpStatusCode.fromValue(reply.status ?: ep.status))
        } catch (e: Throwable) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            sendError(call, e, ep)
        } finally {
            temp?.delete()
        }
    }

    private class EmptyContent(override val status: HttpStatusCode) : OutgoingContent.NoContent()

    // ---------------- static files ----------------

    private fun weakEtag(size: Long, mtime: Long) = "W/\"${size.toString(16)}-${mtime.toString(16)}\""

    private suspend fun serveUpload(call: ApplicationCall, rel: String) {
        val root = ctx.uploadsDir.canonicalFile
        val f = File(root, rel).canonicalFile
        if (!f.path.startsWith(root.path + File.separator) || !f.isFile) {
            call.respondText(errorBody("NOT_FOUND", "No route GET /uploads/$rel"), JSON_TYPE, HttpStatusCode.NotFound)
            return
        }
        val etag = weakEtag(f.length(), f.lastModified())
        call.response.header(HttpHeaders.ETag, etag)
        call.response.header(HttpHeaders.CacheControl, "public, max-age=604800")
        if (call.request.headers[HttpHeaders.IfNoneMatch] == etag) {
            call.respond(HttpStatusCode.NotModified, EmptyContent(HttpStatusCode.NotModified))
            return
        }
        call.respondBytes(f.readBytes(), ContentType.parse(mimeOf(f.name)), HttpStatusCode.OK)
    }

    private suspend fun serveWeb(call: ApplicationCall, path: String): Boolean {
        val web = config.web ?: return false
        val clean = path.trimStart('/')
        val bytes = if (clean.isEmpty() || clean.endsWith("/")) null else web.read(clean)
        if (bytes != null) {
            val cache = if (clean.startsWith("assets/")) "public, max-age=31536000, immutable" else "no-cache"
            call.response.header(HttpHeaders.CacheControl, cache)
            val stamp = web.stamp(clean)
            if (stamp > 0) {
                val etag = weakEtag(bytes.size.toLong(), stamp)
                call.response.header(HttpHeaders.ETag, etag)
                if (call.request.headers[HttpHeaders.IfNoneMatch] == etag) {
                    call.respond(HttpStatusCode.NotModified, EmptyContent(HttpStatusCode.NotModified))
                    return true
                }
            }
            call.respondBytes(bytes, ContentType.parse(mimeOf(clean)), HttpStatusCode.OK)
            return true
        }
        // single page app: every other GET shows index.html
        val index = web.read("index.html") ?: return false
        call.response.header(HttpHeaders.CacheControl, "no-cache")
        call.respondBytes(index, ContentType.parse("text/html; charset=utf-8"), HttpStatusCode.OK)
        return true
    }

    // ---------------- WebSocket ----------------

    private suspend fun openClient(params: io.ktor.http.Parameters, ip: String): HubClient = withContext(dispatcher) {
        val staffToken = params["token"]
        val sessionToken = params["session_token"]
        when {
            !staffToken.isNullOrEmpty() -> {
                val staff = staffFromToken(staffToken)
                val rawId = params["device_id"] ?: ""
                val deviceId = if (DEVICE_ID.matches(rawId)) rawId else null
                if (deviceId != null) Misc.touchDevice(ctx, deviceId, "staff", ip, (params["device_name"] ?: "${staff.name} (${staff.role})").take(80))
                HubClient("staff", staff.role, staff.id, null, deviceId, Hub.channelsFor("staff", staff.role, null), staff.exp)
            }
            !sessionToken.isNullOrEmpty() -> {
                val cust = customerFromToken(sessionToken)
                val sid = cust.session?.get("id") as String?
                HubClient("customer", null, null, sid, null, Hub.channelsFor("customer", null, sid), cust.payload.long("exp"))
            }
            else -> HubClient("public", null, null, null, null, Hub.channelsFor("public", null, null), null)
        }
    }

    // ---------------- Ktor app ----------------

    private fun Application.module() {
        install(WebSockets) {
            pingPeriod = 25.seconds
            timeout = 60.seconds
            maxFrameSize = 4096
            masking = false
        }
        routing {
            webSocket(Contract.wsPath) {
                val ip = call.request.local.remoteAddress
                val client = try {
                    openClient(call.request.queryParameters, ip)
                } catch (e: Throwable) {
                    val err = e as? ApiError ?: ApiError("UNAUTHORIZED", "Invalid token")
                    outgoing.send(Frame.Text(JsonIO.stringify(obj("type" to "error", "code" to err.code, "message" to err.message))))
                    close(CloseReason((4000 + err.status % 1000).toShort(), err.code))
                    return@webSocket
                }
                ctx.hub.add(client)
                val sender = launch {
                    for (text in client.outbox) outgoing.send(Frame.Text(text))
                    client.closeWith?.let { (code, reason) -> close(CloseReason(code, reason)) }
                }
                client.send(
                    obj(
                        "type" to "hello", "server_time" to ctx.clock.now(), "seq" to ctx.hub.currentSeq, "kind" to client.kind,
                        "role" to client.role, "session_id" to client.sessionId, "channels" to client.channels.toList(),
                    ),
                )
                // Android host: staff screens learn the phone's battery / IP state at once
                val host = ctx.hostStatus
                if (host != null && client.kind == "staff") {
                    client.send(obj("type" to "host.status", "seq" to ctx.hub.currentSeq, "at" to ctx.clock.now(), "data" to host))
                }
                try {
                    for (frame in incoming) {
                        if (frame !is Frame.Text) continue
                        try {
                            val msg = JsonIO.parse(frame.readText()).asMap()
                            if (msg["type"] == "ping") client.send(obj("type" to "pong", "server_time" to ctx.clock.now()))
                        } catch (_: Exception) {
                            // ignore garbage
                        }
                    }
                } finally {
                    ctx.hub.remove(client)
                    client.outbox.close()
                    sender.cancel()
                }
            }

            // spec Section 10: a customer phone opens /ping -> "OK + server time"
            get("/ping") {
                call.response.header(HttpHeaders.AccessControlAllowOrigin, "*")
                call.respondText(
                    JsonIO.stringify(obj("ok" to true, "server_time" to ctx.clock.now(), "version" to config.version, "app" to "IronicXsoft QR Menu")),
                    JSON_TYPE,
                )
            }

            for (ep in Contract.endpoints) {
                if (ep.testOnly && !config.testApi) continue
                val handler = HANDLERS[ep.id] ?: throw IllegalStateException("No handler for endpoint ${ep.id}")
                val path = Contract.apiPrefix + ep.path.replace(Regex(":([A-Za-z_]+)"), "{$1}")
                route(path) {
                    method(HttpMethod.parse(ep.method)) {
                        handle { handle(call, ep, handler) }
                    }
                }
            }

            get("/uploads/{path...}") {
                serveUpload(call, call.parameters.getAll("path")?.joinToString("/") ?: "")
            }

            route("{...}") {
                handle {
                    val uri = call.request.uri
                    val path = uri.substringBefore('?')
                    val isApi = path.startsWith("/api/") || path.startsWith("/uploads/") || path == Contract.wsPath
                    if (!isApi && call.request.httpMethod == HttpMethod.Get && serveWeb(call, java.net.URLDecoder.decode(path, "UTF-8"))) return@handle
                    call.respondText(errorBody("NOT_FOUND", "No route ${call.request.httpMethod.value} $path"), JSON_TYPE, HttpStatusCode.NotFound)
                }
            }
        }
    }

    /** Start listening; returns the port actually used (config.port 0 = any free port). */
    fun start(): Int {
        val server = embeddedServer(CIO, port = config.port, host = config.host) { module() }
        server.start(wait = false)
        engine = server
        val port = runBlocking { server.engine.resolvedConnectors().first().port }
        ctx.port = port
        ctx.printer.start()
        timers += scope.launch {
            while (isActive) {
                delay(25_000)
                ctx.hub.heartbeat()
            }
        }
        timers += scope.launch {
            while (isActive) {
                delay(30_000)
                try { StaffRoutes.runCallExpiry(ctx) } catch (e: Exception) { log("[qrmenu] call expiry: $e"); logError(ctx, "calls", e) }
            }
        }
        // spec Sections 8 + 9: a backup every 2 hours (checked every minute)
        timers += scope.launch {
            while (isActive) {
                delay(60_000)
                if (!config.inMemory) try { Backup.runAuto(ctx) } catch (e: Exception) { log("[qrmenu] auto backup: $e"); logError(ctx, "backup", e) }
            }
        }
        return port
    }

    /** run something on the database thread (Android UI: backups list, share, restore) */
    fun <T> onDb(block: suspend () -> T): T = runBlocking(dispatcher) { block() }

    fun close() {
        if (closed) return
        closed = true
        for (t in timers) t.cancel()
        runBlocking(dispatcher) { ctx.printer.stop() }
        ctx.hub.closeAll()
        engine?.stop(500, 2000)
        runBlocking(dispatcher) {
            try { ctx.db.pragma("wal_checkpoint(TRUNCATE)") } catch (_: Exception) { /* in memory */ }
            ctx.db.close()
        }
        scope.cancel()
        dispatcher.close()
    }
}
