package com.ironicxsoft.qrmenu.server.print

import com.ironicxsoft.qrmenu.server.Bitmap
import com.ironicxsoft.qrmenu.server.Pixels
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.util.zip.CRC32
import java.util.zip.Deflater

/** Small PNG writer (no platform image library needed): grey, 1-bit and RGBA. */
object Png {
    private fun chunk(out: DataOutputStream, type: String, data: ByteArray) {
        out.writeInt(data.size)
        val t = type.toByteArray(Charsets.US_ASCII)
        out.write(t)
        out.write(data)
        val crc = CRC32()
        crc.update(t)
        crc.update(data)
        out.writeInt(crc.value.toInt())
    }

    private fun encode(width: Int, height: Int, bitDepth: Int, colorType: Int, rowBytes: Int, row: (Int, ByteArray) -> Unit): ByteArray {
        val raw = ByteArrayOutputStream()
        val line = ByteArray(rowBytes)
        for (y in 0 until height) {
            raw.write(0) // filter: none
            java.util.Arrays.fill(line, 0)
            row(y, line)
            raw.write(line)
        }
        val deflater = Deflater(9)
        deflater.setInput(raw.toByteArray())
        deflater.finish()
        val z = ByteArrayOutputStream()
        val buf = ByteArray(65536)
        while (!deflater.finished()) z.write(buf, 0, deflater.deflate(buf))
        deflater.end()
        val bytes = ByteArrayOutputStream()
        val out = DataOutputStream(bytes)
        out.write(byteArrayOf(0x89.toByte(), 'P'.code.toByte(), 'N'.code.toByte(), 'G'.code.toByte(), 0x0d, 0x0a, 0x1a, 0x0a))
        val ihdr = ByteArrayOutputStream()
        DataOutputStream(ihdr).apply {
            writeInt(width); writeInt(height); writeByte(bitDepth); writeByte(colorType); writeByte(0); writeByte(0); writeByte(0)
        }
        chunk(out, "IHDR", ihdr.toByteArray())
        chunk(out, "IDAT", z.toByteArray())
        chunk(out, "IEND", ByteArray(0))
        return bytes.toByteArray()
    }

    /** black/white PNG of a slip bitmap (1 = black): exactly what goes to the printer */
    fun fromBitmap(bmp0: Bitmap): ByteArray {
        val bmp = if (bmp0.height == 0) Bitmap(bmp0.width, 1) else bmp0
        val rowBytes = (bmp.width + 7) / 8
        return encode(bmp.width, bmp.height, 1, 0, rowBytes) { y, line ->
            for (x in 0 until bmp.width) {
                // grey 1-bit: 1 = white
                if (bmp.data[y * bmp.width + x].toInt() == 0) line[x shr 3] = (line[x shr 3].toInt() or (0x80 ushr (x and 7))).toByte()
            }
        }
    }

    /** 1-bit PNG from a module matrix (QR codes): true = black */
    fun fromModules(size: Int, scale: Int, margin: Int, black: (Int, Int) -> Boolean): ByteArray {
        val px = (size + margin * 2) * scale
        val rowBytes = (px + 7) / 8
        return encode(px, px, 1, 0, rowBytes) { y, line ->
            val my = y / scale - margin
            for (x in 0 until px) {
                val mx = x / scale - margin
                val isBlack = mx in 0 until size && my in 0 until size && black(mx, my)
                if (!isBlack) line[x shr 3] = (line[x shr 3].toInt() or (0x80 ushr (x and 7))).toByte()
            }
        }
    }

    /** RGBA PNG (logos keep transparency) */
    fun fromPixels(p: Pixels): ByteArray = encode(p.width, p.height, 8, 6, p.width * 4) { y, line ->
        for (x in 0 until p.width) {
            val c = p.argb[y * p.width + x]
            line[x * 4] = (c shr 16).toByte()
            line[x * 4 + 1] = (c shr 8).toByte()
            line[x * 4 + 2] = c.toByte()
            line[x * 4 + 3] = (c ushr 24).toByte()
        }
    }
}
