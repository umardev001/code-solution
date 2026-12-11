package com.ironicxsoft.qrmenu.jvm

import com.ironicxsoft.qrmenu.server.Backup
import com.ironicxsoft.qrmenu.server.Bitmap
import com.ironicxsoft.qrmenu.server.Qr
import com.ironicxsoft.qrmenu.server.QrMenuServer
import com.ironicxsoft.qrmenu.server.ServerConfig
import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.BillCalc
import com.ironicxsoft.qrmenu.server.core.Crypto
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.Validator
import com.ironicxsoft.qrmenu.server.core.asList
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.map
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.print.EscPos
import com.ironicxsoft.qrmenu.server.print.SlipRenderer
import com.ironicxsoft.qrmenu.server.print.Slips
import java.io.File
import java.nio.file.Files
import java.util.zip.ZipFile
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

private fun resource(name: String): ByteArray = HostTest::class.java.getResourceAsStream("/$name")!!.use { it.readBytes() }

private val FONTS = File("../../server-node/assets/fonts").takeIf { it.isDirectory }

class HostTest {
    private lateinit var dir: File

    @BeforeTest
    fun setUp() {
        dir = Files.createTempDirectory("qrmenu-kt-").toFile()
        Backup.hostName = "jvm"
    }

    @AfterTest
    fun tearDown() {
        dir.deleteRecursively()
    }

    // ---------------- money ----------------

    @Test
    fun `bill maths is the same as packages-shared on 600 bills`() {
        val cases = JsonIO.parse(String(resource("bill-vectors.json"))).asMap()["cases"].asList()
        assertEquals(600, cases.size)
        for ((i, c0) in cases.withIndex()) {
            val c = c0.asMap()
            val s = c.map("settings")
            val settings = BillCalc.Settings(s.long("tax_rate_bp"), s["tax_inclusive"] == true, s["tax_on_service_charge"] == true, s.long("service_charge_bp"), s.long("rounding"))
            val d = c["discount"]?.asMap()
            val discount = d?.let { BillCalc.Discount(it.str("type"), it.long("value")) }
            val got = BillCalc.calculate(c.long("subtotal"), discount, c.str("order_type"), settings)
            assertEquals(JsonIO.stringify(c["out"]), JsonIO.stringify(got), "case $i")
            assertEquals(c.long("percent_bp"), BillCalc.discountPercentBp(c.long("subtotal"), discount), "percent case $i")
        }
    }

    // ---------------- PINs and tokens: interchangeable with the Node server ----------------

    @Test
    fun `a PIN hashed by the Node server verifies here, and our hashes verify too`() {
        val f = JsonIO.parse(String(resource("node-fixtures.json"))).asMap()
        assertTrue(Crypto.verifyPin(f.str("pin"), f.str("pin_hash")))
        assertFalse(Crypto.verifyPin("0000", f.str("pin_hash")))
        val mine = Crypto.hashPin("4321")
        assertTrue(mine.startsWith("scrypt$16384$8$1$"))
        assertTrue(Crypto.verifyPin("4321", mine))
        assertFalse(Crypto.verifyPin("4322", mine))
    }

    @Test
    fun `tokens are signed exactly like the Node server and expire`() {
        val f = JsonIO.parse(String(resource("node-fixtures.json"))).asMap()
        val secret = f.str("secret_hex").chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        val payload = f.map("payload")
        assertEquals(f.str("token"), Crypto.signToken(secret, payload))
        val back = Crypto.verifyToken(secret, f.str("token"), payload.long("exp") - 1)
        assertEquals("owner", back["role"])
        val expired = assertFailsWith<ApiError> { Crypto.verifyToken(secret, f.str("token"), payload.long("exp")) }
        assertEquals("TOKEN_EXPIRED", expired.code)
        val tampered = f.str("token").dropLast(2) + "AA"
        assertEquals("UNAUTHORIZED", assertFailsWith<ApiError> { Crypto.verifyToken(secret, tampered, 0) }.code)
    }

    // ---------------- validation ----------------

    @Test
    fun `validator trims, coerces query numbers and refuses unknown keys in strict objects`() {
        val schema = obj(
            "type" to "object", "additionalProperties" to false, "required" to listOf("name"),
            "properties" to obj("name" to obj("type" to "string", "minLength" to 1L, "maxLength" to 5L, "x-trim" to true), "n" to obj("type" to "integer", "minimum" to 1L)),
        )
        assertEquals(obj("name" to "abc"), Validator.validate(schema, obj("name" to "  abc  "), "body"))
        assertEquals(obj("name" to "a", "n" to 3L), Validator.validate(schema, obj("name" to "a", "n" to "3"), "query", true))
        val e = assertFailsWith<ApiError> { Validator.validate(schema, obj("name" to "a", "x" to 1L), "body") }
        assertEquals("VALIDATION_ERROR", e.code)
        assertFailsWith<ApiError> { Validator.validate(schema, obj("name" to "toolong"), "body") }
        assertFailsWith<ApiError> { Validator.validate(schema, obj("name" to "a", "n" to 0L), "body") }
    }

