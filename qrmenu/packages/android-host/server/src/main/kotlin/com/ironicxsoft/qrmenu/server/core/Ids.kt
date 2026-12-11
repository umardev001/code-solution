package com.ironicxsoft.qrmenu.server.core

import java.math.BigInteger
import java.security.SecureRandom

/** ULID ids, random tokens and money helpers: same rules as packages/shared (ids.ts, money.ts). */
object Ids {
    private const val CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
    private const val TOKEN_ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    private const val CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    val random = SecureRandom()

    private var lastTime = -1L
    private var lastRandom = IntArray(16)

    fun randomBytes(n: Int): ByteArray = ByteArray(n).also { random.nextBytes(it) }

    /** Monotonic ULID: 10 chars time + 16 chars randomness. */
    @Synchronized
    fun ulid(now: Long = System.currentTimeMillis()): String {
        val rand: IntArray
        if (now == lastTime) {
            rand = lastRandom.copyOf()
            var i = rand.size - 1
            while (i >= 0) {
                if (rand[i] < 31) { rand[i]++; break }
                rand[i] = 0
                i--
            }
        } else {
            rand = IntArray(16) { (random.nextInt(256)) and 31 }
        }
        lastTime = now
        lastRandom = rand
        val sb = CharArray(26)
        var t = now
        for (i in 9 downTo 0) {
            sb[i] = CROCKFORD[(t % 32).toInt()]
            t /= 32
        }
        for (i in 0 until 16) sb[10 + i] = CROCKFORD[rand[i]]
        return String(sb)
    }

    private fun pick(alphabet: String, length: Int): String {
        val max = 256 - (256 % alphabet.length)
        val out = StringBuilder(length)
        while (out.length < length) {
            for (b in randomBytes(length * 2)) {
                val v = b.toInt() and 0xff
                if (v < max) out.append(alphabet[v % alphabet.length])
                if (out.length == length) break
            }
        }
        return out.toString()
    }

    /** Random token from an unambiguous alphabet (no 0/O/1/l/I). qr_token uses 16 chars. */
    fun randomToken(length: Int = 16): String = pick(TOKEN_ALPHABET, length)

    /** Short human code (session code shown to staff). */
    fun shortCode(length: Int = 4): String = pick(CODE_ALPHABET, length)
}

object Money {
    const val BP_100_PERCENT = 10000L

    /** Exact round(a * num / den), half up (away from zero for negatives). */
    fun mulDivRound(a: Long, num: Long, den: Long): Long {
        require(den != 0L) { "division by zero" }
        val n = BigInteger.valueOf(a).multiply(BigInteger.valueOf(num))
        val d = BigInteger.valueOf(den)
        val neg = (n.signum() < 0) != (d.signum() < 0)
        val absN = n.abs()
        val absD = d.abs()
        val qr = absN.divideAndRemainder(absD)
        var q = qr[0]
        if (qr[1].shiftLeft(1) >= absD) q = q.add(BigInteger.ONE)
        val r = if (neg) q.negate() else q
        // not longValueExact(): Android has it only from API 31
        if (r.bitLength() > 63) throw ArithmeticException("money value out of range")
        return r.toLong()
    }

    fun percentOf(amount: Long, bp: Long): Long = mulDivRound(amount, bp, BP_100_PERCENT)

    fun roundToStep(amount: Long, step: Long): Long = if (step <= 0) amount else mulDivRound(amount, 1, step) * step

    /** "Rs 1,550.50" */
    fun format(paisa: Long, currency: String = "Rs"): String {
        val neg = paisa < 0
        val abs = Math.abs(paisa)
        val whole = (abs / 100).toString().reversed().chunked(3).joinToString(",").reversed()
        val p = abs % 100
        val body = if (p == 0L) whole else "$whole.${p.toString().padStart(2, '0')}"
        return "${if (neg) "-" else ""}$currency $body"
    }

    /** 1600 -> "16", 1250 -> "12.5" */
    fun bpToPercentString(bp: Long): String {
        val whole = bp / 100
        val frac = Math.abs(bp % 100)
        if (frac == 0L) return "$whole"
        return "$whole.${frac.toString().padStart(2, '0').removeSuffix("0")}"
    }
}
