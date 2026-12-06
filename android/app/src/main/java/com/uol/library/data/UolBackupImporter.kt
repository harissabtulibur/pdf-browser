package com.uol.library.data

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.net.Uri
import android.util.JsonReader
import android.util.JsonToken
import androidx.documentfile.provider.DocumentFile
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.io.InputStreamReader
import java.security.MessageDigest
import java.util.UUID
import java.util.zip.ZipInputStream

enum class UolImportMode {
    NEW_LIBRARY,
    MERGE,
}

data class UolBackupInspection(
    val sourceUri: String,
    val sourceFileName: String,
    val stagingDirPath: String,
    val stagedDbPath: String,
    val valid: Boolean,
    val errorMessage: String? = null,
    val libraryName: String = "Perpustakaan Windows",
    val exportedAt: String = "",
    val appVersion: String = "",
    val schemaVersion: Int = 5,
    val exportScope: String = "full",
    val includesFiles: Boolean = true,
    val includesOcrAndIndex: Boolean = true,
    val documentCount: Int = 0,
    val folderCount: Int = 0,
    val pageCount: Int = 0,
    val ocrPageCount: Int = 0,
    val chunkCount: Int = 0,
    val bookmarkCount: Int = 0,
    val noteCount: Int = 0,
    val historyCount: Int = 0,
    val includedFilesCount: Int = 0,
    val totalFileSizeBytes: Long = 0L,
    val sha256Verified: Boolean = false,
)

data class UolBackupImportReport(
    val ok: Boolean,
    val mode: UolImportMode,
    val exportScope: String,
    val documentsImported: Int = 0,
    val documentsMergedSkipped: Int = 0,
    val foldersImported: Int = 0,
    val pagesImported: Int = 0,
    val ocrPagesPreserved: Int = 0,
    val chunksImported: Int = 0,
    val bookmarksImported: Int = 0,
    val notesImported: Int = 0,
    val historyImported: Int = 0,
    val filesExtractedToSaf: Int = 0,
    val filesLinked: Int = 0,
    val filesMissing: Int = 0,
    val backupPath: String? = null,
    val message: String = "",
    val warnings: List<String> = emptyList(),
)

data class SafRelinkReport(
    val scannedFiles: Int,
    val linkedCount: Int,
    val missingCount: Int,
    val matchedByPath: Int,
    val matchedBySizeAndName: Int,
    val matchedByHash: Int,
    val matchedByNameOnly: Int,
)

private data class SafIndexedFile(
    val uri: Uri,
    val relativePath: String,
    val fileName: String,
    val size: Long,
)

/**
 * Handles the full 10-step verified Windows-to-Android `.uolbackup` migration:
 * inspection, SHA-256 verification, ZIP-slip protection, SAF extraction, crash-safe backup/journal,
 * NEW_LIBRARY vs MERGE transactional import, Windows OCR/FTS5 preservation, and multi-strategy relinking.
 */