    // ---------------- printing ----------------

    @Test
    fun `test slip renders with Urdu and becomes ESC-POS raster bytes`() {
        val renderer = SlipRenderer(JvmPlatform(FONTS))
        val slip = Slips.test(80, "Kitchen", "lan", "192.168.1.50", "City Cafe", 1767225600000, 300)
        val bmp: Bitmap = renderer.render(slip, null)
        assertEquals(576, bmp.width)
        assertTrue(bmp.height > 200, "slip height ${bmp.height}")
        val black = bmp.data.count { it.toInt() == 1 }
        assertTrue(black > 2000, "ink $black")
        val bytes = EscPos.encodeJob(bmp, cut = true, drawer = false)
        assertEquals(0x1B, bytes[0].toInt())
        assertEquals('@'.code, bytes[1].toInt())
        // GS v 0 raster image command
        val gsV0 = (0 until bytes.size - 2).any { bytes[it] == 0x1D.toByte() && bytes[it + 1] == 'v'.code.toByte() && bytes[it + 2] == '0'.code.toByte() }
        assertTrue(gsV0)
    }

    @Test
    fun `QR cards are SVG`() {
        val svg = Qr.svg("http://192.168.1.10:8080/t/1?k=abcdefghijklmnop")
        assertTrue(svg.startsWith("<svg"))
        assertTrue(svg.contains("<path"))
        val png = Qr.png("WIFI:T:WPA;S:Cafe;P:chai1234;;")
        assertEquals(0x89.toByte(), png[0])
    }

    // ---------------- backups: the same file restores on the PC and on the phone ----------------

    private fun server(): QrMenuServer =
        QrMenuServer(ServerConfig(dataDir = dir, host = "127.0.0.1", port = 0, logger = false, fontsDir = FONTS), JvmPlatform(FONTS))

    @Test
    fun `a backup made by the Node server restores here with photos and PINs`() {
        val s = server()
        try {
            val file = File(dir, "node.qrbackup").also { it.writeBytes(resource("node-backup.qrbackup")) }
            val r = s.onDb { Backup.restore(s.ctx, file) }
            assertEquals(true, r["ok"])
            assertEquals("node", r["restored"].asMap()["host"])
            s.onDb {
                assertEquals(13L, s.ctx.db.long("SELECT COUNT(*) FROM items"))
                // first-start Owner + the 5 demo staff
                assertEquals(6L, s.ctx.db.long("SELECT COUNT(*) FROM users"))
                val owner = s.ctx.db.get("SELECT pin_hash FROM users WHERE role = 'owner' LIMIT 1")!!
                assertTrue(Crypto.verifyPin("1234", owner.str("pin_hash")))
            }
            assertTrue(File(dir, "uploads/items/fixture.png").isFile)
            // the data that was replaced is kept as a backup
            assertTrue(Backup.listFiles(Backup.backupsDir(dir)).any { it["reason"] == "before-restore" })
        } finally {
            s.close()
        }
    }

    @Test
    fun `our backup has the shared format and restores again`() {
        val s = server()
        try {
            val b = s.onDb { Backup.create(s.ctx, "manual") }
            val f = Backup.fileOf(s.ctx, b["name"] as String)
            ZipFile(f).use { zip ->
                assertNotNull(zip.getEntry("qrmenu.db"))
                val m = JsonIO.parse(String(zip.getInputStream(zip.getEntry("manifest.json")).readBytes())).asMap()
                assertTrue(Backup.validManifest(m))
                assertEquals("jvm", m["host"])
            }
            val copy = File(dir, "copy.qrbackup").also { f.copyTo(it) }
            val r = s.onDb { Backup.restore(s.ctx, copy) }
            assertEquals(true, r["ok"])
            val bad = File(dir, "bad.qrbackup").also { it.writeText("not a zip") }
            assertEquals("BACKUP_INVALID", assertFailsWith<ApiError> { s.onDb { Backup.restore(s.ctx, bad) } }.code)
        } finally {
            s.close()
        }
    }

    @Test
    fun `only the newest 30 backups are kept`() {
        val bdir = Backup.backupsDir(dir).also { it.mkdirs() }
        for (i in 0 until 35) File(bdir, "qrmenu-20260101-${(100000 + i).toString().padStart(6, '0')}-auto.qrbackup").writeText("x")
        File(bdir, "keep-me.txt").writeText("not ours")
        val removed = Backup.rotate(bdir)
        assertEquals(5, removed.size)
        assertEquals(30, Backup.listFiles(bdir).size)
        assertTrue(File(bdir, "keep-me.txt").isFile)
    }
}
