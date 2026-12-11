package com.ironicxsoft.qrmenu.server.routes

import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.Emit
import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.Ids
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.notFound
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import com.ironicxsoft.qrmenu.server.print.Jobs
import com.ironicxsoft.qrmenu.server.repo.Bills
import com.ironicxsoft.qrmenu.server.repo.Misc
import com.ironicxsoft.qrmenu.server.repo.Printers
import com.ironicxsoft.qrmenu.server.repo.SettingsRepo

/** Printers (admin), print queue, reprint, preview, retry (port of routes/printing.ts). */
object PrintingRoutes {
    private val LAN = Regex("^([A-Za-z0-9.-]+)(?::(\\d{1,5}))?$")
    private val BT = Regex("^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$")

    /** Checks a printer address for its connection type; returns a message or null (same as packages/shared). */
    fun printerAddressProblem(connection: String, address: String): String? {
        val a = address.trim()
        return when (connection) {
            "lan" -> {
                val m = LAN.matchEntire(a) ?: return "LAN printer address like 192.168.1.50 or 192.168.1.50:9100"
                val port = m.groupValues[2]
                if (port.isNotEmpty() && (port.toInt() < 1 || port.toInt() > 65535)) "Port must be 1-65535" else null
            }
            "bluetooth" -> if (BT.matches(a)) null else "Bluetooth address like 00:11:22:AA:BB:CC"
            else -> if (a.isNotEmpty()) null else "Printer name as shown in Windows (or a device path like /dev/usb/lp0)"
        }
    }

    private fun loadPrinter(ctx: Ctx, id: String): Row = Printers.getPrinterRow(ctx.db, id) ?: throw notFound("Printer")
    private fun loadJob(ctx: Ctx, id: String): Row = Printers.getJobRow(ctx.db, id) ?: throw notFound("Print job")
    private fun jobDto(ctx: Ctx, id: String) = Printers.toPrintJob(ctx.db, Printers.getJobRow(ctx.db, id)!!)

    val handlers: Map<String, Handler> = mapOf(
        // ---------------- print queue (cashier) ----------------
        "printJobsList" to { a ->
            val ctx = a.ctx
            val q = a.query
            val where = ArrayList<String>()
            val args = ArrayList<Any?>()
            q.strOrNull("status")?.let { s ->
                val st = s.split(',')
                where.add("status IN (${st.joinToString(",") { "?" }})")
                args.addAll(st)
            }
            q.strOrNull("printer_id")?.let { where.add("printer_id = ?"); args.add(it) }
            q.strOrNull("kind")?.let { where.add("kind = ?"); args.add(it) }
            args.add(q["limit"] ?: 100L)
            val rows = ctx.db.all("SELECT * FROM print_jobs ${if (where.isNotEmpty()) "WHERE " + where.joinToString(" AND ") else ""} ORDER BY created_at DESC, id DESC LIMIT ?", *args.toTypedArray())
            val names = ctx.db.all("SELECT id, name FROM printers").associate { it.str("id") to it.str("name") }
            obj("jobs" to rows.map { Printers.toPrintJob(ctx.db, it, names) }, "printers" to Printers.listPrinters(ctx.db))
        },

        "printJobReprint" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val job = loadJob(ctx, a.p("id"))
            val printer = job.strOrNull("printer_id")?.let { Printers.getPrinterRow(ctx.db, it) }
            if (printer == null || printer.long("active") != 1L) throw ApiError("CONFLICT", "The printer of this job was removed or turned off")
            val newId = ctx.db.tx {
                var id: String? = null
                // a bill reprint always says COPY and counts as a reprint
                if (job["kind"] == "bill" && job["ref_type"] == "bill" && job["ref_id"] != null) {
                    val bill = Bills.getBillRow(ctx.db, job.str("ref_id"))
                    if (bill != null) {
                        ctx.db.run("UPDATE bills SET printed_count = printed_count + 1 WHERE id = ?", bill["id"])
                        Misc.audit(ctx, staff.id, "bill.reprint", "bill", bill.str("id"), obj("bill_no" to bill["bill_no"], "printed_count" to bill.long("printed_count") + 1))
                        id = Jobs.queueBill(ctx, Bills.toBill(ctx.db, Bills.getBillRow(ctx.db, bill.str("id"))!!), true, staff.id)?.str("id")
                    }
                }
                if (id == null) {
                    val slip = LinkedHashMap(JsonIO.parse(job.str("payload")).asMap())
                    val title = slip["title"] as String
                    slip["title"] = if (title.endsWith("(reprint)")) title else "$title (reprint)"
                    val row = Printers.insertJob(ctx, printer, slip, job.str("ref_type"), job.strOrNull("ref_id"), staff.id)
                    Misc.audit(ctx, staff.id, "print.reprint", "print_job", job.str("id"), obj("kind" to job["kind"], "title" to job["title"], "new_job" to row["id"]))
                    id = row.str("id")
                }
                id
            }
            ctx.printer.kick()
            Emit.printer(ctx, printer.str("id"))
            obj("job" to jobDto(ctx, newId))
        },