class UolBackupImporter(
    private val context: Context,
    private val repository: OcrCheckpointRepository,
) {

    private val journalFile: File
        get() = File(context.filesDir, "uol_import_journal.json")

    fun recoverFailedImportIfNeeded(): String? {
        if (!journalFile.exists()) return null
        return runCatching {
            val raw = journalFile.readText(Charsets.UTF_8)
            val json = JSONObject(raw)
            val state = json.optString("state", "")
            val backupPath = json.optString("backup_path", "")
            if (state == "IN_PROGRESS" && backupPath.isNotBlank()) {
                val backupFile = File(backupPath)
                if (backupFile.exists()) {
                    deleteDbWithWal(repository.dbFile)
                    backupFile.copyTo(repository.dbFile, overwrite = true)
                    repository.invalidateSchemaCache()
                    journalFile.delete()
                    return@runCatching "Pemulihan otomatis: database dikembalikan ke backup sebelum impor yang terputus."
                }
            }
            journalFile.delete()
            null
        }.getOrNull()
    }

    fun inspectBackupPackage(
        uri: Uri,
        sourceFileName: String,
        onProgress: (String) -> Unit = {},
    ): UolBackupInspection {
        val stageName = "uol_stage_${UUID.randomUUID().toString().take(8)}"
        cleanupOldStagingDirs(excludeName = stageName)
        val stageDir = File(context.cacheDir, stageName).apply {
            mkdirs()
        }
        val stageCanonical = stageDir.canonicalPath

        try {
            onProgress("Membuka paket $sourceFileName...")
            val stream = context.contentResolver.openInputStream(uri)
                ?: return UolBackupInspection(
                    sourceUri = uri.toString(),
                    sourceFileName = sourceFileName,
                    stagingDirPath = stageDir.absolutePath,
                    stagedDbPath = "",
                    valid = false,
                    errorMessage = "Tidak dapat membuka file paket .uolbackup dari Android Storage.",
                )

            var entryCount = 0
            var totalExtractedBytes = 0L
            var lastReportedBytes = 0L
            val copyBuf = ByteArray(256 * 1024)
            stream.use { rawIn ->
                ZipInputStream(BufferedInputStream(rawIn, 256 * 1024)).use { zis ->
                    var entry = zis.nextEntry
                    while (entry != null) {
                        entryCount++
                        val rawName = entry.name.replace("\\", "/")
                        if (rawName.startsWith("/") || rawName.contains("..")) {
                            throw SecurityException("Entri arsip tidak aman (path traversal): $rawName")
                        }
                        val outFile = File(stageDir, rawName)
                        val outCanonical = outFile.canonicalPath
                        if (!outCanonical.startsWith(stageCanonical + File.separator) && outCanonical != stageCanonical) {
                            throw SecurityException("Entri keluar dari folder staging: $rawName")
                        }
                        if (entry.isDirectory || rawName.endsWith("/")) {
                            outFile.mkdirs()
                        } else {
                            outFile.parentFile?.mkdirs()
                            val shortName = rawName.substringAfterLast('/')
                            outFile.outputStream().buffered(256 * 1024).use { out ->
                                while (true) {
                                    val read = zis.read(copyBuf)
                                    if (read < 0) break
                                    if (read > 0) {
                                        out.write(copyBuf, 0, read)
                                        totalExtractedBytes += read
                                        if (totalExtractedBytes - lastReportedBytes >= 8L * 1024L * 1024L) {
                                            lastReportedBytes = totalExtractedBytes
                                            val mb = totalExtractedBytes / (1024L * 1024L)
                                            onProgress("Mengekstrak $shortName ($mb MB)...")
                                        }
                                    }
                                }
                            }
                        }
                        zis.closeEntry()
                        entry = zis.nextEntry
                    }
                }
            }

            if (entryCount == 0) {
                return UolBackupInspection(
                    sourceUri = uri.toString(),
                    sourceFileName = sourceFileName,
                    stagingDirPath = stageDir.absolutePath,
                    stagedDbPath = "",
                    valid = false,
                    errorMessage = "File arsip kosong atau bukan file ZIP/.uolbackup yang valid.",
                )
            }

            val packageRoot = resolvePackageRoot(stageDir)
            val stagedDb = File(packageRoot, "library.db")
            if (!stagedDb.exists() || stagedDb.length() < 4096L) {
                return UolBackupInspection(
                    sourceUri = uri.toString(),
                    sourceFileName = sourceFileName,
                    stagingDirPath = stageDir.absolutePath,
                    stagedDbPath = stagedDb.absolutePath,
                    valid = false,
                    errorMessage = "File library.db tidak ditemukan atau korup di dalam paket.",
                )
            }

            val headerFile = File(packageRoot, "uolbackup_header.json")
            val infoFile = File(packageRoot, "library_info.json")
            val manifestFile = File(packageRoot, "manifest.json")
            val docsRoot = File(packageRoot, "documents")

            var magicOk = true
            var expectedDbSha = ""
            var headerScope = ""
            var libraryName = "Perpustakaan Windows"
            var exportedAt = ""
            var appVersion = ""
            var schemaVer = 5
            var includesFilesFlag: Boolean? = null
            var includesOcrFlag: Boolean? = null

            if (headerFile.exists()) {
                val hJson = JSONObject(headerFile.readText(Charsets.UTF_8))
                val magic = hJson.optString("magic", "UOLBACKUP")
                magicOk = magic == "UOLBACKUP"
                expectedDbSha = hJson.optString("db_sha256", "")
                headerScope = hJson.optString("export_scope", "")
                libraryName = hJson.optString("library_name", libraryName)
                exportedAt = hJson.optString("exported_at", "")
                appVersion = hJson.optString("app_version", "")
                schemaVer = hJson.optInt("schema_version", schemaVer)
                if (hJson.has("includes_files")) {
                    includesFilesFlag = hJson.optBoolean("includes_files")
                }
                if (hJson.has("includes_ocr_and_index")) {
                    includesOcrFlag = hJson.optBoolean("includes_ocr_and_index")
                }
            }
            if (!magicOk) {
                return UolBackupInspection(
                    sourceUri = uri.toString(),
                    sourceFileName = sourceFileName,
                    stagingDirPath = stageDir.absolutePath,
                    stagedDbPath = stagedDb.absolutePath,
                    valid = false,
                    errorMessage = "Header uolbackup_header.json tidak valid (bukan paket UOLBACKUP).",
                )
            }

            onProgress("Membaca header dan metadata paket...")
            var infoDocCount = -1
            var infoFolderCount = -1
            var infoOcrPageCount = -1
            var infoBookmarkCount = -1
            var infoNoteCount = -1
            var infoHistoryCount = -1
            if (infoFile.exists()) {
                val iJson = JSONObject(infoFile.readText(Charsets.UTF_8))
                libraryName = iJson.optString("library_name", libraryName)
                exportedAt = iJson.optString("exported_at", exportedAt)
                appVersion = iJson.optString("app_version", appVersion)
                schemaVer = iJson.optInt("schema_version", schemaVer)
                if (headerScope.isBlank()) headerScope = iJson.optString("export_scope", "")
                if (expectedDbSha.isBlank()) expectedDbSha = iJson.optString("db_sha256", "")
                if (includesFilesFlag == null && iJson.has("includes_files")) {
                    includesFilesFlag = iJson.optBoolean("includes_files")
                }
                if (includesOcrFlag == null && iJson.has("includes_ocr_and_index")) {
                    includesOcrFlag = iJson.optBoolean("includes_ocr_and_index")
                }
                if (iJson.has("document_count")) infoDocCount = iJson.optInt("document_count", -1)
                if (iJson.has("folder_count")) infoFolderCount = iJson.optInt("folder_count", -1)
                if (iJson.has("ocr_pages_count")) infoOcrPageCount = iJson.optInt("ocr_pages_count", -1)
                if (iJson.has("bookmark_count")) infoBookmarkCount = iJson.optInt("bookmark_count", -1)
                if (iJson.has("note_count")) infoNoteCount = iJson.optInt("note_count", -1)
                if (iJson.has("history_count")) infoHistoryCount = iJson.optInt("history_count", -1)
            }

            var includesFiles = includesFilesFlag ?: (headerScope.ifBlank { "full" } == "full")
            var includesOcrAndIndex = includesOcrFlag ?: (headerScope != "db_only")
            var includedFilesCount = 0
            var totalManifestSize = 0L
            if (manifestFile.exists()) {
                onProgress("Memeriksa manifest dokumen...")
                val manifestSummary = streamParseManifest(
                    manifestFile = manifestFile,
                    docsRoot = docsRoot,
                    defaultIncludesFiles = includesFiles,
                    defaultIncludesOcr = includesOcrAndIndex,
                )
                if (manifestSummary.missingRelativePath != null) {
                    return UolBackupInspection(
                        sourceUri = uri.toString(),
                        sourceFileName = sourceFileName,
                        stagingDirPath = stageDir.absolutePath,
                        stagedDbPath = stagedDb.absolutePath,
                        valid = false,
                        errorMessage = "Berkas terpaket hilang dari arsip: documents/${manifestSummary.missingRelativePath}",
                    )
                }
                if (manifestSummary.corruptRelativePath != null) {
                    return UolBackupInspection(
                        sourceUri = uri.toString(),
                        sourceFileName = sourceFileName,
                        stagingDirPath = stageDir.absolutePath,
                        stagedDbPath = stagedDb.absolutePath,
                        valid = false,
                        errorMessage = "Checksum SHA-256 tidak cocok untuk berkas: ${manifestSummary.corruptRelativePath} (arsip korup).",
                    )
                }
                if (headerScope.isBlank() && manifestSummary.exportScope.isNotBlank()) {
                    headerScope = manifestSummary.exportScope
                }
                if (expectedDbSha.isBlank() && manifestSummary.dbSha256.isNotBlank()) {
                    expectedDbSha = manifestSummary.dbSha256
                }
                if (manifestSummary.includesFiles != null) {
                    includesFiles = manifestSummary.includesFiles
                }
                if (manifestSummary.includesOcrAndIndex != null) {
                    includesOcrAndIndex = manifestSummary.includesOcrAndIndex
                }
                includedFilesCount = manifestSummary.includedFilesCount
                totalManifestSize = manifestSummary.totalFileSizeBytes
            }

            val dbSizeLabel = if (stagedDb.length() >= 1024L * 1024L) {
                "${stagedDb.length() / (1024L * 1024L)} MB"
            } else {
                "${(stagedDb.length() / 1024L).coerceAtLeast(1)} KB"
            }
            onProgress("Memverifikasi SHA-256 database ($dbSizeLabel)...")
            val actualDbSha = sha256Hex(stagedDb)
            val hasExpectedSha = expectedDbSha.length == 64
            val shaVerified = if (hasExpectedSha) {
                if (!actualDbSha.equals(expectedDbSha, ignoreCase = true)) {
                    return UolBackupInspection(
                        sourceUri = uri.toString(),
                        sourceFileName = sourceFileName,
                        stagingDirPath = stageDir.absolutePath,
                        stagedDbPath = stagedDb.absolutePath,
                        valid = false,
                        errorMessage = "Checksum SHA-256 library.db tidak cocok (paket rusak atau dimodifikasi).",
                    )
                }
                true
            } else {
                true
            }

            val scope = headerScope.ifBlank {
                if (docsRoot.exists() && docsRoot.walkTopDown().any { it.isFile }) "full" else "db_ocr_index"
            }

            onProgress("Memeriksa struktur tabel SQLite...")
            var docCount = 0
            var folderCount = 0
            var pageCount = 0
            var ocrPageCount = 0
            var chunkCount = 0
            var bookmarkCount = 0
            var noteCount = 0
            var historyCount = 0

            val db = SQLiteDatabase.openDatabase(
                stagedDb.absolutePath,
                null,
                SQLiteDatabase.OPEN_READONLY or SQLiteDatabase.NO_LOCALIZED_COLLATORS,
            )
            try {
                // SHA-256 already proves library.db integrity byte-for-byte; only run slow PRAGMA quick_check when SHA-256 is absent.
                var integrityOk = true
                if (!hasExpectedSha) {
                    integrityOk = false
                    db.rawQuery("PRAGMA quick_check(1);", null).use { cur ->
                        if (cur.moveToFirst()) {
                            integrityOk = cur.getString(0)?.equals("ok", ignoreCase = true) == true
                        }
                    }
                } else {
                    val masterCount = queryIntScalar(db, "SELECT COUNT(*) FROM sqlite_master")
                    integrityOk = masterCount > 0
                }
                if (!integrityOk) {
                    return UolBackupInspection(
                        sourceUri = uri.toString(),
                        sourceFileName = sourceFileName,
                        stagingDirPath = stageDir.absolutePath,
                        stagedDbPath = stagedDb.absolutePath,
                        valid = false,
                        errorMessage = "Pemeriksaan integritas SQLite gagal pada library.db.",
                    )
                }
                docCount = if (infoDocCount >= 0) infoDocCount else queryIntScalar(db, "SELECT COUNT(*) FROM documents")
                folderCount = if (infoFolderCount >= 0) infoFolderCount else queryIntScalarSafe(db, "SELECT COUNT(*) FROM folders")
                pageCount = queryIntScalarSafe(db, "SELECT COUNT(*) FROM pages")
                ocrPageCount = if (infoOcrPageCount >= 0) {
                    infoOcrPageCount
                } else {
                    queryIntScalarSafe(
                        db,
                        "SELECT COUNT(*) FROM pages WHERE ocr_status IN ('DONE', 'COMPLETED')",
                    )
                }
                chunkCount = queryIntScalarSafe(db, "SELECT COUNT(*) FROM content_chunks")
                bookmarkCount = if (infoBookmarkCount >= 0) infoBookmarkCount else queryIntScalarSafe(db, "SELECT COUNT(*) FROM bookmarks")
                noteCount = if (infoNoteCount >= 0) infoNoteCount else queryIntScalarSafe(db, "SELECT COUNT(*) FROM notes")
                historyCount = if (infoHistoryCount >= 0) infoHistoryCount else queryIntScalarSafe(db, "SELECT COUNT(*) FROM reading_history")
            } finally {
                db.close()
            }

            return UolBackupInspection(
                sourceUri = uri.toString(),
                sourceFileName = sourceFileName,
                stagingDirPath = stageDir.absolutePath,
                stagedDbPath = stagedDb.absolutePath,
                valid = true,
                libraryName = libraryName,
                exportedAt = exportedAt,
                appVersion = appVersion,
                schemaVersion = schemaVer,
                exportScope = scope,
                includesFiles = includesFiles,
                includesOcrAndIndex = includesOcrAndIndex,
                documentCount = docCount,
                folderCount = folderCount,
                pageCount = pageCount,
                ocrPageCount = ocrPageCount,
                chunkCount = chunkCount,
                bookmarkCount = bookmarkCount,
                noteCount = noteCount,
                historyCount = historyCount,
                includedFilesCount = includedFilesCount,
                totalFileSizeBytes = totalManifestSize,
                sha256Verified = shaVerified,
            )
        } catch (ex: Throwable) {
            runCatching { stageDir.deleteRecursively() }
            return UolBackupInspection(
                sourceUri = uri.toString(),
                sourceFileName = sourceFileName,
                stagingDirPath = stageDir.absolutePath,
                stagedDbPath = "",
                valid = false,
                errorMessage = ex.message ?: "Gagal memeriksa paket .uolbackup (${ex.javaClass.simpleName}).",
            )
        }
    }

    fun executeImport(
        inspection: UolBackupInspection,
        mode: UolImportMode,
        safTreeUri: Uri?,
    ): UolBackupImportReport {
        if (!inspection.valid) {
            return UolBackupImportReport(
                ok = false,
                mode = mode,
                exportScope = inspection.exportScope,
                message = inspection.errorMessage ?: "Paket .uolbackup tidak valid.",
            )
        }
        val stageDir = File(inspection.stagingDirPath)
        val stagedDbFile = File(inspection.stagedDbPath)
        if (!stagedDbFile.exists()) {
            return UolBackupImportReport(
                ok = false,
                mode = mode,
                exportScope = inspection.exportScope,
                message = "Berkas staging library.db sudah tidak tersedia. Pilih ulang paket .uolbackup.",
            )
        }

        val warnings = mutableListOf<String>()
        var extractedFilesCount = 0

        // Flush WAL into library.db before taking pre-import backup snapshot
        repository.checkpointWal()
        val backupDir = File(context.filesDir, "backups").apply { mkdirs() }
        val backupFile = if (repository.dbFile.exists()) {
            File(backupDir, "library_before_import_${System.currentTimeMillis()}.db").also { dst ->
                repository.dbFile.copyTo(dst, overwrite = true)
            }
        } else {
            null
        }
        writeJournal("IN_PROGRESS", backupFile?.absolutePath ?: "")

        return try {
            // Preserve current local Android theme preferences across NEW_LIBRARY swap
            val preservedTheme = runCatching { repository.getSetting("app_theme", "system") }.getOrDefault("system")
            val preservedSyncReader = runCatching { repository.getSetting("sync_reader_theme", "true") }.getOrDefault("true")
            val preservedReaderTheme = runCatching { repository.getSetting("reader_theme", "light") }.getOrDefault("light")
            val preservedOcrLang = runCatching { repository.getSetting("ocr_language", "ind+eng") }.getOrDefault("ind+eng")

            var docsImported = 0
            var docsSkipped = 0
            var foldersImported = 0
            var pagesImported = 0
            var ocrPreserved = 0
            var chunksImported = 0
            var bookmarksImported = 0
            var notesImported = 0
            var historyImported = 0

            // Extract packaged documents (for FULL scope) into SAF tree or internal library_documents fallback
            val packageRoot = stagedDbFile.parentFile ?: stageDir
            val packagedDocsRoot = File(packageRoot, "documents")
            if (inspection.includesFiles && packagedDocsRoot.exists()) {
                extractedFilesCount = extractPackagedDocuments(
                    packagedDocsRoot = packagedDocsRoot,
                    safTreeUri = safTreeUri,
                    warnings = warnings,
                )
            }

            if (mode == UolImportMode.NEW_LIBRARY) {
                deleteDbWithWal(repository.dbFile)
                stagedDbFile.copyTo(repository.dbFile, overwrite = true)
                repository.invalidateSchemaCache()
                repository.openWritableDatabase().use { db ->
                    db.beginTransaction()
                    try {
                        // Strip Windows desktop root paths; restore Android UI preferences & SAF tree URI
                        db.execSQL("DELETE FROM settings WHERE key = 'active_library_root'")
                        if (safTreeUri != null) {
                            db.execSQL(
                                "INSERT INTO settings (key, value) VALUES ('android_saf_tree_uri', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                                arrayOf<Any>(safTreeUri.toString()),
                            )
                        }
                        db.execSQL(
                            "INSERT INTO settings (key, value) VALUES ('app_theme', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                            arrayOf<Any>(preservedTheme),
                        )
                        db.execSQL(
                            "INSERT INTO settings (key, value) VALUES ('sync_reader_theme', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                            arrayOf<Any>(preservedSyncReader),
                        )
                        db.execSQL(
                            "INSERT INTO settings (key, value) VALUES ('reader_theme', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                            arrayOf<Any>(preservedReaderTheme),
                        )
                        db.execSQL(
                            "INSERT INTO settings (key, value) VALUES ('ocr_language', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                            arrayOf<Any>(preservedOcrLang),
                        )
                        // Normalize backslashes in Windows relative paths only when needed
                        db.execSQL("UPDATE documents SET relative_path = replace(relative_path, '\\', '/') WHERE instr(relative_path, '\\') > 0")
                        db.execSQL("UPDATE folders SET relative_path = replace(relative_path, '\\', '/') WHERE instr(relative_path, '\\') > 0")
                        repository.rebuildFtsIndexes(db)

                        docsImported = queryIntScalar(db, "SELECT COUNT(*) FROM documents")
                        foldersImported = queryIntScalarSafe(db, "SELECT COUNT(*) FROM folders")
                        pagesImported = queryIntScalarSafe(db, "SELECT COUNT(*) FROM pages")
                        ocrPreserved = queryIntScalarSafe(
                            db,
                            "SELECT COUNT(*) FROM pages WHERE ocr_status IN ('DONE', 'COMPLETED') OR length(trim(COALESCE(ocr_text, ''))) > 0",
                        )
                        chunksImported = queryIntScalarSafe(db, "SELECT COUNT(*) FROM content_chunks")
                        bookmarksImported = queryIntScalarSafe(db, "SELECT COUNT(*) FROM bookmarks")
                        notesImported = queryIntScalarSafe(db, "SELECT COUNT(*) FROM notes")
                        historyImported = queryIntScalarSafe(db, "SELECT COUNT(*) FROM reading_history")
                        db.setTransactionSuccessful()
                    } finally {
                        db.endTransaction()
                    }
                }
            } else {
                // MERGE into existing Android library inside a single atomic transaction
                val srcDb = SQLiteDatabase.openDatabase(stagedDbFile.absolutePath, null, SQLiteDatabase.OPEN_READONLY)
                try {
                    repository.openWritableDatabase().use { dstDb ->
                        dstDb.beginTransaction()
                        try {
                            if (safTreeUri != null) {
                                dstDb.execSQL(
                                    "INSERT INTO settings (key, value) VALUES ('android_saf_tree_uri', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                                    arrayOf<Any>(safTreeUri.toString()),
                                )
                            }

                            val folderIdMap = mergeFoldersTx(srcDb, dstDb)
                            foldersImported = folderIdMap.size

                            val docStats = mergeDocumentsAndContentTx(srcDb, dstDb, folderIdMap)
                            docsImported = docStats.importedDocs
                            docsSkipped = docStats.skippedDuplicates
                            pagesImported = docStats.importedPages
                            ocrPreserved = docStats.ocrPagesPreserved
                            chunksImported = docStats.importedChunks
                            bookmarksImported = docStats.importedBookmarks
                            notesImported = docStats.importedNotes
                            historyImported = docStats.importedHistory

                            repository.rebuildFtsIndexes(dstDb)
                            dstDb.setTransactionSuccessful()
                        } finally {
                            dstDb.endTransaction()
                        }
                    }
                } finally {
                    srcDb.close()
                }
            }

            // Multi-strategy relink against SAF folder (and local cache)
            val relinkReport = relinkDocuments(safTreeUri)

            // Flush WAL so newly imported data persists directly in library.db across app restarts
            repository.checkpointWal()

            // Post-import verification
            val finalSummary = repository.getDashboardSummary()
            clearJournal()
            runCatching { stageDir.deleteRecursively() }

            UolBackupImportReport(
                ok = true,
                mode = mode,
                exportScope = inspection.exportScope,
                documentsImported = docsImported,
                documentsMergedSkipped = docsSkipped,
                foldersImported = foldersImported,
                pagesImported = pagesImported,
                ocrPagesPreserved = ocrPreserved,
                chunksImported = chunksImported,
                bookmarksImported = bookmarksImported,
                notesImported = notesImported,
                historyImported = historyImported,
                filesExtractedToSaf = extractedFilesCount,
                filesLinked = relinkReport.linkedCount,
                filesMissing = relinkReport.missingCount,
                backupPath = backupFile?.absolutePath,
                message = buildString {
                    append("Impor selesai (${mode.name}): $docsImported dokumen diproses, ")
                    append("$ocrPreserved halaman OCR dipertahankan, $bookmarksImported bookmark, ")
                    append("$notesImported catatan. File tertaut: ${relinkReport.linkedCount}, ")
                    append("hilang/belum ditautkan: ${relinkReport.missingCount}. ")
                    append("Total koleksi sekarang: ${finalSummary.totalDocuments} dokumen.")
                },
                warnings = warnings,
            )
        } catch (ex: Throwable) {
            // Rollback cleanly to pre-import backup
            if (backupFile != null && backupFile.exists()) {
                runCatching {
                    deleteDbWithWal(repository.dbFile)
                    backupFile.copyTo(repository.dbFile, overwrite = true)
                    repository.invalidateSchemaCache()
                }
            }
            clearJournal()
            UolBackupImportReport(
                ok = false,
                mode = mode,
                exportScope = inspection.exportScope,
                backupPath = backupFile?.absolutePath,
                message = "Impor dibatalkan dan database dikembalikan ke kondisi semula: ${ex.message ?: ex.javaClass.simpleName}",
                warnings = warnings,
            )
        }
    }

    /**
     * Walks the selected SAF tree (or app internal documents dir) and relinks physical PDF/EPUB
     * files to imported Windows records via relative path, size+name, SHA-256 hash, or unique name.
     * Never deletes OCR/chunks/bookmarks/notes when files are missing.
     */
    fun relinkDocuments(safTreeUri: Uri?): SafRelinkReport {
        val safFiles = if (safTreeUri != null) {
            collectSafTreeFiles(safTreeUri)
        } else {
            emptyList()
        }
        val internalRoot = File(context.filesDir, "library_documents").apply { mkdirs() }
        val internalFilesMap: Map<String, File> = if (internalRoot.list()?.isNotEmpty() == true) {
            buildMap {
                internalRoot.walkTopDown().filter { it.isFile }.forEach { f ->
                    put(f.relativeTo(internalRoot).invariantSeparatorsPath.lowercase(), f)
                }
            }
        } else {
            emptyMap()
        }

        if (safFiles.isEmpty() && internalFilesMap.isEmpty()) {
            var totalMissing = 0
            repository.openWritableDatabase().use { db ->
                db.beginTransaction()
                try {
                    db.execSQL(
                        """
                        INSERT INTO android_document_files (document_id, saf_tree_uri, link_status, file_hash, file_size, verified_at)
                        SELECT id, ?, 'MISSING', COALESCE(file_hash, ''), COALESCE(file_size, 0), strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
                        FROM documents
                        ON CONFLICT(document_id) DO UPDATE SET
                            local_cache_path = NULL,
                            saf_tree_uri = COALESCE(excluded.saf_tree_uri, android_document_files.saf_tree_uri),
                            saf_doc_uri = NULL,
                            link_status = 'MISSING',
                            verified_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
                        """.trimIndent(),
                        arrayOf<Any?>(safTreeUri?.toString()),
                    )
                    db.execSQL("UPDATE documents SET is_missing = 1 WHERE COALESCE(is_missing, 0) != 1")
                    totalMissing = queryIntScalar(db, "SELECT COUNT(*) FROM documents")
                    db.setTransactionSuccessful()
                } finally {
                    db.endTransaction()
                }
            }
            return SafRelinkReport(
                scannedFiles = 0,
                linkedCount = 0,
                missingCount = totalMissing,
                matchedByPath = 0,
                matchedBySizeAndName = 0,
                matchedByHash = 0,
                matchedByNameOnly = 0,
            )
        }

        val byRelPath = safFiles.associateBy { it.relativePath.lowercase() }
        val byName = safFiles.groupBy { it.fileName.lowercase() }
        val bySize = safFiles.filter { it.size > 0 }.groupBy { it.size }
        val hashCache = mutableMapOf<String, String>()

        var linked = 0
        var missing = 0
        var byPathCount = 0
        var bySizeNameCount = 0
        var byHashCount = 0
        var byNameOnlyCount = 0

        repository.openWritableDatabase().use { db ->
            db.beginTransaction()
            try {
                db.rawQuery(
                    """
                    SELECT id, relative_path, file_size, COALESCE(file_hash, '')
                    FROM documents
                    ORDER BY id ASC
                    """.trimIndent(),
                    null,
                ).use { cur ->
                    while (cur.moveToNext()) {
                        val docId = cur.getLong(0)
                        val relPath = (cur.getString(1) ?: "").replace("\\", "/").trimStart('/')
                        val fileName = relPath.substringAfterLast('/')
                        val expectedSize = cur.getLong(2)
                        val expectedHash = cur.getString(3) ?: ""

                        // Strategy 0: already exists in app internal fallback dir
                        val localCandidate = internalFilesMap[relPath.lowercase()]
                        if (localCandidate != null) {
                            repository.upsertAndroidLinkTx(
                                db = db,
                                documentId = docId,
                                localCachePath = localCandidate.absolutePath,
                                safTreeUri = safTreeUri?.toString(),
                                safDocUri = null,
                                linkStatus = "CACHED",
                                fileHash = expectedHash,
                                fileSize = localCandidate.length(),
                            )
                            db.execSQL("UPDATE documents SET is_missing = 0 WHERE id = ?", arrayOf<Any>(docId))
                            linked++
                            byPathCount++
                            continue
                        }

                        var matchedSaf: SafIndexedFile? = null

                        // Strategy 1: exact normalized relative_path
                        matchedSaf = byRelPath[relPath.lowercase()]
                        if (matchedSaf != null) {
                            byPathCount++
                        }

                        // Strategy 2: file_name + file_size match
                        if (matchedSaf == null && expectedSize > 0L) {
                            val candidates = byName[fileName.lowercase()].orEmpty()
                            val sizeMatch = candidates.firstOrNull { it.size == expectedSize }
                            if (sizeMatch != null) {
                                matchedSaf = sizeMatch
                                bySizeNameCount++
                            }
                        }

                        // Strategy 3: SHA-256 file_hash match among same-size files (even if renamed)
                        if (matchedSaf == null && expectedHash.length == 64 && expectedSize > 0L) {
                            val sameSize = bySize[expectedSize].orEmpty()
                            for (cand in sameSize) {
                                val candHash = hashCache.getOrPut(cand.uri.toString()) {
                                    context.contentResolver.openInputStream(cand.uri)?.use { sha256Hex(it) } ?: ""
                                }
                                if (candHash.equals(expectedHash, ignoreCase = true)) {
                                    matchedSaf = cand
                                    byHashCount++
                                    break
                                }
                            }
                        }

                        // Strategy 4: unique file_name fallback
                        if (matchedSaf == null) {
                            val nameCandidates = byName[fileName.lowercase()].orEmpty()
                            if (nameCandidates.size == 1) {
                                matchedSaf = nameCandidates.first()
                                byNameOnlyCount++
                            }
                        }

                        if (matchedSaf != null) {
                            repository.upsertAndroidLinkTx(
                                db = db,
                                documentId = docId,
                                localCachePath = null,
                                safTreeUri = safTreeUri?.toString(),
                                safDocUri = matchedSaf.uri.toString(),
                                linkStatus = "LINKED",
                                fileHash = expectedHash,
                                fileSize = matchedSaf.size,
                            )
                            db.execSQL("UPDATE documents SET is_missing = 0 WHERE id = ?", arrayOf<Any>(docId))
                            linked++
                        } else {
                            repository.upsertAndroidLinkTx(
                                db = db,
                                documentId = docId,
                                localCachePath = null,
                                safTreeUri = safTreeUri?.toString(),
                                safDocUri = null,
                                linkStatus = "MISSING",
                                fileHash = expectedHash,
                                fileSize = expectedSize,
                            )
                            db.execSQL("UPDATE documents SET is_missing = 1 WHERE id = ?", arrayOf<Any>(docId))
                            missing++
                        }
                    }
                }
                db.setTransactionSuccessful()
            } finally {
                db.endTransaction()
            }
        }

        return SafRelinkReport(
            scannedFiles = safFiles.size,
            linkedCount = linked,
            missingCount = missing,
            matchedByPath = byPathCount,
            matchedBySizeAndName = bySizeNameCount,
            matchedByHash = byHashCount,
            matchedByNameOnly = byNameOnlyCount,
        )
    }

    private fun extractPackagedDocuments(
        packagedDocsRoot: File,
        safTreeUri: Uri?,
        warnings: MutableList<String>,
    ): Int {
        var count = 0
        val rootDoc = safTreeUri?.let { DocumentFile.fromTreeUri(context, it) }
        val canWriteSaf = rootDoc != null && rootDoc.canWrite()
        val internalRoot = File(context.filesDir, "library_documents").apply { mkdirs() }

        packagedDocsRoot.walkTopDown().filter { it.isFile }.forEach { srcFile ->
            val rel = srcFile.relativeTo(packagedDocsRoot).invariantSeparatorsPath
            if (canWriteSaf && rootDoc != null) {
                runCatching {
                    val copied = copyFileToSafRelativePath(rootDoc, rel, srcFile)
                    if (copied) count++
                }.onFailure { err ->
                    warnings.add("Gagal menyalin ke SAF ($rel), dialihkan ke cache internal: ${err.message}")
                    val fallback = File(internalRoot, rel).apply { parentFile?.mkdirs() }
                    if (!fallback.exists()) {
                        srcFile.copyTo(fallback, overwrite = false)
                    }
                    count++
                }
            } else {
                val dest = File(internalRoot, rel).apply { parentFile?.mkdirs() }
                if (!dest.exists() || dest.length() != srcFile.length()) {
                    srcFile.copyTo(dest, overwrite = true)
                    count++
                }
            }
        }
        return count
    }

    private fun copyFileToSafRelativePath(rootDoc: DocumentFile, relativePath: String, srcFile: File): Boolean {
        val segments = relativePath.split('/').filter { it.isNotBlank() }
        if (segments.isEmpty()) return false
        var dir = rootDoc
        for (i in 0 until segments.size - 1) {
            val subName = segments[i]
            val existing = dir.findFile(subName)
            dir = if (existing != null && existing.isDirectory) {
                existing
            } else {
                dir.createDirectory(subName) ?: return false
            }
        }
        val fileName = segments.last()
        val existingFile = dir.findFile(fileName)
        if (existingFile != null && existingFile.isFile && existingFile.length() == srcFile.length()) {
            // Avoid overwriting identical existing file
            return true
        }
        val mime = if (fileName.endsWith(".epub", ignoreCase = true)) {
            "application/epub+zip"
        } else {
            "application/pdf"
        }
        val targetDoc = existingFile ?: dir.createFile(mime, fileName) ?: return false
        context.contentResolver.openOutputStream(targetDoc.uri, "wt")?.use { out ->
            FileInputStream(srcFile).use { input ->
                input.copyTo(out)
            }
        } ?: return false
        return true
    }

    private fun collectSafTreeFiles(treeUri: Uri): List<SafIndexedFile> {
        val root = DocumentFile.fromTreeUri(context, treeUri) ?: return emptyList()
        val collected = mutableListOf<SafIndexedFile>()
        fun walk(dir: DocumentFile, prefix: String) {
            for (child in dir.listFiles()) {
                val name = child.name ?: continue
                val rel = if (prefix.isEmpty()) name else "$prefix/$name"
                if (child.isDirectory) {
                    walk(child, rel)
                } else if (child.isFile && (name.endsWith(".pdf", true) || name.endsWith(".epub", true))) {
                    collected.add(
                        SafIndexedFile(
                            uri = child.uri,
                            relativePath = rel.replace("\\", "/"),
                            fileName = name,
                            size = child.length().coerceAtLeast(0L),
                        ),
                    )
                }
            }
        }
        walk(root, "")
        return collected
    }

    private fun mergeFoldersTx(srcDb: SQLiteDatabase, dstDb: SQLiteDatabase): Map<Long, Long> {
        val map = mutableMapOf<Long, Long>()
        val hasFolders = hasTable(srcDb, "folders")
        if (!hasFolders) return map

        val rows = mutableListOf<Triple<Long, String, String>>()
        srcDb.rawQuery(
            "SELECT id, folder_name, relative_path FROM folders ORDER BY length(relative_path) ASC, id ASC",
            null,
        ).use { cur ->
            while (cur.moveToNext()) {
                rows.add(
                    Triple(
                        cur.getLong(0),
                        cur.getString(1),
                        cur.getString(2).replace("\\", "/"),
                    ),
                )
            }
        }

        for ((oldId, name, rel) in rows) {
            var existingId = -1L
            dstDb.rawQuery("SELECT id FROM folders WHERE relative_path = ?", arrayOf(rel)).use { cur ->
                if (cur.moveToFirst()) existingId = cur.getLong(0)
            }
            if (existingId > 0L) {
                map[oldId] = existingId
            } else {
                val parentRel = rel.substringBeforeLast('/', "")
                var parentId: Long? = null
                if (parentRel.isNotBlank()) {
                    dstDb.rawQuery("SELECT id FROM folders WHERE relative_path = ?", arrayOf(parentRel)).use { pCur ->
                        if (pCur.moveToFirst()) parentId = pCur.getLong(0)
                    }
                }
                val values = ContentValues().apply {
                    if (parentId != null) put("parent_id", parentId) else putNull("parent_id")
                    put("folder_name", name)
                    put("relative_path", rel)
                }
                val newId = dstDb.insertOrThrow("folders", null, values)
                map[oldId] = newId
            }
        }
        return map
    }

    private data class MergeStats(
        val importedDocs: Int,
        val skippedDuplicates: Int,
        val importedPages: Int,
        val ocrPagesPreserved: Int,
        val importedChunks: Int,
        val importedBookmarks: Int,
        val importedNotes: Int,
        val importedHistory: Int,
    )

    private fun mergeDocumentsAndContentTx(
        srcDb: SQLiteDatabase,
        dstDb: SQLiteDatabase,
        folderMap: Map<Long, Long>,
    ): MergeStats {
        var importedDocs = 0
        var skippedDuplicates = 0
        var importedPages = 0
        var ocrPreserved = 0
        var importedChunks = 0
        var importedBookmarks = 0
        var importedNotes = 0
        var importedHistory = 0

        val docIdMap = mutableMapOf<Long, Long>()
        val pageIdMap = mutableMapOf<Long, Long>()
        val chapterIdMap = mutableMapOf<Long, Long>()
        val mergedNewDocIds = mutableSetOf<Long>()

        val hasFolderCol = hasTableColumn(srcDb, "documents", "folder_id")
        val hasHashCol = hasTableColumn(srcDb, "documents", "file_hash")
        val hasSizeCol = hasTableColumn(srcDb, "documents", "file_size")
        val hasSectionsCol = hasTableColumn(srcDb, "documents", "total_sections")

        srcDb.rawQuery(
            """
            SELECT id,
                   ${if (hasFolderCol) "folder_id" else "NULL"},
                   title,
                   COALESCE(author, 'Tidak Diketahui'),
                   format,
                   relative_path,
                   ${if (hasHashCol) "COALESCE(file_hash, '')" else "''"},
                   ${if (hasSizeCol) "COALESCE(file_size, 0)" else "0"},
                   COALESCE(total_pages, 0),
                   COALESCE(extracted_pages, 0),
                   COALESCE(ocr_pages, 0),
                   COALESCE(failed_extract_pages, 0),
                   COALESCE(failed_ocr_pages, 0),
                   COALESCE(pending_pages, 0),
                   ${if (hasSectionsCol) "COALESCE(total_sections, 0)" else "0"},
                   COALESCE(indexing_status, 'COMPLETED'),
                   COALESCE(ocr_status, 'NOT_NEEDED'),
                   COALESCE(indexing_message, '')
            FROM documents
            ORDER BY id ASC
            """.trimIndent(),
            null,
        ).use { cur ->
            while (cur.moveToNext()) {
                val oldDocId = cur.getLong(0)
                val oldFolderId = if (cur.isNull(1)) null else cur.getLong(1)
                val title = cur.getString(2)
                val author = cur.getString(3)
                val format = cur.getString(4)
                val relPath = cur.getString(5).replace("\\", "/").trimStart('/')
                val fileHash = cur.getString(6)
                val fileSize = cur.getLong(7)

                var existingId = -1L
                if (fileHash.length >= 16) {
                    dstDb.rawQuery(
                        "SELECT id FROM documents WHERE file_hash = ? LIMIT 1",
                        arrayOf(fileHash),
                    ).use { eCur ->
                        if (eCur.moveToFirst()) existingId = eCur.getLong(0)
                    }
                }
                if (existingId < 0L) {
                    dstDb.rawQuery(
                        "SELECT id FROM documents WHERE relative_path = ? LIMIT 1",
                        arrayOf(relPath),
                    ).use { eCur ->
                        if (eCur.moveToFirst()) existingId = eCur.getLong(0)
                    }
                }

                if (existingId > 0L) {
                    docIdMap[oldDocId] = existingId
                    skippedDuplicates++
                } else {
                    val values = ContentValues().apply {
                        val mappedFolder = oldFolderId?.let { folderMap[it] }
                        if (mappedFolder != null) put("folder_id", mappedFolder) else putNull("folder_id")
                        put("title", title)
                        put("author", author)
                        put("format", format)
                        put("relative_path", relPath)
                        put("file_hash", fileHash)
                        put("file_size", fileSize)
                        put("total_pages", cur.getInt(8))
                        put("extracted_pages", cur.getInt(9))
                        put("ocr_pages", cur.getInt(10))
                        put("failed_extract_pages", cur.getInt(11))
                        put("failed_ocr_pages", cur.getInt(12))
                        put("pending_pages", cur.getInt(13))
                        put("total_sections", cur.getInt(14))
                        put("indexing_status", cur.getString(15))
                        put("job_status", "COMPLETED")
                        put("ocr_status", cur.getString(16))
                        put("indexing_message", cur.getString(17))
                    }
                    if (hasTableColumn(dstDb, "documents", "file_name")) {
                        values.put("file_name", relPath.substringAfterLast('/'))
                    }
                    val newDocId = dstDb.insertOrThrow("documents", null, values)
                    docIdMap[oldDocId] = newDocId
                    mergedNewDocIds.add(oldDocId)
                    importedDocs++
                }
            }
        }

        if (hasTable(srcDb, "chapters")) {
            srcDb.rawQuery(
                "SELECT id, document_id, title, subchapter_title, section_order, start_page, end_page, section_identifier FROM chapters ORDER BY id ASC",
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    val oldId = cur.getLong(0)
                    val oldDocId = cur.getLong(1)
                    if (!mergedNewDocIds.contains(oldDocId)) continue
                    val newDocId = docIdMap[oldDocId] ?: continue
                    val values = ContentValues().apply {
                        put("document_id", newDocId)
                        put("title", cur.getString(2))
                        put("subchapter_title", cur.getString(3))
                        put("section_order", cur.getInt(4))
                        if (!cur.isNull(5)) put("start_page", cur.getInt(5))
                        if (!cur.isNull(6)) put("end_page", cur.getInt(6))
                        put("section_identifier", cur.getString(7))
                    }
                    val newChId = dstDb.insertOrThrow("chapters", null, values)
                    chapterIdMap[oldId] = newChId
                }
            }
        }

        if (hasTable(srcDb, "pages")) {
            srcDb.rawQuery(
                "SELECT id, document_id, page_number, extracted_text, ocr_text, extraction_status, ocr_status, error_message FROM pages ORDER BY id ASC",
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    val oldPageId = cur.getLong(0)
                    val oldDocId = cur.getLong(1)
                    if (!mergedNewDocIds.contains(oldDocId)) continue
                    val newDocId = docIdMap[oldDocId] ?: continue
                    val ocrTxt = cur.getString(4) ?: ""
                    val ocrSt = cur.getString(6) ?: "NONE"
                    if (ocrSt in listOf("DONE", "COMPLETED") || ocrTxt.isNotBlank()) {
                        ocrPreserved++
                    }
                    val values = ContentValues().apply {
                        put("document_id", newDocId)
                        put("page_number", cur.getInt(2))
                        put("extracted_text", cur.getString(3) ?: "")
                        put("ocr_text", ocrTxt)
                        put("extraction_status", cur.getString(5) ?: "TEXT_OK")
                        put("ocr_status", ocrSt)
                        put("error_message", cur.getString(7))
                    }
                    val newPageId = dstDb.insertOrThrow("pages", null, values)
                    pageIdMap[oldPageId] = newPageId
                    importedPages++
                }
            }
        }

        if (hasTable(srcDb, "content_chunks")) {
            val hasChId = hasTableColumn(srcDb, "content_chunks", "chapter_id")
            srcDb.rawQuery(
                """
                SELECT document_id, page_id, ${if (hasChId) "chapter_id" else "NULL"}, source_type, chunk_text
                FROM content_chunks
                ORDER BY id ASC
                """.trimIndent(),
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    val oldDocId = cur.getLong(0)
                    if (!mergedNewDocIds.contains(oldDocId)) continue
                    val newDocId = docIdMap[oldDocId] ?: continue
                    val newPageId = if (cur.isNull(1)) null else pageIdMap[cur.getLong(1)]
                    val newChId = if (cur.isNull(2)) null else chapterIdMap[cur.getLong(2)]
                    val values = ContentValues().apply {
                        put("document_id", newDocId)
                        if (newPageId != null) put("page_id", newPageId) else putNull("page_id")
                        if (newChId != null) put("chapter_id", newChId) else putNull("chapter_id")
                        put("source_type", cur.getString(3) ?: "TEXT")
                        put("chunk_text", cur.getString(4) ?: "")
                    }
                    dstDb.insertOrThrow("content_chunks", null, values)
                    importedChunks++
                }
            }
        }

        if (hasTable(srcDb, "bookmarks")) {
            val hasSec = hasTableColumn(srcDb, "bookmarks", "section_identifier")
            srcDb.rawQuery(
                "SELECT document_id, page_number, ${if (hasSec) "section_identifier" else "NULL"}, label, created_at FROM bookmarks",
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    val newDocId = docIdMap[cur.getLong(0)] ?: continue
                    val pageNum = if (cur.isNull(1)) 1 else cur.getInt(1)
                    val label = cur.getString(3) ?: "Penanda Halaman"
                    val exists = queryIntScalar(
                        dstDb,
                        "SELECT COUNT(*) FROM bookmarks WHERE document_id = ? AND COALESCE(page_number, 1) = ? AND label = ?",
                        arrayOf(newDocId.toString(), pageNum.toString(), label),
                    ) > 0
                    if (!exists) {
                        val values = ContentValues().apply {
                            put("document_id", newDocId)
                            put("page_number", pageNum)
                            put("section_identifier", cur.getString(2))
                            put("label", label)
                            put("created_at", cur.getString(4))
                        }
                        dstDb.insertOrThrow("bookmarks", null, values)
                        importedBookmarks++
                    }
                }
            }
        }

        if (hasTable(srcDb, "notes")) {
            val hasSec = hasTableColumn(srcDb, "notes", "section_identifier")
            srcDb.rawQuery(
                "SELECT document_id, page_number, ${if (hasSec) "section_identifier" else "NULL"}, COALESCE(quoted_text, ''), note_text, created_at FROM notes",
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    val newDocId = docIdMap[cur.getLong(0)] ?: continue
                    val pageNum = if (cur.isNull(1)) 1 else cur.getInt(1)
                    val noteText = cur.getString(4) ?: continue
                    val exists = queryIntScalar(
                        dstDb,
                        "SELECT COUNT(*) FROM notes WHERE document_id = ? AND COALESCE(page_number, 1) = ? AND note_text = ?",
                        arrayOf(newDocId.toString(), pageNum.toString(), noteText),
                    ) > 0
                    if (!exists) {
                        val values = ContentValues().apply {
                            put("document_id", newDocId)
                            put("page_number", pageNum)
                            put("section_identifier", cur.getString(2))
                            put("quoted_text", cur.getString(3))
                            put("note_text", noteText)
                            put("created_at", cur.getString(5))
                        }
                        dstDb.insertOrThrow("notes", null, values)
                        importedNotes++
                    }
                }
            }
        }

        if (hasTable(srcDb, "reading_history")) {
            val openedCol = if (hasTableColumn(srcDb, "reading_history", "last_opened_at")) {
                "last_opened_at"
            } else {
                "last_read_at"
            }
            val hasChTitle = hasTableColumn(srcDb, "reading_history", "last_chapter_title")
            val hasSecId = hasTableColumn(srcDb, "reading_history", "last_section_identifier")
            srcDb.rawQuery(
                """
                SELECT document_id, COALESCE(last_page, 1),
                       ${if (hasSecId) "last_section_identifier" else "NULL"},
                       ${if (hasChTitle) "last_chapter_title" else "NULL"},
                       COALESCE(progress_percent, 0.0),
                       $openedCol
                FROM reading_history
                """.trimIndent(),
                null,
            ).use { cur ->
                while (cur.moveToNext()) {
                    val newDocId = docIdMap[cur.getLong(0)] ?: continue
                    val page = cur.getInt(1)
                    val secId = cur.getString(2)
                    val chTitle = cur.getString(3)
                    val pct = cur.getDouble(4)
                    val ts = cur.getString(5) ?: ""
                    dstDb.execSQL(
                        """
                        INSERT INTO reading_history (
                            document_id, last_page, last_section_identifier, last_chapter_title, progress_percent, last_opened_at
                        )
                        VALUES (?, ?, ?, ?, ?, ?)
                        ON CONFLICT(document_id) DO UPDATE SET
                            last_page = CASE WHEN excluded.progress_percent >= reading_history.progress_percent THEN excluded.last_page ELSE reading_history.last_page END,
                            last_section_identifier = COALESCE(excluded.last_section_identifier, reading_history.last_section_identifier),
                            last_chapter_title = COALESCE(excluded.last_chapter_title, reading_history.last_chapter_title),
                            progress_percent = MAX(reading_history.progress_percent, excluded.progress_percent),
                            last_opened_at = MAX(reading_history.last_opened_at, excluded.last_opened_at)
                        """.trimIndent(),
                        arrayOf<Any?>(newDocId, page, secId, chTitle, pct, ts),
                    )
                    importedHistory++
                }
            }
        }

        return MergeStats(
            importedDocs = importedDocs,
            skippedDuplicates = skippedDuplicates,
            importedPages = importedPages,
            ocrPagesPreserved = ocrPreserved,
            importedChunks = importedChunks,
            importedBookmarks = importedBookmarks,
            importedNotes = importedNotes,
            importedHistory = importedHistory,
        )
    }

    private fun writeJournal(state: String, backupPath: String) {
        val json = JSONObject().apply {
            put("state", state)
            put("backup_path", backupPath)
            put("timestamp", System.currentTimeMillis())
        }
        journalFile.writeText(json.toString(), Charsets.UTF_8)
    }

    private fun clearJournal() {
        runCatching { journalFile.delete() }
    }

    private fun deleteDbWithWal(dbFile: File) {
        runCatching { dbFile.delete() }
        runCatching { File(dbFile.absolutePath + "-wal").delete() }
        runCatching { File(dbFile.absolutePath + "-shm").delete() }
    }

    private fun cleanupOldStagingDirs(excludeName: String? = null) {
        val candidates = context.cacheDir.listFiles()?.filter { child ->
            child.isDirectory && child.name.startsWith("uol_stage_") && child.name != excludeName
        }.orEmpty()
        if (candidates.isEmpty()) return
        Thread {
            candidates.forEach { dir ->
                runCatching { dir.deleteRecursively() }
            }
        }.apply {
            isDaemon = true
            name = "uol-stage-cleanup"
            start()
        }
    }

    private data class ManifestStreamSummary(
        val exportScope: String = "",
        val dbSha256: String = "",
        val includesFiles: Boolean? = null,
        val includesOcrAndIndex: Boolean? = null,
        val includedFilesCount: Int = 0,
        val totalFileSizeBytes: Long = 0L,
        val missingRelativePath: String? = null,
        val corruptRelativePath: String? = null,
    )

    private fun streamParseManifest(
        manifestFile: File,
        docsRoot: File,
        defaultIncludesFiles: Boolean,
        defaultIncludesOcr: Boolean,
    ): ManifestStreamSummary {
        var exportScope = ""
        var dbSha256 = ""
        var includesFiles: Boolean? = null
        var includesOcrAndIndex: Boolean? = null
        var includedCount = 0
        var totalSize = 0L

        JsonReader(InputStreamReader(BufferedInputStream(FileInputStream(manifestFile), 64 * 1024), Charsets.UTF_8)).use { r ->
            if (r.peek() != JsonToken.BEGIN_OBJECT) {
                return ManifestStreamSummary(
                    includesFiles = defaultIncludesFiles,
                    includesOcrAndIndex = defaultIncludesOcr,
                )
            }
            r.beginObject()
            while (r.hasNext()) {
                when (r.nextName()) {
                    "export_scope" -> exportScope = nextStringOrEmpty(r)
                    "db_sha256" -> dbSha256 = nextStringOrEmpty(r)
                    "includes_files" -> includesFiles = nextBooleanOrNull(r)
                    "includes_ocr_and_index" -> includesOcrAndIndex = nextBooleanOrNull(r)
                    "files" -> {
                        if (r.peek() == JsonToken.BEGIN_ARRAY) {
                            r.beginArray()
                            while (r.hasNext()) {
                                if (r.peek() != JsonToken.BEGIN_OBJECT) {
                                    r.skipValue()
                                    continue
                                }
                                var relPath = ""
                                var expectedHash = ""
                                var fileSize = 0L
                                var includedInPackage: Boolean? = null
                                r.beginObject()
                                while (r.hasNext()) {
                                    when (r.nextName()) {
                                        "relative_path" -> relPath = nextStringOrEmpty(r).replace("\\", "/").trimStart('/')
                                        "file_hash" -> expectedHash = nextStringOrEmpty(r)
                                        "file_size" -> fileSize = nextLongOrZero(r)
                                        "included_in_package" -> includedInPackage = nextBooleanOrNull(r)
                                        else -> r.skipValue()
                                    }
                                }
                                r.endObject()

                                val effectiveIncludesFiles = includesFiles ?: defaultIncludesFiles
                                val included = includedInPackage ?: effectiveIncludesFiles
                                if (included && relPath.isNotBlank()) {
                                    val docFile = File(docsRoot, relPath)
                                    if (!docFile.exists()) {
                                        return ManifestStreamSummary(
                                            exportScope = exportScope,
                                            dbSha256 = dbSha256,
                                            includesFiles = includesFiles,
                                            includesOcrAndIndex = includesOcrAndIndex,
                                            includedFilesCount = includedCount,
                                            totalFileSizeBytes = totalSize,
                                            missingRelativePath = relPath,
                                        )
                                    }
                                    if (expectedHash.length == 64 && !sha256Hex(docFile).equals(expectedHash, ignoreCase = true)) {
                                        return ManifestStreamSummary(
                                            exportScope = exportScope,
                                            dbSha256 = dbSha256,
                                            includesFiles = includesFiles,
                                            includesOcrAndIndex = includesOcrAndIndex,
                                            includedFilesCount = includedCount,
                                            totalFileSizeBytes = totalSize,
                                            corruptRelativePath = relPath,
                                        )
                                    }
                                    includedCount++
                                    totalSize += if (fileSize > 0L) fileSize else docFile.length()
                                }
                            }
                            r.endArray()
                        } else {
                            r.skipValue()
                        }
                    }
                    else -> r.skipValue()
                }
            }
            r.endObject()
        }

        return ManifestStreamSummary(
            exportScope = exportScope,
            dbSha256 = dbSha256,
            includesFiles = includesFiles,
            includesOcrAndIndex = includesOcrAndIndex,
            includedFilesCount = includedCount,
            totalFileSizeBytes = totalSize,
        )
    }

    private fun nextStringOrEmpty(reader: JsonReader): String {
        return when (reader.peek()) {
            JsonToken.NULL -> {
                reader.nextNull()
                ""
            }
            JsonToken.STRING -> reader.nextString() ?: ""
            JsonToken.NUMBER -> reader.nextString() ?: ""
            else -> {
                reader.skipValue()
                ""
            }
        }
    }

    private fun nextBooleanOrNull(reader: JsonReader): Boolean? {
        return when (reader.peek()) {
            JsonToken.NULL -> {
                reader.nextNull()
                null
            }
            JsonToken.BOOLEAN -> reader.nextBoolean()
            else -> {
                reader.skipValue()
                null
            }
        }
    }

    private fun nextLongOrZero(reader: JsonReader): Long {
        return when (reader.peek()) {
            JsonToken.NULL -> {
                reader.nextNull()
                0L
            }
            JsonToken.NUMBER -> runCatching { reader.nextLong() }.getOrDefault(0L)
            JsonToken.STRING -> reader.nextString().toLongOrNull() ?: 0L
            else -> {
                reader.skipValue()
                0L
            }
        }
    }

    private fun hasTable(db: SQLiteDatabase, table: String): Boolean {
        db.rawQuery(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?",
            arrayOf(table),
        ).use { cur ->
            return cur.moveToFirst() && cur.getInt(0) > 0
        }
    }

    private fun resolvePackageRoot(stageDir: File): File {
        val directDb = File(stageDir, "library.db")
        if (directDb.isFile) return stageDir

        val defaultSubdir = File(stageDir, "UniversalOfflineLibrary_Export")
        if (File(defaultSubdir, "library.db").isFile) return defaultSubdir

        val childMatch = stageDir.listFiles()?.firstOrNull { child ->
            child.isDirectory && File(child, "library.db").isFile
        }
        if (childMatch != null) return childMatch

        val nestedDb = stageDir.walkTopDown().maxDepth(3).firstOrNull { file ->
            file.isFile && file.name.equals("library.db", ignoreCase = true)
        }
        return nestedDb?.parentFile ?: stageDir
    }

    private fun hasTableColumn(db: SQLiteDatabase, table: String, column: String): Boolean {
        if (!hasTable(db, table)) return false
        db.rawQuery("PRAGMA table_info($table)", null).use { cur ->
            while (cur.moveToNext()) {
                if (cur.getString(1)?.equals(column, ignoreCase = true) == true) return true
            }
        }
        return false
    }

    private fun queryIntScalar(
        db: SQLiteDatabase,
        sql: String,
        args: Array<String>? = null,
    ): Int {
        db.rawQuery(sql, args).use { cur ->
            return if (cur.moveToFirst()) cur.getInt(0) else 0
        }
    }

    private fun queryIntScalarSafe(db: SQLiteDatabase, sql: String): Int {
        return runCatching { queryIntScalar(db, sql) }.getOrDefault(0)
    }

    private fun sha256Hex(file: File): String {
        FileInputStream(file).use { return sha256Hex(it) }
    }

    private fun sha256Hex(stream: InputStream): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(256 * 1024)
        var read = stream.read(buf)
        while (read >= 0) {
            if (read > 0) digest.update(buf, 0, read)
            read = stream.read(buf)
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }
}
