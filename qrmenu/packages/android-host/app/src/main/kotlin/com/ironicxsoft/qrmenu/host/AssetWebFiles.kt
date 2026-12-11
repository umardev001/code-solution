package com.ironicxsoft.qrmenu.host

import android.content.res.AssetManager
import com.ironicxsoft.qrmenu.server.WebFiles
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

/**
 * The built web UI (packages/web/dist), packed into the APK under assets/web/. Files are kept
 * in memory after the first read: the whole UI is a few MB and phones ask for it all day.
 */
class AssetWebFiles(private val assets: AssetManager, private val installedAt: Long) : WebFiles {
    private val cache = ConcurrentHashMap<String, ByteArray>()
    private val missing = ConcurrentHashMap.newKeySet<String>()

    override fun read(path: String): ByteArray? {
        if (path.isEmpty() || path.startsWith("/") || path.contains("..") || path.contains('\\')) return null
        cache[path]?.let { return it }
        if (path in missing) return null
        val bytes = try {
            assets.open("web/$path").use { it.readBytes() }
        } catch (_: IOException) {
            null // not there, or a folder
        }
        if (bytes == null) {
            if (missing.size < 10_000) missing.add(path)
            return null
        }
        if (bytes.size <= MAX_CACHED) cache[path] = bytes
        return bytes
    }

    /** the APK's install/update time: a new app version gives every file a new ETag */
    override fun stamp(path: String): Long = installedAt

    private companion object {
        const val MAX_CACHED = 4 * 1024 * 1024
    }
}
