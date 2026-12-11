package com.ironicxsoft.qrmenu.jvm

import com.ironicxsoft.qrmenu.server.ErrorLog
import com.ironicxsoft.qrmenu.server.Support
import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Phase 6: the error log file and the update feed's version compare, the same rules as the Node server. */
class SupportTest {
    @Test
    fun versionsCompareLikeTheNodeServer() {
        assertEquals(1, Support.compareVersions("1.0.1", "1.0.0"))
        assertEquals(-1, Support.compareVersions("1.0.0", "1.0.1"))
        assertEquals(0, Support.compareVersions("v1.2.3", "1.2.3"))
        assertEquals(1, Support.compareVersions("1.10.0", "1.9.9"))
        assertEquals(1, Support.compareVersions("1.0.0", "1.0.0-rc.1"))
        assertEquals(-1, Support.compareVersions("1.0.0-rc.2", "1.0.0-rc.10"))
        assertEquals(1, Support.compareVersions("1.0.0-beta", "1.0.0-alpha"))
        assertNull(Support.compareVersions("latest", "1.0.0"))
        assertNull(Support.compareVersions("1.0", "1.0.0"))
    }

    @Test
    fun errorLogSurvivesARestartAndRotatesAt1MB() {
        val dir = Files.createTempDirectory("qrmenu-errlog").toFile()
        try {
            val a = ErrorLog(dir)
            a.add("GET /api/v1/orders", IllegalArgumentException("boom"), "error", 1000)
            a.add("print", "paper out", "warn", 2000)
            val b = ErrorLog(dir)
            val newest = b.newest(5)
            assertEquals(listOf("print", "GET /api/v1/orders"), newest.map { it["where"] })
            assertEquals("paper out", newest[0]["message"])
            assertTrue((newest[1]["message"] as String).startsWith("IllegalArgumentException: boom (at SupportTest.kt:"))
            val big = "x".repeat(5000)
            repeat(260) { b.add("test", big) }
            assertEquals(200, b.all().size)
            assertEquals(500, (b.all()[0]["message"] as String).length)
            repeat(2100) { b.add("test", big) }
            assertEquals(listOf("errors.1.jsonl", "errors.jsonl"), b.files().map { it.first })
            for ((_, data) in b.files()) assertTrue(data.size < 1.1 * 1024 * 1024)
            File(dir, "logs/errors.jsonl").writeText("not json\n")
            assertEquals(0, ErrorLog(dir).all().size)
        } finally {
            dir.deleteRecursively()
        }
    }
}
