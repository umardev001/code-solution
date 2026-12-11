package com.ironicxsoft.qrmenu.server.print

import com.ironicxsoft.qrmenu.server.Bitmap
import com.ironicxsoft.qrmenu.server.Platform
import com.ironicxsoft.qrmenu.server.TextRun
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.list
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import java.io.File

/**
 * SlipDoc -> 1-bit bitmap the width of the paper (58 mm = 384 dots, 80 mm = 576 dots),
 * same layout rules as server-node/src/print/render.ts. Text is drawn by the platform
 * (Android Canvas / Java2D) with the bundled Poppins and Noto Nastaliq Urdu fonts, so
 * Urdu prints on any cheap thermal printer (spec Section 12).
 */
class SlipRenderer(private val platform: Platform) {
    companion object {
        /** Latin font size in dots (203 dpi). Urdu is drawn a little bigger. */
        val SIZE_PX = mapOf("sm" to 20f, "md" to 24f, "lg" to 30f, "xl" to 42f)
        const val URDU_SCALE = 1.12f
        const val PAD_X = 6
        const val COL_GAP = 6
        const val BLOCK_GAP = 2

        private fun isArabic(cp: Int) = cp in 0x0600..0x06FF || cp in 0x0750..0x077F || cp in 0x08A0..0x08FF || cp in 0xFB50..0xFDFF || cp in 0xFE70..0xFEFF
        private const val NEUTRAL_CHARS = "0123456789.,:;!?()[]{}-+/\\*#%&'\"@=_|~^`<>،؛؟۔٫٬"
        private fun isNeutral(cp: Int) = Character.isWhitespace(cp) || (cp < 0x10000 && NEUTRAL_CHARS.indexOf(cp.toChar()) >= 0)

        /** split text into Urdu and Latin runs; digits, spaces and punctuation stay with their run */
        fun scriptRuns(text: String): List<Pair<Boolean, String>> {
            val runs = ArrayList<Pair<Boolean, StringBuilder>>()
            var pending = StringBuilder()
            var i = 0
            while (i < text.length) {
                val cp = text.codePointAt(i)
                val ch = String(Character.toChars(cp))
                i += Character.charCount(cp)
                if (isNeutral(cp)) {
                    if (runs.isNotEmpty()) runs.last().second.append(ch) else pending.append(ch)
                    continue
                }
                val urdu = isArabic(cp)
                if (runs.isEmpty() || runs.last().first != urdu) {
                    runs.add(urdu to StringBuilder().append(pending).append(ch))
                    pending = StringBuilder()
                } else {
                    runs.last().second.append(ch)
                }
            }
            if (pending.isNotEmpty()) runs.add(false to pending)
            return runs.map { it.first to it.second.toString() }
        }

        fun startsWithUrdu(text: String): Boolean {
            var i = 0
            while (i < text.length) {
                val cp = text.codePointAt(i)
                i += Character.charCount(cp)
                if (isNeutral(cp)) continue
                return isArabic(cp)
            }
            return false
        }

        fun empty(width: Int, height: Int) = Bitmap(width, height)

        fun blit(dst: Bitmap, src: Bitmap, x: Int, y: Int, invert: Boolean = false) {
            for (r in 0 until src.height) {
                val dy = y + r
                if (dy < 0 || dy >= dst.height) continue
                for (c in 0 until src.width) {
                    val dx = x + c
                    if (dx < 0 || dx >= dst.width) continue
                    if (src.data[r * src.width + c].toInt() != 0) dst.data[dy * dst.width + dx] = if (invert) 0 else 1
                }
            }
        }

        fun fill(dst: Bitmap, x: Int, y: Int, w: Int, h: Int) {
            for (r in y until minOf(y + h, dst.height)) {
                java.util.Arrays.fill(dst.data, r * dst.width + maxOf(0, x), r * dst.width + minOf(dst.width, x + w), 1)
            }
        }

        fun place(colWidth: Int, w: Int, align: String): Int = when (align) {
            "center" -> maxOf(0, (colWidth - w) / 2)
            "right" -> maxOf(0, colWidth - w)
            else -> 0
        }
    }

    private fun textBitmap(text: String, maxWidth: Int, size: String, bold: Boolean, align: String): Bitmap {
        if (text.isBlank() || maxWidth < 8) return empty(maxOf(1, maxWidth), 0)
        val px = SIZE_PX[size] ?: 24f
        val runs = scriptRuns(text).map { (urdu, t) -> TextRun(t, urdu, if (urdu) px * URDU_SCALE else px, bold) }
        return platform.textBitmap(runs, maxWidth, align)
    }

