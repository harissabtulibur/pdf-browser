package com.uol.library.data

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import kotlinx.coroutines.CancellationException
import java.io.File

data class PendingOcrPageTask(
    val jobId: Long,
    val documentId: Long,
    val documentTitle: String,
    val relativePath: String,
    val sourceUriOrPath: String,
    val pageId: Long,
    val pageNumber: Int,
)

data class AndroidSearchResult(
    val documentId: Long,
    val title: String,
    val fileName: String,
    val author: String,
    val format: String,
    val relativePath: String,
    val pageNumber: Int?,
    val snippet: String,
    val matchType: String,
)

/**
 * Shared SQLite WAL repository enforcing Phase 7 v6 OCR per-page checkpointing,
 * crash recovery, and FTS5 persistence without ever altering bookmarks, notes, history,
 * or completed OCR pages when paused or cancelled.
 */
class OcrCheckpointRepository(context: Context, dbFileName: String = "library.db") {

    private val dbFile = File(context.filesDir, dbFileName)

    fun openWritableDatabase(): SQLiteDatabase {
        val db = SQLiteDatabase.openOrCreateDatabase(dbFile, null)
        db.enableWriteAheadLogging()
        db.rawQuery("PRAGMA foreign_keys = ON;", null).close()
        ensureV6OcrCheckpointSchema(db)
        return db
    }

