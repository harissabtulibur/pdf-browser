package com.uol.library.data

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.net.Uri
import android.provider.DocumentsContract
import androidx.documentfile.provider.DocumentFile
import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONObject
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
    val chapterTitle: String?,
    val sectionIdentifier: String?,
    val snippet: String,
    val matchType: String,
    val isMissing: Boolean = false,
    val databaseId: String = "default",
    val databaseName: String = "Database Utama",
)

data class AndroidDocumentItem(
    val id: Long,
    val title: String,
    val author: String,
    val format: String,
    val fileName: String,
    val relativePath: String,
    val folderPath: String,
    val fileSize: Long,
    val fileHash: String,
    val totalPages: Int,
    val extractedPages: Int,
    val ocrPages: Int,
    val failedOcrPages: Int,
    val pendingPages: Int,
    val totalSections: Int,
    val indexingStatus: String,
    val ocrStatus: String,
    val indexingMessage: String,
    val isMissing: Boolean = false,
    val resolvedSourcePathOrUri: String? = null,
    val linkStatus: String = "UNLINKED",
)

data class AndroidBookmarkItem(
    val id: Long,
    val documentId: Long,
    val documentTitle: String,
    val format: String,
    val relativePath: String,
    val pageNumber: Int,
    val sectionIdentifier: String?,
    val label: String,
    val createdAt: String,
)

data class AndroidNoteItem(
    val id: Long,
    val documentId: Long,
    val documentTitle: String,
    val format: String,
    val relativePath: String,
    val pageNumber: Int,
    val sectionIdentifier: String?,
    val noteText: String,
    val quotedText: String,
    val createdAt: String,
)

data class AndroidReadingHistoryItem(
    val id: Long,
    val documentId: Long,
    val documentTitle: String,
    val format: String,
    val relativePath: String,
    val lastPage: Int,
    val lastSectionIdentifier: String?,
    val lastChapterTitle: String?,
    val totalPages: Int,
    val progressPercent: Double,
    val lastReadAt: String,
)

data class AndroidFolderItem(
    val id: Long,
    val parentId: Long?,
    val folderName: String,
    val relativePath: String,
    val documentCount: Int,
)

data class AndroidDashboardSummary(
    val totalDocuments: Int = 0,
    val totalPdf: Int = 0,
    val totalEpub: Int = 0,
    val totalFolders: Int = 0,
    val totalPages: Int = 0,
    val extractedTextPages: Int = 0,
    val completedOcrPages: Int = 0,
    val pendingOcrPages: Int = 0,
    val failedOcrPages: Int = 0,
    val missingDocuments: Int = 0,
    val linkedDocuments: Int = 0,
    val bookmarkCount: Int = 0,
    val noteCount: Int = 0,
    val historyCount: Int = 0,
)

/**
 * Shared SQLite WAL repository compatible with BOTH Windows `database/schema.sql` library.db
 * and Android-native OCR checkpoints, bookmarks, notes, reading history, SAF binary links,
 * FTS5 full-text search, and theme/reader preferences.
 */
