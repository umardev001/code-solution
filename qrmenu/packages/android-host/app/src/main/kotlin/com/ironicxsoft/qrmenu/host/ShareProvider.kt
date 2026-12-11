package com.ironicxsoft.qrmenu.host

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileNotFoundException

/**
 * Read-only access to backups and exported files for WhatsApp, Google Drive, Files...
 * content://com.ironicxsoft.qrmenu.host.files/<backups|exports>/<file name>
 */
class ShareProvider : ContentProvider() {
    override fun onCreate(): Boolean = true

    private fun fileFor(uri: Uri): File? {
        val ctx = context ?: return null
        val segs = uri.pathSegments
        if (segs.size != 2) return null
        val dir = folder(ctx, segs[0]) ?: return null
        val name = segs[1]
        if (name.isEmpty() || name.startsWith(".") || name.contains('/') || name.contains('\\')) return null
        val f = File(dir, name)
        return if (f.isFile && f.canonicalPath.startsWith(dir.canonicalPath + File.separator)) f else null
    }

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (mode != "r") throw SecurityException("read only")
        val f = fileFor(uri) ?: throw FileNotFoundException(uri.toString())
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? {
        val f = fileFor(uri) ?: return null
        val cols = projection ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        val known = cols.filter { it == OpenableColumns.DISPLAY_NAME || it == OpenableColumns.SIZE }.toTypedArray()
        val c = MatrixCursor(known)
        c.addRow(known.map { if (it == OpenableColumns.DISPLAY_NAME) f.name else f.length() }.toTypedArray())
        return c
    }

    override fun getType(uri: Uri): String = mimeOf(uri.lastPathSegment ?: "")

    override fun insert(uri: Uri, values: ContentValues?): Uri? = throw UnsupportedOperationException("read only")
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0

    companion object {
        fun authority(context: Context) = "${context.packageName}.files"

        fun folder(context: Context, area: String): File? = when (area) {
            "backups" -> File(context.filesDir, "qrmenu/backups")
            "exports" -> File(context.filesDir, "exports")
            else -> null
        }

        fun uriFor(context: Context, area: String, name: String): Uri =
            Uri.Builder().scheme("content").authority(authority(context)).appendPath(area).appendPath(name).build()

        /** a .qrbackup is a zip: "application/zip" lets WhatsApp send it as a document */
        fun mimeOf(name: String): String {
            val ext = name.substringAfterLast('.', "").lowercase()
            return when (ext) {
                "qrbackup", "zip" -> "application/zip"
                "csv" -> "text/csv"
                else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
            }
        }
    }
}
