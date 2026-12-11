package com.ironicxsoft.qrmenu.server.repo

import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.core.Db
import com.ironicxsoft.qrmenu.server.core.Ids
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.bool
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.longOrNull
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import java.util.TimeZone

/** Printers and the print queue table (port of repo/printers.ts) */
object Printers {
    fun getPrinterRow(db: Db, id: String): Row? = db.get("SELECT * FROM printers WHERE id = ? AND deleted_at IS NULL", id)

    fun listPrinterRows(db: Db): List<Row> = db.all("SELECT * FROM printers WHERE deleted_at IS NULL ORDER BY created_at, name")

    fun printerStatus(r: Row): String {
        val ok = r.longOrNull("last_ok_at")
        val fail = r.longOrNull("last_fail_at")
        if (fail != null && fail != 0L && (ok == null || ok == 0L || fail > ok)) return "offline"
        if (ok != null && ok != 0L) return "online"
        return "unknown"
    }

    fun toPrinter(db: Db, r: Row): Map<String, Any?> {
        val queued = db.long("SELECT COUNT(*) n FROM print_jobs WHERE printer_id = ? AND status IN ('queued','printing')", r["id"])
        val cats = db.all("SELECT id FROM categories WHERE printer_id = ? ORDER BY sort", r["id"]).map { it["id"] }
        val status = printerStatus(r)
        return obj(
            "id" to r["id"], "name" to r["name"], "connection" to r["connection"], "address" to r["address"],
            "paper_width" to r["paper_width"], "use_for" to r["use_for"], "active" to r.bool("active"), "open_drawer" to r.bool("open_drawer"),
            "status" to status, "last_error" to if (status == "offline") r["last_error"] else null,
            "last_ok_at" to r["last_ok_at"], "last_fail_at" to r["last_fail_at"], "queued" to queued, "category_ids" to cats,
        )
    }

    fun listPrinters(db: Db) = listPrinterRows(db).map { toPrinter(db, it) }

    /** bills, receipts and the day report: first active printer used for "bill" or "all" */
    fun billPrinter(db: Db): Row? =
        db.get("SELECT * FROM printers WHERE deleted_at IS NULL AND active = 1 AND use_for IN ('bill','all') ORDER BY created_at, name LIMIT 1")

    /** categories without their own printer go to the first active "kitchen" (or "all") printer */
    fun defaultKitchenPrinter(db: Db): Row? =
        db.get("SELECT * FROM printers WHERE deleted_at IS NULL AND active = 1 AND use_for IN ('kitchen','all') ORDER BY created_at, name LIMIT 1")

    fun getJobRow(db: Db, id: String): Row? = db.get("SELECT * FROM print_jobs WHERE id = ?", id)

    fun toPrintJob(db: Db, r: Row, names: Map<String, String>? = null): Map<String, Any?> {
        val printerName = r.strOrNull("printer_id")?.let { pid -> names?.get(pid) ?: db.get("SELECT name FROM printers WHERE id = ?", pid)?.strOrNull("name") }
        return obj(
            "id" to r["id"], "printer_id" to r["printer_id"], "printer_name" to printerName, "kind" to r["kind"], "title" to r["title"],
            "status" to r["status"], "attempts" to r["attempts"], "last_error" to r["last_error"], "ref_type" to r["ref_type"], "ref_id" to r["ref_id"],
            "created_by" to r["created_by"], "created_at" to r["created_at"], "updated_at" to r["updated_at"], "printed_at" to r["printed_at"],
            "slip" to JsonIO.parse(r.str("payload")),
        )
    }

    /** every print goes through print_jobs first (spec Section 12); call ctx.printer.kick() after the transaction */
    fun insertJob(ctx: Ctx, printer: Row, slip: JMap, refType: String, refId: String?, createdBy: String?): Row {
        val now = ctx.clock.now()
        val id = Ids.ulid(now)
        ctx.db.run(
            """INSERT INTO print_jobs (id, printer_id, kind, title, payload, status, attempts, last_error, next_attempt_at, ref_type, ref_id, created_by, created_at, updated_at, printed_at)
               VALUES (?, ?, ?, ?, ?, 'queued', 0, NULL, 0, ?, ?, ?, ?, ?, NULL)""",
            id, printer["id"], slip["kind"], slip["title"], JsonIO.stringify(slip), refType, refId, createdBy, now, now,
        )
        return getJobRow(ctx.db, id)!!
    }

    /** server time zone, minutes east of UTC (slips and reports use the device's local time) */
    fun utcOffsetMinutes(at: Long): Long = (TimeZone.getDefault().getOffset(at) / 60_000).toLong()

    fun paper(r: Row): Int = r.long("paper_width").toInt()
}
