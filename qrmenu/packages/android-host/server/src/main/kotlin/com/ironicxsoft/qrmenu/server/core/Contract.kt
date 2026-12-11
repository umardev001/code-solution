package com.ironicxsoft.qrmenu.server.core

/**
 * The API contract, generated from packages/shared (scripts/export-resources.ts):
 * endpoints, roles, permissions, error statuses, limits. Loaded once from the jar.
 */
class Endpoint(
    val id: String,
    val method: String,
    val path: String,
    val auth: String,
    val permissions: List<String>,
    val bodyKind: String?,
    val responseKind: String,
    val csv: Boolean,
    val status: Int,
    val testOnly: Boolean,
    val query: JMap?,
    val body: JMap?,
)

object Contract {
    private val json: JMap by lazy { loadResource("contract.json").asMap() }

    fun loadResource(name: String): Any? {
        val stream = Contract::class.java.getResourceAsStream("/qrmenu/$name") ?: error("missing resource qrmenu/$name")
        return stream.use { JsonIO.parse(it.readBytes().toString(Charsets.UTF_8)) }
    }

    val apiPrefix: String by lazy { json.str("apiPrefix") }
    val wsPath: String by lazy { json.str("wsPath") }
    val deviceIdHeader: String by lazy { json.str("deviceIdHeader") }
    val roles: List<String> by lazy { json.list("roles").map { it as String } }

    /** permission -> roles that have it */
    val permissions: Map<String, Set<String>> by lazy {
        json.map("permissions").mapValues { (_, v) -> v.asList().map { it as String }.toSet() }
    }
    val errorStatus: Map<String, Int> by lazy { json.map("errorStatus").mapValues { (_, v) -> (v as Long).toInt() } }
    val eventRoles: Map<String, List<String>> by lazy { json.map("eventRoles").mapValues { (_, v) -> v.asList().map { it as String } } }
    val statusTransitions: Map<String, List<String>> by lazy { json.map("statusTransitions").mapValues { (_, v) -> v.asList().map { it as String } } }
    val itemTags: List<String> by lazy { json.list("itemTags").map { it as String } }
    val limits: JMap by lazy { json.map("limits") }
    val backup: JMap by lazy { json.map("backup") }
    /** license public key (may be empty: trial only), key prefix, trial days */
    val license: JMap by lazy { json.map("license") }
    val release: JMap by lazy { json.map("release") }

    val endpoints: List<Endpoint> by lazy {
        json.list("endpoints").map { e ->
            val m = e.asMap()
            Endpoint(
                id = m.str("id"),
                method = m.str("method"),
                path = m.str("path"),
                auth = m.str("auth"),
                permissions = m.list("permissions").map { it as String },
                bodyKind = m.strOrNull("bodyKind"),
                responseKind = m.str("responseKind"),
                csv = m.bool("csv"),
                status = m.int("status"),
                testOnly = m.bool("testOnly"),
                query = m["query"]?.asMap(),
                body = m["body"]?.asMap(),
            )
        }
    }

    fun can(role: String?, permission: String): Boolean = role != null && permissions[permission]?.contains(role) == true

    fun limit(name: String): Long = limits.long(name)
}

/** Business limits (spec Section 11), same numbers as packages/shared LIMITS */
object Limits {
    val staffTokenTtlMs get() = Contract.limit("staffTokenTtlMs")
    val customerJoinTtlMs get() = Contract.limit("customerJoinTtlMs")
    val customerSessionTtlMs get() = Contract.limit("customerSessionTtlMs")
    val pinMaxAttempts get() = Contract.limit("pinMaxAttempts")
    val pinLockMs get() = Contract.limit("pinLockMs")
    val orderIntervalMs get() = Contract.limit("orderIntervalMs")
    val maxItemsPerOrder get() = Contract.limit("maxItemsPerOrder")
    val callsPerHourPerDevice get() = Contract.limit("callsPerHourPerDevice")
    val callExpireMs get() = Contract.limit("callExpireMs")
    val imageMaxBytes get() = Contract.limit("imageMaxBytes")
    val imageMaxPx get() = Contract.limit("imageMaxPx")
    val imageTargetBytes get() = Contract.limit("imageTargetBytes")
    val qrTokenLength get() = Contract.limit("qrTokenLength")
}

class ApiError(val code: String, override val message: String, val details: Any? = null) : RuntimeException(message) {
    val status: Int = Contract.errorStatus[code] ?: 500
}

fun notFound(what: String) = ApiError("NOT_FOUND", "$what not found")
