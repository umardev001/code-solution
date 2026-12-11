package com.ironicxsoft.qrmenu.server.core

import java.io.File
import java.sql.Connection
import java.sql.DriverManager
import java.sql.PreparedStatement
import java.sql.ResultSet
import java.sql.Types

typealias Row = Map<String, Any?>

/**
 * The SQLite database through sqlite-jdbc (the same SQLite on the PC and on Android,
 * Android 9+, so window functions, UPSERT and VACUUM INTO always work).
 *
 * Like better-sqlite3 in the Node server: one connection, synchronous calls, `?` or
 * `@name` parameters, rows as maps (integers are Long). All access happens under the
 * server lock (one request at a time, like Node's single thread).
 */
class Db private constructor(private val conn: Connection, val file: File?) {
    private val cache = HashMap<String, Pair<PreparedStatement, List<String>?>>()
    private var txDepth = 0
    var closed = false
        private set

    val memory: Boolean get() = file == null

    companion object {
        const val DB_FILE = "qrmenu.db"

        init {
            Class.forName("org.sqlite.JDBC")
        }

        /** WAL + synchronous=FULL so a power cut never loses a committed order (spec Section 6). */
        fun open(dataDir: File?): Db {
            val db = if (dataDir == null) {
                Db(DriverManager.getConnection("jdbc:sqlite::memory:"), null)
            } else {
                dataDir.mkdirs()
                val f = File(dataDir, DB_FILE)
                Db(DriverManager.getConnection("jdbc:sqlite:" + f.absolutePath), f).also { it.pragma("journal_mode = WAL") }
            }
            db.pragma("synchronous = FULL")
            db.pragma("foreign_keys = ON")
            db.pragma("busy_timeout = 5000")
            return db
        }

        /** Open any SQLite file read-only-ish for checks (backup validation). */
        fun openFile(f: File): Db = Db(DriverManager.getConnection("jdbc:sqlite:" + f.absolutePath), f)

        private val NAMED = Regex("@([A-Za-z_][A-Za-z0-9_]*)")

        /** "@name" -> "?" (outside string literals), returns the names in order */
        private fun translate(sql: String): Pair<String, List<String>?> {
            if (!sql.contains('@')) return sql to null
            val names = ArrayList<String>()
            val out = StringBuilder()
            var i = 0
            var quote: Char? = null
            while (i < sql.length) {
                val c = sql[i]
                if (quote != null) {
                    out.append(c)
                    if (c == quote) quote = null
                    i++
                    continue
                }
                if (c == '\'' || c == '"') {
                    quote = c; out.append(c); i++; continue
                }
                if (c == '@') {
                    val m = NAMED.matchAt(sql, i)
                    if (m != null) {
                        names.add(m.groupValues[1]); out.append('?'); i += m.value.length; continue
                    }
                }
                out.append(c)
                i++
            }
            return out.toString() to names
        }
    }

    private fun prepare(sql: String): Pair<PreparedStatement, List<String>?> {
        check(!closed) { "database is closed" }
        return cache.getOrPut(sql) {
            val (s, names) = translate(sql)
            conn.prepareStatement(s) to names
        }
    }

    private fun bindValue(ps: PreparedStatement, i: Int, v: Any?) {
        when (v) {
            null -> ps.setNull(i, Types.NULL)
            is Long -> ps.setLong(i, v)
            is Int -> ps.setLong(i, v.toLong())
            is Boolean -> ps.setLong(i, if (v) 1 else 0)
            is Double -> ps.setDouble(i, v)
            is String -> ps.setString(i, v)
            is ByteArray -> ps.setBytes(i, v)
            is Number -> ps.setLong(i, v.toLong())
            else -> ps.setString(i, v.toString())
        }
    }

