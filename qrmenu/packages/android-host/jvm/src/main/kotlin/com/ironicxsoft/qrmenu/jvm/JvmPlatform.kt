package com.ironicxsoft.qrmenu.jvm

import com.ironicxsoft.qrmenu.server.Bitmap
import com.ironicxsoft.qrmenu.server.Pixels
import com.ironicxsoft.qrmenu.server.Platform
import com.ironicxsoft.qrmenu.server.TextRun
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.print.PrintError
import java.awt.Color
import java.awt.Font
import java.awt.RenderingHints
import java.awt.font.FontRenderContext
import java.awt.font.LineBreakMeasurer
import java.awt.font.TextAttribute
import java.awt.font.TextLayout
import java.awt.image.BufferedImage
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.Inet4Address
import java.net.NetworkInterface
import java.text.AttributedString
import javax.imageio.IIOImage
import javax.imageio.ImageIO
import javax.imageio.ImageWriteParam

/**
 * The PC runner of the Kotlin server (tests + CI). Java2D draws the slips; the Android app
 * has its own Platform with Canvas/StaticLayout and Bluetooth.
 */
class JvmPlatform(private val fontsDir: File?) : Platform {
    override val name = "jvm"

    private fun loadFont(file: String, fallback: Font): Font = try {
        val f = fontsDir?.let { File(it, file) }
        if (f != null && f.isFile) Font.createFont(Font.TRUETYPE_FONT, f) else fallback
    } catch (_: Exception) {
        fallback
    }

    private val latin = loadFont("Poppins-Regular.ttf", Font(Font.SANS_SERIF, Font.PLAIN, 12))
    private val latinBold = loadFont("Poppins-Bold.ttf", Font(Font.SANS_SERIF, Font.BOLD, 12))
    private val urdu = loadFont("NotoNastaliqUrdu-Variable.ttf", Font(Font.SANS_SERIF, Font.PLAIN, 12))

    override fun decodeImage(bytes: ByteArray, maxW: Int, maxH: Int): Pixels? {
        val src = ImageIO.read(ByteArrayInputStream(bytes)) ?: return null
        val scale = minOf(1.0, maxW.toDouble() / src.width, maxH.toDouble() / src.height)
        val w = maxOf(1, Math.round(src.width * scale).toInt())
        val h = maxOf(1, Math.round(src.height * scale).toInt())
        val out = BufferedImage(w, h, BufferedImage.TYPE_INT_ARGB)
        val g = out.createGraphics()
        g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC)
        g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY)
        g.drawImage(src, 0, 0, w, h, null)
        g.dispose()
        return Pixels(w, h, out.getRGB(0, 0, w, h, null, 0, w))
    }

    override fun encodeJpeg(p: Pixels, quality: Int): ByteArray {
        val img = BufferedImage(p.width, p.height, BufferedImage.TYPE_INT_RGB)
        img.setRGB(0, 0, p.width, p.height, p.argb, 0, p.width)
        val writer = ImageIO.getImageWritersByFormatName("jpeg").next()
        val out = ByteArrayOutputStream()
        ImageIO.createImageOutputStream(out).use { ios ->
            writer.output = ios
            val param = writer.defaultWriteParam
            param.compressionMode = ImageWriteParam.MODE_EXPLICIT
            param.compressionQuality = quality / 100f
            writer.write(null, IIOImage(img, null, null), param)
            writer.dispose()
        }
        return out.toByteArray()
    }

    override fun textBitmap(runs: List<TextRun>, maxWidth: Int, align: String): Bitmap {
        val text = runs.joinToString("") { it.text }
        if (text.isBlank()) return Bitmap(maxOf(1, maxWidth), 0)
        val attr = AttributedString(text)
        var pos = 0
        for (r in runs) {
            if (r.text.isEmpty()) continue
            val base = if (r.urdu) urdu else if (r.bold) latinBold else latin
            attr.addAttribute(TextAttribute.FONT, base.deriveFont(r.sizePx), pos, pos + r.text.length)
            pos += r.text.length
        }
        val rtl = runs.firstOrNull { it.text.isNotBlank() }?.urdu == true
        attr.addAttribute(TextAttribute.RUN_DIRECTION, if (rtl) TextAttribute.RUN_DIRECTION_RTL else TextAttribute.RUN_DIRECTION_LTR)
        val frc = FontRenderContext(null, true, true)
        val layouts = ArrayList<TextLayout>()
        var start = 0
        // paragraphs split at line breaks, each wrapped to the width
        for (para in text.split('\n')) {
            val end = start + para.length
            if (para.isNotEmpty()) {
                val lbm = LineBreakMeasurer(attr.getIterator(null, start, end), frc)
                while (lbm.position < end) layouts.add(lbm.nextLayout(maxWidth.toFloat()))
            }
            start = end + 1
        }
        val lineHeights = layouts.map { Math.ceil((it.ascent + it.descent + it.leading).toDouble()).toInt() }
        val height = lineHeights.sum()
        if (height <= 0) return Bitmap(maxOf(1, maxWidth), 0)
        val img = BufferedImage(maxWidth, height, BufferedImage.TYPE_BYTE_GRAY)
        val g = img.createGraphics()
        g.color = Color.WHITE
        g.fillRect(0, 0, maxWidth, height)
        g.color = Color.BLACK
        g.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON)
        g.setRenderingHint(RenderingHints.KEY_FRACTIONALMETRICS, RenderingHints.VALUE_FRACTIONALMETRICS_ON)
        var y = 0f
        layouts.forEachIndexed { i, l ->
            val w = l.visibleAdvance
            val x = when (align) {
                "right" -> maxWidth - w
                "center" -> (maxWidth - w) / 2
                else -> 0f
            }
            l.draw(g, maxOf(0f, x), y + l.ascent)
            y += lineHeights[i]
        }
        g.dispose()
        val bmp = Bitmap(maxWidth, height)
        val raster = img.raster
        val row = IntArray(maxWidth)
        for (yy in 0 until height) {
            raster.getSamples(0, yy, maxWidth, 1, 0, row)
            for (xx in 0 until maxWidth) if (row[xx] < 128) bmp.data[yy * maxWidth + xx] = 1
        }
        return bmp
    }

    override fun sendBluetooth(address: String, data: ByteArray, timeoutMs: Int) {
        throw PrintError("Bluetooth printers work only on the Android phone", true)
    }

    /** a device path such as /dev/usb/lp0 (or a file, for tests): the bytes are appended */
    override fun sendUsb(address: String, data: ByteArray) {
        try {
            FileOutputStream(address.trim(), true).use { it.write(data) }
        } catch (e: Exception) {
            throw PrintError("USB printer ${address.trim()}: ${e.message}", false)
        }
    }

    override fun lanAddresses(): List<String> {
        val out = ArrayList<String>()
        try {
            for (ni in NetworkInterface.getNetworkInterfaces()) {
                if (!ni.isUp || ni.isLoopback) continue
                for (a in ni.inetAddresses) if (a is Inet4Address && !a.isLoopbackAddress) out.add(a.hostAddress)
            }
        } catch (_: Exception) {
            // no network
        }
        val private = Regex("^(192\\.168\\.|10\\.|172\\.(1[6-9]|2\\d|3[01])\\.)")
        return out.sortedBy { if (private.containsMatchIn(it)) 0 else 1 }
    }

    override fun deviceStatus(): JMap = emptyMap()
}
