package com.uol.library

import android.content.Intent
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.lifecycle.lifecycleScope
import com.uol.library.data.AndroidBookmarkItem
import com.uol.library.data.AndroidDashboardSummary
import com.uol.library.data.AndroidDocumentItem
import com.uol.library.data.AndroidFolderItem
import com.uol.library.data.AndroidNoteItem
import com.uol.library.data.AndroidReadingHistoryItem
import com.uol.library.data.AndroidSearchResult
import com.uol.library.data.OcrCheckpointRepository
import com.uol.library.data.SafRelinkReport
import com.uol.library.data.UolBackupImportReport
import com.uol.library.data.UolBackupImporter
import com.uol.library.data.UolBackupInspection
import com.uol.library.data.UolImportMode
import com.uol.library.ocr.AndroidOcrCapabilities
import com.uol.library.ocr.AndroidOcrProgress
import com.uol.library.ocr.AndroidOcrRunState
import com.uol.library.ocr.AndroidTesseractOcrEngine
import com.uol.library.reader.AndroidExternalPdfOpenResult
import com.uol.library.reader.ExternalPdfOpener
import com.uol.library.reader.InternalEpubReaderScreen
import com.uol.library.reader.InternalPdfReaderScreen
import com.uol.library.ui.AndroidNavSection
import com.uol.library.ui.LibraryShellScreen
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest

private val UolLightColors = lightColorScheme(
    primary = Color(0xFF0F172A),
    onPrimary = Color(0xFFFFFFFF),
    secondary = Color(0xFF334155),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFE2E8F0),
    onSecondaryContainer = Color(0xFF0F172A),
    background = Color(0xFFF8FAFC),
    onBackground = Color(0xFF0F172A),
    surface = Color(0xFFFFFFFF),
    onSurface = Color(0xFF0F172A),
    surfaceVariant = Color(0xFFF1F5F9),
    onSurfaceVariant = Color(0xFF475569),
    outline = Color(0xFFCBD5E1),
)

private val UolDarkColors = darkColorScheme(
    primary = Color(0xFFF8FAFC),
    onPrimary = Color(0xFF0F172A),
    secondary = Color(0xFF94A3B8),
    onSecondary = Color(0xFF0F172A),
    secondaryContainer = Color(0xFF1E293B),
    onSecondaryContainer = Color(0xFFF1F5F9),
    background = Color(0xFF020617),
    onBackground = Color(0xFFF1F5F9),
    surface = Color(0xFF0F172A),
    onSurface = Color(0xFFF1F5F9),
    surfaceVariant = Color(0xFF1E293B),
    onSurfaceVariant = Color(0xFF94A3B8),
    outline = Color(0xFF334155),
)

private data class ActiveAndroidReaderState(
    val documentId: Long,
    val title: String,
    val format: String,
    val sourcePathOrUri: String,
    val relativePath: String,
    val pageNumber: Int,
    val sectionIdentifier: String?,
)

class MainActivity : ComponentActivity() {

    private lateinit var ocrEngine: AndroidTesseractOcrEngine
    private lateinit var repository: OcrCheckpointRepository
    private lateinit var backupImporter: UolBackupImporter

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        ocrEngine = AndroidTesseractOcrEngine(applicationContext)
        repository = OcrCheckpointRepository(applicationContext)
        backupImporter = UolBackupImporter(applicationContext, repository)
        val docsRootDir = File(filesDir, "library_documents").apply { mkdirs() }

        val resolveLocalPath: (String) -> String = { relPath ->
            File(docsRootDir, relPath.replace("\\", "/").trimStart('/')).absolutePath
        }

