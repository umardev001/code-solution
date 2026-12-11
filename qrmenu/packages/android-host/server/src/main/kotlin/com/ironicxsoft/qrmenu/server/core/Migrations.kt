package com.ironicxsoft.qrmenu.server.core

/**
 * Versioned migrations (spec Section 6), the very same SQL as the Node server
 * (exported from packages/server-node/src/migrations.ts). `PRAGMA user_version` holds
 * the applied version, so a backup moves freely between Version A and Version B.
 */
object Migrations {
    class Migration(val version: Long, val name: String, val sql: String)

    private val json: JMap by lazy { Contract.loadResource("migrations.json").asMap() }

    val all: List<Migration> by lazy {
        json.list("migrations").map { it.asMap() }.map { Migration(it.long("version"), it.str("name"), it.str("sql")) }
    }
    val latest: Long by lazy { json.long("latest") }

    fun migrate(db: Db): Long {
        val current = db.userVersion
        if (current > latest) {
            throw IllegalStateException("The database (version $current) is from a newer QR Menu. Install the newer version, or restore an older backup.")
        }
        for (m in all) {
            if (m.version <= current) continue
            db.tx {
                db.exec(m.sql)
                db.userVersion = m.version
            }
        }
        return db.userVersion
    }

    /** All data tables in delete order (children first). Used by the test reset. */
    val DATA_TABLES = listOf(
        "feedback", "payments", "bills", "order_items", "orders", "call_requests", "print_jobs", "audit_log", "devices",
        "item_addons", "item_variants", "items", "categories", "printers", "business_days", "table_sessions", "tables", "users",
    )
}
