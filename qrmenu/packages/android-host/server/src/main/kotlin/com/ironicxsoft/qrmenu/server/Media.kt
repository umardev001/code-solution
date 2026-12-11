package com.ironicxsoft.qrmenu.server

import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import com.google.zxing.qrcode.encoder.Encoder
import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.Limits
import com.ironicxsoft.qrmenu.server.print.Png

/** QR codes for the table cards (ZXing, works offline). */
object Qr {
    class Matrix(val size: Int, val dark: (Int, Int) -> Boolean)

    fun matrix(text: String): Matrix {
        val code = Encoder.encode(text, ErrorCorrectionLevel.M, mapOf(EncodeHintType.CHARACTER_SET to "UTF-8"))
        val m = code.matrix
        return Matrix(m.width) { x, y -> m.get(x, y).toInt() == 1 }
    }

    /** QR code as an inline SVG string (prints sharp at any size), 1 module quiet zone like the PC server. */
    fun svg(text: String, margin: Int = 1): String {
        val m = matrix(text)
        val size = m.size + margin * 2
        val d = StringBuilder()
        for (y in 0 until m.size) {
            var x = 0
            while (x < m.size) {
                if (!m.dark(x, y)) { x++; continue }
                var run = 1
                while (x + run < m.size && m.dark(x + run, y)) run++
                d.append("M${x + margin} ${y + margin}h${run}v1h-${run}z")
                x += run
            }
        }
        return """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 $size $size" shape-rendering="crispEdges">""" +
            """<path fill="#ffffff" d="M0 0h${size}v${size}H0z"/><path fill="#000000" d="$d"/></svg>"""
    }

    /** QR code as a PNG (for the Android Server screen), `scale` pixels per module */
    fun png(text: String, scale: Int = 8, margin: Int = 2): ByteArray {
        val m = matrix(text)
        return Png.fromModules(m.size, scale, margin) { x, y -> m.dark(x, y) }
    }
}

/**
 * Photo upload rules (spec Sections 7, 8, 11): only JPG/PNG/WebP, max 1 MB in,
 * re-encoded on the server (strips anything hidden in the file), max 800 px, ~150 KB.
 */
object Images {
    class Processed(val data: ByteArray, val width: Int, val height: Int, val ext: String)

    /** "jpeg" / "png" / "webp" from the first bytes, else null */
    fun sniff(b: ByteArray): String? = when {
        b.size >= 3 && b[0] == 0xFF.toByte() && b[1] == 0xD8.toByte() && b[2] == 0xFF.toByte() -> "jpeg"
        b.size >= 8 && b[0] == 0x89.toByte() && b[1] == 'P'.code.toByte() && b[2] == 'N'.code.toByte() && b[3] == 'G'.code.toByte() -> "png"
        b.size >= 12 && String(b, 0, 4, Charsets.ISO_8859_1) == "RIFF" && String(b, 8, 4, Charsets.ISO_8859_1) == "WEBP" -> "webp"
        else -> null
    }

    private fun checkInput(input: ByteArray?) {
        if (input == null || input.isEmpty()) throw ApiError("VALIDATION_ERROR", "Image body is empty")
        if (input.size > Limits.imageMaxBytes) throw ApiError("PAYLOAD_TOO_LARGE", "Image must be 1 MB or smaller")
        if (sniff(input) == null) throw ApiError("UNSUPPORTED_MEDIA_TYPE", "Only JPG, PNG or WebP images are allowed")
    }

    private fun decode(platform: Platform, input: ByteArray, maxPx: Int) =
        try { platform.decodeImage(input, maxPx, maxPx) } catch (_: Exception) { null }
            ?: throw ApiError("UNSUPPORTED_MEDIA_TYPE", "Only JPG, PNG or WebP images are allowed")

    /** Menu item photo -> JPEG on white, max 800x800; quality (then size) lowered until <= ~150 KB. */
    fun processItemImage(platform: Platform, input: ByteArray?): Processed {
        checkInput(input)
        var quality = 82
        var maxPx = Limits.imageMaxPx.toInt()
        while (true) {
            val px = decode(platform, input!!, maxPx)
            // flatten transparency onto white
            val argb = px.argb
            for (i in argb.indices) {
                val c = argb[i]
                val a = c ushr 24
                if (a != 255) {
                    val r = ((c shr 16 and 255) * a + 255 * (255 - a)) / 255
                    val g = ((c shr 8 and 255) * a + 255 * (255 - a)) / 255
                    val bl = ((c and 255) * a + 255 * (255 - a)) / 255
                    argb[i] = (0xFF shl 24) or (r shl 16) or (g shl 8) or bl
                }
            }
            val data = platform.encodeJpeg(px, quality)
            if (data.size <= Limits.imageTargetBytes || maxPx <= 320) return Processed(data, px.width, px.height, "jpg")
            if (quality > 50) quality -= 10 else maxPx = Math.round(maxPx * 0.8).toInt()
        }
    }

    /** Logo -> PNG (keeps transparency), max 400 px. */
    fun processLogo(platform: Platform, input: ByteArray?): Processed {
        checkInput(input)
        val px = decode(platform, input!!, 400)
        return Processed(Png.fromPixels(px), px.width, px.height, "png")
    }
}