        setContent {
            val scope = rememberCoroutineScope()
            var capabilities by remember {
                mutableStateOf(
                    AndroidOcrCapabilities(
                        ready = false,
                        tessdataPath = "",
                        installedLanguages = emptyList(),
                        hasIndonesian = false,
                        hasEnglish = false,
                        missingLanguages = listOf("ind", "eng"),
                    ),
                )
            }
            var summary by remember { mutableStateOf(AndroidDashboardSummary()) }
            var documents by remember { mutableStateOf<List<AndroidDocumentItem>>(emptyList()) }
            var unindexedDocuments by remember { mutableStateOf<List<AndroidDocumentItem>>(emptyList()) }
            var folders by remember { mutableStateOf<List<AndroidFolderItem>>(emptyList()) }
            var bookmarks by remember { mutableStateOf<List<AndroidBookmarkItem>>(emptyList()) }
            var notes by remember { mutableStateOf<List<AndroidNoteItem>>(emptyList()) }
            var readingHistory by remember { mutableStateOf<List<AndroidReadingHistoryItem>>(emptyList()) }
            var ocrLanguage by remember { mutableStateOf("ind+eng") }
            var appThemeMode by remember { mutableStateOf("system") }
            var syncReaderTheme by remember { mutableStateOf(true) }
            var safTreeUriString by remember { mutableStateOf<String?>(null) }

            var activeSection by remember { mutableStateOf(AndroidNavSection.DASHBOARD) }
            var query by remember { mutableStateOf("") }
            var searchResults by remember { mutableStateOf<List<AndroidSearchResult>>(emptyList()) }
            var statusMessage by remember { mutableStateOf<String?>(null) }
            var externalNotice by remember { mutableStateOf<AndroidExternalPdfOpenResult?>(null) }
            var externalNoticeDocId by remember { mutableStateOf<Long?>(null) }
            var activeReader by remember { mutableStateOf<ActiveAndroidReaderState?>(null) }

            var backupInspection by remember { mutableStateOf<UolBackupInspection?>(null) }
            var isInspectingBackup by remember { mutableStateOf(false) }
            var inspectionProgressText by remember { mutableStateOf<String?>(null) }
            var isImportingBackup by remember { mutableStateOf(false) }
            var importReport by remember { mutableStateOf<UolBackupImportReport?>(null) }
            var relinkReport by remember { mutableStateOf<SafRelinkReport?>(null) }
            var searchJob by remember { mutableStateOf<Job?>(null) }

            val ocrProgress by ocrEngine.progress.collectAsState()

            val systemDark = isSystemInDarkTheme()
            val effectiveDark = when (appThemeMode) {
                "dark" -> true
                "light" -> false
                else -> systemDark
            }

            suspend fun refreshAllLibraryState(currentQuery: String = query) {
                withContext(Dispatchers.IO) {
                    val nextSummary = runCatching { repository.getDashboardSummary() }.getOrDefault(AndroidDashboardSummary())
                    val nextDocs = runCatching {
                        repository.listDocuments(onlyUnindexed = false, fallbackResolver = resolveLocalPath)
                    }.getOrDefault(emptyList())
                    val nextUnindexed = nextDocs.filter {
                        it.pendingPages > 0 ||
                            it.failedOcrPages > 0 ||
                            (it.indexingStatus != "COMPLETED" && it.indexingStatus != "TEXT_AVAILABLE")
                    }
                    val nextFolders = runCatching { repository.listFolders() }.getOrDefault(emptyList())
                    val nextBookmarks = runCatching { repository.listBookmarks() }.getOrDefault(emptyList())
                    val nextNotes = runCatching { repository.listNotes() }.getOrDefault(emptyList())
                    val nextHistory = runCatching { repository.listReadingHistory() }.getOrDefault(emptyList())
                    val nextLang = runCatching { repository.getSetting("ocr_language", "ind+eng") }.getOrDefault("ind+eng")
                    val nextTheme = runCatching { repository.getSetting("app_theme", "system") }.getOrDefault("system")
                    val nextSyncReader = runCatching { repository.getSetting("sync_reader_theme", "true") != "false" }.getOrDefault(true)
                    val nextSafUri = runCatching { repository.getSetting("android_saf_tree_uri", "").ifBlank { null } }.getOrNull()
                    val nextResults = if (currentQuery.trim().length >= 2) {
                        runCatching { repository.searchLibrary(currentQuery) }.getOrDefault(emptyList())
                    } else {
                        emptyList()
                    }
                    withContext(Dispatchers.Main) {
                        summary = nextSummary
                        documents = nextDocs
                        unindexedDocuments = nextUnindexed
                        folders = nextFolders
                        bookmarks = nextBookmarks
                        notes = nextNotes
                        readingHistory = nextHistory
                        ocrLanguage = nextLang
                        appThemeMode = nextTheme
                        syncReaderTheme = nextSyncReader
                        safTreeUriString = nextSafUri
                        searchResults = nextResults
                    }
                }
            }

            // Startup tessdata extraction + crash recovery on IO thread so UI renders cleanly
            LaunchedEffect(Unit) {
                runCatching {
                    val (caps, recoveryNotice) = withContext(Dispatchers.IO) {
                        val recNotice = backupImporter.recoverFailedImportIfNeeded()
                        val c = ocrEngine.ensureTessdataExtracted()
                        repository.recoverInterruptedOcrJobs()
                        Pair(c, recNotice)
                    }
                    capabilities = caps
                    if (!recoveryNotice.isNullOrBlank()) {
                        statusMessage = recoveryNotice
                    }
                    refreshAllLibraryState()
                }.onFailure { err ->
                    statusMessage = "Gagal memuat database lokal: ${err.message}"
                }
            }

            val importDocsLauncher = rememberLauncherForActivityResult(
                contract = ActivityResultContracts.OpenMultipleDocuments(),
            ) { uris: List<Uri> ->
                if (uris.isEmpty()) return@rememberLauncherForActivityResult
                scope.launch {
                    statusMessage = "Mengimpor ${uris.size} berkas..."
                    val importedCount = withContext(Dispatchers.IO) {
                        var count = 0
                        for (uri in uris) {
                            runCatching {
                                val displayName = resolveDisplayName(uri)
                                val isEpub = displayName.endsWith(".epub", ignoreCase = true)
                                val safeFileName = sanitizeDocName(displayName, if (isEpub) "epub" else "pdf")
                                val destFile = File(docsRootDir, safeFileName)
                                contentResolver.openInputStream(uri)?.use { input ->
                                    destFile.outputStream().use { output ->
                                        input.copyTo(output)
                                    }
                                } ?: return@runCatching

                                val fileHash = computeSha256Hex(destFile)
                                val pageCount = if (isEpub) {
                                    0
                                } else {
                                    ParcelFileDescriptor.open(
                                        destFile,
                                        ParcelFileDescriptor.MODE_READ_ONLY,
                                    ).use { pfd ->
                                        PdfRenderer(pfd).use { it.pageCount.coerceAtLeast(1) }
                                    }
                                }

                                repository.registerPdfDocument(
                                    title = safeFileName.substringBeforeLast('.'),
                                    fileName = safeFileName,
                                    relativePath = safeFileName,
                                    totalPages = pageCount,
                                    ocrLanguage = ocrLanguage,
                                    fileSize = destFile.length(),
                                    fileHash = fileHash,
                                    localCachePath = destFile.absolutePath,
                                    format = if (isEpub) "EPUB" else "PDF",
                                )
                                count++
                            }
                        }
                        count
                    }
                    refreshAllLibraryState()
                    statusMessage = if (importedCount > 0) {
                        "Berhasil mengimpor $importedCount berkas ke perpustakaan lokal."
                    } else {
                        "Gagal membaca berkas yang dipilih."
                    }
                }
            }

            val pickBackupLauncher = rememberLauncherForActivityResult(
                contract = ActivityResultContracts.OpenDocument(),
            ) { uri: Uri? ->
                if (uri == null) return@rememberLauncherForActivityResult
                scope.launch {
                    isInspectingBackup = true
                    inspectionProgressText = "Membuka berkas paket..."
                    importReport = null
                    relinkReport = null
                    activeSection = AndroidNavSection.IMPORT_BACKUP
                    try {
                        val insp = withContext(Dispatchers.IO) {
                            val fileName = resolveDisplayName(uri)
                            backupImporter.inspectBackupPackage(uri, fileName) { step ->
                                scope.launch(Dispatchers.Main) {
                                    if (isInspectingBackup) {
                                        inspectionProgressText = step
                                    }
                                }
                            }
                        }
                        backupInspection = insp
                        if (!insp.valid) {
                            statusMessage = insp.errorMessage ?: "Paket .uolbackup tidak valid."
                        }
                    } catch (t: Throwable) {
                        val msg = t.message ?: "Gagal membaca paket .uolbackup (${t.javaClass.simpleName})."
                        backupInspection = UolBackupInspection(
                            sourceUri = uri.toString(),
                            sourceFileName = "backup.uolbackup",
                            stagingDirPath = "",
                            stagedDbPath = "",
                            valid = false,
                            errorMessage = msg,
                        )
                        statusMessage = msg
                    } finally {
                        isInspectingBackup = false
                        inspectionProgressText = null
                    }
                }
            }

            val pickSafTreeLauncher = rememberLauncherForActivityResult(
                contract = ActivityResultContracts.OpenDocumentTree(),
            ) { treeUri: Uri? ->
                if (treeUri == null) return@rememberLauncherForActivityResult
                runCatching {
                    contentResolver.takePersistableUriPermission(
                        treeUri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
                    )
                }.onFailure {
                    runCatching {
                        contentResolver.takePersistableUriPermission(
                            treeUri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION,
                        )
                    }
                }
                val uriStr = treeUri.toString()
                safTreeUriString = uriStr
                scope.launch {
                    withContext(Dispatchers.IO) {
                        repository.setSetting("android_saf_tree_uri", uriStr)
                    }
                    if (activeSection != AndroidNavSection.IMPORT_BACKUP || backupInspection == null) {
                        val relink = withContext(Dispatchers.IO) {
                            backupImporter.relinkDocuments(treeUri)
                        }
                        relinkReport = relink
                        refreshAllLibraryState()
                        statusMessage = "Folder SAF ditautkan. ${relink.linkedCount} file cocok, ${relink.missingCount} belum ditemukan."
                    } else {
                        statusMessage = "Folder SAF berhasil dipilih. Anda dapat melanjutkan impor paket."
                    }
                }
            }

            val triggerRelink: () -> Unit = {
                val existingSaf = safTreeUriString?.let { runCatching { Uri.parse(it) }.getOrNull() }
                if (existingSaf == null) {
                    pickSafTreeLauncher.launch(null)
                } else {
                    scope.launch {
                        statusMessage = "Memindai folder SAF untuk menautkan ulang berkas..."
                        val relink = withContext(Dispatchers.IO) {
                            backupImporter.relinkDocuments(existingSaf)
                        }
                        relinkReport = relink
                        refreshAllLibraryState()
                        statusMessage = "Relink selesai: ${relink.linkedCount} berkas tertaut, ${relink.missingCount} belum ditemukan."
                    }
                }
            }

            MaterialTheme(colorScheme = if (effectiveDark) UolDarkColors else UolLightColors) {
                val readerState = activeReader
                if (readerState != null && readerState.format == "EPUB") {
                    InternalEpubReaderScreen(
                        documentId = readerState.documentId,
                        documentTitle = readerState.title,
                        sourcePathOrUri = readerState.sourcePathOrUri,
                        initialSectionIdentifier = readerState.sectionIdentifier,
                        initialChapterIndex = readerState.pageNumber,
                        initialReaderTheme = if (syncReaderTheme) {
                            if (effectiveDark) "dark" else "light"
                        } else {
                            "light"
                        },
                        onClose = {
                            activeReader = null
                            scope.launch { refreshAllLibraryState() }
                        },
                        onChapterChanged = { chapterIdx, totalChapters, secId, chTitle ->
                            scope.launch(Dispatchers.IO) {
                                repository.upsertReadingHistory(
                                    documentId = readerState.documentId,
                                    lastPage = chapterIdx,
                                    totalPages = totalChapters,
                                    lastSectionIdentifier = secId,
                                    lastChapterTitle = chTitle,
                                )
                            }
                        },
                        onAddBookmark = { chapterIdx, secId, label ->
                            scope.launch {
                                withContext(Dispatchers.IO) {
                                    repository.addBookmark(readerState.documentId, chapterIdx, label, secId)
                                }
                                refreshAllLibraryState()
                                statusMessage = "Bookmark bab tersimpan."
                            }
                        },
                        onAddNote = { chapterIdx, secId, noteText ->
                            scope.launch {
                                withContext(Dispatchers.IO) {
                                    repository.addNote(readerState.documentId, chapterIdx, noteText, "", secId)
                                }
                                refreshAllLibraryState()
                                statusMessage = "Catatan bab tersimpan."
                            }
                        },
                    )
                } else if (readerState != null) {
                    InternalPdfReaderScreen(
                        documentId = readerState.documentId,
                        documentTitle = readerState.title,
                        filePath = readerState.sourcePathOrUri,
                        relativePath = readerState.relativePath,
                        initialPage = readerState.pageNumber,
                        initialDarkInvert = syncReaderTheme && effectiveDark,
                        onClose = {
                            activeReader = null
                            scope.launch { refreshAllLibraryState() }
                        },
                        onPageChanged = { page, total ->
                            scope.launch(Dispatchers.IO) {
                                repository.upsertReadingHistory(readerState.documentId, page, total)
                            }
                        },
                        onAddBookmark = { page, label ->
                            scope.launch {
                                withContext(Dispatchers.IO) {
                                    repository.addBookmark(readerState.documentId, page, label)
                                }
                                refreshAllLibraryState()
                                statusMessage = "Bookmark halaman $page tersimpan."
                            }
                        },
                        onAddNote = { page, noteText ->
                            scope.launch {
                                withContext(Dispatchers.IO) {
                                    repository.addNote(readerState.documentId, page, noteText)
                                }
                                refreshAllLibraryState()
                                statusMessage = "Catatan halaman $page tersimpan."
                            }
                        },
                        onOpenExternalPdf = { sourceOrRel, page ->
                            val resolved = if (sourceOrRel.startsWith("content://") || sourceOrRel.startsWith("/")) {
                                sourceOrRel
                            } else {
                                resolveLocalPath(sourceOrRel)
                            }
                            val res = ExternalPdfOpener.openPdfAtPage(
                                context = this@MainActivity,
                                fileOrUri = resolved,
                                pageNumber = page,
                            )
                            externalNotice = res
                            if (!res.launched || !res.pageNavigationSupported) {
                                statusMessage = res.message
                            }
                        },
                    )
                } else {
                    LibraryShellScreen(
                        activeSection = activeSection,
                        onSectionChange = { activeSection = it },
                        summary = summary,
                        documents = documents,
                        unindexedDocuments = unindexedDocuments,
                        folders = folders,
                        bookmarks = bookmarks,
                        notes = notes,
                        readingHistory = readingHistory,
                        searchQuery = query,
                        onSearchQueryChange = { next ->
                            query = next
                            searchJob?.cancel()
                            if (next.trim().length < 2) {
                                searchResults = emptyList()
                            } else {
                                searchJob = scope.launch {
                                    delay(280)
                                    val nextRes = withContext(Dispatchers.IO) {
                                        repository.searchLibrary(next)
                                    }
                                    searchResults = nextRes
                                }
                            }
                        },
                        onSubmitSearch = { submitted ->
                            searchJob?.cancel()
                            searchJob = scope.launch {
                                val nextRes = withContext(Dispatchers.IO) {
                                    repository.searchLibrary(submitted)
                                }
                                searchResults = nextRes
                            }
                        },
                        searchResults = searchResults,
                        ocrCapabilities = capabilities,
                        ocrProgress = ocrProgress,
                        ocrLanguage = ocrLanguage,
                        onOcrLanguageChange = { lang ->
                            ocrLanguage = lang
                            scope.launch(Dispatchers.IO) {
                                repository.setSetting("ocr_language", lang)
                            }
                        },
                        appThemeMode = appThemeMode,
                        onAppThemeModeChange = { mode ->
                            appThemeMode = mode
                            scope.launch(Dispatchers.IO) {
                                repository.setSetting("app_theme", mode)
                            }
                        },
                        syncReaderTheme = syncReaderTheme,
                        onSyncReaderThemeChange = { synced ->
                            syncReaderTheme = synced
                            scope.launch(Dispatchers.IO) {
                                repository.setSetting("sync_reader_theme", if (synced) "true" else "false")
                            }
                        },
                        safTreeUriString = safTreeUriString,
                        backupInspection = backupInspection,
                        isInspectingBackup = isInspectingBackup,
                        inspectionProgressText = inspectionProgressText,
                        isImportingBackup = isImportingBackup,
                        importReport = importReport,
                        relinkReport = relinkReport,
                        onPickBackupFile = {
                            pickBackupLauncher.launch(
                                arrayOf(
                                    "application/zip",
                                    "application/octet-stream",
                                    "*/*",
                                ),
                            )
                        },
                        onPickSafTreeFolder = {
                            pickSafTreeLauncher.launch(null)
                        },
                        onExecuteBackupImport = { mode ->
                            val insp = backupInspection ?: return@LibraryShellScreen
                            val safUri = safTreeUriString?.let { runCatching { Uri.parse(it) }.getOrNull() }
                            scope.launch {
                                isImportingBackup = true
                                try {
                                    val report = withContext(Dispatchers.IO) {
                                        backupImporter.executeImport(insp, mode, safUri)
                                    }
                                    importReport = report
                                    refreshAllLibraryState()
                                    statusMessage = report.message
                                } catch (t: Throwable) {
                                    val msg = t.message ?: "Gagal menjalankan impor (${t.javaClass.simpleName})."
                                    importReport = UolBackupImportReport(
                                        ok = false,
                                        mode = mode,
                                        exportScope = insp.exportScope,
                                        message = msg,
                                    )
                                    statusMessage = msg
                                } finally {
                                    isImportingBackup = false
                                }
                            }
                        },
                        onRelinkFolder = triggerRelink,
                        statusMessage = statusMessage,
                        onDismissStatusMessage = { statusMessage = null },
                        externalNotice = externalNotice,
                        externalNoticeDocumentId = externalNoticeDocId,
                        onDismissExternalNotice = {
                            externalNotice = null
                            externalNoticeDocId = null
                        },
                        onImportPdfClick = {
                            importDocsLauncher.launch(arrayOf("application/pdf", "application/epub+zip"))
                        },
                        onOpenInternalReader = { docId, page, secId ->
                            val target = documents.firstOrNull { it.id == docId }
                            if (target == null) {
                                statusMessage = "Dokumen tidak ditemukan dalam database lokal."
                            } else {
                                val resolvedSource = target.resolvedSourcePathOrUri
                                    ?: repository.resolveDocumentSourcePathOrUri(docId, resolveLocalPath)
                                if (resolvedSource.isNullOrBlank()) {
                                    statusMessage = "Berkas fisik '${target.fileName}' belum ditautkan ke penyimpanan Android (status: MISSING). Indeks teks, hasil OCR, bookmark & catatan tetap tersedia. Gunakan menu 'Tautkan Ulang Folder (Relink)'."
                                } else {
                                    activeReader = ActiveAndroidReaderState(
                                        documentId = target.id,
                                        title = target.title,
                                        format = target.format,
                                        sourcePathOrUri = resolvedSource,
                                        relativePath = target.relativePath,
                                        pageNumber = page.coerceAtLeast(1),
                                        sectionIdentifier = secId,
                                    )
                                }
                            }
                        },
                        onOpenExternalPdf = { docId, pathOrRel, page ->
                            val doc = documents.firstOrNull { it.id == docId }
                            val resolved = doc?.resolvedSourcePathOrUri
                                ?: repository.resolveDocumentSourcePathOrUri(docId, resolveLocalPath)
                                ?: if (pathOrRel.startsWith("content://") || pathOrRel.startsWith("/")) pathOrRel else resolveLocalPath(pathOrRel)
                            val res = ExternalPdfOpener.openPdfAtPage(
                                context = this@MainActivity,
                                fileOrUri = resolved,
                                pageNumber = page,
                            )
                            externalNoticeDocId = docId
                            externalNotice = res
                        },
                        onDeleteBookmark = { id ->
                            scope.launch {
                                withContext(Dispatchers.IO) { repository.deleteBookmark(id) }
                                refreshAllLibraryState()
                            }
                        },
                        onDeleteNote = { id ->
                            scope.launch {
                                withContext(Dispatchers.IO) { repository.deleteNote(id) }
                                refreshAllLibraryState()
                            }
                        },
                        onStartOcr = {
                            val job = lifecycleScope.launch(Dispatchers.IO) {
                                val pending = repository.getPendingOcrTasks(resolveLocalPath)
                                if (pending.isEmpty()) {
                                    ocrEngine.updateProgress(
                                        AndroidOcrProgress(
                                            state = AndroidOcrRunState.COMPLETED,
                                            message = "Tidak ada halaman OCR yang tersisa.",
                                        ),
                                    )
                                    refreshAllLibraryState()
                                    return@launch
                                }
                                try {
                                    repository.processQueueSafely(
                                        tasks = pending,
                                        runPageOcr = { task ->
                                            ocrEngine.waitIfPaused()
                                            val pfd = ocrEngine.openReadOnlyDescriptor(task.sourceUriOrPath)
                                                ?: throw IllegalStateException("File tidak ditemukan: ${task.relativePath}")
                                            pfd.use {
                                                ocrEngine.recognizePdfPage(it, task.pageNumber, ocrLanguage, 160)
                                            }
                                        },
                                        onProgress = { processed, ok, fail, current ->
                                            ocrEngine.updateProgress(
                                                AndroidOcrProgress(
                                                    state = AndroidOcrRunState.RUNNING,
                                                    currentDocumentTitle = current.documentTitle,
                                                    currentPage = current.pageNumber,
                                                    totalPages = pending.size,
                                                    processedPages = processed,
                                                    succeededPages = ok,
                                                    failedPages = fail,
                                                    message = "Memproses ${current.documentTitle} hal ${current.pageNumber} ($processed/${pending.size})",
                                                ),
                                            )
                                        },
                                    )
                                    if (!ocrEngine.isCancelRequested()) {
                                        ocrEngine.updateProgress(
                                            ocrEngine.progress.value.copy(
                                                state = AndroidOcrRunState.COMPLETED,
                                                message = "Antrean OCR selesai (${pending.size} halaman diperiksa).",
                                            ),
                                        )
                                    }
                                } catch (_: CancellationException) {
                                    // Handled cleanly via markRemainingJobsCancelled
                                } finally {
                                    ocrEngine.closeSession()
                                    refreshAllLibraryState()
                                }
                            }
                            ocrEngine.resetControlFlags(job)
                        },
                        onPauseOcr = { ocrEngine.requestPause() },
                        onResumeOcr = { ocrEngine.requestResume() },
                        onCancelOcr = {
                            ocrEngine.requestCancel()
                            ocrEngine.closeSession()
                            lifecycleScope.launch(Dispatchers.IO) {
                                repository.markRemainingJobsCancelled()
                                refreshAllLibraryState()
                            }
                        },
                    )
                }
            }
        }
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (::ocrEngine.isInitialized) {
            ocrEngine.trimMemory()
        }
    }

    override fun onStop() {
        super.onStop()
        if (::repository.isInitialized) {
            lifecycleScope.launch(Dispatchers.IO) {
                repository.checkpointWal()
            }
        }
    }

    override fun onDestroy() {
        if (::ocrEngine.isInitialized) {
            ocrEngine.closeSession()
        }
        super.onDestroy()
    }

    private fun resolveDisplayName(uri: Uri): String {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cur ->
            if (cur.moveToFirst()) {
                val idx = cur.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0) {
                    val name = cur.getString(idx)
                    if (!name.isNullOrBlank()) return name
                }
            }
        }
        return uri.lastPathSegment?.substringAfterLast('/') ?: "dokumen_${System.currentTimeMillis()}"
    }

    private fun sanitizeDocName(rawName: String, fallbackExt: String): String {
        val cleaned = rawName.replace(Regex("[\\\\/:*?\"<>|]"), "_").trim()
        val hasKnownExt = cleaned.endsWith(".pdf", true) || cleaned.endsWith(".epub", true)
        val withExt = if (hasKnownExt) cleaned else "$cleaned.$fallbackExt"
        return withExt.ifBlank { "dokumen_${System.currentTimeMillis()}.$fallbackExt" }
    }

    private fun computeSha256Hex(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            var read = input.read(buf)
            while (read >= 0) {
                if (read > 0) digest.update(buf, 0, read)
                read = input.read(buf)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }
}