    private fun logoBitmap(path: File, maxWidth: Int): Bitmap {
        val p = platform.decodeImage(path.readBytes(), (maxWidth * 0.6).toInt(), 140) ?: return empty(maxWidth, 0)
        val w = p.width
        val h = p.height
        // flatten on white, grey, then Floyd-Steinberg dithering so photos still look right in black and white
        val px = FloatArray(w * h) { i ->
            val c = p.argb[i]
            val a = (c ushr 24) / 255f
            val r = ((c shr 16) and 0xff) * a + 255 * (1 - a)
            val g = ((c shr 8) and 0xff) * a + 255 * (1 - a)
            val b = (c and 0xff) * a + 255 * (1 - a)
            0.2126f * r + 0.7152f * g + 0.0722f * b
        }
        val out = empty(w, h)
        for (y in 0 until h) {
            for (x in 0 until w) {
                val i = y * w + x
                val old = px[i]
                val black = old < 128
                out.data[i] = if (black) 1 else 0
                val err = old - (if (black) 0f else 255f)
                if (x + 1 < w) px[i + 1] += err * 7 / 16
                if (y + 1 < h) {
                    if (x > 0) px[i + w - 1] += err * 3 / 16
                    px[i + w] += err * 5 / 16
                    if (x + 1 < w) px[i + w + 1] += err / 16
                }
            }
        }
        return out
    }

    private fun renderBlock(block: JMap, width: Int, logoPath: File?): Bitmap {
        val inner = width - PAD_X * 2
        when (block.str("t")) {
            "space" -> return empty(width, block.long("h").toInt())
            "line" -> {
                val style = block.strOrNull("style") ?: "solid"
                val h = if (style == "double") 14 else 12
                val bmp = empty(width, h)
                fun drawLine(y: Int) {
                    for (x in PAD_X until width - PAD_X) {
                        if (style == "dashed" && x % 14 >= 8) continue
                        bmp.data[y * width + x] = 1
                        bmp.data[(y + 1) * width + x] = 1
                    }
                }
                if (style == "double") { drawLine(4); drawLine(8) } else drawLine(5)
                return bmp
            }
            "logo" -> {
                if (logoPath == null || !logoPath.isFile) return empty(width, 0)
                return try {
                    val logo = logoBitmap(logoPath, inner)
                    val bmp = empty(width, logo.height + 6)
                    blit(bmp, logo, place(width, logo.width, "center"), 0)
                    bmp
                } catch (_: Exception) {
                    empty(width, 0) // a broken logo must never stop a bill
                }
            }
            "text" -> {
                val size = block.strOrNull("size") ?: "md"
                val text = block.str("text")
                val align = block.strOrNull("align") ?: if (startsWithUrdu(text)) "right" else "left"
                val invert = block["invert"] == true
                val padIn = if (invert) 6 else 0
                val txt = textBitmap(text, inner - padIn * 2, size, block["bold"] == true, align)
                if (txt.height == 0) return empty(width, 0)
                val padY = if (invert) 4 else 0
                val bmp = empty(width, txt.height + padY * 2)
                if (invert) fill(bmp, PAD_X, 0, inner, bmp.height)
                blit(bmp, txt, PAD_X + padIn + place(inner - padIn * 2, txt.width, align), padY, invert)
                return bmp
            }
            "row" -> {
                val size = block.strOrNull("size") ?: "md"
                val cols = block.list("cols").map { it.asMap() }
                class Part(val colW: Int, val align: String, val bmp: Bitmap)
                val parts = cols.mapIndexed { i, c ->
                    val colW = Math.floor(inner * (c["w"] as Number).toDouble()).toInt() - (if (i < cols.size - 1) COL_GAP else 0)
                    val text = c.str("text")
                    val align = c.strOrNull("align") ?: if (startsWithUrdu(text)) "right" else "left"
                    Part(colW, align, textBitmap(text, colW, size, block["bold"] == true, align))
                }
                val h = parts.maxOfOrNull { it.bmp.height } ?: 0
                val bmp = empty(width, maxOf(0, h))
                var x = PAD_X
                cols.forEachIndexed { i, c ->
                    val p = parts[i]
                    blit(bmp, p.bmp, x + place(p.colW, p.bmp.width, p.align), 0)
                    x += Math.floor(inner * (c["w"] as Number).toDouble()).toInt()
                }
                return bmp
            }
            else -> return empty(width, 0)
        }
    }

    fun render(slip: JMap, logoPath: File?): Bitmap {
        val width = Slips.PAPER_DOTS[slip.long("paper").toInt()] ?: 576
        val blocks = slip.list("blocks").map { it.asMap() }
        val parts = blocks.map { renderBlock(it, width, logoPath) }
        val top = 8
        val bottom = 16
        val height = top + bottom + parts.sumOf { if (it.height > 0) it.height + BLOCK_GAP else 0 }
        val out = empty(width, if (blocks.isEmpty()) 0 else height)
        var y = top
        for (p in parts) {
            if (p.height == 0) continue
            blit(out, p, 0, y)
            y += p.height + BLOCK_GAP
        }
        return out
    }
}
