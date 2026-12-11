package com.ironicxsoft.qrmenu.server.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull

/**
 * The server works with plain Kotlin values, like the Node server works with plain
 * JavaScript objects:  Map<String, Any?> (objects, insertion order kept), List<Any?>,
 * String, Long (all integers: money is integer paisa), Double, Boolean and null.
 */
typealias JMap = Map<String, Any?>

private val parser = Json { isLenient = false }

object JsonIO {
    fun parse(text: String): Any? = fromElement(parser.parseToJsonElement(text))

    fun stringify(value: Any?): String = toElement(value).toString()

    fun fromElement(e: JsonElement): Any? = when (e) {
        is JsonNull -> null
        is JsonObject -> LinkedHashMap<String, Any?>(e.size).also { m -> for ((k, v) in e) m[k] = fromElement(v) }
        is JsonArray -> e.map { fromElement(it) }
        is JsonPrimitive -> when {
            e.isString -> e.content
            e.booleanOrNull != null -> e.booleanOrNull
            e.longOrNull != null && !e.content.contains('.') && !e.content.contains('e', ignoreCase = true) -> e.longOrNull
            else -> {
                val d = e.doubleOrNull
                // 5.0 is the integer 5 for JSON Schema "integer" (like JavaScript)
                if (d != null && d == Math.floor(d) && !d.isInfinite() && Math.abs(d) < 9.007199254740992E15) d.toLong() else d
            }
        }
    }

    fun toElement(v: Any?): JsonElement = when (v) {
        null -> JsonNull
        is JsonElement -> v
        is String -> JsonPrimitive(v)
        is Boolean -> JsonPrimitive(v)
        is Int -> JsonPrimitive(v.toLong())
        is Long -> JsonPrimitive(v)
        is Short -> JsonPrimitive(v.toLong())
        is Double -> if (v == Math.floor(v) && !v.isInfinite() && Math.abs(v) < 9.007199254740992E15) JsonPrimitive(v.toLong()) else JsonPrimitive(v)
        is Float -> toElement(v.toDouble())
        is Number -> JsonPrimitive(v.toLong())
        is Map<*, *> -> JsonObject(LinkedHashMap<String, JsonElement>(v.size).also { m -> for ((k, x) in v) m[k.toString()] = toElement(x) })
        is Iterable<*> -> JsonArray(v.map { toElement(it) })
        is Array<*> -> JsonArray(v.map { toElement(it) })
        is LongArray -> JsonArray(v.map { JsonPrimitive(it) })
        is IntArray -> JsonArray(v.map { JsonPrimitive(it.toLong()) })
        else -> JsonPrimitive(v.toString())
    }
}

/** Build an ordered JSON object: obj("a" to 1, "b" to "x") */
fun obj(vararg pairs: Pair<String, Any?>): MutableMap<String, Any?> = linkedMapOf(*pairs)

// ---- reading request bodies / rows (values already validated by the contract schema) ----

@Suppress("UNCHECKED_CAST")
fun Any?.asMap(): JMap = (this as? Map<String, Any?>) ?: emptyMap()

@Suppress("UNCHECKED_CAST")
fun Any?.asList(): List<Any?> = (this as? List<Any?>) ?: emptyList()

fun JMap.str(k: String): String = when (val v = this[k]) {
    null -> throw IllegalStateException("missing $k")
    is String -> v
    else -> v.toString()
}

fun JMap.strOrNull(k: String): String? = when (val v = this[k]) {
    null -> null
    is String -> v
    else -> v.toString()
}

fun JMap.long(k: String): Long = when (val v = this[k]) {
    is Long -> v
    is Int -> v.toLong()
    is Number -> v.toLong()
    is Boolean -> if (v) 1L else 0L
    is String -> v.toLong()
    null -> throw IllegalStateException("missing $k")
    else -> throw IllegalStateException("not a number: $k")
}

fun JMap.longOrNull(k: String): Long? = when (val v = this[k]) {
    null -> null
    is Long -> v
    is Number -> v.toLong()
    is Boolean -> if (v) 1L else 0L
    is String -> v.toLongOrNull()
    else -> null
}

fun JMap.int(k: String): Int = long(k).toInt()

/** SQLite 0/1 or a JSON boolean */
fun JMap.bool(k: String): Boolean = when (val v = this[k]) {
    is Boolean -> v
    is Number -> v.toLong() == 1L
    else -> false
}

fun JMap.boolOrNull(k: String): Boolean? = when (val v = this[k]) {
    null -> null
    is Boolean -> v
    is Number -> v.toLong() == 1L
    else -> null
}

fun JMap.has(k: String): Boolean = containsKey(k)

fun JMap.map(k: String): JMap = this[k].asMap()

fun JMap.list(k: String): List<Any?> = this[k].asList()

fun b2i(b: Boolean?): Int = if (b == true) 1 else 0
