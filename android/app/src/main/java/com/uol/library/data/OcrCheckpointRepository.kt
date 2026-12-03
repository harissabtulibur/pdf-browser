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

data class AndroidDocumentItem(
    val id: Long,
    val title: String,
    val author: String,
    val format: String,
    val fileName: String,
    val relativePath: String,
    val totalPages: Int,
    val ocrPages: Int,
    val failedOcrPages: Int,
    val pendingPages: Int,
    val indexingStatus: String,
    val ocrStatus: String,
    val indexingMessage: String,
)

data class AndroidBookmarkItem(
    val id: Long,
    val documentId: Long,
    val documentTitle: String,
    val relativePath: String,
    val pageNumber: Int,
    val label: String,
    val createdAt: String,
)

data class AndroidNoteItem(
    val id: Long,
    val documentId: Long,
    val documentTitle: String,
    val relativePath: String,
    val pageNumber: Int,
    val noteText: String,
    val quotedText: String,
    val createdAt: String,
)

data class AndroidReadingHistoryItem(
    val id: Long,
    val documentId: Long,
    val documentTitle: String,
    val relativePath: String,
    val lastPage: Int,
    val totalPages: Int,
    val progressPercent: Double,
    val lastReadAt: String,
)

data class AndroidDashboardSummary(
    val totalDocuments: Int = 0,
    val totalPages: Int = 0,
    val completedOcrPages: Int = 0,
    val pendingOcrPages: Int = 0,
    val failedOcrPages: Int = 0,
    val bookmarkCount: Int = 0,
    val noteCount: Int = 0,
    val historyCount: Int = 0,
)

