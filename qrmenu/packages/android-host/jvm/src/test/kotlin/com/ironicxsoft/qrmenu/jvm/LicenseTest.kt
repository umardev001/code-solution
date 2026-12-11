package com.ironicxsoft.qrmenu.jvm

import com.ironicxsoft.qrmenu.server.License
import com.ironicxsoft.qrmenu.server.core.Ed25519
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.asList
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.str
import java.security.KeyPairGenerator
import java.security.Signature
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The plain-Kotlin Ed25519 check against the JDK's own Ed25519, and device codes against the Node server. */
class LicenseTest {
    private fun hex(s: String) = s.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    @Test
    fun rfc8032TestVectors() {
        // RFC 8032 section 7.1, TEST 1 (empty message) and TEST 2 (one byte)
        assertTrue(
            Ed25519.verify(
                hex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"),
                ByteArray(0),
                hex("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"),
            ),
        )
        assertTrue(
            Ed25519.verify(
                hex("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c"),
                hex("72"),
                hex("92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"),
            ),
        )
        assertFalse(
            Ed25519.verify(
                hex("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c"),
                hex("73"),
                hex("92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"),
            ),
        )
    }

    @Test
    fun agreesWithTheJdk() {
        val rnd = Random(20261211)
        repeat(12) { i ->
            val kp = KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
            // X.509 SubjectPublicKeyInfo of Ed25519: 12 byte header + 32 byte key
            val pub = kp.public.encoded.copyOfRange(12, 44)
            val msg = ByteArray(rnd.nextInt(0, 300)).also { rnd.nextBytes(it) }
            val sig = Signature.getInstance("Ed25519").run {
                initSign(kp.private)
                update(msg)
                sign()
            }
            assertTrue(Ed25519.verify(pub, msg, sig), "good signature $i")
            if (msg.isNotEmpty()) {
                val bad = msg.copyOf().also { it[rnd.nextInt(it.size)] = (it[0].toInt() xor 1).toByte().let { b -> if (b == it[0]) (b.toInt() xor 2).toByte() else b } }
                if (!bad.contentEquals(msg)) assertFalse(Ed25519.verify(pub, bad, sig), "changed message $i")
            }
            val badSig = sig.copyOf().also { it[rnd.nextInt(64)] = (it[0].toInt() + 1).toByte() }
            if (!badSig.contentEquals(sig)) assertFalse(Ed25519.verify(pub, msg, badSig), "changed signature $i")
            assertFalse(Ed25519.verify(pub, msg, sig.copyOf(63)), "short signature")
        }
    }

    @Test
    fun deviceCodesMatchTheNodeServer() {
        val text = LicenseTest::class.java.getResourceAsStream("/license-vectors.json")!!.use { it.readBytes().toString(Charsets.UTF_8) }
        val cases = JsonIO.parse(text).asMap()["device_codes"].asList()
        assertTrue(cases.size >= 5)
        for (c in cases.map { it.asMap() }) assertEquals(c.str("code"), License.deviceCodeFrom(c.str("raw")), "raw '${c.str("raw")}'")
    }
}
