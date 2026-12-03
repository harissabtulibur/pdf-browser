package com.uol.library

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.lifecycle.lifecycleScope
import com.uol.library.data.AndroidSearchResult
import com.uol.library.data.OcrCheckpointRepository
import com.uol.library.ocr.AndroidOcrProgress
import com.uol.library.ocr.AndroidOcrRunState
import com.uol.library.ocr.AndroidTesseractOcrEngine
import com.uol.library.reader.AndroidExternalPdfOpenResult
import com.uol.library.reader.ExternalPdfOpener
import com.uol.library.ui.LibraryShellScreen
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.io.File

class MainActivity : ComponentActivity() {

    private lateinit var ocrEngine: AndroidTesseractOcrEngine
    private lateinit var repository: OcrCheckpointRepository

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        ocrEngine = AndroidTesseractOcrEngine(applicationContext)
        repository = OcrCheckpointRepository(applicationContext)

        // Crash recovery & offline tessdata initialization on startup
        val capabilities = ocrEngine.ensureTessdataExtracted()
        repository.recoverInterruptedOcrJobs()

        setContent {
            MaterialTheme {
                var query by remember { mutableStateOf("") }
                var searchResults by remember { mutableStateOf<List<AndroidSearchResult>>(emptyList()) }
                var externalNotice by remember { mutableStateOf<AndroidExternalPdfOpenResult?>(null) }
                val ocrProgress by ocrEngine.progress.collectAsState()

                val resolveLocalPath: (String) -> String = { relPath ->
                    File(File(filesDir, "library_documents"), relPath).absolutePath
                }

                LibraryShellScreen(
                    searchQuery = query,
                    onSearchQueryChange = { next ->
                        query = next
                        searchResults = if (next.isBlank()) {
                            emptyList()
                        } else {
                            repository.searchLibrary(next)
                        }
                    },
                    onSubmitSearch = { submitted ->
                        searchResults = repository.searchLibrary(submitted)
                    },
                    searchResults = searchResults,
                    ocrCapabilities = capabilities,
                    ocrProgress = ocrProgress,
                    externalNotice = externalNotice,
                    onDismissExternalNotice = { externalNotice = null },
                    onOpenInternalReader = { _, page ->
                        externalNotice = AndroidExternalPdfOpenResult(
                            launched = true,
                            pageNavigationSupported = true,
                            noExternalViewer = false,
                            targetPage = page,
                            message = "Membuka pembaca internal PdfRenderer langsung pada Halaman $page.",
                        )
                    },
                    onOpenExternalPdf = { relativePath, page ->
                        val res = ExternalPdfOpener.openPdfAtPage(
                            context = this@MainActivity,
                            fileOrUri = resolveLocalPath(relativePath),
                            pageNumber = page,
                        )
                        externalNotice = res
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
                                            ocrEngine.recognizePdfPage(it, task.pageNumber, "ind+eng", 200)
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
                                // Handled via repository.markRemainingJobsCancelled()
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
                        }
                    },
                )
            }
        }
    }
}
