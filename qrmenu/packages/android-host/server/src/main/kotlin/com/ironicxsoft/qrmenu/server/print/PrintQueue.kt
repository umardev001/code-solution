package com.ironicxsoft.qrmenu.server.print

import com.ironicxsoft.qrmenu.server.logError
import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.Emit
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.bool
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.longOrNull
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import com.ironicxsoft.qrmenu.server.repo.Printers
import com.ironicxsoft.qrmenu.server.repo.SettingsRepo
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/**
 * Print queue worker (spec Section 12): jobs wait in print_jobs; each printer prints its
 * jobs in order. A printer that is off or out of paper keeps its jobs queued (retry with
 * back-off), the cashier gets printer.status, and the jobs print by themselves when the
 * printer is back. Database work runs on the server's database thread, the sending on IO.
 */
class PrintQueue(private val ctx: Ctx) {
    companion object {
        const val DEFAULT_PRINT_RETRY_MS = 3000L
        private const val MAX_RETRY_MS = 30_000L
    }

    var retryBaseMs = DEFAULT_PRINT_RETRY_MS
    var sendOptions = SendOptions()
    private val renderer = SlipRenderer(ctx.platform)
    private val scope = CoroutineScope(SupervisorJob() + ctx.dbDispatcher)
    private var running = false
    private var again = false
    @Volatile private var stopped = false
    private var ticker: Job? = null
    private var worker: Job? = null
    private val bytes = ConcurrentHashMap<String, ByteArray>()

    /** call on the database thread */
    fun start() {
        stopped = false
        // a job that was printing when the server stopped is tried again
        ctx.db.run("UPDATE print_jobs SET status = 'queued' WHERE status = 'printing'")
        ticker = scope.launch {
            while (isActive) {
                delay(1000)
                kick()
            }
        }
        kick()
    }

    suspend fun stop() {
        stopped = true
        ticker?.cancel()
        worker?.join()
    }

    fun resume() = start()

    /** wake the worker (call after queuing jobs) */
    fun kick() {
        if (stopped) return
        scope.launch {
            if (running) {
                again = true
                return@launch
            }
            running = true
            worker = scope.launch {
                try {
                    do {
                        again = false
                        processAll()
                    } while (again && !stopped)
                } catch (e: Exception) {
                    if (ctx.config.logger) System.err.println("[print] $e")
                    logError(ctx, "print", e)
                } finally {
                    running = false
                }
            }
        }
    }

    fun clear() = bytes.clear()

    /** retry every waiting job of a printer now */
    fun retryPrinter(printerId: String): Int {
        val n = ctx.db.run("UPDATE print_jobs SET next_attempt_at = 0 WHERE printer_id = ? AND status = 'queued'", printerId)
        kick()
        return n
    }