        "printJobCancel" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val job = loadJob(ctx, a.p("id"))
            if (job["status"] == "done") throw ApiError("CONFLICT", "This slip is already printed")
            if (job["status"] == "printing") throw ApiError("CONFLICT", "This slip is printing right now")
            if (job["status"] != "cancelled") {
                ctx.db.run("UPDATE print_jobs SET status = 'cancelled', updated_at = ? WHERE id = ?", ctx.clock.now(), job["id"])
                Misc.audit(ctx, staff.id, "print.cancel", "print_job", job.str("id"), obj("kind" to job["kind"], "title" to job["title"]))
                job.strOrNull("printer_id")?.let { Emit.printer(ctx, it) }
            }
            obj("job" to jobDto(ctx, job.str("id")))
        },

        "printJobPreview" to { a ->
            val ctx = a.ctx
            val job = loadJob(ctx, a.p("id"))
            val png = ctx.printer.preview(JsonIO.parse(job.str("payload")).asMap())
            a.reply.type("image/png").header("cache-control", "no-store")
            a.reply.send(png)
            null
        },

        "printerRetry" to { a ->
            val ctx = a.ctx
            val p = loadPrinter(ctx, a.p("id"))
            val retried = ctx.printer.retryPrinter(p.str("id"))
            obj("printer" to Printers.toPrinter(ctx.db, p), "retried" to retried.toLong())
        },

        // ---------------- printers (owner) ----------------
        "adminPrintersList" to { a -> obj("printers" to Printers.listPrinters(a.ctx.db)) },

        "adminPrinterCreate" to { a ->
            val ctx = a.ctx
            val body = a.b
            val staff = a.requireStaff()
            val now = ctx.clock.now()
            val id = Ids.ulid(now)
            ctx.db.run(
                """INSERT INTO printers (id, name, connection, address, paper_width, use_for, active, open_drawer, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                id, body["name"], body["connection"], body.str("address").trim(), body["paper_width"] ?: 80L, body["use_for"] ?: "kitchen",
                if (body["active"] == false) 0 else 1, if (body["open_drawer"] == true) 1 else 0, now,
            )
            Misc.audit(ctx, staff.id, "printer.create", "printer", id, obj("name" to body["name"], "connection" to body["connection"], "address" to body["address"]))
            obj("printer" to Printers.toPrinter(ctx.db, Printers.getPrinterRow(ctx.db, id)!!))
        },

        "adminPrinterUpdate" to { a ->
            val ctx = a.ctx
            val body = a.b
            val staff = a.requireStaff()
            val p = loadPrinter(ctx, a.p("id"))
            val connection = body.strOrNull("connection") ?: p.str("connection")
            val address = body.strOrNull("address") ?: p.str("address")
            printerAddressProblem(connection, address)?.let { throw ApiError("VALIDATION_ERROR", it, obj("field" to "address")) }
            val sets = ArrayList<String>()
            val vals = ArrayList<Any?>()
            for (k in listOf("name", "connection", "address", "paper_width", "use_for", "active", "open_drawer")) {
                if (!body.containsKey(k)) continue
                val v = body[k]
                sets.add("$k = ?")
                vals.add(if (v is Boolean) (if (v) 1 else 0) else if (k == "address") (v as String).trim() else v)
            }
            if (body.containsKey("connection") || body.containsKey("address")) {
                sets.add("last_ok_at = NULL"); sets.add("last_fail_at = NULL"); sets.add("last_error = NULL")
            }
            if (sets.isNotEmpty()) {
                vals.add(p["id"])
                ctx.db.run("UPDATE printers SET ${sets.joinToString(", ")} WHERE id = ?", *vals.toTypedArray())
                Misc.audit(ctx, staff.id, "printer.update", "printer", p.str("id"), body)
            }
            if (body["active"] == true) ctx.printer.kick()
            Emit.printer(ctx, p.str("id"))
            obj("printer" to Printers.toPrinter(ctx.db, Printers.getPrinterRow(ctx.db, p.str("id"))!!))
        },

        "adminPrinterDelete" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val p = loadPrinter(ctx, a.p("id"))
            val now = ctx.clock.now()
            ctx.db.tx {
                ctx.db.run("UPDATE printers SET deleted_at = ?, active = 0 WHERE id = ?", now, p["id"])
                val cats = ctx.db.run("UPDATE categories SET printer_id = NULL, updated_at = ? WHERE printer_id = ?", now, p["id"])
                if (cats > 0) SettingsRepo.bumpMenuVersion(ctx.db)
                ctx.db.run("UPDATE print_jobs SET status = 'failed', last_error = 'Printer deleted', updated_at = ? WHERE printer_id = ? AND status = 'queued'", now, p["id"])
                Misc.audit(ctx, staff.id, "printer.delete", "printer", p.str("id"), obj("name" to p["name"]))
            }
            obj("ok" to true)
        },

        "adminPrinterTest" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val p = loadPrinter(ctx, a.p("id"))
            if (p.long("active") != 1L) throw ApiError("CONFLICT", "This printer is turned off. Turn it on first.")
            val job = Jobs.queueTest(ctx, p, staff.id)
            ctx.printer.attemptNow(job.str("id"), 6000)
            obj("job" to jobDto(ctx, job.str("id")))
        },
    )
}
