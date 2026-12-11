package com.ironicxsoft.qrmenu.server.core

import java.io.File
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Staff PIN hashing (scrypt) and signed tokens (HMAC-SHA256), byte-for-byte the same
 * format as the Node server, so a backup restored on the other version keeps every PIN:
 *   scrypt$16384$8$1$<salt base64>$<hash base64>
 *   v1.<payload base64url>.<HMAC-SHA256 of "v1.<payload>" base64url>
 */
object Crypto {
    private const val N = 16384
    private const val R = 8
    private const val P = 1
    private const val KEYLEN = 32

    fun hashPin(pin: String): String {
        val salt = Ids.randomBytes(16)
        val hash = scrypt(pin.toByteArray(Charsets.UTF_8), salt, N, R, P, KEYLEN)
        val b64 = Base64.getEncoder()
        return "scrypt\$$N\$$R\$$P\$${b64.encodeToString(salt)}\$${b64.encodeToString(hash)}"
    }

    fun verifyPin(pin: String, stored: String): Boolean {
        val parts = stored.split('$')
        if (parts.size != 6 || parts[0] != "scrypt") return false
        return try {
            val expected = Base64.getDecoder().decode(parts[5])
            val actual = scrypt(pin.toByteArray(Charsets.UTF_8), Base64.getDecoder().decode(parts[4]), parts[1].toInt(), parts[2].toInt(), parts[3].toInt(), expected.size)
            MessageDigest.isEqual(actual, expected)
        } catch (_: Exception) {
            false
        }
    }

    /** Load or create the 32-byte secret in data/secret.key (hex, like the Node server). */
    fun loadSecret(dataDir: File?): ByteArray {
        if (dataDir == null) return Ids.randomBytes(32)
        dataDir.mkdirs()
        val file = File(dataDir, "secret.key")
        if (file.exists()) {
            val hex = file.readText().trim()
            if (Regex("^[0-9a-f]{64}$").matches(hex)) return hex.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        }
        val secret = Ids.randomBytes(32)
        file.writeText(secret.joinToString("") { "%02x".format(it) })
        file.setReadable(false, false)
        file.setReadable(true, true)
        return secret
    }

    private fun hmac(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }

    private val urlEnc = Base64.getUrlEncoder().withoutPadding()
    private val urlDec = Base64.getUrlDecoder()

    fun signToken(secret: ByteArray, payload: JMap): String {
        val body = urlEnc.encodeToString(JsonIO.stringify(payload).toByteArray(Charsets.UTF_8))
        val sig = urlEnc.encodeToString(hmac(secret, "v1.$body".toByteArray(Charsets.UTF_8)))
        return "v1.$body.$sig"
    }

    fun verifyToken(secret: ByteArray, token: String, now: Long): JMap {
        val parts = token.split('.')
        if (parts.size != 3 || parts[0] != "v1") throw ApiError("UNAUTHORIZED", "Invalid token")
        val expected = hmac(secret, "v1.${parts[1]}".toByteArray(Charsets.UTF_8))
        val given = try { urlDec.decode(parts[2].trimEnd('=')) } catch (_: Exception) { ByteArray(0) }
        if (!MessageDigest.isEqual(given, expected)) throw ApiError("UNAUTHORIZED", "Invalid token")
        val payload = try {
            JsonIO.parse(String(urlDec.decode(parts[1].trimEnd('=')), Charsets.UTF_8)).asMap()
        } catch (_: Exception) {
            throw ApiError("UNAUTHORIZED", "Invalid token")
        }
        val exp = payload["exp"]
        if (exp !is Long || exp <= now) throw ApiError("TOKEN_EXPIRED", "Token expired, please log in again")
        return payload
    }

    fun bearer(header: String?): String? {
        if (header == null) return null
        val m = Regex("^Bearer\\s+(\\S+)$", RegexOption.IGNORE_CASE).find(header) ?: return null
        return m.groupValues[1]
    }

    // ---------------- scrypt (RFC 7914) ----------------

    fun scrypt(password: ByteArray, salt: ByteArray, n: Int, r: Int, p: Int, dkLen: Int): ByteArray {
        require(n > 1 && n and (n - 1) == 0) { "N must be a power of 2" }
        val blockLen = 128 * r
        val b = pbkdf2(password, salt, p * blockLen)
        val xy = IntArray(64 * r)
        val v = IntArray(32 * r * n)
        for (i in 0 until p) smix(b, i * blockLen, r, n, v, xy)
        return pbkdf2(password, b, dkLen)
    }

