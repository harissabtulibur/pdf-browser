package com.uol.library.ocr

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import com.googlecode.tesseract.android.TessBaseAPI
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

enum class AndroidOcrRunState {
    IDLE,
    RUNNING,
    PAUSED,
    CANCELLED,
    COMPLETED,
    ERROR,
}

data class AndroidOcrProgress(
    val state: AndroidOcrRunState = AndroidOcrRunState.IDLE,
    val currentDocumentTitle: String = "",
    val currentPage: Int = 0,
    val totalPages: Int = 0,
    val processedPages: Int = 0,
    val succeededPages: Int = 0,
    val failedPages: Int = 0,
    val message: String = "",
)

data class AndroidOcrCapabilities(
    val ready: Boolean,
    val tessdataPath: String,
    val installedLanguages: List<String>,
    val hasIndonesian: Boolean,
    val hasEnglish: Boolean,
    val missingLanguages: List<String>,
)

/**
 * Android-native offline Tesseract OCR engine built on Tesseract4Android JNI bindings.
 * Strictly separated from the Windows bundle (resources/ocr/tesseract.exe + Windows DLLs).
 */
class AndroidTesseractOcrEngine(private val context: Context) {

    private val tessBaseDir: File = File(context.filesDir, "tesseract")
    private val tessdataDir: File = File(tessBaseDir, "tessdata")
    private val pauseRequested = AtomicBoolean(false)
    private val cancelRequested = AtomicBoolean(false)

    private val _progress = MutableStateFlow(AndroidOcrProgress())
    val progress: StateFlow<AndroidOcrProgress> = _progress.asStateFlow()

    private var activeJob: Job? = null
    private val tessLock = Any()
    private var cachedTess: TessBaseAPI? = null
    private var cachedTessLang: String? = null

    /**
     * Copies bundled ind.traineddata / eng.traineddata from APK assets/tessdata/ once to
     * internal app storage completely offline.
     */
    fun ensureTessdataExtracted(): AndroidOcrCapabilities {
        if (!tessdataDir.exists()) {
            tessdataDir.mkdirs()
        }
        val assetList = runCatching {
            context.assets.list("tessdata")?.toList().orEmpty()
        }.getOrDefault(emptyList())

        for (fileName in assetList) {
            if (!fileName.endsWith(".traineddata")) continue
            val target = File(tessdataDir, fileName)
            if (!target.exists() || target.length() == 0L) {
                context.assets.open("tessdata/$fileName").use { input ->
                    target.outputStream().use { output ->
                        input.copyTo(output)
                    }
                }
            }
        }

        val installed = tessdataDir.listFiles()
            ?.filter { it.isFile && it.name.endsWith(".traineddata") && it.length() > 0L }
            ?.map { it.name.removeSuffix(".traineddata") }
            ?.sorted()
            .orEmpty()

        val hasInd = installed.contains("ind")
        val hasEng = installed.contains("eng")
        val missing = buildList {
            if (!hasInd) add("ind")
            if (!hasEng) add("eng")
        }

        return AndroidOcrCapabilities(
            ready = hasInd || hasEng,
            tessdataPath = tessdataDir.absolutePath,
            installedLanguages = installed,
            hasIndonesian = hasInd,
            hasEnglish = hasEng,
            missingLanguages = missing,
        )
    }

    fun requestPause() {
        pauseRequested.set(true)
        _progress.value = _progress.value.copy(
            state = AndroidOcrRunState.PAUSED,
            message = "OCR dijeda. Halaman yang sudah selesai tetap tersimpan aman.",
        )
    }

    fun requestResume() {
        pauseRequested.set(false)
        if (_progress.value.state == AndroidOcrRunState.PAUSED) {
            _progress.value = _progress.value.copy(
                state = AndroidOcrRunState.RUNNING,
                message = "Melanjutkan OCR dari halaman yang tersisa...",
            )
        }
    }

    fun requestCancel() {
        cancelRequested.set(true)
        pauseRequested.set(false)
        activeJob?.cancel()
        _progress.value = _progress.value.copy(
            state = AndroidOcrRunState.CANCELLED,
            message = "OCR dibatalkan. Hasil halaman sebelumnya, bookmark, catatan, dan riwayat tetap aman.",
        )
    }

    fun resetControlFlags(job: Job?) {
        pauseRequested.set(false)
        cancelRequested.set(false)
        activeJob = job
    }

