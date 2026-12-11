package com.ironicxsoft.qrmenu.server

import com.ironicxsoft.qrmenu.server.core.Contract
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.obj
import kotlinx.coroutines.channels.Channel
import java.util.concurrent.CopyOnWriteArraySet

/**
 * WebSocket hub: role channels for staff, session channels for customers and a public
 * channel for menu.updated (spec Section 7, "Channels"). Frames: {type, seq, at, data}.
 * emit() never blocks: each socket has its own outgoing queue.
 */
class HubClient(
    val kind: String, // staff | customer | public
    val role: String?,
    val userId: String?,
    /** a merged table moves its customers to the other session */
    @Volatile var sessionId: String?,
    val deviceId: String?,
    @Volatile var channels: Set<String>,
    /** token expiry; the socket is closed once it passes */
    val exp: Long?,
) {
    /** text frames to send; a null-terminated close is signalled by closeWith */
    val outbox = Channel<String>(Channel.UNLIMITED)
    @Volatile var closeWith: Pair<Short, String>? = null

    fun send(o: Any?) {
        outbox.trySend(JsonIO.stringify(o))
    }

    fun close(code: Short, reason: String) {
        closeWith = code to reason
        outbox.close()
    }
}

class Hub(private val clock: Clock) {
    val clients = CopyOnWriteArraySet<HubClient>()
    @Volatile private var seq = 0L

    val currentSeq: Long get() = seq

    fun add(c: HubClient) { clients.add(c) }
    fun remove(c: HubClient) { clients.remove(c) }

    companion object {
        const val PUBLIC_CHANNEL = "public"
        fun channelForRole(role: String) = "role:$role"
        fun channelForSession(id: String) = "session:$id"

        fun channelsFor(kind: String, role: String?, sessionId: String?): Set<String> {
            val ch = linkedSetOf(PUBLIC_CHANNEL)
            if (kind == "staff" && role != null) ch.add(channelForRole(role))
            if (kind == "customer" && sessionId != null) ch.add(channelForSession(sessionId))
            return ch
        }
    }

    /**
     * @param sessionId also deliver to customers on this session's channel
     * @param customerData what customers receive instead of the staff payload
     */
    @Synchronized
    fun emit(type: String, data: Any?, sessionId: String? = null, customerData: Any? = null): Long {
        val s = ++seq
        val at = clock.now()
        val staffFrame = JsonIO.stringify(obj("type" to type, "seq" to s, "at" to at, "data" to data))
        val roleChannels = (Contract.eventRoles[type] ?: emptyList()).map { channelForRole(it) }.toSet()
        val sessionChannel = sessionId?.let { channelForSession(it) }
        val isPublic = type == "menu.updated"
        var customerFrame: String? = null
        for (c in clients) {
            if (c.closeWith != null) continue
            val deliver = when {
                isPublic -> if (c.kind == "staff") "staff" else "customer"
                c.kind == "staff" && c.channels.any { it in roleChannels } -> "staff"
                c.kind == "customer" && sessionChannel != null && sessionChannel in c.channels -> "customer"
                else -> null
            } ?: continue
            if (deliver == "customer") {
                if (customerFrame == null) customerFrame = JsonIO.stringify(obj("type" to type, "seq" to s, "at" to at, "data" to (customerData ?: data)))
                c.outbox.trySend(customerFrame)
            } else {
                c.outbox.trySend(staffFrame)
            }
        }
        return s
    }

    /** close sockets whose token expired (dead sockets are found by Ktor's ping/timeout) */
    fun heartbeat() {
        val now = clock.now()
        for (c in clients) {
            if (c.exp != null && c.exp <= now) {
                c.close(4401, "TOKEN_EXPIRED")
                clients.remove(c)
            }
        }
    }

    /** Table merged: customer phones of the old session now listen on the session it was merged into. */
    @Synchronized
    fun moveSession(fromSessionId: String, toSessionId: String): Int {
        var n = 0
        for (c in clients) {
            if (c.kind != "customer" || c.sessionId != fromSessionId) continue
            c.sessionId = toSessionId
            c.channels = channelsFor("customer", null, toSessionId)
            n++
        }
        return n
    }

    fun onlineDeviceIds(): Set<String> = clients.mapNotNull { it.deviceId }.toSet()

    fun closeAll() {
        for (c in clients) c.close(1001, "server stopping")
        clients.clear()
    }
}
