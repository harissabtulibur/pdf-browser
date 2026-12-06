package com.uol.library.data

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteStatement
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.util.JsonReader
import android.util.JsonToken
import androidx.documentfile.provider.DocumentFile
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.io.InputStreamReader
import java.security.MessageDigest
import java.util.ArrayDeque
import java.util.Locale
import java.util.UUID
import java.util.zip.ZipInputStream

enum class UolImportMode {
    NEW_LIBRARY,
    MERGE,
    NEW_DATABASE,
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

data class SafScanReport(
    val scannedFiles: Int,
    val registeredNewCount: Int,
    val skippedExistingCount: Int,
    val failedCount: Int,
    val message: String,
)

data class DirectDbInspection(
    val sourceUri: String,
    val sourceFileName: String,
    val fileSizeBytes: Long,
    val valid: Boolean,
    val errorMessage: String? = null,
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

    fun recoverFailedImportIfNeeded(profileManager: AndroidDatabaseProfileManager? = null): String? {
        if (!journalFile.exists()) return null
        return runCatching {
            val raw = journalFile.readText(Charsets.UTF_8)
            val json = JSONObject(raw)
            val state = json.optString("state", "")
            val backupPath = json.optString("backup_path", "")
            val targetDbFileName = json.optString("target_db_file_name", "")
            val previousProfileId = json.optString("previous_profile_id", "")
            val createdProfileId = json.optString("created_profile_id", "")

            if (state == "IN_PROGRESS") {
                if (createdProfileId.isNotBlank() && profileManager != null) {
                    profileManager.deleteProfile(createdProfileId)
                    val restored = if (previousProfileId.isNotBlank()) {
                        profileManager.switchActiveProfile(previousProfileId)
                    } else {
                        profileManager.getActiveProfile()
                    }
                    if (restored != null) {
                        repository.switchDatabaseFile(restored.dbFileName)
                    }
                    journalFile.delete()
                    return@runCatching "Pemulihan otomatis: database baru yang terputus saat impor dibatalkan."
                }
                if (backupPath.isNotBlank()) {
                    val backupFile = File(backupPath)
                    if (backupFile.exists()) {
                        if (targetDbFileName.isNotBlank()) {
                            repository.switchDatabaseFile(targetDbFileName)
                        }
                        deleteDbWithWal(repository.dbFile)
                        repository.dbFile.parentFile?.mkdirs()
                        backupFile.copyTo(repository.dbFile, overwrite = true)
                        repository.invalidateSchemaCache()
                        journalFile.delete()
                        return@runCatching "Pemulihan otomatis: database dikembalikan ke backup sebelum impor yang terputus."
                    }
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
                    integrityOk = runCatching {
                        db.rawQuery("PRAGMA quick_check(1);", null).use { cur ->
                            cur.moveToFirst() && cur.getString(0)?.equals("ok", ignoreCase = true) == true
                        }
                    }.getOrElse { err ->
                        val msg = (err.message ?: "").lowercase()
                        if (msg.contains("fts5") || msg.contains("no such module")) {
                            hasTable(db, "documents")
                        } else {
                            false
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

    fun inspectDirectDbUri(
        uri: Uri,
        sourceFileName: String,
    ): DirectDbInspection {
        val reportedSize = runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { cur ->
                if (cur.moveToFirst()) {
                    val idx = cur.getColumnIndex(OpenableColumns.SIZE)
                    if (idx >= 0 && !cur.isNull(idx)) cur.getLong(idx).coerceAtLeast(0L) else 0L
                } else {
                    0L
                }
            } ?: 0L
        }.getOrDefault(0L)

        val header = ByteArray(16)
        val bytesRead = runCatching {
            context.contentResolver.openInputStream(uri)?.use { input ->
                var total = 0
                while (total < 16) {
                    val r = input.read(header, total, 16 - total)
                    if (r < 0) break
                    total += r
                }
                total
            } ?: -1
        }.getOrDefault(-1)

        if (bytesRead < 16) {
            return DirectDbInspection(
                sourceUri = uri.toString(),
                sourceFileName = sourceFileName,
                fileSizeBytes = reportedSize,
                valid = false,
                errorMessage = "Tidak dapat membaca header berkas database (.db) dari Android Storage.",
            )
        }
        val expectedMagic = "SQLite format 3\u0000".toByteArray(Charsets.US_ASCII)
        val isSqlite = header.contentEquals(expectedMagic)
        return if (isSqlite) {
            DirectDbInspection(
                sourceUri = uri.toString(),
                sourceFileName = sourceFileName,
                fileSizeBytes = reportedSize,
                valid = true,
            )
        } else {
            DirectDbInspection(
                sourceUri = uri.toString(),
                sourceFileName = sourceFileName,
                fileSizeBytes = reportedSize,
                valid = false,
                errorMessage = "Berkas '$sourceFileName' bukan file database SQLite (.db) yang valid.",
            )
        }
    }

    fun executeDirectDbImport(
        uri: Uri,
        sourceFileName: String,
        mode: UolImportMode,
        safTreeUri: Uri?,
        runFastRelink: Boolean = false,
        profileManager: AndroidDatabaseProfileManager? = null,
        newDatabaseName: String? = null,
        onProgress: (Float, String) -> Unit = { _, _ -> },
    ): UolBackupImportReport {
        val startedMs = System.currentTimeMillis()
        val preservedTheme = runCatching { repository.getSetting("app_theme", "system") }.getOrDefault("system")
        val preservedSyncReader = runCatching { repository.getSetting("sync_reader_theme", "true") }.getOrDefault("true")
        val preservedReaderTheme = runCatching { repository.getSetting("reader_theme", "light") }.getOrDefault("light")
        val preservedOcrLang = runCatching { repository.getSetting("ocr_language", "ind+eng") }.getOrDefault("ind+eng")
        val effectiveSafUriStr = safTreeUri?.toString()
            ?: runCatching { repository.getSetting("android_saf_tree_uri", "") }.getOrDefault("").ifBlank { null }
        val effectiveSafUri = effectiveSafUriStr?.let { runCatching { Uri.parse(it) }.getOrNull() }

        var createdProfile: AndroidDatabaseProfile? = null
        var previousProfileId = ""
        var backupFile: File? = null

        onProgress(0.05f, "Menyiapkan profil database tujuan...")
        repository.checkpointWal()

        if (mode == UolImportMode.NEW_DATABASE && profileManager != null) {
            previousProfileId = profileManager.getActiveProfile().id
            val desiredName = newDatabaseName?.trim()?.takeIf { it.isNotBlank() }
                ?: sourceFileName.substringBeforeLast('.').ifBlank { "Database Impor" }
            createdProfile = profileManager.createAndActivateProfile(desiredName)
            repository.switchDatabaseFile(createdProfile.dbFileName)
            writeJournal(
                state = "IN_PROGRESS",
                backupPath = "",
                targetDbFileName = repository.getActiveDbFileName(),
                previousProfileId = previousProfileId,
                createdProfileId = createdProfile.id,
            )
        } else {
            val backupDir = File(context.filesDir, "backups").apply { mkdirs() }
            backupFile = if (repository.dbFile.exists()) {
                File(backupDir, "library_before_db_${System.currentTimeMillis()}.db").also { dst ->
                    repository.dbFile.copyTo(dst, overwrite = true)
                }
            } else {
                null
            }
            writeJournal(
                state = "IN_PROGRESS",
                backupPath = backupFile?.absolutePath ?: "",
                targetDbFileName = repository.getActiveDbFileName(),
            )
        }

        val tempStreamDir = repository.dbFile.parentFile?.apply { mkdirs() } ?: context.filesDir
        val tempDbFile = File(tempStreamDir, ".direct_db_${UUID.randomUUID().toString().take(8)}.tmp")

        return try {
            onProgress(0.12f, "Menyalin $sourceFileName langsung ke penyimpanan aplikasi...")
            val input = context.contentResolver.openInputStream(uri)
                ?: throw IllegalStateException("Tidak dapat membuka file '$sourceFileName' dari Android Storage.")

            var totalCopied = 0L
            var lastReportBytes = 0L
            val copyBuf = ByteArray(512 * 1024)
            val expectedMagic = "SQLite format 3\u0000".toByteArray(Charsets.US_ASCII)
            var checkedHeader = false
            input.use { rawIn ->
                FileOutputStream(tempDbFile).buffered(512 * 1024).use { out ->
                    while (true) {
                        val read = rawIn.read(copyBuf)
                        if (read < 0) break
                        if (read > 0) {
                            if (!checkedHeader) {
                                if (read < 16 || !copyBuf.copyOfRange(0, 16).contentEquals(expectedMagic)) {
                                    throw IllegalStateException("File '$sourceFileName' bukan file database SQLite (.db) yang valid.")
                                }
                                checkedHeader = true
                            }
                            out.write(copyBuf, 0, read)
                            totalCopied += read
                            if (totalCopied - lastReportBytes >= 8L * 1024L * 1024L) {
                                lastReportBytes = totalCopied
                                val mb = totalCopied / (1024L * 1024L)
                                onProgress(0.45f, "Menyalin database ($mb MB)...")
                            }
                        }
                    }
                }
            }
            if (!checkedHeader || tempDbFile.length() < 4096L) {
                throw IllegalStateException("File database terlalu kecil atau kosong.")
            }

            var docsImported = 0
            var docsSkipped = 0
            var foldersImported = 0
            var pagesImported = 0
            var ocrPreserved = 0
            var chunksImported = 0
            var bookmarksImported = 0
            var notesImported = 0
            var historyImported = 0

            val existingDocCount = if (mode == UolImportMode.MERGE && repository.dbFile.exists()) {
                runCatching {
                    repository.openReadableDatabase().use { db ->
                        queryIntScalarSafe(db, "SELECT COUNT(*) FROM documents")
                    }
                }.getOrDefault(0)
            } else {
                0
            }
            val useDirectSwap = (mode == UolImportMode.NEW_LIBRARY || mode == UolImportMode.NEW_DATABASE) || existingDocCount == 0

            if (useDirectSwap) {
                onProgress(0.62f, "Memasang database SQLite secara instan...")
                deleteDbWithWal(repository.dbFile)
                repository.dbFile.parentFile?.mkdirs()
                if (!tempDbFile.renameTo(repository.dbFile)) {
                    tempDbFile.copyTo(repository.dbFile, overwrite = true)
                    runCatching { tempDbFile.delete() }
                }
                repository.invalidateSchemaCache()

                onProgress(0.75f, "Memverifikasi tabel & indeks pencarian...")
                repository.openWritableDatabase().use { db ->
                    if (!hasTable(db, "documents")) {
                        throw IllegalStateException("Database tidak memiliki tabel 'documents' Universal Offline Library.")
                    }
                    db.beginTransaction()
                    try {
                        db.execSQL("DELETE FROM settings WHERE key = 'active_library_root'")
                        if (!effectiveSafUriStr.isNullOrBlank()) {
                            db.execSQL(
                                "INSERT INTO settings (key, value) VALUES ('android_saf_tree_uri', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                                arrayOf<Any>(effectiveSafUriStr),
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
                        db.execSQL("UPDATE documents SET relative_path = replace(relative_path, '\\', '/') WHERE instr(relative_path, '\\') > 0")
                        db.execSQL("UPDATE folders SET relative_path = replace(relative_path, '\\', '/') WHERE instr(relative_path, '\\') > 0")
                        repository.rebuildFtsIndexes(db)

                        docsImported = queryIntScalar(db, "SELECT COUNT(*) FROM documents")
                        foldersImported = queryIntScalarSafe(db, "SELECT COUNT(*) FROM folders")
                        pagesImported = queryIntScalarSafe(db, "SELECT COUNT(*) FROM pages")
                        ocrPreserved = queryIntScalarSafe(
                            db,
                            "SELECT COUNT(*) FROM pages WHERE ocr_status IN ('DONE', 'COMPLETED')",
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
                onProgress(0.62f, "Menggabungkan isi .db ke database aktif...")
                val srcDb = SQLiteDatabase.openDatabase(
                    tempDbFile.absolutePath,
                    null,
                    SQLiteDatabase.OPEN_READONLY or SQLiteDatabase.NO_LOCALIZED_COLLATORS,
                )
                try {
                    if (!hasTable(srcDb, "documents")) {
                        throw IllegalStateException("Database tidak memiliki tabel 'documents' Universal Offline Library.")
                    }
                    repository.openWritableDatabase().use { dstDb ->
                        dstDb.beginTransaction()
                        try {
                            if (!effectiveSafUriStr.isNullOrBlank()) {
                                dstDb.execSQL(
                                    "INSERT INTO settings (key, value) VALUES ('android_saf_tree_uri', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                                    arrayOf<Any>(effectiveSafUriStr),
                                )
                            }
                            val folderIdMap = mergeFoldersTx(srcDb, dstDb)
                            foldersImported = folderIdMap.size
                            val docStats = mergeDocumentsAndContentTx(srcDb, dstDb, folderIdMap) { subFrac, msg ->
                                onProgress(0.64f + subFrac * 0.22f, msg)
                            }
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
                    runCatching { tempDbFile.delete() }
                }
            }

            val relinkReport = if (runFastRelink && effectiveSafUri != null) {
                relinkDocuments(effectiveSafUri, fastMode = true) { subFrac, msg ->
                    onProgress(0.86f + subFrac * 0.10f, msg)
                }
            } else {
                null
            }

            onProgress(0.97f, "Menyelesaikan pemuatan database...")
            repository.checkpointWal()
            clearJournal()
            val elapsedSec = ((System.currentTimeMillis() - startedMs) / 1000.0).coerceAtLeast(0.1)
            val elapsedLabel = String.format(Locale.US, "%.1f", elapsedSec)

            UolBackupImportReport(
                ok = true,
                mode = mode,
                exportScope = "sqlite_db",
                documentsImported = docsImported,
                documentsMergedSkipped = docsSkipped,
                foldersImported = foldersImported,
                pagesImported = pagesImported,
                ocrPagesPreserved = ocrPreserved,
                chunksImported = chunksImported,
                bookmarksImported = bookmarksImported,
                notesImported = notesImported,
                historyImported = historyImported,
                filesExtractedToSaf = 0,
                filesLinked = relinkReport?.linkedCount ?: 0,
                filesMissing = relinkReport?.missingCount ?: 0,
                backupPath = backupFile?.absolutePath,
                message = buildString {
                    if (createdProfile != null) {
                        append("Database '${createdProfile.name}' dimuat instan dalam ${elapsedLabel} dtk: ")
                    } else {
                        append("Database .db dimuat instan dalam ${elapsedLabel} dtk: ")
                    }
                    append("$docsImported dokumen, $ocrPreserved halaman OCR, $chunksImported chunk indeks pencarian siap dicari.")
                    if (relinkReport != null) {
                        append(" Tertaut: ${relinkReport.linkedCount}, belum ditemukan: ${relinkReport.missingCount}.")
                    } else if (effectiveSafUri != null) {
                        append(" File PDF/EPUB akan ditautkan otomatis saat dibuka dari folder SAF terpilih.")
                    } else {
                        append(" Pilih Folder SAF kapan saja untuk membuka file PDF/EPUB.")
                    }
                },
            )
        } catch (ex: Throwable) {
            runCatching { tempDbFile.delete() }
            if (createdProfile != null && profileManager != null) {
                runCatching {
                    profileManager.deleteProfile(createdProfile.id)
                    val restored = if (previousProfileId.isNotBlank()) {
                        profileManager.switchActiveProfile(previousProfileId)
                    } else {
                        profileManager.getActiveProfile()
                    }
                    if (restored != null) {
                        repository.switchDatabaseFile(restored.dbFileName)
                    }
                }
            } else if (backupFile != null && backupFile.exists()) {
                runCatching {
                    deleteDbWithWal(repository.dbFile)
                    repository.dbFile.parentFile?.mkdirs()
                    backupFile.copyTo(repository.dbFile, overwrite = true)
                    repository.invalidateSchemaCache()
                }
            }
            clearJournal()
            UolBackupImportReport(
                ok = false,
                mode = mode,
                exportScope = "sqlite_db",
                backupPath = backupFile?.absolutePath,
                message = "Gagal memuat file .db: ${ex.message ?: ex.javaClass.simpleName}",
            )
        }
    }

    fun executeImport(
        inspection: UolBackupInspection,
        mode: UolImportMode,
        safTreeUri: Uri?,
        profileManager: AndroidDatabaseProfileManager? = null,
        newDatabaseName: String? = null,
        autoRelink: Boolean = false,
        fastRelinkMode: Boolean = true,
        onProgress: (Float, String) -> Unit = { _, _ -> },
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

        // Preserve current local Android theme/OCR preferences before any DB switch or swap
        val preservedTheme = runCatching { repository.getSetting("app_theme", "system") }.getOrDefault("system")
        val preservedSyncReader = runCatching { repository.getSetting("sync_reader_theme", "true") }.getOrDefault("true")
        val preservedReaderTheme = runCatching { repository.getSetting("reader_theme", "light") }.getOrDefault("light")
        val preservedOcrLang = runCatching { repository.getSetting("ocr_language", "ind+eng") }.getOrDefault("ind+eng")

        var createdProfile: AndroidDatabaseProfile? = null
        var previousProfileId = ""
        var backupFile: File? = null

        onProgress(0.04f, if (mode == UolImportMode.NEW_DATABASE) "Menyiapkan database baru terpisah..." else "Membuat cadangan database lokal sebelum impor...")
        // Flush WAL into active DB before taking backup or switching profile
        repository.checkpointWal()

        if (mode == UolImportMode.NEW_DATABASE && profileManager != null) {
            previousProfileId = profileManager.getActiveProfile().id
            val desiredName = newDatabaseName?.trim()?.takeIf { it.isNotBlank() }
                ?: inspection.libraryName.ifBlank { "Database Impor" }
            createdProfile = profileManager.createAndActivateProfile(desiredName)
            repository.switchDatabaseFile(createdProfile.dbFileName)
            writeJournal(
                state = "IN_PROGRESS",
                backupPath = "",
                targetDbFileName = repository.getActiveDbFileName(),
                previousProfileId = previousProfileId,
                createdProfileId = createdProfile.id,
            )
        } else {
            val backupDir = File(context.filesDir, "backups").apply { mkdirs() }
            backupFile = if (repository.dbFile.exists()) {
                File(backupDir, "library_before_import_${System.currentTimeMillis()}.db").also { dst ->
                    repository.dbFile.copyTo(dst, overwrite = true)
                }
            } else {
                null
            }
            writeJournal(
                state = "IN_PROGRESS",
                backupPath = backupFile?.absolutePath ?: "",
                targetDbFileName = repository.getActiveDbFileName(),
            )
        }

        return try {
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
                onProgress(0.10f, "Menyalin berkas dokumen terpaket...")
                extractedFilesCount = extractPackagedDocuments(
                    packagedDocsRoot = packagedDocsRoot,
                    safTreeUri = safTreeUri,
                    warnings = warnings,
                ) { done, total ->
                    val frac = if (total > 0) 0.10f + (done.toFloat() / total.toFloat()) * 0.18f else 0.18f
                    onProgress(frac, "Menyalin berkas dokumen ($done/$total)...")
                }
            }

            // Fast-path: if user chose MERGE on a completely empty Android DB, swap directly like NEW_LIBRARY
            val existingAndroidDocCount = if (mode == UolImportMode.MERGE && repository.dbFile.exists()) {
                runCatching {
                    repository.openReadableDatabase().use { db ->
                        queryIntScalarSafe(db, "SELECT COUNT(*) FROM documents")
                    }
                }.getOrDefault(0)
            } else {
                0
            }
            val useDirectSwap = (mode == UolImportMode.NEW_LIBRARY || mode == UolImportMode.NEW_DATABASE) || (existingAndroidDocCount == 0)

            if (useDirectSwap) {
                onProgress(0.30f, "Menyalin database ke penyimpanan aplikasi...")
                deleteDbWithWal(repository.dbFile)
                repository.dbFile.parentFile?.mkdirs()
                stagedDbFile.copyTo(repository.dbFile, overwrite = true)
                repository.invalidateSchemaCache()

                onProgress(0.42f, "Menyesuaikan skema & indeks pencarian FTS...")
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
                        onProgress(0.50f, "Memeriksa kesesuaian indeks pencarian FTS...")
                        repository.rebuildFtsIndexes(db)

                        docsImported = queryIntScalar(db, "SELECT COUNT(*) FROM documents")
                        foldersImported = queryIntScalarSafe(db, "SELECT COUNT(*) FROM folders")
                        pagesImported = queryIntScalarSafe(db, "SELECT COUNT(*) FROM pages")
                        ocrPreserved = if (inspection.ocrPageCount > 0) {
                            inspection.ocrPageCount
                        } else {
                            queryIntScalarSafe(
                                db,
                                "SELECT COUNT(*) FROM pages WHERE ocr_status IN ('DONE', 'COMPLETED')",
                            )
                        }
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
                // MERGE into populated existing Android library inside a single atomic transaction
                onProgress(0.30f, "Membuka paket untuk digabungkan dengan koleksi lokal...")
                val srcDb = SQLiteDatabase.openDatabase(
                    stagedDbFile.absolutePath,
                    null,
                    SQLiteDatabase.OPEN_READONLY or SQLiteDatabase.NO_LOCALIZED_COLLATORS,
                )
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

                            onProgress(0.33f, "Menggabungkan struktur folder...")
                            val folderIdMap = mergeFoldersTx(srcDb, dstDb)
                            foldersImported = folderIdMap.size

                            val docStats = mergeDocumentsAndContentTx(srcDb, dstDb, folderIdMap) { subFrac, msg ->
                                onProgress(0.35f + subFrac * 0.20f, msg)
                            }
                            docsImported = docStats.importedDocs
                            docsSkipped = docStats.skippedDuplicates
                            pagesImported = docStats.importedPages
                            ocrPreserved = docStats.ocrPagesPreserved
                            chunksImported = docStats.importedChunks
                            bookmarksImported = docStats.importedBookmarks
                            notesImported = docStats.importedNotes
                            historyImported = docStats.importedHistory

                            onProgress(0.56f, "Memperbarui indeks pencarian FTS...")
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

            // Multi-strategy relink against SAF folder (optional when db_only / db_ocr_index for fast load)
            val shouldRunRelink = (autoRelink || inspection.includesFiles) && safTreeUri != null
            val relinkReport = if (shouldRunRelink) {
                relinkDocuments(safTreeUri, fastMode = fastRelinkMode) { subFrac, msg ->
                    onProgress(0.60f + subFrac * 0.34f, msg)
                }
            } else {
                null
            }

            onProgress(0.95f, "Menyimpan perubahan ke database permanen...")
            // Flush WAL so newly imported data persists directly in library.db across app restarts
            repository.checkpointWal()

            // Post-import verification
            val finalSummary = repository.getDashboardSummary()
            clearJournal()
            runCatching { stageDir.deleteRecursively() }
            onProgress(0.98f, "Impor selesai, memuat ulang daftar koleksi...")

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
                filesLinked = relinkReport?.linkedCount ?: 0,
                filesMissing = relinkReport?.missingCount ?: 0,
                backupPath = backupFile?.absolutePath,
                message = buildString {
                    if (createdProfile != null) {
                        append("Impor selesai ke database baru '${createdProfile.name}': ")
                    } else {
                        append("Impor selesai (${mode.name}): ")
                    }
                    append("$docsImported dokumen diproses, ")
                    append("$ocrPreserved halaman OCR dipertahankan, $bookmarksImported bookmark, ")
                    append("$notesImported catatan.")
                    if (relinkReport != null) {
                        append(" File tertaut: ${relinkReport.linkedCount}, hilang/belum ditautkan: ${relinkReport.missingCount}.")
                    } else {
                        append(" Penautan file massal dilewati agar cepat (file akan ditautkan otomatis saat dibuka atau lewat tombol Relink).")
                    }
                    append(" Total koleksi di database ini: ${finalSummary.totalDocuments} dokumen.")
                },
                warnings = warnings,
            )
        } catch (ex: Throwable) {
            if (createdProfile != null && profileManager != null) {
                runCatching {
                    profileManager.deleteProfile(createdProfile.id)
                    val restored = if (previousProfileId.isNotBlank()) {
                        profileManager.switchActiveProfile(previousProfileId)
                    } else {
                        profileManager.getActiveProfile()
                    }
                    if (restored != null) {
                        repository.switchDatabaseFile(restored.dbFileName)
                    }
                }
            } else if (backupFile != null && backupFile.exists()) {
                // Rollback cleanly to pre-import backup
                runCatching {
                    deleteDbWithWal(repository.dbFile)
                    repository.dbFile.parentFile?.mkdirs()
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
    fun relinkDocuments(
        safTreeUri: Uri?,
        fastMode: Boolean = false,
        onProgress: (Float, String) -> Unit = { _, _ -> },
    ): SafRelinkReport {
        val safFiles = if (safTreeUri != null) {
            onProgress(0.05f, "Memindai folder SAF...")
            collectSafTreeFiles(safTreeUri) { scanned ->
                onProgress(0.15f, "Memindai folder SAF ($scanned berkas PDF/EPUB ditemukan)...")
            }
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
            onProgress(0.50f, "Menandai status berkas katalog...")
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
            onProgress(1.0f, "Status berkas selesai diperbarui ($totalMissing dokumen).")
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
            val totalDocs = queryIntScalar(db, "SELECT COUNT(*) FROM documents").coerceAtLeast(1)
            onProgress(0.25f, "Menautkan $totalDocs dokumen dengan ${safFiles.size} berkas...")
            val upsertLinkStmt: SQLiteStatement = db.compileStatement(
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
            )
            val updateMissingStmt: SQLiteStatement = db.compileStatement(
                "UPDATE documents SET is_missing = ? WHERE id = ?",
            )
            db.beginTransaction()
            try {
                upsertLinkStmt.use { linkStmt ->
                    updateMissingStmt.use { missingStmt ->
                        var processed = 0
                        val safTreeStr = safTreeUri?.toString()
                        db.rawQuery(
                            """
                            SELECT id, relative_path, file_size, COALESCE(file_hash, ''), COALESCE(is_missing, 0)
                            FROM documents
                            ORDER BY id ASC
                            """.trimIndent(),
                            null,
                        ).use { cur ->
                            while (cur.moveToNext()) {
                                processed++
                                if (processed == 1 || processed % 100 == 0 || processed == totalDocs) {
                                    val frac = 0.25f + (processed.toFloat() / totalDocs.toFloat()) * 0.72f
                                    onProgress(frac, "Menautkan dokumen ($processed/$totalDocs)...")
                                }
                                val docId = cur.getLong(0)
                                val relPath = (cur.getString(1) ?: "").replace("\\", "/").trimStart('/')
                                val fileName = relPath.substringAfterLast('/')
                                val expectedSize = cur.getLong(2)
                                val expectedHash = cur.getString(3) ?: ""
                                val currentIsMissing = cur.getInt(4)

                                // Strategy 0: already exists in app internal fallback dir
                                val localCandidate = internalFilesMap[relPath.lowercase()]
                                if (localCandidate != null) {
                                    linkStmt.clearBindings()
                                    linkStmt.bindLong(1, docId)
                                    bindStringOrNull(linkStmt, 2, localCandidate.absolutePath)
                                    bindStringOrNull(linkStmt, 3, safTreeStr)
                                    linkStmt.bindNull(4)
                                    linkStmt.bindString(5, "CACHED")
                                    linkStmt.bindString(6, expectedHash)
                                    linkStmt.bindLong(7, localCandidate.length())
                                    linkStmt.executeInsert()

                                    if (currentIsMissing != 0) {
                                        missingStmt.clearBindings()
                                        missingStmt.bindLong(1, 0L)
                                        missingStmt.bindLong(2, docId)
                                        missingStmt.executeUpdateDelete()
                                    }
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

                                // Strategy 3: SHA-256 file_hash match among same-size files up to 64 MB (skipped in fastMode to keep relink under seconds)
                                if (!fastMode && matchedSaf == null && expectedHash.length == 64 && expectedSize in 1L..(64L * 1024L * 1024L)) {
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
                                    linkStmt.clearBindings()
                                    linkStmt.bindLong(1, docId)
                                    linkStmt.bindNull(2)
                                    bindStringOrNull(linkStmt, 3, safTreeStr)
                                    linkStmt.bindString(4, matchedSaf.uri.toString())
                                    linkStmt.bindString(5, "LINKED")
                                    linkStmt.bindString(6, expectedHash)
                                    linkStmt.bindLong(7, matchedSaf.size)
                                    linkStmt.executeInsert()

                                    if (currentIsMissing != 0) {
                                        missingStmt.clearBindings()
                                        missingStmt.bindLong(1, 0L)
                                        missingStmt.bindLong(2, docId)
                                        missingStmt.executeUpdateDelete()
                                    }
                                    linked++
                                } else {
                                    linkStmt.clearBindings()
                                    linkStmt.bindLong(1, docId)
                                    linkStmt.bindNull(2)
                                    bindStringOrNull(linkStmt, 3, safTreeStr)
                                    linkStmt.bindNull(4)
                                    linkStmt.bindString(5, "MISSING")
                                    linkStmt.bindString(6, expectedHash)
                                    linkStmt.bindLong(7, expectedSize)
                                    linkStmt.executeInsert()

                                    if (currentIsMissing != 1) {
                                        missingStmt.clearBindings()
                                        missingStmt.bindLong(1, 1L)
                                        missingStmt.bindLong(2, docId)
                                        missingStmt.executeUpdateDelete()
                                    }
                                    missing++
                                }
                            }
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

    /**
     * Scans all PDF and EPUB files inside a SAF folder directly into the currently active
     * SQLite database profile using batched transactions (friendly for 4 GB RAM devices).
     */
    fun scanSafTreeIntoActiveDatabase(
        treeUri: Uri,
        ocrLanguage: String = "ind+eng",
        onProgress: (Float, String) -> Unit = { _, _ -> },
    ): SafScanReport {
        onProgress(0.03f, "Memindai folder Android (SAF)...")
        val safFiles = collectSafTreeFiles(treeUri) { scanned ->
            onProgress(0.14f, "Memindai folder SAF ($scanned berkas PDF/EPUB ditemukan)...")
        }
        val treeUriStr = treeUri.toString()
        repository.setSetting("android_saf_tree_uri", treeUriStr)

        if (safFiles.isEmpty()) {
            onProgress(1.0f, "Tidak ada berkas PDF/EPUB di folder tersebut.")
            return SafScanReport(
                scannedFiles = 0,
                registeredNewCount = 0,
                skippedExistingCount = 0,
                failedCount = 0,
                message = "Tidak ada berkas PDF atau EPUB yang ditemukan di folder tersebut.",
            )
        }

        val total = safFiles.size
        var registeredNew = 0
        var skippedExisting = 0
        var failed = 0

        onProgress(0.18f, "Mendaftarkan $total berkas ke database aktif...")
        repository.openWritableDatabase().use { db ->
            val existingRelSet = HashSet<String>(total * 2)
            db.rawQuery("SELECT lower(relative_path) FROM documents", null).use { cur ->
                while (cur.moveToNext()) {
                    val rel = cur.getString(0)?.replace("\\", "/")?.trimStart('/')
                    if (!rel.isNullOrBlank()) existingRelSet.add(rel)
                }
            }

            val folderCache = HashMap<String, Long>()
            db.rawQuery("SELECT id, relative_path FROM folders", null).use { cur ->
                while (cur.moveToNext()) {
                    val fRel = cur.getString(1)?.replace("\\", "/")?.trim('/') ?: continue
                    if (fRel.isNotBlank()) folderCache[fRel.lowercase()] = cur.getLong(0)
                }
            }

            val hasFileNameCol = hasTableColumn(db, "documents", "file_name")
            val hasLegacyPageNumOnJobs = hasTableColumn(db, "ocr_jobs", "page_number")

            val insertPageStmt: SQLiteStatement = db.compileStatement(
                """
                INSERT OR IGNORE INTO pages (document_id, page_number, extraction_status, ocr_status, is_ocr_candidate)
                VALUES (?, ?, 'NO_TEXT', 'PENDING', 1)
                """.trimIndent(),
            )
            val insertOcrJobStmt: SQLiteStatement = if (hasLegacyPageNumOnJobs) {
                db.compileStatement(
                    """
                    INSERT OR IGNORE INTO ocr_jobs (document_id, page_id, page_number, status, language)
                    VALUES (?, ?, ?, 'PENDING', ?)
                    """.trimIndent(),
                )
            } else {
                db.compileStatement(
                    """
                    INSERT OR IGNORE INTO ocr_jobs (document_id, page_id, status, language)
                    VALUES (?, ?, 'PENDING', ?)
                    """.trimIndent(),
                )
            }

            try {
                val batchSize = 25
                var idx = 0
                while (idx < total) {
                    val batchEnd = (idx + batchSize).coerceAtMost(total)
                    db.beginTransaction()
                    try {
                        for (i in idx until batchEnd) {
                            val item = safFiles[i]
                            val normRel = item.relativePath.replace("\\", "/").trimStart('/')
                            if (normRel.isBlank()) {
                                failed++
                                continue
                            }
                            if (existingRelSet.contains(normRel.lowercase())) {
                                skippedExisting++
                                continue
                            }

                            val isEpub = item.fileName.endsWith(".epub", ignoreCase = true)
                            val format = if (isEpub) "EPUB" else "PDF"
                            val safeTotalPages = if (isEpub) {
                                0
                            } else {
                                runCatching {
                                    context.contentResolver.openFileDescriptor(item.uri, "r")?.use { pfd ->
                                        PdfRenderer(pfd).use { it.pageCount.coerceAtLeast(1) }
                                    } ?: 1
                                }.getOrDefault(1)
                            }

                            val parentRel = normRel.substringBeforeLast('/', "").trim('/')
                            val folderId = ensureFolderHierarchyTx(db, folderCache, parentRel)
                            val title = item.fileName.substringBeforeLast('.').ifBlank { item.fileName }

                            val values = ContentValues().apply {
                                if (folderId != null) put("folder_id", folderId) else putNull("folder_id")
                                put("title", title)
                                put("author", "Dokumen Lokal Android")
                                put("format", format)
                                put("relative_path", normRel)
                                put("file_hash", "")
                                put("file_size", item.size)
                                put("total_pages", safeTotalPages)
                                put("total_sections", 0)
                                put("pending_pages", safeTotalPages)
                                put("indexing_status", if (isEpub) "COMPLETED" else "OCR_PENDING")
                                put("job_status", if (isEpub) "COMPLETED" else "QUEUED")
                                put("ocr_status", if (isEpub) "NOT_NEEDED" else "PENDING")
                                put("is_missing", 0)
                                put(
                                    "indexing_message",
                                    if (isEpub) {
                                        "EPUB lokal siap dibaca offline."
                                    } else {
                                        "$safeTotalPages halaman siap untuk OCR offline."
                                    },
                                )
                            }
                            if (hasFileNameCol) {
                                values.put("file_name", item.fileName)
                            }

                            val newDocId = db.insertOrThrow("documents", null, values)
                            existingRelSet.add(normRel.lowercase())

                            repository.upsertAndroidLinkTx(
                                db = db,
                                documentId = newDocId,
                                localCachePath = null,
                                safTreeUri = treeUriStr,
                                safDocUri = item.uri.toString(),
                                linkStatus = "LINKED",
                                fileHash = "",
                                fileSize = item.size,
                            )

                            if (!isEpub && safeTotalPages > 0) {
                                for (pageNum in 1..safeTotalPages) {
                                    insertPageStmt.clearBindings()
                                    insertPageStmt.bindLong(1, newDocId)
                                    insertPageStmt.bindLong(2, pageNum.toLong())
                                    insertPageStmt.executeInsert()
                                }
                                db.rawQuery(
                                    "SELECT id, page_number FROM pages WHERE document_id = ? ORDER BY page_number ASC",
                                    arrayOf(newDocId.toString()),
                                ).use { pCur ->
                                    while (pCur.moveToNext()) {
                                        val pageId = pCur.getLong(0)
                                        val pNum = pCur.getInt(1)
                                        insertOcrJobStmt.clearBindings()
                                        insertOcrJobStmt.bindLong(1, newDocId)
                                        insertOcrJobStmt.bindLong(2, pageId)
                                        if (hasLegacyPageNumOnJobs) {
                                            insertOcrJobStmt.bindLong(3, pNum.toLong())
                                            insertOcrJobStmt.bindString(4, ocrLanguage)
                                        } else {
                                            insertOcrJobStmt.bindString(3, ocrLanguage)
                                        }
                                        insertOcrJobStmt.executeInsert()
                                    }
                                }
                            }
                            registeredNew++
                        }
                        db.setTransactionSuccessful()
                    } finally {
                        db.endTransaction()
                    }

                    idx = batchEnd
                    val frac = 0.18f + (idx.toFloat() / total.toFloat()) * 0.74f
                    onProgress(frac, "Memindai berkas ($idx/$total) · $registeredNew baru...")
                }

                onProgress(0.94f, "Membangun indeks pencarian FTS...")
                db.beginTransaction()
                try {
                    repository.rebuildFtsIndexes(db)
                    db.setTransactionSuccessful()
                } finally {
                    db.endTransaction()
                }
            } finally {
                insertPageStmt.close()
                insertOcrJobStmt.close()
            }
        }

        onProgress(0.98f, "Menyimpan perubahan ke database permanen...")
        repository.checkpointWal()
        onProgress(1.0f, "Selesai: $registeredNew dokumen baru didaftarkan.")

        return SafScanReport(
            scannedFiles = total,
            registeredNewCount = registeredNew,
            skippedExistingCount = skippedExisting,
            failedCount = failed,
            message = "Scan folder selesai: $registeredNew dokumen baru ditambahkan ke database aktif ($skippedExisting sudah ada).",
        )
    }

    private fun ensureFolderHierarchyTx(
        db: SQLiteDatabase,
        cache: MutableMap<String, Long>,
        relativeFolderPath: String,
    ): Long? {
        val cleaned = relativeFolderPath.replace("\\", "/").trim('/')
        if (cleaned.isBlank()) return null
        val key = cleaned.lowercase()
        cache[key]?.let { return it }

        val segments = cleaned.split('/').filter { it.isNotBlank() }
        var parentId: Long? = null
        var runningPath = ""
        for (segment in segments) {
            runningPath = if (runningPath.isEmpty()) segment else "$runningPath/$segment"
            val rKey = runningPath.lowercase()
            val cachedId = cache[rKey]
            if (cachedId != null) {
                parentId = cachedId
                continue
            }
            var foundId = -1L
            db.rawQuery("SELECT id FROM folders WHERE relative_path = ?", arrayOf(runningPath)).use { cur ->
                if (cur.moveToFirst()) foundId = cur.getLong(0)
            }
            if (foundId <= 0L) {
                val values = ContentValues().apply {
                    if (parentId != null) put("parent_id", parentId) else putNull("parent_id")
                    put("folder_name", segment)
                    put("relative_path", runningPath)
                }
                foundId = db.insertOrThrow("folders", null, values)
            }
            cache[rKey] = foundId
            parentId = foundId
        }
        return parentId
    }

    private fun extractPackagedDocuments(
        packagedDocsRoot: File,
        safTreeUri: Uri?,
        warnings: MutableList<String>,
        onFileProgress: (done: Int, total: Int) -> Unit = { _, _ -> },
    ): Int {
        val files = packagedDocsRoot.walkTopDown().filter { it.isFile }.toList()
        val total = files.size
        var count = 0
        val rootDoc = safTreeUri?.let { DocumentFile.fromTreeUri(context, it) }
        val canWriteSaf = rootDoc != null && rootDoc.canWrite()
        val internalRoot = File(context.filesDir, "library_documents").apply { mkdirs() }

        files.forEachIndexed { idx, srcFile ->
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
            if ((idx + 1) % 10 == 0 || idx + 1 == total) {
                onFileProgress(idx + 1, total)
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

    private fun collectSafTreeFiles(
        treeUri: Uri,
        onScanProgress: (Int) -> Unit = {},
    ): List<SafIndexedFile> {
        val fastResult = runCatching {
            val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
            val collected = mutableListOf<SafIndexedFile>()
            val queue = ArrayDeque<Pair<String, String>>()
            queue.addLast(rootDocId to "")
            val projection = arrayOf(
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE,
            )
            var lastReported = 0

            while (!queue.isEmpty()) {
                val (parentDocId, prefix) = queue.removeFirst()
                val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
                context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cur ->
                    val idIdx = cur.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                    val nameIdx = cur.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                    val mimeIdx = cur.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_MIME_TYPE)
                    val sizeIdx = cur.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
                    while (cur.moveToNext()) {
                        val docId = cur.getString(idIdx) ?: continue
                        val name = cur.getString(nameIdx) ?: continue
                        val mime = cur.getString(mimeIdx) ?: ""
                        val rel = if (prefix.isEmpty()) name else "$prefix/$name"
                        if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                            queue.addLast(docId to rel)
                        } else if (name.endsWith(".pdf", true) || name.endsWith(".epub", true)) {
                            val size = if (sizeIdx >= 0 && !cur.isNull(sizeIdx)) cur.getLong(sizeIdx).coerceAtLeast(0L) else 0L
                            collected.add(
                                SafIndexedFile(
                                    uri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId),
                                    relativePath = rel.replace("\\", "/"),
                                    fileName = name,
                                    size = size,
                                ),
                            )
                            if (collected.size - lastReported >= 150) {
                                lastReported = collected.size
                                onScanProgress(lastReported)
                            }
                        }
                    }
                }
            }
            if (collected.size > lastReported) {
                onScanProgress(collected.size)
            }
            collected
        }.getOrNull()

        if (fastResult != null) return fastResult

        // Fallback to DocumentFile for non-standard SAF providers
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
        onProgress: (Float, String) -> Unit = { _, _ -> },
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

        val existingByHash = mutableMapOf<String, Long>()
        val existingByRel = mutableMapOf<String, Long>()
        dstDb.rawQuery("SELECT id, COALESCE(file_hash, ''), relative_path FROM documents", null).use { cur ->
            while (cur.moveToNext()) {
                val id = cur.getLong(0)
                val h = cur.getString(1) ?: ""
                val r = (cur.getString(2) ?: "").replace("\\", "/").trimStart('/')
                if (h.length >= 16) existingByHash.putIfAbsent(h, id)
                if (r.isNotBlank()) existingByRel.putIfAbsent(r, id)
            }
        }

        val hasFolderCol = hasTableColumn(srcDb, "documents", "folder_id")
        val hasHashCol = hasTableColumn(srcDb, "documents", "file_hash")
        val hasSizeCol = hasTableColumn(srcDb, "documents", "file_size")
        val hasSectionsCol = hasTableColumn(srcDb, "documents", "total_sections")
        val dstHasFileName = hasTableColumn(dstDb, "documents", "file_name")

        onProgress(0.15f, "Menggabungkan metadata dokumen...")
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

                val existingId = (if (fileHash.length >= 16) existingByHash[fileHash] else null)
                    ?: existingByRel[relPath]
                    ?: -1L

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
                    if (dstHasFileName) {
                        values.put("file_name", relPath.substringAfterLast('/'))
                    }
                    val newDocId = dstDb.insertOrThrow("documents", null, values)
                    docIdMap[oldDocId] = newDocId
                    if (fileHash.length >= 16) existingByHash[fileHash] = newDocId
                    if (relPath.isNotBlank()) existingByRel[relPath] = newDocId
                    mergedNewDocIds.add(oldDocId)
                    importedDocs++
                    if (importedDocs % 250 == 0) {
                        onProgress(0.30f, "Menggabungkan dokumen ($importedDocs)...")
                    }
                }
            }
        }

        if (hasTable(srcDb, "chapters")) {
            srcDb.rawQuery(
                "SELECT id, document_id, title, subchapter_title, section_order, start_page, end_page, section_identifier FROM chapters ORDER BY id ASC",
                null,
            ).use { cur ->
                val stmt: SQLiteStatement = dstDb.compileStatement(
                    "INSERT INTO chapters (document_id, title, subchapter_title, section_order, start_page, end_page, section_identifier) VALUES (?, ?, ?, ?, ?, ?, ?)",
                )
                stmt.use {
                    while (cur.moveToNext()) {
                        val oldId = cur.getLong(0)
                        val oldDocId = cur.getLong(1)
                        if (!mergedNewDocIds.contains(oldDocId)) continue
                        val newDocId = docIdMap[oldDocId] ?: continue
                        stmt.clearBindings()
                        stmt.bindLong(1, newDocId)
                        bindStringOrNull(stmt, 2, cur.getString(2) ?: "")
                        bindStringOrNull(stmt, 3, cur.getString(3))
                        stmt.bindLong(4, cur.getInt(4).toLong())
                        if (cur.isNull(5)) stmt.bindNull(5) else stmt.bindLong(5, cur.getInt(5).toLong())
                        if (cur.isNull(6)) stmt.bindNull(6) else stmt.bindLong(6, cur.getInt(6).toLong())
                        bindStringOrNull(stmt, 7, cur.getString(7) ?: "")
                        val newChId = stmt.executeInsert()
                        chapterIdMap[oldId] = newChId
                    }
                }
            }
        }

        if (hasTable(srcDb, "pages")) {
            onProgress(0.50f, "Menggabungkan halaman & teks OCR...")
            srcDb.rawQuery(
                "SELECT id, document_id, page_number, extracted_text, ocr_text, extraction_status, ocr_status, error_message FROM pages ORDER BY id ASC",
                null,
            ).use { cur ->
                val stmt: SQLiteStatement = dstDb.compileStatement(
                    "INSERT INTO pages (document_id, page_number, extracted_text, ocr_text, extraction_status, ocr_status, error_message) VALUES (?, ?, ?, ?, ?, ?, ?)",
                )
                stmt.use {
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
                        stmt.clearBindings()
                        stmt.bindLong(1, newDocId)
                        stmt.bindLong(2, cur.getInt(2).toLong())
                        stmt.bindString(3, cur.getString(3) ?: "")
                        stmt.bindString(4, ocrTxt)
                        stmt.bindString(5, cur.getString(5) ?: "TEXT_OK")
                        stmt.bindString(6, ocrSt)
                        bindStringOrNull(stmt, 7, cur.getString(7))
                        val newPageId = stmt.executeInsert()
                        pageIdMap[oldPageId] = newPageId
                        importedPages++
                        if (importedPages % 2000 == 0) {
                            onProgress(0.65f, "Menggabungkan halaman OCR ($importedPages)...")
                        }
                    }
                }
            }
        }

        if (hasTable(srcDb, "content_chunks")) {
            onProgress(0.75f, "Menggabungkan indeks teks pencarian...")
            val hasChId = hasTableColumn(srcDb, "content_chunks", "chapter_id")
            srcDb.rawQuery(
                """
                SELECT document_id, page_id, ${if (hasChId) "chapter_id" else "NULL"}, source_type, chunk_text
                FROM content_chunks
                ORDER BY id ASC
                """.trimIndent(),
                null,
            ).use { cur ->
                val stmt: SQLiteStatement = dstDb.compileStatement(
                    "INSERT INTO content_chunks (document_id, page_id, chapter_id, source_type, chunk_text) VALUES (?, ?, ?, ?, ?)",
                )
                stmt.use {
                    while (cur.moveToNext()) {
                        val oldDocId = cur.getLong(0)
                        if (!mergedNewDocIds.contains(oldDocId)) continue
                        val newDocId = docIdMap[oldDocId] ?: continue
                        val newPageId = if (cur.isNull(1)) null else pageIdMap[cur.getLong(1)]
                        val newChId = if (cur.isNull(2)) null else chapterIdMap[cur.getLong(2)]
                        stmt.clearBindings()
                        stmt.bindLong(1, newDocId)
                        if (newPageId != null) stmt.bindLong(2, newPageId) else stmt.bindNull(2)
                        if (newChId != null) stmt.bindLong(3, newChId) else stmt.bindNull(3)
                        stmt.bindString(4, cur.getString(3) ?: "TEXT")
                        stmt.bindString(5, cur.getString(4) ?: "")
                        stmt.executeInsert()
                        importedChunks++
                        if (importedChunks % 2500 == 0) {
                            onProgress(0.88f, "Menggabungkan indeks teks ($importedChunks)...")
                        }
                    }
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

    private fun writeJournal(
        state: String,
        backupPath: String,
        targetDbFileName: String = repository.getActiveDbFileName(),
        previousProfileId: String = "",
        createdProfileId: String = "",
    ) {
        val json = JSONObject().apply {
            put("state", state)
            put("backup_path", backupPath)
            put("target_db_file_name", targetDbFileName)
            put("previous_profile_id", previousProfileId)
            put("created_profile_id", createdProfileId)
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

    private fun bindStringOrNull(stmt: SQLiteStatement, index: Int, value: String?) {
        if (value == null) stmt.bindNull(index) else stmt.bindString(index, value)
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
