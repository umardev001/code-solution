package com.ironicxsoft.qrmenu.server.print

import com.ironicxsoft.qrmenu.server.Bitmap
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException

/**
 * ESC/POS (spec Section 12): the slip bitmap goes as GS v 0 raster bands, then feed + cut
 * (GS V), and the cash drawer opens with ESC p. Same bytes as server-node/src/print/escpos.ts.
 */
object EscPos {
    private const val ESC = 0x1b
    private const val GS = 0x1d
    private const val DLE = 0x10
    private const val EOT = 0x04

    val INIT = byteArrayOf(ESC.toByte(), 0x40)
    val FEED = byteArrayOf(ESC.toByte(), 0x64, 0x04)
    val CUT = byteArrayOf(GS.toByte(), 0x56, 0x01)
    val DRAWER = byteArrayOf(ESC.toByte(), 0x70, 0x00, 0x19, 0xfa.toByte())
    val STATUS_PAPER = byteArrayOf(DLE.toByte(), EOT.toByte(), 0x04)

    /** rows per GS v 0 command: small bands keep cheap printers' buffers happy */
    private const val BAND_ROWS = 240

    fun rasterCommands(bmp: Bitmap, out: ByteArrayOutputStream) {
        val bytesPerRow = (bmp.width + 7) / 8
        var y0 = 0
        while (y0 < bmp.height) {
            val rows = minOf(BAND_ROWS, bmp.height - y0)
            out.write(byteArrayOf(GS.toByte(), 0x76, 0x30, 0x00, (bytesPerRow and 0xff).toByte(), (bytesPerRow shr 8).toByte(), (rows and 0xff).toByte(), (rows shr 8).toByte()))
            val body = ByteArray(bytesPerRow * rows)
            for (r in 0 until rows) {
                val src = (y0 + r) * bmp.width
                for (x in 0 until bmp.width) {
                    if (bmp.data[src + x].toInt() != 0) {
                        val i = r * bytesPerRow + (x shr 3)
                        body[i] = (body[i].toInt() or (0x80 ushr (x and 7))).toByte()
                    }
                }
            }
            out.write(body)
            y0 += BAND_ROWS
        }
    }

    /** complete job: init, raster, feed + cut, drawer */
    fun encodeJob(bmp: Bitmap, cut: Boolean, drawer: Boolean): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(INIT)
        if (bmp.height > 0) rasterCommands(bmp, out)
        if (cut) { out.write(FEED); out.write(CUT) }
        if (drawer) out.write(DRAWER)
        return out.toByteArray()
    }

    /** DLE EOT 4 reply: bits 5+6 = paper end, bits 2+3 = paper near end */
    fun paperStatus(b: Int): String = when {
        b and 0x60 == 0x60 -> "out"
        b and 0x0c == 0x0c -> "near_end"
        else -> "ok"
    }
}

/** permanent = retrying will never help (e.g. unsupported connection) */
class PrintError(message: String, val permanent: Boolean = false) : Exception(message)

/** statusTimeoutMs: a phone on WiFi can take longer than a PC on a cable to hear the paper sensor */
class SendOptions(var connectTimeoutMs: Int = 3000, var ioTimeoutMs: Int = 15000, var statusTimeoutMs: Int = 1000)

object Lan {
    private val ADDRESS = Regex("^([A-Za-z0-9.-]+)(?::(\\d{1,5}))?$")

    fun parse(address: String): Pair<String, Int> {
        val m = ADDRESS.matchEntire(address.trim()) ?: throw PrintError("Bad printer address \"$address\"", true)
        return m.groupValues[1] to (m.groupValues[2].toIntOrNull() ?: 9100)
    }

    /**
     * Raw TCP (port 9100) like the Node server: ask the paper sensor first (DLE EOT 4),
     * refuse when the paper is out, print to printers that do not answer the status.
     * Blocking: call it off the database thread.
     */
    fun send(address: String, data: ByteArray, opts: SendOptions) {
        val (host, port) = parse(address)
        val socket = Socket()
        try {
            try {
                socket.connect(InetSocketAddress(host, port), opts.connectTimeoutMs)
            } catch (e: SocketTimeoutException) {
                throw PrintError("Printer $host:$port not reachable: is it on and on the same WiFi/LAN?")
            } catch (e: java.net.ConnectException) {
                throw PrintError("Printer $host:$port refused the connection (is it a printer? port 9100?)")
            } catch (e: java.net.UnknownHostException) {
                throw PrintError("Printer address $host not found")
            } catch (e: IOException) {
                throw PrintError("Printer $host:$port not reachable: is it on and on the same WiFi/LAN?")
            }
            val out = socket.getOutputStream()
            val inp = socket.getInputStream()
            try {
                out.write(EscPos.STATUS_PAPER)
                out.flush()
                socket.soTimeout = opts.statusTimeoutMs
                val buf = ByteArray(16)
                val n = try { inp.read(buf) } catch (_: SocketTimeoutException) { 0 }
                if (n > 0 && EscPos.paperStatus(buf[n - 1].toInt() and 0xff) == "out") throw PrintError("Printer $host:$port: paper khatam (paper out)")
                // like the Node server: a printer that hangs up after the status question did not print
                if (n < 0) throw PrintError("Printer $host:$port closed the connection")
                socket.soTimeout = opts.ioTimeoutMs
                out.write(data)
                out.flush()
                socket.shutdownOutput()
                // most printers close after the data; do not wait long if one keeps the line open
                socket.soTimeout = 1500
                try { while (inp.read(buf) >= 0) Unit } catch (_: IOException) { }
            } catch (e: PrintError) {
                throw e
            } catch (e: SocketTimeoutException) {
                throw PrintError("Printer $host:$port stopped answering while printing")
            } catch (e: IOException) {
                throw PrintError("Printer $host:$port closed the connection while printing")
            }
        } finally {
            try { socket.close() } catch (_: IOException) { }
        }
    }
}
