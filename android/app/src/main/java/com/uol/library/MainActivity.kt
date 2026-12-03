package com.uol.library

import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.lifecycle.lifecycleScope
import com.uol.library.data.AndroidBookmarkItem
import com.uol.library.data.AndroidDashboardSummary
import com.uol.library.data.AndroidDocumentItem
import com.uol.library.data.AndroidNoteItem
import com.uol.library.data.AndroidReadingHistoryItem
import com.uol.library.data.AndroidSearchResult
import com.uol.library.data.OcrCheckpointRepository
import com.uol.library.ocr.AndroidOcrCapabilities
import com.uol.library.ocr.AndroidOcrProgress
import com.uol.library.ocr.AndroidOcrRunState
import com.uol.library.ocr.AndroidTesseractOcrEngine
import com.uol.library.reader.AndroidExternalPdfOpenResult
import com.uol.library.reader.ExternalPdfOpener
import com.uol.library.reader.InternalPdfReaderScreen
import com.uol.library.ui.AndroidNavSection
import com.uol.library.ui.LibraryShellScreen
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

private data class ActiveAndroidReaderState(
    val documentId: Long,
    val title: String,
    val filePath: String,
    val relativePath: String,
    val pageNumber: Int,
)

class MainActivity : ComponentActivity() {

    private lateinit var ocrEngine: AndroidTesseractOcrEngine
    private lateinit var repository: OcrCheckpointRepository

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        ocrEngine = AndroidTesseractOcrEngine(applicationContext)
        repository = OcrCheckpointRepository(applicationContext)
        val docsRootDir = File(filesDir, "library_documents").apply { mkdirs() }

        val resolveLocalPath: (String) -> String = { relPath ->
            File(docsRootDir, relPath).absolutePath
        }

