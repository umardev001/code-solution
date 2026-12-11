package com.ironicxsoft.qrmenu.host

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Typeface
import android.media.ExifInterface
import android.os.Build
import android.provider.Settings
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextDirectionHeuristics
import android.text.TextPaint
import android.text.style.AbsoluteSizeSpan
import android.text.style.TypefaceSpan
import com.ironicxsoft.qrmenu.server.Pixels
import com.ironicxsoft.qrmenu.server.Platform
import com.ironicxsoft.qrmenu.server.TextRun
import com.ironicxsoft.qrmenu.server.print.PrintError
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import android.graphics.Bitmap as AndroidBitmap
import com.ironicxsoft.qrmenu.server.Bitmap as SlipBitmap

/**
 * The Android side of the server: photos with BitmapFactory, slip text with StaticLayout
 * (Urdu in Noto Nastaliq, right to left), Bluetooth Classic SPP printers (spec Section 12).
 */
class AndroidPlatform(private val context: Context) : Platform {
    override val name = "android"

    /**
     * License device code source. ANDROID_ID stays the same for this app on this phone (it changes
     * only after a factory reset), so a license key keeps working across app updates.
     */
    @SuppressLint("HardwareIds")
    override fun deviceId(): String? =
        Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)?.takeIf { it.isNotBlank() }?.let { "android:$it" }

    private fun font(file: String, fallback: Typeface): Typeface = try {
        Typeface.createFromAsset(context.assets, "fonts/$file")
    } catch (_: Exception) {
        fallback
    }

    private val latin by lazy { font("Poppins-Regular.ttf", Typeface.DEFAULT) }
    private val latinBold by lazy { font("Poppins-Bold.ttf", Typeface.DEFAULT_BOLD) }
    private val urdu by lazy { font("NotoNastaliqUrdu-Variable.ttf", Typeface.DEFAULT) }

    // ---------------- photos ----------------

    override fun decodeImage(bytes: ByteArray, maxW: Int, maxH: Int): Pixels? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val orientation = try {
            ExifInterface(ByteArrayInputStream(bytes)).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
        } catch (_: Exception) {
            ExifInterface.ORIENTATION_NORMAL
        }
        val swap = orientation == ExifInterface.ORIENTATION_ROTATE_90 || orientation == ExifInterface.ORIENTATION_ROTATE_270 ||
            orientation == ExifInterface.ORIENTATION_TRANSPOSE || orientation == ExifInterface.ORIENTATION_TRANSVERSE
        val srcW = if (swap) bounds.outHeight else bounds.outWidth
        val srcH = if (swap) bounds.outWidth else bounds.outHeight
        val scale = min(1.0, min(maxW.toDouble() / srcW, maxH.toDouble() / srcH))
        val targetW = max(1, (srcW * scale).roundToInt())
        val targetH = max(1, (srcH * scale).roundToInt())
        // decode at a power-of-two size that is still at least the target (saves memory on 12 MP photos)
        var sample = 1
        while (srcW / (sample * 2) >= targetW && srcH / (sample * 2) >= targetH) sample *= 2
        val opts = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = AndroidBitmap.Config.ARGB_8888
        }
        val decoded = try {
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
        } catch (_: OutOfMemoryError) {
            null
        } ?: return null
        val m = Matrix()
        when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> m.postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> m.postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> m.postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> m.postScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> m.postScale(1f, -1f)
            ExifInterface.ORIENTATION_TRANSPOSE -> { m.postRotate(90f); m.postScale(-1f, 1f) }
            ExifInterface.ORIENTATION_TRANSVERSE -> { m.postRotate(270f); m.postScale(-1f, 1f) }
        }
        val rotatedW = if (swap) decoded.height else decoded.width
        val s = targetW.toFloat() / rotatedW
        m.postScale(s, s)
        val out = AndroidBitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, m, true)
        if (out !== decoded) decoded.recycle()
        val w = out.width
        val h = out.height
        val px = IntArray(w * h)
        out.getPixels(px, 0, w, 0, 0, w, h)
        out.recycle()
        return Pixels(w, h, px)
    }

    override fun encodeJpeg(p: Pixels, quality: Int): ByteArray {
        val bmp = AndroidBitmap.createBitmap(p.argb, p.width, p.height, AndroidBitmap.Config.ARGB_8888)
        val out = ByteArrayOutputStream()
        bmp.compress(AndroidBitmap.CompressFormat.JPEG, quality.coerceIn(1, 100), out)
        bmp.recycle()
        return out.toByteArray()
    }

    // ---------------- slip text ----------------

    override fun textBitmap(runs: List<TextRun>, maxWidth: Int, align: String): SlipBitmap {
        val width = max(1, maxWidth)
        val text = runs.joinToString("") { it.text }
        if (text.isBlank()) return SlipBitmap(width, 0)
        val sb = SpannableStringBuilder(text)
        var pos = 0
        for (r in runs) {
            if (r.text.isEmpty()) continue
            val end = pos + r.text.length
            val face = if (r.urdu) urdu else if (r.bold) latinBold else latin
            sb.setSpan(TypefaceSpan(face), pos, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            sb.setSpan(AbsoluteSizeSpan(max(1, r.sizePx.roundToInt())), pos, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            pos = end
        }
        val first = runs.firstOrNull { it.text.isNotBlank() }
        val rtl = first?.urdu == true
        val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK
            textSize = first?.sizePx ?: 24f
            typeface = latin
        }
        // Layout.Alignment is relative to the text direction: map the absolute left/right/center
        val alignment = when (align) {
            "center" -> Layout.Alignment.ALIGN_CENTER
            "right" -> if (rtl) Layout.Alignment.ALIGN_NORMAL else Layout.Alignment.ALIGN_OPPOSITE
            else -> if (rtl) Layout.Alignment.ALIGN_OPPOSITE else Layout.Alignment.ALIGN_NORMAL
        }
        val layout = StaticLayout.Builder.obtain(sb, 0, sb.length, paint, width)
            .setAlignment(alignment)
            .setTextDirection(if (rtl) TextDirectionHeuristics.RTL else TextDirectionHeuristics.LTR)
            .setIncludePad(true)
            .setLineSpacing(0f, 1f)
            .build()
        val height = layout.height
        if (height <= 0) return SlipBitmap(width, 0)
        val bmp = AndroidBitmap.createBitmap(width, height, AndroidBitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        canvas.drawColor(Color.WHITE)
        layout.draw(canvas)
        val px = IntArray(width * height)
        bmp.getPixels(px, 0, width, 0, 0, width, height)
        bmp.recycle()
        val out = SlipBitmap(width, height)
        for (i in px.indices) {
            val c = px[i]
            val lum = (Color.red(c) * 299 + Color.green(c) * 587 + Color.blue(c) * 114) / 1000
            if (lum < 128) out.data[i] = 1
        }
        return out
    }

    // ---------------- Bluetooth printers (spec Section 12) ----------------

    private val btLock = Any()

    @SuppressLint("MissingPermission") // checked in hasBluetoothPermission()
    override fun sendBluetooth(address: String, data: ByteArray, timeoutMs: Int) {
        val mac = address.trim().uppercase()
        if (!BluetoothAdapter.checkBluetoothAddress(mac)) {
            throw PrintError("Bluetooth address \"$address\" is not valid. It looks like 66:22:B3:01:A4:7C (Server screen > Bluetooth printers).", true)
        }
        if (!hasBluetoothPermission(context)) {
            throw PrintError("Allow \"Nearby devices\" for QR Menu Server (Server screen > Phone setup), then print again.")
        }
        val adapter = context.getSystemService(BluetoothManager::class.java)?.adapter
            ?: throw PrintError("This phone has no Bluetooth", true)
        if (!adapter.isEnabled) throw PrintError("Bluetooth is off on the server phone. Turn it on.")
        val device = adapter.getRemoteDevice(mac)
        val connectTimeout = timeoutMs.coerceIn(3000, 10_000)
        synchronized(btLock) {
            try {
                adapter.cancelDiscovery()
            } catch (_: SecurityException) {
                // only slows the connection down
            }
            val socket = try {
                connect(device, secure = true, connectTimeout)
            } catch (first: IOException) {
                if (first is PrinterTimeout) throw PrintError(first.message ?: "Bluetooth printer did not answer")
                // many cheap printers only accept the insecure RFCOMM channel
                try {
                    connect(device, secure = false, connectTimeout)
                } catch (e: IOException) {
                    throw PrintError("Cannot connect to the Bluetooth printer $mac (${e.message ?: "no answer"}). Is it on, paired with this phone, and not printing for another phone?")
                }
            }
            try {
                val out = socket.outputStream
                var i = 0
                while (i < data.size) {
                    val n = min(CHUNK, data.size - i)
                    out.write(data, i, n)
                    out.flush()
                    i += n
                }
                // the printer is still receiving: closing at once cuts the end of the slip on some models
                Thread.sleep((300L + data.size / 40).coerceAtMost(4000L))
            } catch (e: IOException) {
                throw PrintError("Bluetooth printer $mac stopped while printing: ${e.message}")
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            } finally {
                try {
                    socket.close()
                } catch (_: IOException) {
                    // already closed
                }
            }
        }
    }

    private class PrinterTimeout(message: String) : IOException(message)

    @SuppressLint("MissingPermission")
    private fun connect(device: BluetoothDevice, secure: Boolean, timeoutMs: Int): BluetoothSocket {
        val socket = if (secure) device.createRfcommSocketToServiceRecord(SPP) else device.createInsecureRfcommSocketToServiceRecord(SPP)
        val timedOut = AtomicBoolean(false)
        // BluetoothSocket.connect() has no timeout: a watchdog closes the socket instead
        val watchdog = Thread {
            try {
                Thread.sleep(timeoutMs.toLong())
                timedOut.set(true)
                socket.close()
            } catch (_: InterruptedException) {
                // connected in time
            } catch (_: IOException) {
                // already closed
            }
        }
        watchdog.isDaemon = true
        watchdog.start()
        try {
            socket.connect()
            return socket
        } catch (e: IOException) {
            try {
                socket.close()
            } catch (_: IOException) {
                // ignore
            }
            if (timedOut.get()) throw PrinterTimeout("The Bluetooth printer did not answer within ${timeoutMs / 1000} s. Is it switched on and near the phone?")
            throw e
        } finally {
            watchdog.interrupt()
        }
    }

    override fun sendUsb(address: String, data: ByteArray) {
        throw PrintError("USB printers are not supported on the Android server phone. Use a Bluetooth or LAN printer.", true)
    }

    // ---------------- network ----------------

    override fun lanAddresses(): List<String> = Network.lanAddresses()

    companion object {
        /** Serial Port Profile, the one every ESC/POS Bluetooth printer speaks */
        val SPP: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
        private const val CHUNK = 512

        fun hasBluetoothPermission(context: Context): Boolean =
            Build.VERSION.SDK_INT < 31 || context.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED

        /** paired Bluetooth devices (name, address), printers first; empty without permission */
        @SuppressLint("MissingPermission")
        fun pairedDevices(context: Context): List<Pair<String, String>> {
            if (!hasBluetoothPermission(context)) return emptyList()
            val adapter = context.getSystemService(BluetoothManager::class.java)?.adapter ?: return emptyList()
            return try {
                adapter.bondedDevices.orEmpty().map { d ->
                    val printer = d.bluetoothClass?.majorDeviceClass == android.bluetooth.BluetoothClass.Device.Major.IMAGING
                    Triple(d.name ?: d.address, d.address, printer)
                }.sortedWith(compareBy({ !it.third }, { it.first.lowercase() })).map { it.first to it.second }
            } catch (_: SecurityException) {
                emptyList()
            }
        }
    }
}

/** The phone's LAN addresses: Wi-Fi first, then the phone's own hotspot; never mobile data. */
object Network {
    private val PRIVATE = Regex("^(192\\.168\\.|10\\.|172\\.(1[6-9]|2\\d|3[01])\\.)")
    private val MOBILE = Regex("^(rmnet|ccmni|pdp|v4-|clat|dummy|tun|ppp|ims|r_rmnet|seth|uwbr)")

    fun lanAddresses(): List<String> {
        val found = ArrayList<Pair<Int, String>>()
        try {
            for (ni in NetworkInterface.getNetworkInterfaces()) {
                if (!ni.isUp || ni.isLoopback || ni.isVirtual) continue
                val name = ni.name ?: ""
                if (MOBILE.containsMatchIn(name)) continue
                for (a in ni.inetAddresses) {
                    if (a !is Inet4Address || a.isLoopbackAddress || a.isLinkLocalAddress) continue
                    val ip = a.hostAddress ?: continue
                    val rank = when {
                        name.startsWith("wlan") && PRIVATE.containsMatchIn(ip) -> 0
                        (name.startsWith("ap") || name.startsWith("swlan") || name.startsWith("softap")) -> 1
                        PRIVATE.containsMatchIn(ip) -> 2
                        else -> 3
                    }
                    found.add(rank to ip)
                }
            }
        } catch (_: Exception) {
            // no network at all
        }
        return found.sortedBy { it.first }.map { it.second }.distinct()
    }
}