/**
 * Shared SQLite WAL repository enforcing Phase 7 v6 schema, OCR per-page checkpointing,
 * crash recovery, FTS5/LIKE search, bookmarks, notes, reading history, and safe PDF registration.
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
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS bookmarks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                page_number INTEGER NOT NULL DEFAULT 1,
                label TEXT NOT NULL DEFAULT 'Penanda Halaman',
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                page_number INTEGER NOT NULL DEFAULT 1,
                note_text TEXT NOT NULL,
                quoted_text TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS reading_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL UNIQUE REFERENCES documents(id) ON DELETE CASCADE,
                last_page INTEGER NOT NULL DEFAULT 1,
                progress_percent REAL NOT NULL DEFAULT 0.0,
                last_read_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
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
     * Registers an imported PDF file and initializes 1..totalPages OCR checkpoint rows without
     * overwriting existing completed OCR pages, bookmarks, notes, or reading history.
     */
    fun registerPdfDocument(
        title: String,
        fileName: String,
        relativePath: String,
        totalPages: Int,
        ocrLanguage: String = "ind+eng",
    ): Long {
        val safeTotal = totalPages.coerceAtLeast(1)
        openWritableDatabase().use { db ->
            db.beginTransaction()
            try {
                var docId: Long = -1L
                db.rawQuery(
                    "SELECT id FROM documents WHERE relative_path = ?",
                    arrayOf(relativePath),
                ).use { cur ->
                    if (cur.moveToFirst()) {
                        docId = cur.getLong(0)
                    }
                }

                if (docId < 0L) {
                    val values = ContentValues().apply {
                        put("title", title)
                        put("author", "Dokumen Lokal Android")
                        put("format", "PDF")
                        put("file_name", fileName)
                        put("relative_path", relativePath)
                        put("total_pages", safeTotal)
                        put("pending_pages", safeTotal)
                        put("indexing_status", "OCR_PENDING")
                        put("ocr_status", "PENDING")
                        put("indexing_message", "$safeTotal halaman siap untuk OCR offline.")
                    }
                    docId = db.insertOrThrow("documents", null, values)
                } else {
                    db.execSQL(
                        "UPDATE documents SET title = ?, total_pages = ? WHERE id = ?",
                        arrayOf<Any>(title, safeTotal, docId),
                    )
                }

                for (pageNum in 1..safeTotal) {
                    db.execSQL(
                        """
                        INSERT OR IGNORE INTO pages (document_id, page_number, extraction_status, ocr_status)
                        VALUES (?, ?, 'NO_TEXT', 'PENDING')
                        """.trimIndent(),
                        arrayOf<Any>(docId, pageNum),
                    )
                    var pageId = -1L
                    db.rawQuery(
                        "SELECT id FROM pages WHERE document_id = ? AND page_number = ?",
                        arrayOf(docId.toString(), pageNum.toString()),
                    ).use { pCur ->
                        if (pCur.moveToFirst()) {
                            pageId = pCur.getLong(0)
                        }
                    }
                    if (pageId > 0L) {
                        db.execSQL(
                            """
                            INSERT OR IGNORE INTO ocr_jobs (document_id, page_id, page_number, status, language)
                            VALUES (?, ?, ?, 'PENDING', ?)
                            """.trimIndent(),
                            arrayOf<Any>(docId, pageId, pageNum, ocrLanguage),
                        )
                    }
                }

                refreshDocumentCountersTx(db, docId)
                db.setTransactionSuccessful()
                return docId
            } finally {
                db.endTransaction()
            }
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
                db.rawQuery("SELECT id FROM documents", null).use { cur ->
                    while (cur.moveToNext()) {
                        refreshDocumentCountersTx(db, cur.getLong(0))
                    }
                }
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
                    WHERE document_id = ? AND ocr_status IN ('DONE', 'COMPLETED')
                ),
                failed_ocr_pages = (
                    SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status = 'FAILED'
                ),
                pending_pages = (
                    SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('PENDING', 'PROCESSING', 'CANCELLED')
                ),
                indexing_status = CASE
                    WHEN (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('PENDING', 'PROCESSING', 'CANCELLED')) > 0
                        AND (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('DONE', 'COMPLETED')) > 0 THEN 'PARTIAL'
                    WHEN (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('PENDING', 'PROCESSING', 'CANCELLED')) > 0 THEN 'OCR_PENDING'
                    WHEN (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status = 'FAILED') > 0 THEN 'PARTIAL'
                    ELSE 'COMPLETED'
                END,
                ocr_status = CASE
                    WHEN (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('PENDING', 'PROCESSING', 'CANCELLED')) > 0
                        AND (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('DONE', 'COMPLETED')) > 0 THEN 'PARTIAL'
                    WHEN (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('PENDING', 'PROCESSING', 'CANCELLED')) > 0 THEN 'PENDING'
                    WHEN (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status = 'FAILED') > 0 THEN 'PARTIAL'
                    ELSE 'COMPLETED'
                END
            WHERE id = ?
            """.trimIndent(),
            arrayOf<Any>(
                documentId,
                documentId,
                documentId,
                documentId,
                documentId,
                documentId,
                documentId,
                documentId,
                documentId,
                documentId,
                documentId,
                documentId,
            ),
        )
    }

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

    fun getDashboardSummary(): AndroidDashboardSummary {
        openWritableDatabase().use { db ->
            var totalDocs = 0
            var totalPages = 0
            var ocrPages = 0
            var pendingPages = 0
            var failedPages = 0
            var bookmarks = 0
            var notes = 0
            var history = 0

            db.rawQuery(
                """
                SELECT COUNT(*),
                       COALESCE(SUM(total_pages), 0),
                       COALESCE(SUM(ocr_pages), 0),
                       COALESCE(SUM(pending_pages), 0),
                       COALESCE(SUM(failed_ocr_pages), 0)
                FROM documents
                """.trimIndent(),
                null,
            ).use { cur ->
                if (cur.moveToFirst()) {
                    totalDocs = cur.getInt(0)
                    totalPages = cur.getInt(1)
                    ocrPages = cur.getInt(2)
                    pendingPages = cur.getInt(3)
                    failedPages = cur.getInt(4)
                }
            }
            db.rawQuery("SELECT COUNT(*) FROM bookmarks", null).use { cur ->
                if (cur.moveToFirst()) bookmarks = cur.getInt(0)
            }
            db.rawQuery("SELECT COUNT(*) FROM notes", null).use { cur ->
                if (cur.moveToFirst()) notes = cur.getInt(0)
            }
            db.rawQuery("SELECT COUNT(*) FROM reading_history", null).use { cur ->
                if (cur.moveToFirst()) history = cur.getInt(0)
            }

            return AndroidDashboardSummary(
                totalDocuments = totalDocs,
                totalPages = totalPages,
                completedOcrPages = ocrPages,
                pendingOcrPages = pendingPages,
                failedOcrPages = failedPages,
                bookmarkCount = bookmarks,
                noteCount = notes,
                historyCount = history,
            )
        }
    }

    fun listDocuments(onlyUnindexed: Boolean = false): List<AndroidDocumentItem> {
        val list = mutableListOf<AndroidDocumentItem>()
        val where = if (onlyUnindexed) {
            "WHERE pending_pages > 0 OR failed_ocr_pages > 0 OR indexing_status != 'COMPLETED'"
        } else {
            ""
        }
        openWritableDatabase().use { db ->
            db.rawQuery(
                """
                SELECT id, title, author, format, file_name, relative_path,
                       total_pages, ocr_pages, failed_ocr_pages, pending_pages,
                       indexing_status, ocr_status, indexing_message
                FROM documents
                $where
                ORDER BY id DESC
                """.trimIndent(),
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    list.add(
                        AndroidDocumentItem(
                            id = cur.getLong(0),
                            title = cur.getString(1),
                            author = cur.getString(2),
                            format = cur.getString(3),
                            fileName = cur.getString(4),
                            relativePath = cur.getString(5),
                            totalPages = cur.getInt(6),
                            ocrPages = cur.getInt(7),
                            failedOcrPages = cur.getInt(8),
                            pendingPages = cur.getInt(9),
                            indexingStatus = cur.getString(10),
                            ocrStatus = cur.getString(11),
                            indexingMessage = cur.getString(12),
                        ),
                    )
                }
            }
        }
        return list
    }

    fun addBookmark(documentId: Long, pageNumber: Int, label: String): Long {
        openWritableDatabase().use { db ->
            val values = ContentValues().apply {
                put("document_id", documentId)
                put("page_number", pageNumber.coerceAtLeast(1))
                put("label", label.ifBlank { "Halaman $pageNumber" })
            }
            return db.insertOrThrow("bookmarks", null, values)
        }
    }

    fun listBookmarks(): List<AndroidBookmarkItem> {
        val list = mutableListOf<AndroidBookmarkItem>()
        openWritableDatabase().use { db ->
            db.rawQuery(
                """
                SELECT b.id, b.document_id, d.title, d.relative_path, b.page_number, b.label, b.created_at
                FROM bookmarks b
                JOIN documents d ON d.id = b.document_id
                ORDER BY b.id DESC
                """.trimIndent(),
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    list.add(
                        AndroidBookmarkItem(
                            id = cur.getLong(0),
                            documentId = cur.getLong(1),
                            documentTitle = cur.getString(2),
                            relativePath = cur.getString(3),
                            pageNumber = cur.getInt(4),
                            label = cur.getString(5),
                            createdAt = cur.getString(6),
                        ),
                    )
                }
            }
        }
        return list
    }

    fun deleteBookmark(bookmarkId: Long) {
        openWritableDatabase().use { db ->
            db.execSQL("DELETE FROM bookmarks WHERE id = ?", arrayOf<Any>(bookmarkId))
        }
    }

    fun addNote(documentId: Long, pageNumber: Int, noteText: String, quotedText: String = ""): Long {
        openWritableDatabase().use { db ->
            val values = ContentValues().apply {
                put("document_id", documentId)
                put("page_number", pageNumber.coerceAtLeast(1))
                put("note_text", noteText.trim())
                put("quoted_text", quotedText.trim())
            }
            return db.insertOrThrow("notes", null, values)
        }
    }

    fun listNotes(): List<AndroidNoteItem> {
        val list = mutableListOf<AndroidNoteItem>()
        openWritableDatabase().use { db ->
            db.rawQuery(
                """
                SELECT n.id, n.document_id, d.title, d.relative_path, n.page_number, n.note_text, n.quoted_text, n.created_at
                FROM notes n
                JOIN documents d ON d.id = n.document_id
                ORDER BY n.id DESC
                """.trimIndent(),
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    list.add(
                        AndroidNoteItem(
                            id = cur.getLong(0),
                            documentId = cur.getLong(1),
                            documentTitle = cur.getString(2),
                            relativePath = cur.getString(3),
                            pageNumber = cur.getInt(4),
                            noteText = cur.getString(5),
                            quotedText = cur.getString(6),
                            createdAt = cur.getString(7),
                        ),
                    )
                }
            }
        }
        return list
    }

    fun deleteNote(noteId: Long) {
        openWritableDatabase().use { db ->
            db.execSQL("DELETE FROM notes WHERE id = ?", arrayOf<Any>(noteId))
        }
    }

    fun upsertReadingHistory(documentId: Long, lastPage: Int, totalPages: Int) {
        val safeTotal = totalPages.coerceAtLeast(1)
        val safePage = lastPage.coerceIn(1, safeTotal)
        val pct = ((safePage.toDouble() / safeTotal.toDouble()) * 100.0).coerceIn(0.0, 100.0)
        openWritableDatabase().use { db ->
            db.execSQL(
                """
                INSERT INTO reading_history (document_id, last_page, progress_percent, last_read_at)
                VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
                ON CONFLICT(document_id) DO UPDATE SET
                    last_page = excluded.last_page,
                    progress_percent = excluded.progress_percent,
                    last_read_at = excluded.last_read_at
                """.trimIndent(),
                arrayOf<Any>(documentId, safePage, pct),
            )
        }
    }

    fun listReadingHistory(): List<AndroidReadingHistoryItem> {
        val list = mutableListOf<AndroidReadingHistoryItem>()
        openWritableDatabase().use { db ->
            db.rawQuery(
                """
                SELECT h.id, h.document_id, d.title, d.relative_path, h.last_page, d.total_pages, h.progress_percent, h.last_read_at
                FROM reading_history h
                JOIN documents d ON d.id = h.document_id
                ORDER BY h.last_read_at DESC, h.id DESC
                """.trimIndent(),
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    list.add(
                        AndroidReadingHistoryItem(
                            id = cur.getLong(0),
                            documentId = cur.getLong(1),
                            documentTitle = cur.getString(2),
                            relativePath = cur.getString(3),
                            lastPage = cur.getInt(4),
                            totalPages = cur.getInt(5),
                            progressPercent = cur.getDouble(6),
                            lastReadAt = cur.getString(7),
                        ),
                    )
                }
            }
        }
        return list
    }

    fun getSetting(key: String, defaultValue: String): String {
        openWritableDatabase().use { db ->
            db.rawQuery("SELECT value FROM settings WHERE key = ?", arrayOf(key)).use { cur ->
                if (cur.moveToFirst()) return cur.getString(0)
            }
        }
        return defaultValue
    }

    fun setSetting(key: String, value: String) {
        openWritableDatabase().use { db ->
            db.execSQL(
                "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                arrayOf<Any>(key, value),
            )
        }
    }

    fun searchLibrary(query: String, limit: Int = 30): List<AndroidSearchResult> {
        val cleaned = query.trim()
        if (cleaned.length < 2) return emptyList()
        val results = mutableListOf<AndroidSearchResult>()
        val seenKeys = mutableSetOf<String>()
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
                    val docId = cur.getLong(0)
                    val pageNum = if (cur.isNull(6)) null else cur.getInt(6)
                    val mType = cur.getString(8)
                    val full = cur.getString(7) ?: ""
                    val snippet = if (full.length > 180) full.take(180) + "..." else full
                    val key = "$docId-${pageNum ?: 0}-$mType"
                    if (seenKeys.add(key)) {
                        results.add(
                            AndroidSearchResult(
                                documentId = docId,
                                title = cur.getString(1),
                                fileName = cur.getString(2),
                                author = cur.getString(3),
                                format = cur.getString(4),
                                relativePath = cur.getString(5),
                                pageNumber = pageNum,
                                snippet = snippet,
                                matchType = mType,
                            ),
                        )
                    }
                }
            }

            // Metadata fallback (title / file name) so un-OCR'd or metadata-matched PDFs still surface cleanly
            if (results.size < limit) {
                db.rawQuery(
                    """
                    SELECT id, title, file_name, author, format, relative_path, total_pages, ocr_pages
                    FROM documents
                    WHERE title LIKE ? OR file_name LIKE ? OR author LIKE ?
                    ORDER BY id DESC
                    LIMIT ?
                    """.trimIndent(),
                    arrayOf(likeArg, likeArg, likeArg, (limit - results.size).toString()),
                ).use { cur ->
                    while (cur.moveToNext()) {
                        val docId = cur.getLong(0)
                        val key = "$docId-1-METADATA"
                        if (seenKeys.add(key)) {
                            val totalP = cur.getInt(6)
                            val ocrP = cur.getInt(7)
                            results.add(
                                AndroidSearchResult(
                                    documentId = docId,
                                    title = cur.getString(1),
                                    fileName = cur.getString(2),
                                    author = cur.getString(3),
                                    format = cur.getString(4),
                                    relativePath = cur.getString(5),
                                    pageNumber = 1,
                                    snippet = "Kecocokan judul/berkas (${cur.getString(2)}) · $ocrP/$totalP halaman ter-OCR.",
                                    matchType = "METADATA",
                                ),
                            )
                        }
                    }
                }
            }
        }
        return results
    }
}