    fun isCancelRequested(): Boolean = cancelRequested.get()

    suspend fun waitIfPaused() {
        while (pauseRequested.get() && !cancelRequested.get()) {
            currentCoroutineContext().ensureActive()
            delay(180)
        }
        if (cancelRequested.get()) {
            throw CancellationException("OCR cancelled by user")
        }
    }

    fun updateProgress(snapshot: AndroidOcrProgress) {
        _progress.value = snapshot
    }

    /**
     * Renders a single PDF page via Android PdfRenderer at 150-200 DPI equivalent (capped to
     * safe memory dimensions for 4 GB RAM devices) and executes Tesseract4Android OCR offline.
     */
    suspend fun recognizePdfPage(
        pfd: ParcelFileDescriptor,
        pageNumber: Int,
        language: String = "ind+eng",
        dpi: Int = 160,
    ): String = withContext(Dispatchers.Default) {
        currentCoroutineContext().ensureActive()
        val caps = ensureTessdataExtracted()
        if (!caps.ready) {
            throw IllegalStateException(
                "Data bahasa tessdata Android (ind/eng) belum dibundel di assets/tessdata.",
            )
        }

        val resolvedLang = resolveLanguageString(language, caps)
        val scale = (dpi.coerceIn(120, 300).toFloat() / 72f)

        PdfRenderer(pfd).use { renderer ->
            val zeroBasedIndex = pageNumber - 1
            if (zeroBasedIndex !in 0 until renderer.pageCount) {
                throw IllegalArgumentException("Nomor halaman $pageNumber di luar rentang (1..${renderer.pageCount}).")
            }

            renderer.openPage(zeroBasedIndex).use { page ->
                val rawWidth = (page.width * scale).toInt().coerceAtLeast(1)
                val rawHeight = (page.height * scale).toInt().coerceAtLeast(1)
                val maxEdge = 1800
                val ratio = minOf(1f, maxEdge.toFloat() / maxOf(rawWidth, rawHeight).toFloat())
                val width = (rawWidth * ratio).toInt().coerceAtLeast(1)
                val height = (rawHeight * ratio).toInt().coerceAtLeast(1)

                val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                try {
                    bitmap.eraseColor(Color.WHITE)
                    page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                    runTesseractOnBitmap(bitmap, resolvedLang)
                } finally {
                    bitmap.recycle()
                }
            }
        }
    }

    fun openReadOnlyDescriptor(fileOrUri: String): ParcelFileDescriptor? {
        return runCatching {
            if (fileOrUri.startsWith("content://")) {
                context.contentResolver.openFileDescriptor(Uri.parse(fileOrUri), "r")
            } else {
                val file = File(fileOrUri)
                if (!file.exists()) return null
                ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
            }
        }.getOrNull()
    }

    fun closeSession() {
        synchronized(tessLock) {
            runCatching { cachedTess?.recycle() }
            cachedTess = null
            cachedTessLang = null
        }
    }

    fun trimMemory() {
        if (_progress.value.state != AndroidOcrRunState.RUNNING) {
            closeSession()
        }
    }

    private fun runTesseractOnBitmap(bitmap: Bitmap, lang: String): String {
        synchronized(tessLock) {
            var tess = cachedTess
            if (tess == null || cachedTessLang != lang) {
                runCatching { tess?.recycle() }
                tess = TessBaseAPI()
                val initialized = tess.init(tessBaseDir.absolutePath, lang)
                if (!initialized) {
                    runCatching { tess.recycle() }
                    cachedTess = null
                    cachedTessLang = null
                    throw IllegalStateException("Gagal menginisialisasi Tesseract4Android untuk bahasa: $lang")
                }
                tess.setPageSegMode(TessBaseAPI.PageSegMode.PSM_AUTO)
                cachedTess = tess
                cachedTessLang = lang
            }
            return try {
                tess.setImage(bitmap)
                (tess.getUTF8Text() ?: "").trim()
            } finally {
                runCatching { tess.clear() }
            }
        }
    }

    private fun resolveLanguageString(requested: String, caps: AndroidOcrCapabilities): String {
        val wanted = requested.split("+").filter { caps.installedLanguages.contains(it.trim()) }
        return if (wanted.isNotEmpty()) {
            wanted.joinToString("+")
        } else {
            caps.installedLanguages.firstOrNull() ?: "eng"
        }
    }
}