    private fun bind(ps: PreparedStatement, names: List<String>?, args: Array<out Any?>) {
        ps.clearParameters()
        if (names != null) {
            val m = (args.singleOrNull() as? Map<*, *>) ?: error("named parameters need one map argument")
            names.forEachIndexed { idx, n ->
                require(m.containsKey(n)) { "missing SQL parameter @$n" }
                bindValue(ps, idx + 1, m[n])
            }
        } else {
            args.forEachIndexed { idx, v -> bindValue(ps, idx + 1, v) }
        }
    }

    private fun readRow(rs: ResultSet): Row {
        val md = rs.metaData
        val n = md.columnCount
        val row = LinkedHashMap<String, Any?>(n * 2)
        for (c in 1..n) {
            row[md.getColumnLabel(c)] = when (val v = rs.getObject(c)) {
                is Int -> v.toLong()
                is Short -> v.toLong()
                is Float -> v.toDouble()
                else -> v
            }
        }
        return row
    }

    fun all(sql: String, vararg args: Any?): List<Row> {
        val (ps, names) = prepare(sql)
        bind(ps, names, args)
        ps.executeQuery().use { rs ->
            val out = ArrayList<Row>()
            while (rs.next()) out.add(readRow(rs))
            return out
        }
    }

    fun get(sql: String, vararg args: Any?): Row? {
        val (ps, names) = prepare(sql)
        bind(ps, names, args)
        ps.executeQuery().use { rs -> return if (rs.next()) readRow(rs) else null }
    }

    /** first column of the first row */
    fun value(sql: String, vararg args: Any?): Any? = get(sql, *args)?.values?.firstOrNull()

    fun long(sql: String, vararg args: Any?): Long = (value(sql, *args) as? Number)?.toLong() ?: 0L

    /**
     * INSERT / UPDATE / DELETE; returns the number of changed rows. Not cached: sqlite-jdbc
     * does not reset a statement after executeUpdate, and a statement left "in progress"
     * blocks VACUUM INTO (backups) and WAL checkpoints. Closing it right away avoids that.
     */
    fun run(sql: String, vararg args: Any?): Int {
        check(!closed) { "database is closed" }
        val (s, names) = translate(sql)
        conn.prepareStatement(s).use { ps ->
            bind(ps, names, args)
            return ps.executeUpdate()
        }
    }

    /** several statements, no parameters (migrations) */
    fun exec(sql: String) {
        check(!closed) { "database is closed" }
        conn.createStatement().use { it.executeUpdate(sql) }
    }

    fun pragma(p: String): Any? {
        check(!closed) { "database is closed" }
        conn.createStatement().use { st ->
            val has = st.execute("PRAGMA $p")
            if (!has) return null
            st.resultSet.use { rs -> return if (rs.next()) rs.getObject(1).let { if (it is Int) it.toLong() else it } else null }
        }
    }

    var userVersion: Long
        get() = (pragma("user_version") as? Number)?.toLong() ?: 0L
        set(v) { pragma("user_version = $v") }

    /** like db.transaction(fn)(): nested calls use savepoints; any exception rolls back */
    fun <T> tx(block: () -> T): T {
        check(!closed) { "database is closed" }
        val depth = txDepth
        if (depth == 0) exec("BEGIN IMMEDIATE") else exec("SAVEPOINT sp$depth")
        txDepth++
        try {
            val r = block()
            txDepth--
            if (depth == 0) exec("COMMIT") else exec("RELEASE sp$depth")
            return r
        } catch (e: Throwable) {
            txDepth--
            try {
                if (depth == 0) exec("ROLLBACK") else { exec("ROLLBACK TO sp$depth"); exec("RELEASE sp$depth") }
            } catch (_: Exception) {
            }
            throw e
        }
    }

    val inTransaction: Boolean get() = txDepth > 0

    fun close() {
        if (closed) return
        for ((ps, _) in cache.values) try { ps.close() } catch (_: Exception) {}
        cache.clear()
        try { conn.close() } finally { closed = true }
    }
}