        setContent {
            MaterialTheme {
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
                var bookmarks by remember { mutableStateOf<List<AndroidBookmarkItem>>(emptyList()) }
                var notes by remember { mutableStateOf<List<AndroidNoteItem>>(emptyList()) }
                var readingHistory by remember { mutableStateOf<List<AndroidReadingHistoryItem>>(emptyList()) }
                var ocrLanguage by remember { mutableStateOf("ind+eng") }

                var activeSection by remember { mutableStateOf(AndroidNavSection.DASHBOARD) }
                var query by remember { mutableStateOf("") }
                var searchResults by remember { mutableStateOf<List<AndroidSearchResult>>(emptyList()) }
                var statusMessage by remember { mutableStateOf<String?>(null) }
                var externalNotice by remember { mutableStateOf<AndroidExternalPdfOpenResult?>(null) }
                var externalNoticeDocId by remember { mutableStateOf<Long?>(null) }
                var activeReader by remember { mutableStateOf<ActiveAndroidReaderState?>(null) }
                val ocrProgress by ocrEngine.progress.collectAsState()

                suspend fun refreshAllLibraryState(currentQuery: String = query) {
                    withContext(Dispatchers.IO) {
                        val nextSummary = repository.getDashboardSummary()
                        val nextDocs = repository.listDocuments(onlyUnindexed = false)
                        val nextUnindexed = repository.listDocuments(onlyUnindexed = true)
                        val nextBookmarks = repository.listBookmarks()
                        val nextNotes = repository.listNotes()
                        val nextHistory = repository.listReadingHistory()
                        val nextLang = repository.getSetting("ocr_language", "ind+eng")
                        val nextResults = if (currentQuery.trim().length >= 2) {
                            repository.searchLibrary(currentQuery)
                        } else {
                            emptyList()
                        }
                        withContext(Dispatchers.Main) {
                            summary = nextSummary
                            documents = nextDocs
                            unindexedDocuments = nextUnindexed
                            bookmarks = nextBookmarks
                            notes = nextNotes
                            readingHistory = nextHistory
                            ocrLanguage = nextLang
                            searchResults = nextResults
                        }
                    }
                }

                // Startup tessdata extraction & crash recovery on IO thread so UI renders instantaneously
                LaunchedEffect(Unit) {
                    val caps = withContext(Dispatchers.IO) {
                        val c = ocrEngine.ensureTessdataExtracted()
                        repository.recoverInterruptedOcrJobs()
                        c
                    }
                    capabilities = caps
                    refreshAllLibraryState()
                }

                val importPdfLauncher = rememberLauncherForActivityResult(
                    contract = ActivityResultContracts.OpenMultipleDocuments(),
                ) { uris: List<Uri> ->
                    if (uris.isEmpty()) return@rememberLauncherForActivityResult
                    scope.launch {
                        statusMessage = "Mengimpor ${uris.size} berkas PDF..."
                        val importedCount = withContext(Dispatchers.IO) {
                            var count = 0
                            for (uri in uris) {
                                runCatching {
                                    val displayName = resolveDisplayName(uri)
                                    val safeFileName = sanitizePdfName(displayName)
                                    val destFile = File(docsRootDir, safeFileName)
                                    contentResolver.openInputStream(uri)?.use { input ->
                                        destFile.outputStream().use { output ->
                                            input.copyTo(output)
                                        }
                                    } ?: return@runCatching

                                    val pageCount = ParcelFileDescriptor.open(
                                        destFile,
                                        ParcelFileDescriptor.MODE_READ_ONLY,
                                    ).use { pfd ->
                                        PdfRenderer(pfd).use { it.pageCount.coerceAtLeast(1) }
                                    }

                                    repository.registerPdfDocument(
                                        title = safeFileName.removeSuffix(".pdf").removeSuffix(".PDF"),
                                        fileName = safeFileName,
                                        relativePath = safeFileName,
                                        totalPages = pageCount,
                                        ocrLanguage = ocrLanguage,
                                    )
                                    count++
                                }
                            }
                            count
                        }
                        refreshAllLibraryState()
                        statusMessage = if (importedCount > 0) {
                            "Berhasil mengimpor $importedCount PDF. Jalankan OCR di menu Belum Terindeks / OCR untuk pencarian isi penuh."
                        } else {
                            "Gagal membaca berkas PDF yang dipilih."
                        }
                    }
                }

                val readerState = activeReader
                if (readerState != null) {
                    InternalPdfReaderScreen(
                        documentId = readerState.documentId,
                        documentTitle = readerState.title,
                        filePath = readerState.filePath,
                        relativePath = readerState.relativePath,
                        initialPage = readerState.pageNumber,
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
                        onOpenExternalPdf = { relPath, page ->
                            val res = ExternalPdfOpener.openPdfAtPage(
                                context = this@MainActivity,
                                fileOrUri = resolveLocalPath(relPath),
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
                        bookmarks = bookmarks,
                        notes = notes,
                        readingHistory = readingHistory,
                        searchQuery = query,
                        onSearchQueryChange = { next ->
                            query = next
                            scope.launch {
                                val nextRes = withContext(Dispatchers.IO) {
                                    if (next.trim().length < 2) emptyList() else repository.searchLibrary(next)
                                }
                                searchResults = nextRes
                            }
                        },
                        onSubmitSearch = { submitted ->
                            scope.launch {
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
                        statusMessage = statusMessage,
                        onDismissStatusMessage = { statusMessage = null },
                        externalNotice = externalNotice,
                        externalNoticeDocumentId = externalNoticeDocId,
                        onDismissExternalNotice = {
                            externalNotice = null
                            externalNoticeDocId = null
                        },
                        onImportPdfClick = {
                            importPdfLauncher.launch(arrayOf("application/pdf"))
                        },
                        onOpenInternalReader = { docId, page ->
                            val target = documents.firstOrNull { it.id == docId }
                            if (target != null) {
                                activeReader = ActiveAndroidReaderState(
                                    documentId = target.id,
                                    title = target.title,
                                    filePath = resolveLocalPath(target.relativePath),
                                    relativePath = target.relativePath,
                                    pageNumber = page.coerceAtLeast(1),
                                )
                            } else {
                                statusMessage = "Dokumen tidak ditemukan dalam database lokal."
                            }
                        },
                        onOpenExternalPdf = { docId, relativePath, page ->
                            val res = ExternalPdfOpener.openPdfAtPage(
                                context = this@MainActivity,
                                fileOrUri = resolveLocalPath(relativePath),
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
                                                ocrEngine.recognizePdfPage(it, task.pageNumber, ocrLanguage, 200)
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
                                    refreshAllLibraryState()
                                }
                            }
                            ocrEngine.resetControlFlags(job)
                        },
                        onPauseOcr = { ocrEngine.requestPause() },
                        onResumeOcr = { ocrEngine.requestResume() },
                        onCancelOcr = {
                            ocrEngine.requestCancel()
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
        return uri.lastPathSegment?.substringAfterLast('/') ?: "dokumen_${System.currentTimeMillis()}.pdf"
    }

    private fun sanitizePdfName(rawName: String): String {
        val cleaned = rawName.replace(Regex("[\\\\/:*?\"<>|]"), "_").trim()
        val withExt = if (cleaned.lowercase().endsWith(".pdf")) cleaned else "$cleaned.pdf"
        return withExt.ifBlank { "dokumen_${System.currentTimeMillis()}.pdf" }
    }
}