    fun ensureV6OcrCheckpointSchema(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS schema_version (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
                description TEXT NOT NULL
            );
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS documents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                author TEXT NOT NULL DEFAULT 'Tidak Diketahui',
                format TEXT NOT NULL CHECK (format IN ('PDF', 'EPUB')),
                file_name TEXT NOT NULL,
                relative_path TEXT NOT NULL UNIQUE,
                total_pages INTEGER NOT NULL DEFAULT 0,
                extracted_pages INTEGER NOT NULL DEFAULT 0,
                ocr_pages INTEGER NOT NULL DEFAULT 0,
                failed_extract_pages INTEGER NOT NULL DEFAULT 0,
                failed_ocr_pages INTEGER NOT NULL DEFAULT 0,
                pending_pages INTEGER NOT NULL DEFAULT 0,
                indexing_status TEXT NOT NULL DEFAULT 'QUEUED',
                ocr_status TEXT NOT NULL DEFAULT 'NOT_NEEDED',
                indexing_message TEXT NOT NULL DEFAULT ''
            );
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS pages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                page_number INTEGER NOT NULL CHECK (page_number >= 1),
                extracted_text TEXT NOT NULL DEFAULT '',
                ocr_text TEXT NOT NULL DEFAULT '',
                extraction_status TEXT NOT NULL DEFAULT 'TEXT_OK',
                ocr_status TEXT NOT NULL DEFAULT 'NONE' CHECK (
                    ocr_status IN ('NONE', 'PENDING', 'PROCESSING', 'DONE', 'COMPLETED', 'FAILED', 'CANCELLED', 'SKIPPED')
                ),
                error_message TEXT,
                UNIQUE(document_id, page_number)
            );
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS ocr_jobs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
                page_number INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
                    status IN ('PENDING', 'PROCESSING', 'DONE', 'COMPLETED', 'FAILED', 'CANCELLED', 'SKIPPED')
                ),
                language TEXT NOT NULL DEFAULT 'ind+eng',
                attempt_count INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
                error_message TEXT,
                UNIQUE(page_id)
            );
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS content_chunks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                page_id INTEGER REFERENCES pages(id) ON DELETE CASCADE,
                page_number INTEGER,
                source_type TEXT NOT NULL CHECK (source_type IN ('TEXT', 'OCR')),
                chunk_text TEXT NOT NULL
            );
            """.trimIndent(),
        )
        runCatching {
            db.execSQL(
                """
                CREATE VIRTUAL TABLE IF NOT EXISTS content_chunks_fts USING fts5(
                    chunk_text,
                    content='content_chunks',
                    content_rowid='id',
                    tokenize='unicode61 remove_diacritics 2'
                );
                """.trimIndent(),
            )
        }
    }

    /**
     * Startup crash recovery: converts interrupted PROCESSING rows back to PENDING while
     * keeping all COMPLETED / DONE OCR pages and user collections completely untouched.
     */
    fun recoverInterruptedOcrJobs(): Int {
        openWritableDatabase().use { db ->
            db.beginTransaction()
            return try {
                val recovered = db.compileStatement(
                    """
                    UPDATE ocr_jobs
                    SET status = 'PENDING', updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
                    WHERE status = 'PROCESSING';
                    """.trimIndent(),
                ).executeUpdateDelete()
                db.execSQL(
                    """
                    UPDATE pages
                    SET ocr_status = 'PENDING'
                    WHERE ocr_status = 'PROCESSING';
                    """.trimIndent(),
                )
                db.setTransactionSuccessful()
                recovered
            } finally {
                db.endTransaction()
            }
        }
    }

    fun getPendingOcrTasks(
        pathResolver: (String) -> String,
        includeCancelled: Boolean = true,
    ): List<PendingOcrPageTask> {
        val statusClause = if (includeCancelled) {
            "('PENDING', 'PROCESSING', 'CANCELLED')"
        } else {
            "('PENDING')"
        }
        val tasks = mutableListOf<PendingOcrPageTask>()
        openWritableDatabase().use { db ->
            db.rawQuery(
                """
                SELECT j.id, j.document_id, d.title, d.relative_path, j.page_id, j.page_number
                FROM ocr_jobs j
                JOIN documents d ON d.id = j.document_id
                JOIN pages p ON p.id = j.page_id
                WHERE j.status IN $statusClause
                  AND p.ocr_status NOT IN ('DONE', 'COMPLETED')
                ORDER BY j.document_id ASC, j.page_number ASC
                """.trimIndent(),
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    val rel = cur.getString(3)
                    tasks.add(
                        PendingOcrPageTask(
                            jobId = cur.getLong(0),
                            documentId = cur.getLong(1),
                            documentTitle = cur.getString(2),
                            relativePath = rel,
                            sourceUriOrPath = pathResolver(rel),
                            pageId = cur.getLong(4),
                            pageNumber = cur.getInt(5),
                        ),
                    )
                }
            }
        }
        return tasks
    }

    fun markPageProcessing(task: PendingOcrPageTask) {
        openWritableDatabase().use { db ->
            db.beginTransaction()
            try {
                db.execSQL(
                    "UPDATE ocr_jobs SET status = 'PROCESSING', attempt_count = attempt_count + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?",
                    arrayOf<Any>(task.jobId),
                )
                db.execSQL(
                    "UPDATE pages SET ocr_status = 'PROCESSING' WHERE id = ?",
                    arrayOf<Any>(task.pageId),
                )
                db.setTransactionSuccessful()
            } finally {
                db.endTransaction()
            }
        }
    }

    /**
     * Commits single-page OCR result immediately alongside content_chunks and FTS5 index so a
     * pause, cancellation, or power loss never loses already-completed pages.
     */
    fun persistPageOcrSuccess(task: PendingOcrPageTask, ocrText: String) {
        val cleaned = ocrText.trim()
        openWritableDatabase().use { db ->
            db.beginTransaction()
            try {
                db.execSQL(
                    "UPDATE pages SET ocr_text = ?, ocr_status = 'COMPLETED', error_message = NULL WHERE id = ?",
                    arrayOf<Any>(cleaned, task.pageId),
                )
                db.execSQL(
                    "UPDATE ocr_jobs SET status = 'COMPLETED', updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), error_message = NULL WHERE id = ?",
                    arrayOf<Any>(task.jobId),
                )
                db.execSQL(
                    "DELETE FROM content_chunks WHERE page_id = ? AND source_type = 'OCR'",
                    arrayOf<Any>(task.pageId),
                )
                if (cleaned.isNotEmpty()) {
                    val values = ContentValues().apply {
                        put("document_id", task.documentId)
                        put("page_id", task.pageId)
                        put("page_number", task.pageNumber)
                        put("source_type", "OCR")
                        put("chunk_text", cleaned)
                    }
                    val rowId = db.insertOrThrow("content_chunks", null, values)
                    runCatching {
                        db.execSQL(
                            "INSERT INTO content_chunks_fts(rowid, chunk_text) VALUES (?, ?)",
                            arrayOf<Any>(rowId, cleaned),
                        )
                    }
                }
                refreshDocumentCountersTx(db, task.documentId)
                db.setTransactionSuccessful()
            } finally {
                db.endTransaction()
            }
        }
    }

    fun persistPageOcrFailure(task: PendingOcrPageTask, errorMessage: String) {
        openWritableDatabase().use { db ->
            db.beginTransaction()
            try {
                db.execSQL(
                    "UPDATE pages SET ocr_status = 'FAILED', error_message = ? WHERE id = ?",
                    arrayOf<Any>(errorMessage, task.pageId),
                )
                db.execSQL(
                    "UPDATE ocr_jobs SET status = 'FAILED', updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), error_message = ? WHERE id = ?",
                    arrayOf<Any>(errorMessage, task.jobId),
                )
                refreshDocumentCountersTx(db, task.documentId)
                db.setTransactionSuccessful()
            } finally {
                db.endTransaction()
            }
        }
    }

    /**
     * Marks unfinished PENDING/PROCESSING jobs as CANCELLED while keeping all COMPLETED/DONE
     * OCR pages, FTS5 entries, bookmarks, notes, and reading history completely intact.
     */
    fun markRemainingJobsCancelled() {
        openWritableDatabase().use { db ->
            db.beginTransaction()
            try {
                db.execSQL(
                    "UPDATE ocr_jobs SET status = 'CANCELLED', updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE status IN ('PENDING', 'PROCESSING')",
                )
                db.execSQL(
                    "UPDATE pages SET ocr_status = 'CANCELLED' WHERE ocr_status IN ('PENDING', 'PROCESSING')",
                )
                db.setTransactionSuccessful()
            } finally {
                db.endTransaction()
            }
        }
    }

    private fun refreshDocumentCountersTx(db: SQLiteDatabase, documentId: Long) {
        db.execSQL(
            """
            UPDATE documents
            SET ocr_pages = (
                    SELECT COUNT(*) FROM pages
                    WHERE document_id = ? AND ocr_status IN ('DONE', 'COMPLETED') AND LENGTH(TRIM(ocr_text)) > 0
                ),
                failed_ocr_pages = (
                    SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status = 'FAILED'
                ),
                pending_pages = (
                    SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('PENDING', 'PROCESSING', 'CANCELLED')
                )
            WHERE id = ?
            """.trimIndent(),
            arrayOf<Any>(documentId, documentId, documentId, documentId),
        )
    }

    /**
     * Executes per-page OCR loop isolating individual document/page exceptions so one broken
     * PDF never halts the queue or corrupts previously persisted checkpoint rows.
     */
    suspend fun processQueueSafely(
        tasks: List<PendingOcrPageTask>,
        runPageOcr: suspend (PendingOcrPageTask) -> String,
        onProgress: (processed: Int, succeeded: Int, failed: Int, current: PendingOcrPageTask) -> Unit,
    ) {
        var processed = 0
        var succeeded = 0
        var failed = 0
        val brokenDocIds = mutableSetOf<Long>()

        for (task in tasks) {
            if (brokenDocIds.contains(task.documentId)) {
                persistPageOcrFailure(task, "Dokumen ini mengalami error fatal pada halaman sebelumnya; dilewati aman.")
                processed++
                failed++
                onProgress(processed, succeeded, failed, task)
                continue
            }
            markPageProcessing(task)
            try {
                val text = runPageOcr(task)
                persistPageOcrSuccess(task, text)
                succeeded++
            } catch (ce: CancellationException) {
                markRemainingJobsCancelled()
                throw ce
            } catch (ex: SecurityException) {
                brokenDocIds.add(task.documentId)
                persistPageOcrFailure(task, "Akses berkas ditolak saat OCR: ${ex.message}")
                failed++
            } catch (ex: Exception) {
                persistPageOcrFailure(task, ex.message ?: "Gagal menjalankan OCR halaman.")
                failed++
            }
            processed++
            onProgress(processed, succeeded, failed, task)
        }
    }

    fun searchLibrary(query: String, limit: Int = 30): List<AndroidSearchResult> {
        val cleaned = query.trim()
        if (cleaned.length < 2) return emptyList()
        val results = mutableListOf<AndroidSearchResult>()
        openWritableDatabase().use { db ->
            val likeArg = "%$cleaned%"
            db.rawQuery(
                """
                SELECT d.id, d.title, d.file_name, d.author, d.format, d.relative_path,
                       c.page_number, c.chunk_text, c.source_type
                FROM content_chunks c
                JOIN documents d ON d.id = c.document_id
                WHERE c.chunk_text LIKE ?
                ORDER BY CASE WHEN c.source_type = 'TEXT' THEN 0 ELSE 1 END, c.page_number ASC
                LIMIT ?
                """.trimIndent(),
                arrayOf(likeArg, limit.toString()),
            ).use { cur ->
                while (cur.moveToNext()) {
                    val full = cur.getString(7) ?: ""
                    val snippet = if (full.length > 180) full.take(180) + "..." else full
                    results.add(
                        AndroidSearchResult(
                            documentId = cur.getLong(0),
                            title = cur.getString(1),
                            fileName = cur.getString(2),
                            author = cur.getString(3),
                            format = cur.getString(4),
                            relativePath = cur.getString(5),
                            pageNumber = if (cur.isNull(6)) null else cur.getInt(6),
                            snippet = snippet,
                            matchType = cur.getString(8),
                        ),
                    )
                }
            }
        }
        return results
    }
}