class OcrCheckpointRepository(
    private val context: Context,
    dbFileName: String = "library.db",
) {

    @Volatile
    private var activeDbFileName: String = dbFileName.trim().ifBlank { "library.db" }

    val dbFile: File
        get() = File(context.filesDir, activeDbFileName)

    @Volatile
    private var schemaEnsured: Boolean = false

    @Volatile
    private var cachedFts5Supported: Boolean? = null

    private val schemaLock = Any()

    fun getActiveDbFileName(): String = activeDbFileName

    fun switchDatabaseFile(newDbFileName: String) {
        val normalized = newDbFileName.trim().ifBlank { "library.db" }
        if (normalized == activeDbFileName) {
            dbFile.parentFile?.mkdirs()
            return
        }
        checkpointWal()
        activeDbFileName = normalized
        dbFile.parentFile?.mkdirs()
        schemaEnsured = false
    }

    fun invalidateSchemaCache() {
        schemaEnsured = false
    }

    private fun configureLightweightPragmas(db: SQLiteDatabase) {
        // Cap page cache at ~4 MB & disable mmap so multi-hundred-MB DBs stay friendly on 4 GB RAM
        runCatching { db.execSQL("PRAGMA cache_size = -4000;") }
        runCatching { db.execSQL("PRAGMA temp_store = MEMORY;") }
        runCatching { db.execSQL("PRAGMA mmap_size = 0;") }
    }

    private fun openConfiguredWritableConnection(): SQLiteDatabase {
        val db = SQLiteDatabase.openOrCreateDatabase(dbFile, null)
        runCatching { db.setForeignKeyConstraintsEnabled(true) }.onFailure {
            runCatching { db.execSQL("PRAGMA foreign_keys = ON;") }
        }
        runCatching { db.enableWriteAheadLogging() }
        configureLightweightPragmas(db)
        return db
    }

    fun openWritableDatabase(): SQLiteDatabase {
        dbFile.parentFile?.mkdirs()
        var db = openConfiguredWritableConnection()
        if (!schemaEnsured) {
            synchronized(schemaLock) {
                if (!schemaEnsured) {
                    if (sanitizeUnsupportedFtsIfNeeded(db)) {
                        runCatching { db.close() }
                        db = openConfiguredWritableConnection()
                    }
                    ensureCompatibleSchema(db)
                    schemaEnsured = true
                }
            }
        }
        return db
    }

    fun openReadableDatabase(): SQLiteDatabase {
        if (!schemaEnsured || !dbFile.exists()) {
            openWritableDatabase().close()
        }
        return runCatching {
            SQLiteDatabase.openDatabase(
                dbFile.absolutePath,
                null,
                SQLiteDatabase.OPEN_READONLY or SQLiteDatabase.NO_LOCALIZED_COLLATORS,
            ).also { db ->
                configureLightweightPragmas(db)
            }
        }.getOrElse {
            openWritableDatabase()
        }
    }

    fun checkpointWal() {
        if (!dbFile.exists()) return
        runCatching {
            SQLiteDatabase.openDatabase(dbFile.absolutePath, null, SQLiteDatabase.OPEN_READWRITE).use { db ->
                db.rawQuery("PRAGMA wal_checkpoint(TRUNCATE);", null).use { cur ->
                    cur.moveToFirst()
                }
            }
        }
    }

    fun ensureV6OcrCheckpointSchema(db: SQLiteDatabase) {
        ensureCompatibleSchema(db)
        schemaEnsured = true
    }

    fun ensureCompatibleSchema(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS schema_version (
                version INTEGER PRIMARY KEY,
                description TEXT NOT NULL,
                applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS folders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
                folder_name TEXT NOT NULL,
                relative_path TEXT NOT NULL UNIQUE,
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS documents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
                title TEXT NOT NULL,
                author TEXT DEFAULT 'Tidak Diketahui',
                format TEXT NOT NULL CHECK (format IN ('PDF', 'EPUB')),
                relative_path TEXT NOT NULL UNIQUE,
                file_hash TEXT NOT NULL DEFAULT '',
                file_size INTEGER NOT NULL DEFAULT 0,
                total_pages INTEGER NOT NULL DEFAULT 0,
                extracted_pages INTEGER NOT NULL DEFAULT 0,
                ocr_pages INTEGER NOT NULL DEFAULT 0,
                failed_extract_pages INTEGER NOT NULL DEFAULT 0,
                failed_ocr_pages INTEGER NOT NULL DEFAULT 0,
                pending_pages INTEGER NOT NULL DEFAULT 0,
                total_sections INTEGER NOT NULL DEFAULT 0,
                indexing_status TEXT NOT NULL DEFAULT 'QUEUED',
                job_status TEXT NOT NULL DEFAULT 'QUEUED',
                ocr_status TEXT NOT NULL DEFAULT 'NOT_NEEDED',
                ocr_config_hash TEXT NOT NULL DEFAULT '',
                needs_review INTEGER NOT NULL DEFAULT 0,
                last_attempt_at TEXT,
                indexing_message TEXT DEFAULT '',
                is_duplicate INTEGER NOT NULL DEFAULT 0,
                duplicate_of_path TEXT,
                is_missing INTEGER NOT NULL DEFAULT 0,
                indexed_at TEXT,
                modified_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            """.trimIndent(),
        )
        addColumnIfMissing(db, "documents", "folder_id", "INTEGER")
        addColumnIfMissing(db, "documents", "file_hash", "TEXT NOT NULL DEFAULT ''")
        addColumnIfMissing(db, "documents", "file_size", "INTEGER NOT NULL DEFAULT 0")
        addColumnIfMissing(db, "documents", "total_sections", "INTEGER NOT NULL DEFAULT 0")
        addColumnIfMissing(db, "documents", "job_status", "TEXT NOT NULL DEFAULT 'QUEUED'")
        addColumnIfMissing(db, "documents", "ocr_config_hash", "TEXT NOT NULL DEFAULT ''")
        addColumnIfMissing(db, "documents", "needs_review", "INTEGER NOT NULL DEFAULT 0")
        addColumnIfMissing(db, "documents", "last_attempt_at", "TEXT")
        addColumnIfMissing(db, "documents", "is_duplicate", "INTEGER NOT NULL DEFAULT 0")
        addColumnIfMissing(db, "documents", "duplicate_of_path", "TEXT")
        addColumnIfMissing(db, "documents", "is_missing", "INTEGER NOT NULL DEFAULT 0")
        addColumnIfMissing(db, "documents", "indexed_at", "TEXT")
        addColumnIfMissing(db, "documents", "modified_at", "TEXT NOT NULL DEFAULT ''")

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS chapters (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                parent_id INTEGER REFERENCES chapters(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                subchapter_title TEXT,
                section_order INTEGER NOT NULL DEFAULT 0,
                start_page INTEGER,
                end_page INTEGER,
                section_identifier TEXT NOT NULL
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
                ocr_status TEXT NOT NULL DEFAULT 'NONE',
                is_ocr_candidate INTEGER NOT NULL DEFAULT 0,
                error_message TEXT,
                UNIQUE(document_id, page_number)
            );
            """.trimIndent(),
        )
        addColumnIfMissing(db, "pages", "is_ocr_candidate", "INTEGER NOT NULL DEFAULT 0")

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS content_chunks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                page_id INTEGER REFERENCES pages(id) ON DELETE CASCADE,
                chapter_id INTEGER REFERENCES chapters(id) ON DELETE CASCADE,
                source_type TEXT NOT NULL DEFAULT 'TEXT' CHECK (source_type IN ('TEXT', 'OCR')),
                chunk_text TEXT NOT NULL,
                start_offset INTEGER NOT NULL DEFAULT 0,
                end_offset INTEGER NOT NULL DEFAULT 0
            );
            """.trimIndent(),
        )
        addColumnIfMissing(db, "content_chunks", "chapter_id", "INTEGER")
        addColumnIfMissing(db, "content_chunks", "start_offset", "INTEGER NOT NULL DEFAULT 0")
        addColumnIfMissing(db, "content_chunks", "end_offset", "INTEGER NOT NULL DEFAULT 0")

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS ocr_jobs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
                language TEXT NOT NULL DEFAULT 'ind+eng',
                status TEXT NOT NULL DEFAULT 'PENDING',
                attempt_count INTEGER NOT NULL DEFAULT 0,
                error_message TEXT,
                started_at TEXT,
                completed_at TEXT,
                updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
                UNIQUE(document_id, page_id)
            );
            """.trimIndent(),
        )
        addColumnIfMissing(db, "ocr_jobs", "started_at", "TEXT")
        addColumnIfMissing(db, "ocr_jobs", "completed_at", "TEXT")

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS indexing_errors (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                page_id INTEGER REFERENCES pages(id) ON DELETE CASCADE,
                error_type TEXT NOT NULL,
                error_message TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS bookmarks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                page_number INTEGER,
                chapter_id INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
                section_identifier TEXT,
                anchor_id TEXT,
                cfi_locator TEXT,
                excerpt TEXT,
                label TEXT NOT NULL DEFAULT 'Penanda Halaman',
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            """.trimIndent(),
        )
        addColumnIfMissing(db, "bookmarks", "chapter_id", "INTEGER")
        addColumnIfMissing(db, "bookmarks", "section_identifier", "TEXT")
        addColumnIfMissing(db, "bookmarks", "anchor_id", "TEXT")
        addColumnIfMissing(db, "bookmarks", "cfi_locator", "TEXT")
        addColumnIfMissing(db, "bookmarks", "excerpt", "TEXT")

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                page_number INTEGER,
                chapter_id INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
                section_identifier TEXT,
                anchor_id TEXT,
                cfi_locator TEXT,
                quoted_text TEXT DEFAULT '',
                note_text TEXT NOT NULL,
                highlight_color TEXT DEFAULT 'amber',
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
                updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            """.trimIndent(),
        )
        addColumnIfMissing(db, "notes", "chapter_id", "INTEGER")
        addColumnIfMissing(db, "notes", "section_identifier", "TEXT")
        addColumnIfMissing(db, "notes", "anchor_id", "TEXT")
        addColumnIfMissing(db, "notes", "cfi_locator", "TEXT")
        addColumnIfMissing(db, "notes", "highlight_color", "TEXT DEFAULT 'amber'")
        addColumnIfMissing(db, "notes", "updated_at", "TEXT DEFAULT ''")

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS reading_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL UNIQUE REFERENCES documents(id) ON DELETE CASCADE,
                last_page INTEGER DEFAULT 1,
                last_chapter_id INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
                last_section_identifier TEXT,
                last_anchor_id TEXT,
                last_cfi_locator TEXT,
                last_chapter_title TEXT,
                last_excerpt TEXT,
                scroll_position REAL NOT NULL DEFAULT 0.0,
                progress_percent REAL NOT NULL DEFAULT 0.0,
                last_opened_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            """.trimIndent(),
        )
        addColumnIfMissing(db, "reading_history", "last_chapter_id", "INTEGER")
        addColumnIfMissing(db, "reading_history", "last_section_identifier", "TEXT")
        addColumnIfMissing(db, "reading_history", "last_anchor_id", "TEXT")
        addColumnIfMissing(db, "reading_history", "last_cfi_locator", "TEXT")
        addColumnIfMissing(db, "reading_history", "last_chapter_title", "TEXT")
        addColumnIfMissing(db, "reading_history", "last_excerpt", "TEXT")
        addColumnIfMissing(db, "reading_history", "scroll_position", "REAL NOT NULL DEFAULT 0.0")
        if (!hasColumn(db, "reading_history", "last_opened_at")) {
            db.execSQL("ALTER TABLE reading_history ADD COLUMN last_opened_at TEXT NOT NULL DEFAULT ''")
            if (hasColumn(db, "reading_history", "last_read_at")) {
                db.execSQL("UPDATE reading_history SET last_opened_at = COALESCE(last_read_at, '')")
            }
        }

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            """.trimIndent(),
        )
        addColumnIfMissing(db, "settings", "updated_at", "TEXT NOT NULL DEFAULT ''")

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS search_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                query_text TEXT NOT NULL,
                normalized_query TEXT NOT NULL UNIQUE,
                result_count INTEGER NOT NULL DEFAULT 0,
                search_count INTEGER NOT NULL DEFAULT 1,
                last_searched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            """.trimIndent(),
        )

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS android_document_files (
                document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
                local_cache_path TEXT,
                saf_tree_uri TEXT,
                saf_doc_uri TEXT,
                link_status TEXT NOT NULL DEFAULT 'MISSING',
                file_hash TEXT,
                file_size INTEGER NOT NULL DEFAULT 0,
                verified_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            """.trimIndent(),
        )

        runCatching { db.execSQL("CREATE INDEX IF NOT EXISTS idx_pages_doc_page ON pages(document_id, page_number);") }
        runCatching { db.execSQL("CREATE INDEX IF NOT EXISTS idx_documents_folder ON documents(folder_id);") }
        runCatching { db.execSQL("CREATE INDEX IF NOT EXISTS idx_documents_indexing_status ON documents(indexing_status);") }
        runCatching { db.execSQL("CREATE INDEX IF NOT EXISTS idx_android_doc_files_status ON android_document_files(link_status);") }

        ensureFtsTablesAndTriggers(db)
    }

    private fun isFts5Supported(db: SQLiteDatabase): Boolean {
        cachedFts5Supported?.let { return it }
        val supported = runCatching {
            db.execSQL("CREATE VIRTUAL TABLE IF NOT EXISTS temp._uol_fts5_probe USING fts5(x);")
            db.execSQL("DROP TABLE IF EXISTS temp._uol_fts5_probe;")
            true
        }.getOrElse {
            runCatching { db.execSQL("DROP TABLE IF EXISTS temp._uol_fts5_probe;") }
            false
        }
        cachedFts5Supported = supported
        return supported
    }

    private fun escapeSqlIdentifier(name: String): String = name.replace("\"", "\"\"")

    private fun getMasterTableSql(db: SQLiteDatabase, tableName: String): String? {
        return runCatching {
            db.rawQuery(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
                arrayOf(tableName),
            ).use { cur ->
                if (cur.moveToFirst()) cur.getString(0) else null
            }
        }.getOrNull()
    }

    private fun isVirtualTableUsingModule(
        db: SQLiteDatabase,
        tableName: String,
        moduleName: String,
    ): Boolean {
        val sql = getMasterTableSql(db, tableName)?.lowercase() ?: return false
        return Regex("""using\s+${Regex.escape(moduleName.lowercase())}\b""").containsMatchIn(sql)
    }

    private fun isFtsTableQueryable(db: SQLiteDatabase, tableName: String): Boolean {
        return runCatching {
            db.rawQuery("SELECT rowid FROM $tableName LIMIT 1", null).use { it.moveToFirst() }
            true
        }.getOrDefault(false)
    }

    private fun findFtsTriggerNames(
        db: SQLiteDatabase,
        ftsTableName: String,
        baseTableName: String,
    ): List<String> {
        val list = mutableListOf<String>()
        val targetFtsLower = ftsTableName.lowercase()
        val targetBaseLower = baseTableName.lowercase()
        runCatching {
            db.rawQuery(
                "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger'",
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    val trigName = cur.getString(0) ?: continue
                    val tblName = (cur.getString(1) ?: "").lowercase()
                    val sqlLower = (cur.getString(2) ?: "").lowercase()
                    val trigLower = trigName.lowercase()
                    val referencesTarget = sqlLower.contains(targetFtsLower) ||
                        (tblName == targetBaseLower && (sqlLower.contains("fts") || trigLower.contains("fts")))
                    if (referencesTarget) {
                        list.add(trigName)
                    }
                }
            }
        }
        return list
    }

    private fun hasFts5SyntaxTrigger(
        db: SQLiteDatabase,
        ftsTableName: String,
        baseTableName: String,
    ): Boolean {
        val targetFtsLower = ftsTableName.lowercase()
        val targetBaseLower = baseTableName.lowercase()
        return runCatching {
            db.rawQuery(
                "SELECT tbl_name, sql FROM sqlite_master WHERE type = 'trigger'",
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    val tblName = (cur.getString(0) ?: "").lowercase()
                    val sqlLower = (cur.getString(1) ?: "").lowercase()
                    if ((tblName == targetBaseLower || sqlLower.contains(targetFtsLower)) &&
                        (sqlLower.contains("insert into $targetFtsLower($targetFtsLower") || sqlLower.contains("fts5"))
                    ) {
                        return@use true
                    }
                }
                false
            }
        }.getOrDefault(false)
    }

    /**
     * Drops all triggers and virtual/shadow tables associated with [ftsTableName].
     * When SQLite lacks the virtual table's module (e.g., Android SQLite without `fts5`),
     * normal `DROP TABLE` fails with `no such module: fts5`; this falls back to dropping
     * real shadow tables to reclaim pages and scrubbing the orphaned virtual table/trigger
     * rows via `PRAGMA writable_schema = ON`.
     * Returns `true` if `writable_schema` was modified and the caller should reopen the DB.
     */
    private fun dropFtsTriggersAndTable(
        db: SQLiteDatabase,
        ftsTableName: String,
        baseTableName: String,
    ): Boolean {
        for (trigName in findFtsTriggerNames(db, ftsTableName, baseTableName)) {
            runCatching {
                db.execSQL("DROP TRIGGER IF EXISTS \"${escapeSqlIdentifier(trigName)}\";")
            }
        }
        runCatching {
            db.execSQL("DROP TABLE IF EXISTS \"${escapeSqlIdentifier(ftsTableName)}\";")
        }

        val ftsStillExists = getMasterTableSql(db, ftsTableName) != null
        val remainingTriggers = findFtsTriggerNames(db, ftsTableName, baseTableName)
        if (!ftsStillExists && remainingTriggers.isEmpty()) {
            return false
        }

        val prefix = "${ftsTableName}_"
        if (ftsStillExists) {
            val shadowTables = mutableListOf<String>()
            runCatching {
                db.rawQuery(
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, ${prefix.length}) = ?",
                    arrayOf(prefix),
                ).use { cur ->
                    while (cur.moveToNext()) {
                        cur.getString(0)?.let { shadowTables.add(it) }
                    }
                }
            }
            for (shadow in shadowTables) {
                runCatching {
                    db.execSQL("DROP TABLE IF EXISTS \"${escapeSqlIdentifier(shadow)}\";")
                }
            }
        }

        if (db.inTransaction()) {
            return false
        }

        db.execSQL("PRAGMA writable_schema = ON;")
        try {
            db.execSQL(
                """
                DELETE FROM sqlite_master
                WHERE name = ?
                   OR substr(name, 1, ${prefix.length}) = ?
                   OR tbl_name = ?
                   OR substr(tbl_name, 1, ${prefix.length}) = ?
                   OR (
                       type = 'trigger'
                       AND (
                           instr(lower(COALESCE(sql, '')), ?) > 0
                           OR (
                               lower(tbl_name) = ?
                               AND (instr(lower(COALESCE(sql, '')), 'fts') > 0 OR instr(lower(name), 'fts') > 0)
                           )
                       )
                   )
                """.trimIndent(),
                arrayOf<Any>(
                    ftsTableName,
                    prefix,
                    ftsTableName,
                    prefix,
                    ftsTableName.lowercase(),
                    baseTableName.lowercase(),
                ),
            )
        } finally {
            runCatching { db.execSQL("PRAGMA writable_schema = OFF;") }
            runCatching { db.execSQL("PRAGMA writable_schema = RESET;") }
        }
        return true
    }

    private fun sanitizeUnsupportedFtsIfNeeded(db: SQLiteDatabase): Boolean {
        val fts5Ok = isFts5Supported(db)
        var usedWritableSchema = false

        val contentSql = getMasterTableSql(db, "content_chunks_fts")
        val contentHasBadFts5 = !fts5Ok && contentSql != null && isVirtualTableUsingModule(db, "content_chunks_fts", "fts5")
        val contentUnusable = contentSql != null && !isFtsTableQueryable(db, "content_chunks_fts")
        val hasDanglingChunkFts5Trg = !fts5Ok && findFtsTriggerNames(db, "content_chunks_fts", "content_chunks")
            .isNotEmpty() && (contentHasBadFts5 || contentSql == null || hasFts5SyntaxTrigger(db, "content_chunks_fts", "content_chunks"))
        if (contentHasBadFts5 || contentUnusable || hasDanglingChunkFts5Trg) {
            if (dropFtsTriggersAndTable(db, "content_chunks_fts", "content_chunks")) {
                usedWritableSchema = true
            }
        }

        val metaSql = getMasterTableSql(db, "documents_metadata_fts")
        val metaHasBadFts5 = !fts5Ok && metaSql != null && isVirtualTableUsingModule(db, "documents_metadata_fts", "fts5")
        val metaUnusable = metaSql != null && !isFtsTableQueryable(db, "documents_metadata_fts")
        val hasDanglingMetaFts5Trg = !fts5Ok && findFtsTriggerNames(db, "documents_metadata_fts", "documents")
            .isNotEmpty() && (metaHasBadFts5 || metaSql == null || hasFts5SyntaxTrigger(db, "documents_metadata_fts", "documents"))
        if (metaHasBadFts5 || metaUnusable || hasDanglingMetaFts5Trg) {
            if (dropFtsTriggersAndTable(db, "documents_metadata_fts", "documents")) {
                usedWritableSchema = true
            }
        }

        return usedWritableSchema
    }

    private fun ensureContentChunksFts5Triggers(db: SQLiteDatabase) {
        runCatching {
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_content_chunks_ai AFTER INSERT ON content_chunks BEGIN
                    INSERT INTO content_chunks_fts(rowid, chunk_text)
                    VALUES (new.id, new.chunk_text);
                END;
                """.trimIndent(),
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_content_chunks_ad AFTER DELETE ON content_chunks BEGIN
                    INSERT INTO content_chunks_fts(content_chunks_fts, rowid, chunk_text)
                    VALUES ('delete', old.id, old.chunk_text);
                END;
                """.trimIndent(),
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_content_chunks_au AFTER UPDATE ON content_chunks BEGIN
                    INSERT INTO content_chunks_fts(content_chunks_fts, rowid, chunk_text)
                    VALUES ('delete', old.id, old.chunk_text);
                    INSERT INTO content_chunks_fts(rowid, chunk_text)
                    VALUES (new.id, new.chunk_text);
                END;
                """.trimIndent(),
            )
        }
    }

    private fun ensureDocumentsMetaFts5Triggers(db: SQLiteDatabase) {
        runCatching {
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_documents_meta_ai AFTER INSERT ON documents BEGIN
                    INSERT INTO documents_metadata_fts(rowid, title, author, relative_path)
                    VALUES (new.id, COALESCE(new.title, ''), COALESCE(new.author, ''), COALESCE(new.relative_path, ''));
                END;
                """.trimIndent(),
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_documents_meta_ad AFTER DELETE ON documents BEGIN
                    INSERT INTO documents_metadata_fts(documents_metadata_fts, rowid, title, author, relative_path)
                    VALUES ('delete', old.id, COALESCE(old.title, ''), COALESCE(old.author, ''), COALESCE(old.relative_path, ''));
                END;
                """.trimIndent(),
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_documents_meta_au AFTER UPDATE ON documents BEGIN
                    INSERT INTO documents_metadata_fts(documents_metadata_fts, rowid, title, author, relative_path)
                    VALUES ('delete', old.id, COALESCE(old.title, ''), COALESCE(old.author, ''), COALESCE(old.relative_path, ''));
                    INSERT INTO documents_metadata_fts(rowid, title, author, relative_path)
                    VALUES (new.id, COALESCE(new.title, ''), COALESCE(new.author, ''), COALESCE(new.relative_path, ''));
                END;
                """.trimIndent(),
            )
        }
    }

    private fun ensureContentChunksFts4Triggers(db: SQLiteDatabase) {
        runCatching {
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_content_chunks_ai AFTER INSERT ON content_chunks BEGIN
                    INSERT INTO content_chunks_fts(docid, chunk_text)
                    VALUES (new.id, new.chunk_text);
                END;
                """.trimIndent(),
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_content_chunks_bd BEFORE DELETE ON content_chunks BEGIN
                    DELETE FROM content_chunks_fts WHERE docid = old.id;
                END;
                """.trimIndent(),
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_content_chunks_bu BEFORE UPDATE OF chunk_text ON content_chunks BEGIN
                    DELETE FROM content_chunks_fts WHERE docid = old.id;
                END;
                """.trimIndent(),
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_content_chunks_au AFTER UPDATE OF chunk_text ON content_chunks BEGIN
                    INSERT INTO content_chunks_fts(docid, chunk_text)
                    VALUES (new.id, new.chunk_text);
                END;
                """.trimIndent(),
            )
        }
    }

    private fun ensureDocumentsMetaFts4Triggers(db: SQLiteDatabase) {
        runCatching {
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_documents_meta_ai AFTER INSERT ON documents BEGIN
                    INSERT INTO documents_metadata_fts(docid, title, author, relative_path)
                    VALUES (new.id, COALESCE(new.title, ''), COALESCE(new.author, ''), COALESCE(new.relative_path, ''));
                END;
                """.trimIndent(),
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_documents_meta_bd BEFORE DELETE ON documents BEGIN
                    DELETE FROM documents_metadata_fts WHERE docid = old.id;
                END;
                """.trimIndent(),
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_documents_meta_bu BEFORE UPDATE OF title, author, relative_path ON documents BEGIN
                    DELETE FROM documents_metadata_fts WHERE docid = old.id;
                END;
                """.trimIndent(),
            )
            db.execSQL(
                """
                CREATE TRIGGER IF NOT EXISTS trg_documents_meta_au AFTER UPDATE OF title, author, relative_path ON documents BEGIN
                    INSERT INTO documents_metadata_fts(docid, title, author, relative_path)
                    VALUES (new.id, COALESCE(new.title, ''), COALESCE(new.author, ''), COALESCE(new.relative_path, ''));
                END;
                """.trimIndent(),
            )
        }
    }

    fun ensureFtsTablesAndTriggers(db: SQLiteDatabase) {
        val fts5Ok = isFts5Supported(db)

        if (fts5Ok) {
            val contentUsable = isFtsTableQueryable(db, "content_chunks_fts")
            if (!contentUsable) {
                dropFtsTriggersAndTable(db, "content_chunks_fts", "content_chunks")
                val created = runCatching {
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
                }.isSuccess || runCatching {
                    db.execSQL(
                        """
                        CREATE VIRTUAL TABLE IF NOT EXISTS content_chunks_fts USING fts5(
                            chunk_text,
                            content='content_chunks',
                            content_rowid='id',
                            tokenize='unicode61'
                        );
                        """.trimIndent(),
                    )
                }.isSuccess
                if (created) {
                    ensureContentChunksFts5Triggers(db)
                }
            } else if (isVirtualTableUsingModule(db, "content_chunks_fts", "fts5")) {
                ensureContentChunksFts5Triggers(db)
            }

            val metaUsable = isFtsTableQueryable(db, "documents_metadata_fts")
            if (!metaUsable) {
                dropFtsTriggersAndTable(db, "documents_metadata_fts", "documents")
                val createdMeta = runCatching {
                    db.execSQL(
                        """
                        CREATE VIRTUAL TABLE IF NOT EXISTS documents_metadata_fts USING fts5(
                            title,
                            author,
                            relative_path,
                            content='documents',
                            content_rowid='id',
                            tokenize='unicode61 remove_diacritics 2'
                        );
                        """.trimIndent(),
                    )
                }.isSuccess || runCatching {
                    db.execSQL(
                        """
                        CREATE VIRTUAL TABLE IF NOT EXISTS documents_metadata_fts USING fts5(
                            title,
                            author,
                            relative_path,
                            content='documents',
                            content_rowid='id',
                            tokenize='unicode61'
                        );
                        """.trimIndent(),
                    )
                }.isSuccess
                if (createdMeta) {
                    ensureDocumentsMetaFts5Triggers(db)
                }
            } else if (isVirtualTableUsingModule(db, "documents_metadata_fts", "fts5")) {
                ensureDocumentsMetaFts5Triggers(db)
            }
            return
        }

        // Android SQLite build without FTS5: sanitize any Windows FTS5 tables/triggers and use FTS4.
        val contentFts4Usable = !isVirtualTableUsingModule(db, "content_chunks_fts", "fts5") &&
            isFtsTableQueryable(db, "content_chunks_fts") &&
            !hasFts5SyntaxTrigger(db, "content_chunks_fts", "content_chunks")
        if (!contentFts4Usable) {
            dropFtsTriggersAndTable(db, "content_chunks_fts", "content_chunks")
            val createdFts4 = runCatching {
                db.execSQL(
                    """
                    CREATE VIRTUAL TABLE IF NOT EXISTS content_chunks_fts USING fts4(
                        chunk_text,
                        content="content_chunks",
                        tokenize=unicode61
                    );
                    """.trimIndent(),
                )
            }.isSuccess || runCatching {
                db.execSQL(
                    """
                    CREATE VIRTUAL TABLE IF NOT EXISTS content_chunks_fts USING fts4(
                        chunk_text,
                        content="content_chunks"
                    );
                    """.trimIndent(),
                )
            }.isSuccess
            if (createdFts4) {
                ensureContentChunksFts4Triggers(db)
            }
        } else {
            ensureContentChunksFts4Triggers(db)
        }

        val metaFts4Usable = !isVirtualTableUsingModule(db, "documents_metadata_fts", "fts5") &&
            isFtsTableQueryable(db, "documents_metadata_fts") &&
            !hasFts5SyntaxTrigger(db, "documents_metadata_fts", "documents")
        if (!metaFts4Usable) {
            dropFtsTriggersAndTable(db, "documents_metadata_fts", "documents")
            val createdMetaFts4 = runCatching {
                db.execSQL(
                    """
                    CREATE VIRTUAL TABLE IF NOT EXISTS documents_metadata_fts USING fts4(
                        title,
                        author,
                        relative_path,
                        content="documents",
                        tokenize=unicode61
                    );
                    """.trimIndent(),
                )
            }.isSuccess || runCatching {
                db.execSQL(
                    """
                    CREATE VIRTUAL TABLE IF NOT EXISTS documents_metadata_fts USING fts4(
                        title,
                        author,
                        relative_path,
                        content="documents"
                    );
                    """.trimIndent(),
                )
            }.isSuccess
            if (createdMetaFts4) {
                ensureDocumentsMetaFts4Triggers(db)
            }
        } else {
            ensureDocumentsMetaFts4Triggers(db)
        }
    }

    fun rebuildFtsIndexes(db: SQLiteDatabase) {
        ensureFtsTablesAndTriggers(db)
        val contentFtsUsable = isFtsTableQueryable(db, "content_chunks_fts")
        if (contentFtsUsable) {
            val contentFtsInSync = runCatching {
                val chunkCount = db.rawQuery("SELECT COUNT(*) FROM content_chunks", null).use { cur ->
                    if (cur.moveToFirst()) cur.getLong(0) else 0L
                }
                val ftsDocCount = db.rawQuery("SELECT COUNT(*) FROM content_chunks_fts_docsize", null).use { cur ->
                    if (cur.moveToFirst()) cur.getLong(0) else -1L
                }
                chunkCount == ftsDocCount
            }.getOrDefault(false)
            if (!contentFtsInSync) {
                runCatching {
                    db.execSQL("INSERT INTO content_chunks_fts(content_chunks_fts) VALUES ('rebuild');")
                }
            }
        }

        val metaFtsUsable = isFtsTableQueryable(db, "documents_metadata_fts")
        if (metaFtsUsable) {
            val metaFtsInSync = runCatching {
                val docCount = db.rawQuery("SELECT COUNT(*) FROM documents", null).use { cur ->
                    if (cur.moveToFirst()) cur.getLong(0) else 0L
                }
                val metaDocCount = db.rawQuery("SELECT COUNT(*) FROM documents_metadata_fts_docsize", null).use { cur ->
                    if (cur.moveToFirst()) cur.getLong(0) else -1L
                }
                docCount == metaDocCount
            }.getOrDefault(false)
            if (!metaFtsInSync) {
                runCatching {
                    db.execSQL("INSERT INTO documents_metadata_fts(documents_metadata_fts) VALUES ('rebuild');")
                }
            }
        }
    }

    private fun hasColumn(db: SQLiteDatabase, table: String, column: String): Boolean {
        db.rawQuery("PRAGMA table_info($table)", null).use { cur ->
            while (cur.moveToNext()) {
                val name = cur.getString(1)
                if (name?.equals(column, ignoreCase = true) == true) return true
            }
        }
        return false
    }

    private fun addColumnIfMissing(
        db: SQLiteDatabase,
        table: String,
        column: String,
        definition: String,
    ) {
        if (!hasColumn(db, table, column)) {
            runCatching {
                db.execSQL("ALTER TABLE $table ADD COLUMN $column $definition")
            }
        }
    }

    /**
     * Registers a PDF or EPUB file imported directly on Android without overwriting existing
     * imported Windows OCR pages, bookmarks, notes, or reading history.
     */
    fun registerPdfDocument(
        title: String,
        fileName: String,
        relativePath: String,
        totalPages: Int,
        ocrLanguage: String = "ind+eng",
        fileSize: Long = 0L,
        fileHash: String = "",
        localCachePath: String? = null,
        safDocUri: String? = null,
        safTreeUri: String? = null,
        format: String = "PDF",
        totalSections: Int = 0,
    ): Long {
        val safeFormat = if (format.equals("EPUB", ignoreCase = true)) "EPUB" else "PDF"
        val safeTotal = if (safeFormat == "PDF") totalPages.coerceAtLeast(1) else 0
        val normalizedRel = relativePath.replace("\\", "/").trimStart('/')
        openWritableDatabase().use { db ->
            db.beginTransaction()
            try {
                var docId: Long = -1L
                db.rawQuery(
                    "SELECT id FROM documents WHERE relative_path = ?",
                    arrayOf(normalizedRel),
                ).use { cur ->
                    if (cur.moveToFirst()) {
                        docId = cur.getLong(0)
                    }
                }

                if (docId < 0L) {
                    val values = ContentValues().apply {
                        put("title", title)
                        put("author", "Dokumen Lokal Android")
                        put("format", safeFormat)
                        put("relative_path", normalizedRel)
                        put("file_hash", fileHash)
                        put("file_size", fileSize)
                        put("total_pages", safeTotal)
                        put("total_sections", totalSections)
                        put("pending_pages", safeTotal)
                        put("indexing_status", if (safeFormat == "PDF") "OCR_PENDING" else "COMPLETED")
                        put("job_status", if (safeFormat == "PDF") "QUEUED" else "COMPLETED")
                        put("ocr_status", if (safeFormat == "PDF") "PENDING" else "NOT_NEEDED")
                        put("is_missing", 0)
                        put(
                            "indexing_message",
                            if (safeFormat == "PDF") {
                                "$safeTotal halaman siap untuk OCR offline."
                            } else {
                                "EPUB lokal siap dibaca offline."
                            },
                        )
                    }
                    if (hasColumn(db, "documents", "file_name")) {
                        values.put("file_name", fileName)
                    }
                    docId = db.insertOrThrow("documents", null, values)
                } else {
                    db.execSQL(
                        "UPDATE documents SET title = ?, total_pages = ?, file_size = ?, is_missing = 0 WHERE id = ?",
                        arrayOf<Any>(title, safeTotal, fileSize, docId),
                    )
                }

                upsertAndroidLinkTx(
                    db = db,
                    documentId = docId,
                    localCachePath = localCachePath,
                    safTreeUri = safTreeUri,
                    safDocUri = safDocUri,
                    linkStatus = if (!localCachePath.isNullOrBlank() || !safDocUri.isNullOrBlank()) "LINKED" else "MISSING",
                    fileHash = fileHash,
                    fileSize = fileSize,
                )

                if (safeFormat == "PDF") {
                    val hasLegacyPageNumOnJobs = hasColumn(db, "ocr_jobs", "page_number")
                    for (pageNum in 1..safeTotal) {
                        db.execSQL(
                            """
                            INSERT OR IGNORE INTO pages (document_id, page_number, extraction_status, ocr_status, is_ocr_candidate)
                            VALUES (?, ?, 'NO_TEXT', 'PENDING', 1)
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
                            if (hasLegacyPageNumOnJobs) {
                                db.execSQL(
                                    """
                                    INSERT OR IGNORE INTO ocr_jobs (document_id, page_id, page_number, status, language)
                                    VALUES (?, ?, ?, 'PENDING', ?)
                                    """.trimIndent(),
                                    arrayOf<Any>(docId, pageId, pageNum, ocrLanguage),
                                )
                            } else {
                                db.execSQL(
                                    """
                                    INSERT OR IGNORE INTO ocr_jobs (document_id, page_id, status, language)
                                    VALUES (?, ?, 'PENDING', ?)
                                    """.trimIndent(),
                                    arrayOf<Any>(docId, pageId, ocrLanguage),
                                )
                            }
                        }
                    }
                    refreshDocumentCountersTx(db, docId)
                }

                db.setTransactionSuccessful()
                return docId
            } finally {
                db.endTransaction()
            }
        }
    }

    fun upsertAndroidLinkTx(
        db: SQLiteDatabase,
        documentId: Long,
        localCachePath: String?,
        safTreeUri: String?,
        safDocUri: String?,
        linkStatus: String,
        fileHash: String,
        fileSize: Long,
    ) {
        db.execSQL(
            """
            INSERT INTO android_document_files (document_id, local_cache_path, saf_tree_uri, saf_doc_uri, link_status, file_hash, file_size, verified_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            ON CONFLICT(document_id) DO UPDATE SET
                local_cache_path = COALESCE(excluded.local_cache_path, android_document_files.local_cache_path),
                saf_tree_uri = COALESCE(excluded.saf_tree_uri, android_document_files.saf_tree_uri),
                saf_doc_uri = COALESCE(excluded.saf_doc_uri, android_document_files.saf_doc_uri),
                link_status = excluded.link_status,
                file_hash = CASE WHEN excluded.file_hash != '' THEN excluded.file_hash ELSE android_document_files.file_hash END,
                file_size = CASE WHEN excluded.file_size > 0 THEN excluded.file_size ELSE android_document_files.file_size END,
                verified_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
            """.trimIndent(),
            arrayOf<Any?>(documentId, localCachePath, safTreeUri, safDocUri, linkStatus, fileHash, fileSize),
        )
    }

    private fun resolveSafRelativePathOnDemand(
        safTreeUri: Uri,
        relativePath: String,
    ): String? {
        val cleaned = relativePath.replace("\\", "/").trim().trim('/')
        if (cleaned.isBlank()) return null
        val segments = cleaned.split('/').filter { it.isNotBlank() }
        if (segments.isEmpty()) return null

        val fastMatched = runCatching {
            var currentDocId = DocumentsContract.getTreeDocumentId(safTreeUri)
            for (i in segments.indices) {
                val targetName = segments[i]
                val expectDir = i < segments.lastIndex
                val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(safTreeUri, currentDocId)
                var nextDocId: String? = null
                context.contentResolver.query(
                    childrenUri,
                    arrayOf(
                        DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                        DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                        DocumentsContract.Document.COLUMN_MIME_TYPE,
                    ),
                    null,
                    null,
                    null,
                )?.use { cur ->
                    val idIdx = cur.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                    val nameIdx = cur.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                    val mimeIdx = cur.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_MIME_TYPE)
                    while (cur.moveToNext()) {
                        val name = cur.getString(nameIdx) ?: continue
                        val mime = cur.getString(mimeIdx) ?: ""
                        val isDir = mime == DocumentsContract.Document.MIME_TYPE_DIR
                        if (isDir == expectDir && name.equals(targetName, ignoreCase = true)) {
                            nextDocId = cur.getString(idIdx)
                            break
                        }
                    }
                }
                if (nextDocId.isNullOrBlank()) return@runCatching null
                currentDocId = nextDocId
            }
            DocumentsContract.buildDocumentUriUsingTree(safTreeUri, currentDocId).toString()
        }.getOrNull()
        if (!fastMatched.isNullOrBlank()) return fastMatched

        // DocumentFile fallback for providers without standard DocumentsContract tree children queries
        var currentDir = DocumentFile.fromTreeUri(context, safTreeUri) ?: return null
        for (i in 0 until segments.lastIndex) {
            val seg = segments[i]
            currentDir = currentDir.listFiles().firstOrNull { child ->
                child.isDirectory && child.name?.equals(seg, ignoreCase = true) == true
            } ?: return null
        }
        val leafName = segments.last()
        return currentDir.listFiles().firstOrNull { child ->
            child.isFile && child.name?.equals(leafName, ignoreCase = true) == true
        }?.uri?.toString()
    }

    fun resolveDocumentSourcePathOrUri(
        documentId: Long,
        fallbackResolver: (String) -> String,
    ): String? {
        var relPath = ""
        var fileHash = ""
        var fileSize = 0L
        openReadableDatabase().use { db ->
            db.rawQuery(
                """
                SELECT a.saf_doc_uri, a.local_cache_path, d.relative_path, COALESCE(d.file_hash, ''), COALESCE(d.file_size, 0)
                FROM documents d
                LEFT JOIN android_document_files a ON a.document_id = d.id
                WHERE d.id = ?
                """.trimIndent(),
                arrayOf(documentId.toString()),
            ).use { cur ->
                if (cur.moveToFirst()) {
                    val safUri = cur.getString(0)
                    if (!safUri.isNullOrBlank()) return safUri
                    val localPath = cur.getString(1)
                    if (!localPath.isNullOrBlank() && File(localPath).exists()) return localPath
                    relPath = cur.getString(2) ?: ""
                    fileHash = cur.getString(3) ?: ""
                    fileSize = cur.getLong(4)
                    if (relPath.isNotBlank()) {
                        val candidate = fallbackResolver(relPath)
                        if (File(candidate).exists()) return candidate
                    }
                }
            }
        }

        if (relPath.isNotBlank()) {
            val safTreeStr = runCatching { getSetting("android_saf_tree_uri", "") }.getOrDefault("").trim()
            if (safTreeStr.isNotBlank()) {
                val safTreeUri = runCatching { Uri.parse(safTreeStr) }.getOrNull()
                if (safTreeUri != null) {
                    val resolvedSaf = resolveSafRelativePathOnDemand(safTreeUri, relPath)
                    if (!resolvedSaf.isNullOrBlank()) {
                        runCatching {
                            openWritableDatabase().use { db ->
                                db.beginTransaction()
                                try {
                                    upsertAndroidLinkTx(
                                        db = db,
                                        documentId = documentId,
                                        localCachePath = null,
                                        safTreeUri = safTreeStr,
                                        safDocUri = resolvedSaf,
                                        linkStatus = "LINKED",
                                        fileHash = fileHash,
                                        fileSize = fileSize,
                                    )
                                    db.execSQL("UPDATE documents SET is_missing = 0 WHERE id = ? AND COALESCE(is_missing, 0) != 0", arrayOf<Any>(documentId))
                                    db.setTransactionSuccessful()
                                } finally {
                                    db.endTransaction()
                                }
                            }
                        }
                        return resolvedSaf
                    }
                }
            }
        }
        return null
    }

    /**
     * Startup crash recovery: converts interrupted PROCESSING rows back to PENDING while
     * keeping all COMPLETED / DONE OCR pages (including imported Windows OCR) untouched.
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

    /**
     * Returns only genuinely un-OCR'd PDF pages that have an accessible physical file on Android.
     * Imported Windows OCR pages (`ocr_status IN ('DONE', 'COMPLETED')` or non-empty `ocr_text`)
     * and extracted text pages (`TEXT_OK`) are strictly preserved and NEVER re-OCR'd.
     */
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
                SELECT j.id, j.document_id, d.title, d.relative_path, j.page_id, p.page_number,
                       a.saf_doc_uri, a.local_cache_path
                FROM ocr_jobs j
                JOIN documents d ON d.id = j.document_id
                JOIN pages p ON p.id = j.page_id
                LEFT JOIN android_document_files a ON a.document_id = d.id
                WHERE j.status IN $statusClause
                  AND d.format = 'PDF'
                  AND COALESCE(d.is_missing, 0) = 0
                  AND p.ocr_status NOT IN ('DONE', 'COMPLETED', 'NONE', 'SKIPPED')
                  AND length(trim(COALESCE(p.ocr_text, ''))) = 0
                  AND p.extraction_status != 'TEXT_OK'
                ORDER BY j.document_id ASC, p.page_number ASC
                """.trimIndent(),
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    val rel = cur.getString(3)
                    val safUri = cur.getString(6)
                    val localPath = cur.getString(7)
                    val source = when {
                        !safUri.isNullOrBlank() -> safUri
                        !localPath.isNullOrBlank() && File(localPath).exists() -> localPath
                        else -> pathResolver(rel)
                    }
                    val sourceAvailable = source.startsWith("content://") || File(source).exists()
                    if (!sourceAvailable) continue
                    tasks.add(
                        PendingOcrPageTask(
                            jobId = cur.getLong(0),
                            documentId = cur.getLong(1),
                            documentTitle = cur.getString(2),
                            relativePath = rel,
                            sourceUriOrPath = source,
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
                        put("source_type", "OCR")
                        put("chunk_text", cleaned)
                        put("start_offset", 0)
                        put("end_offset", cleaned.length)
                    }
                    if (hasColumn(db, "content_chunks", "page_number")) {
                        values.put("page_number", task.pageNumber)
                    }
                    db.insertOrThrow("content_chunks", null, values)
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
                db.rawQuery("SELECT id FROM documents WHERE format = 'PDF'", null).use { cur ->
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
                extracted_pages = (
                    SELECT COUNT(*) FROM pages
                    WHERE document_id = ? AND extraction_status = 'TEXT_OK'
                ),
                failed_ocr_pages = (
                    SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status = 'FAILED'
                ),
                pending_pages = (
                    SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('PENDING', 'PROCESSING', 'CANCELLED')
                ),
                indexing_status = CASE
                    WHEN COALESCE(is_missing, 0) = 1 THEN 'MISSING'
                    WHEN (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('PENDING', 'PROCESSING', 'CANCELLED')) > 0
                        AND ((SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('DONE', 'COMPLETED')) > 0
                             OR (SELECT COUNT(*) FROM pages WHERE document_id = ? AND extraction_status = 'TEXT_OK') > 0) THEN 'PARTIAL'
                    WHEN (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('PENDING', 'PROCESSING', 'CANCELLED')) > 0 THEN 'OCR_PENDING'
                    WHEN (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status = 'FAILED') > 0 THEN 'PARTIAL'
                    ELSE 'COMPLETED'
                END,
                ocr_status = CASE
                    WHEN (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('PENDING', 'PROCESSING', 'CANCELLED')) > 0
                        AND (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('DONE', 'COMPLETED')) > 0 THEN 'PARTIAL'
                    WHEN (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('PENDING', 'PROCESSING', 'CANCELLED')) > 0 THEN 'PENDING'
                    WHEN (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status = 'FAILED') > 0 THEN 'PARTIAL'
                    WHEN (SELECT COUNT(*) FROM pages WHERE document_id = ? AND ocr_status IN ('DONE', 'COMPLETED')) > 0 THEN 'COMPLETED'
                    ELSE ocr_status
                END
            WHERE id = ? AND format = 'PDF'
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
        openReadableDatabase().use { db ->
            var totalDocs = 0
            var totalPdf = 0
            var totalEpub = 0
            var totalFolders = 0
            var totalPages = 0
            var extractedPages = 0
            var ocrPages = 0
            var pendingPages = 0
            var failedPages = 0
            var missingDocs = 0
            var linkedDocs = 0
            var bookmarks = 0
            var notes = 0
            var history = 0

            db.rawQuery(
                """
                SELECT COUNT(*),
                       COALESCE(SUM(CASE WHEN format = 'PDF' THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN format = 'EPUB' THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(total_pages), 0),
                       COALESCE(SUM(extracted_pages), 0),
                       COALESCE(SUM(ocr_pages), 0),
                       COALESCE(SUM(pending_pages), 0),
                       COALESCE(SUM(failed_ocr_pages), 0),
                       COALESCE(SUM(CASE WHEN COALESCE(is_missing, 0) = 1 THEN 1 ELSE 0 END), 0)
                FROM documents
                """.trimIndent(),
                null,
            ).use { cur ->
                if (cur.moveToFirst()) {
                    totalDocs = cur.getInt(0)
                    totalPdf = cur.getInt(1)
                    totalEpub = cur.getInt(2)
                    totalPages = cur.getInt(3)
                    extractedPages = cur.getInt(4)
                    ocrPages = cur.getInt(5)
                    pendingPages = cur.getInt(6)
                    failedPages = cur.getInt(7)
                    missingDocs = cur.getInt(8)
                }
            }
            db.rawQuery("SELECT COUNT(*) FROM folders", null).use { cur ->
                if (cur.moveToFirst()) totalFolders = cur.getInt(0)
            }
            db.rawQuery(
                "SELECT COUNT(*) FROM android_document_files WHERE link_status IN ('LINKED', 'CACHED')",
                null,
            ).use { cur ->
                if (cur.moveToFirst()) linkedDocs = cur.getInt(0)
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
                totalPdf = totalPdf,
                totalEpub = totalEpub,
                totalFolders = totalFolders,
                totalPages = totalPages,
                extractedTextPages = extractedPages,
                completedOcrPages = ocrPages,
                pendingOcrPages = pendingPages,
                failedOcrPages = failedPages,
                missingDocuments = missingDocs,
                linkedDocuments = linkedDocs,
                bookmarkCount = bookmarks,
                noteCount = notes,
                historyCount = history,
            )
        }
    }

    fun listFolders(): List<AndroidFolderItem> {
        val list = mutableListOf<AndroidFolderItem>()
        openReadableDatabase().use { db ->
            db.rawQuery(
                """
                SELECT f.id, f.parent_id, COALESCE(f.folder_name, ''), COALESCE(f.relative_path, ''),
                       COUNT(d.id)
                FROM folders f
                LEFT JOIN documents d ON d.folder_id = f.id
                GROUP BY f.id
                ORDER BY f.relative_path ASC
                """.trimIndent(),
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    list.add(
                        AndroidFolderItem(
                            id = cur.getLong(0),
                            parentId = if (cur.isNull(1)) null else cur.getLong(1),
                            folderName = cur.getString(2) ?: "",
                            relativePath = cur.getString(3) ?: "",
                            documentCount = cur.getInt(4),
                        ),
                    )
                }
            }
        }
        return list
    }

    fun listDocuments(
        onlyUnindexed: Boolean = false,
        fallbackResolver: ((String) -> String)? = null,
    ): List<AndroidDocumentItem> {
        val list = mutableListOf<AndroidDocumentItem>()
        val where = if (onlyUnindexed) {
            "WHERE d.pending_pages > 0 OR d.failed_ocr_pages > 0 OR COALESCE(d.indexing_status, 'QUEUED') NOT IN ('COMPLETED', 'TEXT_AVAILABLE')"
        } else {
            ""
        }

        val internalDocsDir = File(context.filesDir, "library_documents")
        val usesDefaultInternalDir = fallbackResolver != null &&
            fallbackResolver("probe").startsWith(internalDocsDir.absolutePath)
        val cachedInternalMap: Map<String, String> = if (usesDefaultInternalDir && internalDocsDir.isDirectory) {
            val entries = internalDocsDir.list()
            if (entries != null && entries.isNotEmpty()) {
                buildMap {
                    internalDocsDir.walkTopDown().filter { it.isFile }.forEach { f ->
                        put(f.relativeTo(internalDocsDir).invariantSeparatorsPath.lowercase(), f.absolutePath)
                    }
                }
            } else {
                emptyMap()
            }
        } else {
            emptyMap()
        }

        openReadableDatabase().use { db ->
            val safTreeConfigured = runCatching {
                db.rawQuery("SELECT value FROM settings WHERE key = 'android_saf_tree_uri'", null).use { sCur ->
                    if (sCur.moveToFirst()) (sCur.getString(0) ?: "").trim() else ""
                }
            }.getOrDefault("")
            db.rawQuery(
                """
                SELECT d.id, COALESCE(d.title, ''), COALESCE(d.author, 'Tidak Diketahui'), COALESCE(d.format, 'PDF'),
                       COALESCE(d.relative_path, ''), COALESCE(f.relative_path, '/'),
                       COALESCE(d.file_size, 0), COALESCE(d.file_hash, ''),
                       COALESCE(d.total_pages, 0), COALESCE(d.extracted_pages, 0), COALESCE(d.ocr_pages, 0),
                       COALESCE(d.failed_ocr_pages, 0), COALESCE(d.pending_pages, 0), COALESCE(d.total_sections, 0),
                       COALESCE(d.indexing_status, 'QUEUED'), COALESCE(d.ocr_status, 'NOT_NEEDED'), COALESCE(d.indexing_message, ''),
                       COALESCE(d.is_missing, 0),
                       a.saf_doc_uri, a.local_cache_path, COALESCE(a.link_status, 'UNLINKED')
                FROM documents d
                LEFT JOIN folders f ON f.id = d.folder_id
                LEFT JOIN android_document_files a ON a.document_id = d.id
                $where
                ORDER BY d.id DESC
                """.trimIndent(),
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    val relPath = cur.getString(4) ?: ""
                    val normRelLower = relPath.replace("\\", "/").trimStart('/').lowercase()
                    val fileName = relPath.substringAfterLast('/').substringAfterLast('\\')
                    val safUri = cur.getString(18)
                    val localCache = cur.getString(19)
                    val resolved = when {
                        !safUri.isNullOrBlank() -> safUri
                        !localCache.isNullOrBlank() && (
                            cachedInternalMap[normRelLower] == localCache || File(localCache).exists()
                            ) -> localCache
                        cachedInternalMap.isNotEmpty() -> cachedInternalMap[normRelLower]
                        !usesDefaultInternalDir && fallbackResolver != null -> {
                            val candidate = fallbackResolver(relPath)
                            if (File(candidate).exists()) candidate else null
                        }
                        else -> null
                    }
                    val dbMissing = cur.getInt(17) == 1
                    val rawLinkStatus = cur.getString(20) ?: "UNLINKED"
                    val lazySafReady = resolved == null && !dbMissing && safTreeConfigured.isNotBlank() && rawLinkStatus != "MISSING"
                    val missingFlag = dbMissing || (resolved == null && !lazySafReady)
                    val linkStatus = when {
                        resolved != null -> if (rawLinkStatus == "UNLINKED") "LINKED" else rawLinkStatus
                        lazySafReady -> "LAZY_SAF"
                        else -> "MISSING"
                    }
                    list.add(
                        AndroidDocumentItem(
                            id = cur.getLong(0),
                            title = (cur.getString(1) ?: "").ifBlank { fileName.ifBlank { "Dokumen" } },
                            author = (cur.getString(2) ?: "").ifBlank { "Tidak Diketahui" },
                            format = (cur.getString(3) ?: "PDF").ifBlank { "PDF" },
                            fileName = fileName,
                            relativePath = relPath,
                            folderPath = cur.getString(5) ?: "/",
                            fileSize = cur.getLong(6),
                            fileHash = cur.getString(7) ?: "",
                            totalPages = cur.getInt(8),
                            extractedPages = cur.getInt(9),
                            ocrPages = cur.getInt(10),
                            failedOcrPages = cur.getInt(11),
                            pendingPages = cur.getInt(12),
                            totalSections = cur.getInt(13),
                            indexingStatus = cur.getString(14) ?: "QUEUED",
                            ocrStatus = cur.getString(15) ?: "NOT_NEEDED",
                            indexingMessage = cur.getString(16) ?: "",
                            isMissing = missingFlag,
                            resolvedSourcePathOrUri = resolved,
                            linkStatus = linkStatus,
                        ),
                    )
                }
            }
        }
        return list
    }

    fun addBookmark(
        documentId: Long,
        pageNumber: Int,
        label: String,
        sectionIdentifier: String? = null,
    ): Long {
        openWritableDatabase().use { db ->
            val values = ContentValues().apply {
                put("document_id", documentId)
                put("page_number", pageNumber.coerceAtLeast(1))
                put("section_identifier", sectionIdentifier)
                put("label", label.ifBlank { "Halaman $pageNumber" })
            }
            return db.insertOrThrow("bookmarks", null, values)
        }
    }

    fun listBookmarks(): List<AndroidBookmarkItem> {
        val list = mutableListOf<AndroidBookmarkItem>()
        openReadableDatabase().use { db ->
            db.rawQuery(
                """
                SELECT b.id, b.document_id, COALESCE(d.title, ''), COALESCE(d.format, 'PDF'), COALESCE(d.relative_path, ''),
                       COALESCE(b.page_number, 1), b.section_identifier, COALESCE(b.label, 'Penanda Halaman'), COALESCE(b.created_at, '')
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
                            documentTitle = cur.getString(2) ?: "",
                            format = cur.getString(3) ?: "PDF",
                            relativePath = cur.getString(4) ?: "",
                            pageNumber = cur.getInt(5),
                            sectionIdentifier = cur.getString(6),
                            label = cur.getString(7) ?: "Penanda Halaman",
                            createdAt = cur.getString(8) ?: "",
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

    fun addNote(
        documentId: Long,
        pageNumber: Int,
        noteText: String,
        quotedText: String = "",
        sectionIdentifier: String? = null,
    ): Long {
        openWritableDatabase().use { db ->
            val values = ContentValues().apply {
                put("document_id", documentId)
                put("page_number", pageNumber.coerceAtLeast(1))
                put("section_identifier", sectionIdentifier)
                put("note_text", noteText.trim())
                put("quoted_text", quotedText.trim())
            }
            return db.insertOrThrow("notes", null, values)
        }
    }

    fun listNotes(): List<AndroidNoteItem> {
        val list = mutableListOf<AndroidNoteItem>()
        openReadableDatabase().use { db ->
            db.rawQuery(
                """
                SELECT n.id, n.document_id, COALESCE(d.title, ''), COALESCE(d.format, 'PDF'), COALESCE(d.relative_path, ''),
                       COALESCE(n.page_number, 1), n.section_identifier,
                       COALESCE(n.note_text, ''), COALESCE(n.quoted_text, ''), COALESCE(n.created_at, '')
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
                            documentTitle = cur.getString(2) ?: "",
                            format = cur.getString(3) ?: "PDF",
                            relativePath = cur.getString(4) ?: "",
                            pageNumber = cur.getInt(5),
                            sectionIdentifier = cur.getString(6),
                            noteText = cur.getString(7) ?: "",
                            quotedText = cur.getString(8) ?: "",
                            createdAt = cur.getString(9) ?: "",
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

    fun upsertReadingHistory(
        documentId: Long,
        lastPage: Int,
        totalPages: Int,
        lastSectionIdentifier: String? = null,
        lastChapterTitle: String? = null,
    ) {
        val safeTotal = totalPages.coerceAtLeast(1)
        val safePage = lastPage.coerceIn(1, safeTotal)
        val pct = ((safePage.toDouble() / safeTotal.toDouble()) * 100.0).coerceIn(0.0, 100.0)
        openWritableDatabase().use { db ->
            val hasLastRead = hasColumn(db, "reading_history", "last_read_at")
            if (hasLastRead) {
                db.execSQL(
                    """
                    INSERT INTO reading_history (
                        document_id, last_page, last_section_identifier, last_chapter_title,
                        progress_percent, last_opened_at, last_read_at
                    )
                    VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
                    ON CONFLICT(document_id) DO UPDATE SET
                        last_page = excluded.last_page,
                        last_section_identifier = excluded.last_section_identifier,
                        last_chapter_title = excluded.last_chapter_title,
                        progress_percent = excluded.progress_percent,
                        last_opened_at = excluded.last_opened_at,
                        last_read_at = excluded.last_read_at
                    """.trimIndent(),
                    arrayOf<Any?>(documentId, safePage, lastSectionIdentifier, lastChapterTitle, pct),
                )
            } else {
                db.execSQL(
                    """
                    INSERT INTO reading_history (
                        document_id, last_page, last_section_identifier, last_chapter_title,
                        progress_percent, last_opened_at
                    )
                    VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
                    ON CONFLICT(document_id) DO UPDATE SET
                        last_page = excluded.last_page,
                        last_section_identifier = excluded.last_section_identifier,
                        last_chapter_title = excluded.last_chapter_title,
                        progress_percent = excluded.progress_percent,
                        last_opened_at = excluded.last_opened_at
                    """.trimIndent(),
                    arrayOf<Any?>(documentId, safePage, lastSectionIdentifier, lastChapterTitle, pct),
                )
            }
        }
    }

    fun listReadingHistory(): List<AndroidReadingHistoryItem> {
        val list = mutableListOf<AndroidReadingHistoryItem>()
        openReadableDatabase().use { db ->
            db.rawQuery(
                """
                SELECT h.id, h.document_id, COALESCE(d.title, ''), COALESCE(d.format, 'PDF'), COALESCE(d.relative_path, ''),
                       COALESCE(h.last_page, 1), h.last_section_identifier, h.last_chapter_title,
                       CASE WHEN d.format = 'EPUB' AND COALESCE(d.total_sections, 0) > 0 THEN d.total_sections ELSE COALESCE(d.total_pages, 0) END,
                       COALESCE(h.progress_percent, 0.0), COALESCE(h.last_opened_at, '')
                FROM reading_history h
                JOIN documents d ON d.id = h.document_id
                ORDER BY COALESCE(h.last_opened_at, '') DESC, h.id DESC
                """.trimIndent(),
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    list.add(
                        AndroidReadingHistoryItem(
                            id = cur.getLong(0),
                            documentId = cur.getLong(1),
                            documentTitle = cur.getString(2) ?: "",
                            format = cur.getString(3) ?: "PDF",
                            relativePath = cur.getString(4) ?: "",
                            lastPage = cur.getInt(5),
                            lastSectionIdentifier = cur.getString(6),
                            lastChapterTitle = cur.getString(7),
                            totalPages = cur.getInt(8),
                            progressPercent = cur.getDouble(9),
                            lastReadAt = cur.getString(10) ?: "",
                        ),
                    )
                }
            }
        }
        return list
    }

    fun getSetting(key: String, defaultValue: String): String {
        openReadableDatabase().use { db ->
            db.rawQuery("SELECT value FROM settings WHERE key = ?", arrayOf(key)).use { cur ->
                if (cur.moveToFirst()) return cur.getString(0) ?: defaultValue
            }
        }
        return defaultValue
    }

    fun setSetting(key: String, value: String) {
        openWritableDatabase().use { db ->
            db.execSQL(
                "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                arrayOf<Any>(key, value),
            )
        }
    }

    fun searchLibrary(
        query: String,
        limit: Int = 40,
        databaseId: String = "default",
        databaseName: String = "Database Utama",
    ): List<AndroidSearchResult> {
        val cleaned = query.trim()
        if (cleaned.length < 2) return emptyList()
        return openReadableDatabase().use { db ->
            searchOnReadableDb(db, cleaned, limit, databaseId, databaseName)
        }
    }

    fun searchAcrossDatabases(
        profiles: List<AndroidDatabaseProfile>,
        query: String,
        totalLimit: Int = 60,
    ): List<AndroidSearchResult> {
        val cleaned = query.trim()
        if (cleaned.length < 2) return emptyList()
        if (profiles.isEmpty()) {
            return searchLibrary(cleaned, totalLimit)
        }
        val distinctProfiles = profiles.distinctBy { it.dbFileName }
        val perDbLimit = (totalLimit / distinctProfiles.size.coerceAtLeast(1))
            .coerceAtLeast(20)
            .coerceAtMost(totalLimit)

        val combined = mutableListOf<AndroidSearchResult>()
        for (profile in distinctProfiles) {
            val hits = if (profile.dbFileName == activeDbFileName) {
                runCatching {
                    openReadableDatabase().use { db ->
                        searchOnReadableDb(db, cleaned, perDbLimit, profile.id, profile.name)
                    }
                }.getOrDefault(emptyList())
            } else {
                val targetFile = File(context.filesDir, profile.dbFileName)
                if (!targetFile.exists() || targetFile.length() <= 0L) {
                    emptyList()
                } else {
                    runCatching {
                        SQLiteDatabase.openDatabase(
                            targetFile.absolutePath,
                            null,
                            SQLiteDatabase.OPEN_READONLY or SQLiteDatabase.NO_LOCALIZED_COLLATORS,
                        ).use { db ->
                            configureLightweightPragmas(db)
                            searchOnReadableDb(db, cleaned, perDbLimit, profile.id, profile.name)
                        }
                    }.getOrDefault(emptyList())
                }
            }
            combined.addAll(hits)
        }

        // Prioritize full-text/OCR hits across all databases ahead of metadata-only hits
        return combined
            .sortedBy { if (it.matchType == "METADATA") 1 else 0 }
            .take(totalLimit)
    }

    private fun searchOnReadableDb(
        db: SQLiteDatabase,
        cleaned: String,
        limit: Int,
        databaseId: String,
        databaseName: String,
    ): List<AndroidSearchResult> {
        val results = mutableListOf<AndroidSearchResult>()
        val seenKeys = mutableSetOf<String>()
        val likeArg = "%$cleaned%"

        // 1. Try FTS (FTS5 or FTS4 fallback) full-text search first
        val fts5Ok = isFts5Supported(db)
        val contentIsFts5 = isVirtualTableUsingModule(db, "content_chunks_fts", "fts5")
        val contentCanRunFts = !(contentIsFts5 && !fts5Ok)
        val contentOrderClause = if (contentIsFts5) {
            "ORDER BY rank, CASE WHEN c.source_type = 'TEXT' THEN 0 ELSE 1 END"
        } else {
            "ORDER BY CASE WHEN c.source_type = 'TEXT' THEN 0 ELSE 1 END, COALESCE(p.page_number, 1) ASC"
        }

        val ftsTokens = cleaned
            .split(Regex("\\s+"))
            .map { it.replace(Regex("[^\\p{L}\\p{N}]"), "") }
            .filter { it.length >= 2 }
        var ftsSucceeded = false
        if (ftsTokens.isNotEmpty() && contentCanRunFts) {
            val ftsMatch = ftsTokens.joinToString(" ") { "$it*" }
            ftsSucceeded = runCatching {
                db.rawQuery(
                    """
                    SELECT d.id, d.title, COALESCE(d.author, 'Tidak Diketahui'), d.format, d.relative_path,
                           p.page_number, ch.title, ch.section_identifier,
                           substr(c.chunk_text, 1, 220), c.source_type, COALESCE(d.is_missing, 0)
                    FROM content_chunks_fts f
                    JOIN content_chunks c ON c.id = f.rowid
                    JOIN documents d ON d.id = c.document_id
                    LEFT JOIN pages p ON p.id = c.page_id
                    LEFT JOIN chapters ch ON ch.id = c.chapter_id
                    WHERE content_chunks_fts MATCH ?
                    $contentOrderClause
                    LIMIT ?
                    """.trimIndent(),
                    arrayOf(ftsMatch, limit.toString()),
                ).use { cur ->
                    while (cur.moveToNext()) {
                        addSearchResultRow(cur, seenKeys, results, databaseId, databaseName)
                    }
                }
            }.isSuccess
        }

        // 2. Substring LIKE fallback ONLY when FTS returned 0 hits or is unavailable
        if (results.isEmpty() || !ftsSucceeded) {
            if (results.size < limit) {
                runCatching {
                    db.rawQuery(
                        """
                        SELECT d.id, d.title, COALESCE(d.author, 'Tidak Diketahui'), d.format, d.relative_path,
                               p.page_number, ch.title, ch.section_identifier,
                               substr(c.chunk_text, 1, 220), c.source_type, COALESCE(d.is_missing, 0)
                        FROM content_chunks c
                        JOIN documents d ON d.id = c.document_id
                        LEFT JOIN pages p ON p.id = c.page_id
                        LEFT JOIN chapters ch ON ch.id = c.chapter_id
                        WHERE c.chunk_text LIKE ?
                        ORDER BY CASE WHEN c.source_type = 'TEXT' THEN 0 ELSE 1 END, COALESCE(p.page_number, 1) ASC
                        LIMIT ?
                        """.trimIndent(),
                        arrayOf(likeArg, (limit - results.size).toString()),
                    ).use { cur ->
                        while (cur.moveToNext()) {
                            addSearchResultRow(cur, seenKeys, results, databaseId, databaseName)
                        }
                    }
                }
            }

            // 3. Direct search on pages ONLY if content_chunks yielded nothing
            if (results.isEmpty()) {
                runCatching {
                    db.rawQuery(
                        """
                        SELECT d.id, d.title, COALESCE(d.author, 'Tidak Diketahui'), d.format, d.relative_path,
                               p.page_number, NULL, NULL,
                               substr(CASE WHEN length(trim(p.ocr_text)) > 0 THEN p.ocr_text ELSE p.extracted_text END, 1, 220),
                               CASE WHEN length(trim(p.ocr_text)) > 0 THEN 'OCR' ELSE 'TEXT' END,
                               COALESCE(d.is_missing, 0)
                        FROM pages p
                        JOIN documents d ON d.id = p.document_id
                        WHERE p.ocr_text LIKE ? OR p.extracted_text LIKE ?
                        ORDER BY p.page_number ASC
                        LIMIT ?
                        """.trimIndent(),
                        arrayOf(likeArg, likeArg, limit.toString()),
                    ).use { cur ->
                        while (cur.moveToNext()) {
                            addSearchResultRow(cur, seenKeys, results, databaseId, databaseName)
                        }
                    }
                }
            }
        }

        // 4. Layer B Metadata match (FTS5/FTS4 first, LIKE fallback on small documents table)
        if (results.size < limit) {
            var metaFtsAdded = false
            val metaIsFts5 = isVirtualTableUsingModule(db, "documents_metadata_fts", "fts5")
            val metaCanRunFts = !(metaIsFts5 && !fts5Ok)
            val metaOrderClause = if (metaIsFts5) "ORDER BY rank" else "ORDER BY d.id DESC"
            if (ftsTokens.isNotEmpty() && metaCanRunFts) {
                val ftsMatch = ftsTokens.joinToString(" ") { "$it*" }
                runCatching {
                    db.rawQuery(
                        """
                        SELECT d.id, d.title, COALESCE(d.author, 'Tidak Diketahui'), d.format, d.relative_path,
                               d.total_pages, d.ocr_pages, d.extracted_pages, COALESCE(d.is_missing, 0)
                        FROM documents_metadata_fts m
                        JOIN documents d ON d.id = m.rowid
                        WHERE documents_metadata_fts MATCH ?
                        $metaOrderClause
                        LIMIT ?
                        """.trimIndent(),
                        arrayOf(ftsMatch, (limit - results.size).toString()),
                    ).use { cur ->
                        while (cur.moveToNext()) {
                            metaFtsAdded = true
                            val docId = cur.getLong(0)
                            val rel = cur.getString(4)
                            val fileName = rel.substringAfterLast('/').substringAfterLast('\\')
                            val key = "$docId-1-METADATA"
                            if (seenKeys.add(key)) {
                                val totalP = cur.getInt(5)
                                val ocrP = cur.getInt(6)
                                val extP = cur.getInt(7)
                                results.add(
                                    AndroidSearchResult(
                                        documentId = docId,
                                        title = cur.getString(1),
                                        fileName = fileName,
                                        author = cur.getString(2),
                                        format = cur.getString(3),
                                        relativePath = rel,
                                        pageNumber = 1,
                                        chapterTitle = null,
                                        sectionIdentifier = null,
                                        snippet = "Kecocokan metadata ($fileName) · $extP teks + $ocrP OCR dari $totalP hal.",
                                        matchType = "METADATA",
                                        isMissing = cur.getInt(8) == 1,
                                        databaseId = databaseId,
                                        databaseName = databaseName,
                                    ),
                                )
                            }
                        }
                    }
                }
            }
            if (!metaFtsAdded && results.size < limit) {
                runCatching {
                    db.rawQuery(
                        """
                        SELECT id, title, COALESCE(author, 'Tidak Diketahui'), format, relative_path,
                               total_pages, ocr_pages, extracted_pages, COALESCE(is_missing, 0)
                        FROM documents
                        WHERE title LIKE ? OR relative_path LIKE ? OR COALESCE(author, '') LIKE ?
                        ORDER BY id DESC
                        LIMIT ?
                        """.trimIndent(),
                        arrayOf(likeArg, likeArg, likeArg, (limit - results.size).toString()),
                    ).use { cur ->
                        while (cur.moveToNext()) {
                            val docId = cur.getLong(0)
                            val rel = cur.getString(4)
                            val fileName = rel.substringAfterLast('/').substringAfterLast('\\')
                            val key = "$docId-1-METADATA"
                            if (seenKeys.add(key)) {
                                val totalP = cur.getInt(5)
                                val ocrP = cur.getInt(6)
                                val extP = cur.getInt(7)
                                results.add(
                                    AndroidSearchResult(
                                        documentId = docId,
                                        title = cur.getString(1),
                                        fileName = fileName,
                                        author = cur.getString(2),
                                        format = cur.getString(3),
                                        relativePath = rel,
                                        pageNumber = 1,
                                        chapterTitle = null,
                                        sectionIdentifier = null,
                                        snippet = "Kecocokan metadata ($fileName) · $extP teks + $ocrP OCR dari $totalP hal.",
                                        matchType = "METADATA",
                                        isMissing = cur.getInt(8) == 1,
                                        databaseId = databaseId,
                                        databaseName = databaseName,
                                    ),
                                )
                            }
                        }
                    }
                }
            }
        }
        return results
    }

    private fun addSearchResultRow(
        cur: android.database.Cursor,
        seenKeys: MutableSet<String>,
        results: MutableList<AndroidSearchResult>,
        databaseId: String,
        databaseName: String,
    ) {
        val docId = cur.getLong(0)
        val rel = cur.getString(4)
        val fileName = rel.substringAfterLast('/').substringAfterLast('\\')
        val pageNum = if (cur.isNull(5)) null else cur.getInt(5)
        val chTitle = cur.getString(6)
        val secId = cur.getString(7)
        val full = cur.getString(8) ?: ""
        val mType = cur.getString(9) ?: "TEXT"
        val isMissing = cur.getInt(10) == 1
        val snippet = if (full.length > 200) full.take(200) + "..." else full
        val key = "$docId-${pageNum ?: 0}-${secId ?: ""}-$mType"
        if (seenKeys.add(key)) {
            results.add(
                AndroidSearchResult(
                    documentId = docId,
                    title = cur.getString(1),
                    fileName = fileName,
                    author = cur.getString(2),
                    format = cur.getString(3),
                    relativePath = rel,
                    pageNumber = pageNum,
                    chapterTitle = chTitle,
                    sectionIdentifier = secId,
                    snippet = snippet,
                    matchType = mType,
                    isMissing = isMissing,
                    databaseId = databaseId,
                    databaseName = databaseName,
                ),
            )
        }
    }
}

data class AndroidDatabaseProfile(
    val id: String,
    val name: String,
    val dbFileName: String,
    val isDefault: Boolean,
    val createdAt: Long,
    val sizeBytes: Long = 0L,
)

/**
 * Manages separate SQLite database files on Android so users can scan new folders
 * or import new Windows backups into independent databases without touching existing ones.
 */
class AndroidDatabaseProfileManager(private val context: Context) {

    private val prefs = context.getSharedPreferences("uol_db_profiles", Context.MODE_PRIVATE)

    companion object {
        private const val KEY_PROFILES_JSON = "profiles_json"
        private const val KEY_ACTIVE_ID = "active_profile_id"
        private const val DEFAULT_ID = "default"
        private const val DEFAULT_NAME = "Database Utama"
        private const val DEFAULT_FILE = "library.db"
    }

    @Synchronized
    fun listProfiles(): List<AndroidDatabaseProfile> {
        val loaded = loadRawProfiles().toMutableList()
        if (loaded.none { it.id == DEFAULT_ID }) {
            loaded.add(
                0,
                AndroidDatabaseProfile(
                    id = DEFAULT_ID,
                    name = DEFAULT_NAME,
                    dbFileName = DEFAULT_FILE,
                    isDefault = true,
                    createdAt = 0L,
                ),
            )
            saveRawProfiles(loaded)
        }
        return loaded.map { profile ->
            profile.copy(sizeBytes = computeDbSizeBytes(profile.dbFileName))
        }
    }

    @Synchronized
    fun getActiveProfile(): AndroidDatabaseProfile {
        val profiles = listProfiles()
        val activeId = prefs.getString(KEY_ACTIVE_ID, DEFAULT_ID) ?: DEFAULT_ID
        val found = profiles.firstOrNull { it.id == activeId }
        if (found != null) return found
        prefs.edit().putString(KEY_ACTIVE_ID, DEFAULT_ID).commit()
        return profiles.first()
    }

    @Synchronized
    fun createAndActivateProfile(rawName: String?): AndroidDatabaseProfile {
        val current = loadRawProfiles().toMutableList()
        if (current.none { it.id == DEFAULT_ID }) {
            current.add(
                0,
                AndroidDatabaseProfile(
                    id = DEFAULT_ID,
                    name = DEFAULT_NAME,
                    dbFileName = DEFAULT_FILE,
                    isDefault = true,
                    createdAt = 0L,
                ),
            )
        }
        val cleanedName = rawName?.trim()?.takeIf { it.isNotBlank() }
            ?: "Database ${current.size + 1}"
        val now = System.currentTimeMillis()
        var uniqueId = "db_$now"
        var counter = 1
        while (current.any { it.id == uniqueId }) {
            counter++
            uniqueId = "db_${now}_$counter"
        }
        val dbDir = File(context.filesDir, "databases").apply { mkdirs() }
        val dbRelPath = "databases/$uniqueId.db"
        File(dbDir, "$uniqueId.db").parentFile?.mkdirs()

        val created = AndroidDatabaseProfile(
            id = uniqueId,
            name = cleanedName,
            dbFileName = dbRelPath,
            isDefault = false,
            createdAt = now,
            sizeBytes = 0L,
        )
        current.add(created)
        saveRawProfiles(current)
        prefs.edit().putString(KEY_ACTIVE_ID, created.id).commit()
        return created
    }

    @Synchronized
    fun switchActiveProfile(profileId: String): AndroidDatabaseProfile? {
        val profiles = listProfiles()
        val target = profiles.firstOrNull { it.id == profileId } ?: return null
        prefs.edit().putString(KEY_ACTIVE_ID, target.id).commit()
        return target
    }

    @Synchronized
    fun renameProfile(profileId: String, newName: String): List<AndroidDatabaseProfile> {
        val trimmed = newName.trim()
        if (trimmed.isBlank()) return listProfiles()
        val current = loadRawProfiles().map { p ->
            if (p.id == profileId) p.copy(name = trimmed) else p
        }
        saveRawProfiles(current)
        return listProfiles()
    }

    @Synchronized
    fun deleteProfile(profileId: String): Pair<Boolean, AndroidDatabaseProfile> {
        if (profileId == DEFAULT_ID) {
            return Pair(false, getActiveProfile())
        }
        val current = loadRawProfiles().toMutableList()
        val target = current.firstOrNull { it.id == profileId }
            ?: return Pair(false, getActiveProfile())
        current.removeAll { it.id == profileId }
        saveRawProfiles(current)

        val dbFile = File(context.filesDir, target.dbFileName)
        runCatching { dbFile.delete() }
        runCatching { File(dbFile.absolutePath + "-wal").delete() }
        runCatching { File(dbFile.absolutePath + "-shm").delete() }

        val activeId = prefs.getString(KEY_ACTIVE_ID, DEFAULT_ID) ?: DEFAULT_ID
        if (activeId == profileId) {
            prefs.edit().putString(KEY_ACTIVE_ID, DEFAULT_ID).commit()
        }
        return Pair(true, getActiveProfile())
    }

    private fun computeDbSizeBytes(dbFileName: String): Long {
        val mainFile = File(context.filesDir, dbFileName)
        val walFile = File(mainFile.absolutePath + "-wal")
        val mainLen = if (mainFile.exists()) mainFile.length() else 0L
        val walLen = if (walFile.exists()) walFile.length() else 0L
        return mainLen + walLen
    }

    private fun loadRawProfiles(): List<AndroidDatabaseProfile> {
        val raw = prefs.getString(KEY_PROFILES_JSON, null) ?: return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            val list = mutableListOf<AndroidDatabaseProfile>()
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val id = obj.optString("id", "").trim()
                val name = obj.optString("name", "").trim()
                val file = obj.optString("dbFileName", "").trim()
                if (id.isNotBlank() && file.isNotBlank()) {
                    list.add(
                        AndroidDatabaseProfile(
                            id = id,
                            name = name.ifBlank { DEFAULT_NAME },
                            dbFileName = file,
                            isDefault = obj.optBoolean("isDefault", id == DEFAULT_ID),
                            createdAt = obj.optLong("createdAt", 0L),
                        ),
                    )
                }
            }
            list
        }.getOrDefault(emptyList())
    }

    private fun saveRawProfiles(profiles: List<AndroidDatabaseProfile>) {
        val arr = JSONArray()
        for (p in profiles) {
            arr.put(
                JSONObject().apply {
                    put("id", p.id)
                    put("name", p.name)
                    put("dbFileName", p.dbFileName)
                    put("isDefault", p.isDefault)
                    put("createdAt", p.createdAt)
                },
            )
        }
        prefs.edit().putString(KEY_PROFILES_JSON, arr.toString()).commit()
    }
}