    /** PBKDF2-HMAC-SHA256 with 1 iteration (all scrypt needs) */
    private fun pbkdf2(password: ByteArray, salt: ByteArray, dkLen: Int): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        require(password.isNotEmpty()) { "empty password" }
        mac.init(SecretKeySpec(password, "HmacSHA256"))
        val out = ByteArray(dkLen)
        var block = 1
        var off = 0
        while (off < dkLen) {
            mac.update(salt)
            mac.update(byteArrayOf((block ushr 24).toByte(), (block ushr 16).toByte(), (block ushr 8).toByte(), block.toByte()))
            val u = mac.doFinal()
            val len = minOf(u.size, dkLen - off)
            System.arraycopy(u, 0, out, off, len)
            off += len
            block++
        }
        return out
    }

    private fun smix(b: ByteArray, bOff: Int, r: Int, n: Int, v: IntArray, xy: IntArray) {
        val words = 32 * r
        val x = IntArray(words)
        for (k in 0 until words) {
            val o = bOff + k * 4
            x[k] = (b[o].toInt() and 0xff) or ((b[o + 1].toInt() and 0xff) shl 8) or ((b[o + 2].toInt() and 0xff) shl 16) or ((b[o + 3].toInt() and 0xff) shl 24)
        }
        val y = IntArray(words)
        for (i in 0 until n) {
            System.arraycopy(x, 0, v, i * words, words)
            blockMix(x, y, r)
        }
        for (i in 0 until n) {
            val j = x[(2 * r - 1) * 16] and (n - 1)
            val vo = j * words
            for (k in 0 until words) x[k] = x[k] xor v[vo + k]
            blockMix(x, y, r)
        }
        for (k in 0 until words) {
            val o = bOff + k * 4
            val w = x[k]
            b[o] = w.toByte(); b[o + 1] = (w ushr 8).toByte(); b[o + 2] = (w ushr 16).toByte(); b[o + 3] = (w ushr 24).toByte()
        }
    }

    /** BlockMix with Salsa20/8; result back in b, y is scratch */
    private fun blockMix(b: IntArray, y: IntArray, r: Int) {
        val xs = IntArray(16)
        System.arraycopy(b, (2 * r - 1) * 16, xs, 0, 16)
        for (i in 0 until 2 * r) {
            for (k in 0 until 16) xs[k] = xs[k] xor b[i * 16 + k]
            salsa8(xs)
            // even blocks first, then odd blocks
            val dst = if (i % 2 == 0) (i / 2) * 16 else (r + i / 2) * 16
            System.arraycopy(xs, 0, y, dst, 16)
        }
        System.arraycopy(y, 0, b, 0, 32 * r)
    }

    private fun salsa8(b: IntArray) {
        val x = b.copyOf()
        var i = 0
        while (i < 8) {
            x[4] = x[4] xor Integer.rotateLeft(x[0] + x[12], 7); x[8] = x[8] xor Integer.rotateLeft(x[4] + x[0], 9)
            x[12] = x[12] xor Integer.rotateLeft(x[8] + x[4], 13); x[0] = x[0] xor Integer.rotateLeft(x[12] + x[8], 18)
            x[9] = x[9] xor Integer.rotateLeft(x[5] + x[1], 7); x[13] = x[13] xor Integer.rotateLeft(x[9] + x[5], 9)
            x[1] = x[1] xor Integer.rotateLeft(x[13] + x[9], 13); x[5] = x[5] xor Integer.rotateLeft(x[1] + x[13], 18)
            x[14] = x[14] xor Integer.rotateLeft(x[10] + x[6], 7); x[2] = x[2] xor Integer.rotateLeft(x[14] + x[10], 9)
            x[6] = x[6] xor Integer.rotateLeft(x[2] + x[14], 13); x[10] = x[10] xor Integer.rotateLeft(x[6] + x[2], 18)
            x[3] = x[3] xor Integer.rotateLeft(x[15] + x[11], 7); x[7] = x[7] xor Integer.rotateLeft(x[3] + x[15], 9)
            x[11] = x[11] xor Integer.rotateLeft(x[7] + x[3], 13); x[15] = x[15] xor Integer.rotateLeft(x[11] + x[7], 18)
            x[1] = x[1] xor Integer.rotateLeft(x[0] + x[3], 7); x[2] = x[2] xor Integer.rotateLeft(x[1] + x[0], 9)
            x[3] = x[3] xor Integer.rotateLeft(x[2] + x[1], 13); x[0] = x[0] xor Integer.rotateLeft(x[3] + x[2], 18)
            x[6] = x[6] xor Integer.rotateLeft(x[5] + x[4], 7); x[7] = x[7] xor Integer.rotateLeft(x[6] + x[5], 9)
            x[4] = x[4] xor Integer.rotateLeft(x[7] + x[6], 13); x[5] = x[5] xor Integer.rotateLeft(x[4] + x[7], 18)
            x[11] = x[11] xor Integer.rotateLeft(x[10] + x[9], 7); x[8] = x[8] xor Integer.rotateLeft(x[11] + x[10], 9)
            x[9] = x[9] xor Integer.rotateLeft(x[8] + x[11], 13); x[10] = x[10] xor Integer.rotateLeft(x[9] + x[8], 18)
            x[12] = x[12] xor Integer.rotateLeft(x[15] + x[14], 7); x[13] = x[13] xor Integer.rotateLeft(x[12] + x[15], 9)
            x[14] = x[14] xor Integer.rotateLeft(x[13] + x[12], 13); x[15] = x[15] xor Integer.rotateLeft(x[14] + x[13], 18)
            i += 2
        }
        for (k in 0 until 16) b[k] += x[k]
    }
}
