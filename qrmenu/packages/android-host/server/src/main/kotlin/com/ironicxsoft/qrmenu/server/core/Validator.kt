package com.ironicxsoft.qrmenu.server.core

import java.util.concurrent.ConcurrentHashMap

/**
 * Checks a request against the JSON Schema generated from the shared zod schemas, and
 * returns the cleaned value like zod does: strings marked x-trim are trimmed, unknown
 * keys are dropped (or refused when the schema is strict), query strings become numbers.
 * Only the keywords the contract uses are supported (the export script lists them).
 */
object Validator {
    private class Issue(val path: String, val message: String)

    private val regexCache = ConcurrentHashMap<String, Regex>()

    fun validate(schema: JMap, value: Any?, where: String, coerceStrings: Boolean = false): Any? {
        val issues = ArrayList<Issue>()
        val out = check(schema, value, "", issues, coerceStrings)
        if (issues.isNotEmpty()) {
            throw ApiError(
                "VALIDATION_ERROR",
                "Invalid $where",
                obj("where" to where, "issues" to issues.map { obj("path" to it.path, "message" to it.message) }),
            )
        }
        return out
    }

    private fun join(path: String, key: String) = if (path.isEmpty()) key else "$path.$key"

    private fun typeOk(type: String, v: Any?): Boolean = when (type) {
        "string" -> v is String
        "integer" -> v is Long || v is Int
        "number" -> v is Long || v is Int || v is Double
        "boolean" -> v is Boolean
        "null" -> v == null
        "object" -> v is Map<*, *>
        "array" -> v is List<*>
        else -> true
    }

    private fun coerce(type: String?, v: Any?): Any? {
        if (v !is String || type == null) return v
        return when (type) {
            "integer", "number" -> {
                val t = v.trim()
                if (t.isEmpty()) 0L else t.toLongOrNull() ?: t.toDoubleOrNull()?.let { d -> if (d == Math.floor(d) && !d.isInfinite()) d.toLong() else d } ?: v
            }
            "boolean" -> when (v) { "true" -> true; "false" -> false; else -> v }
            else -> v
        }
    }

    private fun check(schema: JMap, input: Any?, path: String, issues: MutableList<Issue>, coerceStrings: Boolean): Any? {
        // anyOf: first branch that passes wins (zod union)
        schema["anyOf"]?.let { branches ->
            var firstIssues: List<Issue>? = null
            for (b in branches.asList()) {
                val tmp = ArrayList<Issue>()
                val r = check(b.asMap(), input, path, tmp, coerceStrings)
                if (tmp.isEmpty()) return r
                if (firstIssues == null) firstIssues = tmp
            }
            issues.add(Issue(path, "Invalid input"))
            return input
        }
        val type = schema["type"] as? String
        var v = if (coerceStrings) coerce(type, input) else input
        if (schema.containsKey("const")) {
            if (v != schema["const"]) issues.add(Issue(path, "Invalid input: expected ${schema["const"]}"))
            return v
        }
        if (type != null && !typeOk(type, v)) {
            issues.add(Issue(path, "Invalid input: expected $type, received ${kindOf(v)}"))
            return v
        }
        if (v is String && schema["x-trim"] == true) v = v.trim()
        schema["enum"]?.let { e ->
            if (e.asList().none { it == v }) issues.add(Issue(path, "Invalid option: expected one of ${e.asList().joinToString("|")}"))
        }
        when (v) {
            is String -> {
                schema.longOrNull("minLength")?.let { if (v.length < it) issues.add(Issue(path, "Too small: expected string to have >=$it characters")) }
                schema.longOrNull("maxLength")?.let { if (v.length > it) issues.add(Issue(path, "Too big: expected string to have <=$it characters")) }
                (schema["pattern"] as? String)?.let { p ->
                    val re = regexCache.getOrPut(p) { Regex(p) }
                    if (!re.containsMatchIn(v)) issues.add(Issue(path, "Invalid string: must match pattern $p"))
                }
            }
            is Long, is Int, is Double -> {
                val d = (v as Number).toDouble()
                schema["minimum"]?.let { if (d < (it as Number).toDouble()) issues.add(Issue(path, "Too small: expected number to be >=$it")) }
                schema["maximum"]?.let { if (d > (it as Number).toDouble()) issues.add(Issue(path, "Too big: expected number to be <=$it")) }
            }
            is List<*> -> {
                schema.longOrNull("minItems")?.let { if (v.size < it) issues.add(Issue(path, "Too small: expected array to have >=$it items")) }
                schema.longOrNull("maxItems")?.let { if (v.size > it) issues.add(Issue(path, "Too big: expected array to have <=$it items")) }
                val items = schema["items"]?.asMap()
                if (items != null) v = v.mapIndexed { i, x -> check(items, x, join(path, i.toString()), issues, false) }
            }
            is Map<*, *> -> {
                val props = schema.map("properties")
                val required = schema.list("required").map { it as String }.toSet()
                val strict = schema["additionalProperties"] == false
                val out = LinkedHashMap<String, Any?>()
                for (r in required) if (!v.containsKey(r)) issues.add(Issue(join(path, r), "Invalid input: expected ${props.map(r)["type"] ?: "value"}, received undefined"))
                for ((k0, x) in v) {
                    val k = k0.toString()
                    val ps = props[k]
                    if (ps == null) {
                        if (strict) issues.add(Issue(path, "Unrecognized key: \"$k\""))
                        else if (schema["additionalProperties"] is Map<*, *>) out[k] = x
                        continue
                    }
                    // an optional key sent as undefined does not exist in JSON; null is a value
                    out[k] = check(ps.asMap(), x, join(path, k), issues, coerceStrings)
                }
                v = out
            }
        }
        return v
    }

    private fun kindOf(v: Any?): String = when (v) {
        null -> "null"
        is String -> "string"
        is Boolean -> "boolean"
        is Long, is Int, is Double -> "number"
        is List<*> -> "array"
        is Map<*, *> -> "object"
        else -> v::class.simpleName ?: "value"
    }
}