    /** try a job now and wait until that attempt is over (or timeout); call on the database thread */
    suspend fun attemptNow(jobId: String, timeoutMs: Long = 6000) {
        val before = Printers.getJobRow(ctx.db, jobId) ?: return
        ctx.db.run("UPDATE print_jobs SET next_attempt_at = 0 WHERE printer_id = ? AND status = 'queued'", before["printer_id"])
        kick()
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) {
            val j = Printers.getJobRow(ctx.db, jobId) ?: return
            val st = j.str("status")
            if ((st != "queued" && st != "printing") || j.long("attempts") > before.long("attempts")) return
            delay(40)
        }
    }

    private fun logoPath(): File? = SettingsRepo.row(ctx.db).strOrNull("logo_path")?.let { File(ctx.uploadsDir, it) }

    /** the exact bytes sent to the printer */
    fun encode(slip: JMap): ByteArray = EscPos.encodeJob(renderer.render(slip, logoPath()), slip["cut"] == true, slip["drawer"] == true)

    /** black/white PNG of a slip (admin preview) */
    fun preview(slip: JMap): ByteArray = Png.fromBitmap(renderer.render(slip, logoPath()))

    private suspend fun processAll() {
        val printers = Printers.listPrinterRows(ctx.db)
        ctx.db.run(
            """UPDATE print_jobs SET status = 'failed', last_error = 'Printer removed or turned off', updated_at = ?
               WHERE status = 'queued' AND (printer_id IS NULL OR printer_id NOT IN (SELECT id FROM printers WHERE deleted_at IS NULL AND active = 1))""",
            ctx.clock.now(),
        )
        printers.filter { it.bool("active") }.map { p -> scope.async { processPrinter(p.str("id")) } }.awaitAll()
    }

    private suspend fun processPrinter(printerId: String) {
        while (true) {
            if (stopped) return
            val job = ctx.db.get("SELECT * FROM print_jobs WHERE printer_id = ? AND status = 'queued' ORDER BY created_at, id LIMIT 1", printerId) ?: return
            // keep the order: a waiting job blocks the ones behind it
            if (job.long("next_attempt_at") > ctx.clock.now()) return
            val printer = Printers.getPrinterRow(ctx.db, printerId) ?: return
            if (!printer.bool("active")) return
            if (!printOne(printer, job)) return
        }
    }

    private suspend fun send(printer: Row, data: ByteArray) {
        val address = printer.str("address")
        when (printer.str("connection")) {
            "lan" -> withContext(Dispatchers.IO) { Lan.send(address, data, sendOptions) }
            "bluetooth" -> withContext(Dispatchers.IO) { ctx.platform.sendBluetooth(address, data, sendOptions.ioTimeoutMs) }
            "usb" -> withContext(Dispatchers.IO) { ctx.platform.sendUsb(address, data) }
            else -> throw PrintError("Unknown printer connection", true)
        }
    }

    private suspend fun printOne(printer: Row, job: Row): Boolean {
        val db = ctx.db
        val jobId = job.str("id")
        val claimed = db.run("UPDATE print_jobs SET status = 'printing', updated_at = ? WHERE id = ? AND status = 'queued'", ctx.clock.now(), jobId)
        if (claimed == 0) return true
        val wasStatus = Printers.printerStatus(printer)
        try {
            val data = bytes[jobId] ?: encode(JsonIO.parse(job.str("payload")).asMap()).also { bytes[jobId] = it }
            send(printer, data)
            val now = ctx.clock.now()
            ctx.db.run("UPDATE print_jobs SET status = 'done', attempts = attempts + 1, last_error = NULL, printed_at = ?, updated_at = ? WHERE id = ? AND status = 'printing'", now, now, jobId)
            ctx.db.run("UPDATE printers SET last_ok_at = ?, last_error = NULL WHERE id = ?", maxOf(now, (printer.longOrNull("last_fail_at") ?: 0L) + 1), printer["id"])
            bytes.remove(jobId)
            Emit.printer(ctx, printer.str("id"))
            return true
        } catch (e: Exception) {
            val now = ctx.clock.now()
            val msg = e.message ?: e.toString()
            val permanent = e is PrintError && e.permanent
            val attempts = job.long("attempts") + 1
            if (permanent) {
                ctx.db.run("UPDATE print_jobs SET status = 'failed', attempts = ?, last_error = ?, updated_at = ? WHERE id = ? AND status = 'printing'", attempts, msg, now, jobId)
                bytes.remove(jobId)
                logError(ctx, "print: ${printer["name"]}", "${job["kind"]} slip failed: $msg", "warn")
            } else {
                val delayMs = minOf(retryBaseMs * (1L shl minOf(attempts - 1, 10L).toInt()), maxOf(MAX_RETRY_MS, retryBaseMs))
                ctx.db.run(
                    "UPDATE print_jobs SET status = 'queued', attempts = ?, last_error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ? AND status = 'printing'",
                    attempts, msg, now + delayMs, now, jobId,
                )
            }
            ctx.db.run("UPDATE printers SET last_fail_at = ?, last_error = ? WHERE id = ?", maxOf(now, (printer.longOrNull("last_ok_at") ?: 0L) + 1), msg, printer["id"])
            if (ctx.config.logger && wasStatus != "offline") System.err.println("[print] ${printer["name"]}: $msg")
            // the moment a printer stops answering goes in the Support page's log (not every retry)
            if (wasStatus != "offline" && !permanent) logError(ctx, "print: ${printer["name"]}", "printer not answering: $msg", "warn")
            Emit.printer(ctx, printer.str("id"))
            return permanent
        }
    }
}
