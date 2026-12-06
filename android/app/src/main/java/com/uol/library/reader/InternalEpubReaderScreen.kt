package com.uol.library.reader

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.BookmarkAdd
import androidx.compose.material.icons.filled.ChevronLeft
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.FormatListBulleted
import androidx.compose.material.icons.filled.NoteAdd
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserFactory
import java.io.BufferedInputStream
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.net.URLDecoder
import java.util.zip.ZipInputStream

data class EpubChapterEntry(
    val index: Int,
    val title: String,
    val href: String,
)

private data class ParsedEpubBook(
    val chapters: List<EpubChapterEntry>,
    val cacheDir: File,
    val fileIndexLower: Map<String, File>,
)

/**
 * 100% offline Android EPUB reader: parses `.epub` ZIP/OPF locally and renders chapters in a
 * sandboxed WebView with networking, file:// access, and JavaScript strictly disabled.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun InternalEpubReaderScreen(
    documentId: Long,
    documentTitle: String,
    sourcePathOrUri: String,
    initialSectionIdentifier: String?,
    initialChapterIndex: Int,
    initialReaderTheme: String,
    onClose: () -> Unit,
    onChapterChanged: (chapterIndex: Int, totalChapters: Int, sectionId: String, chapterTitle: String) -> Unit,
    onAddBookmark: (chapterIndex: Int, sectionId: String, label: String) -> Unit,
    onAddNote: (chapterIndex: Int, sectionId: String, noteText: String) -> Unit,
) {
    val context = LocalContext.current
    var parsedBook by remember(documentId, sourcePathOrUri) { mutableStateOf<ParsedEpubBook?>(null) }
    var loadError by remember(documentId, sourcePathOrUri) { mutableStateOf<String?>(null) }
    var isLoading by remember(documentId, sourcePathOrUri) { mutableStateOf(true) }

    var currentChapterIndex by remember(documentId) {
        mutableIntStateOf((initialChapterIndex - 1).coerceAtLeast(0))
    }
    var readerTheme by remember(documentId, initialReaderTheme) { mutableStateOf(initialReaderTheme) }
    var fontSizePx by remember { mutableIntStateOf(17) }
    var showTocDialog by remember { mutableStateOf(false) }
    var showBookmarkDialog by remember { mutableStateOf(false) }
    var bookmarkLabel by remember { mutableStateOf("") }
    var showNoteDialog by remember { mutableStateOf(false) }
    var noteInput by remember { mutableStateOf("") }

    LaunchedEffect(documentId, sourcePathOrUri) {
        isLoading = true
        loadError = null
        val result = withContext(Dispatchers.IO) {
            runCatching { loadEpubBook(context, documentId, sourcePathOrUri) }
        }
        result.onSuccess { book ->
            parsedBook = book
            val matchedIdx = if (!initialSectionIdentifier.isNullOrBlank()) {
                book.chapters.indexOfFirst {
                    it.href.equals(initialSectionIdentifier, ignoreCase = true) ||
                        it.href.endsWith("/$initialSectionIdentifier", ignoreCase = true)
                }
            } else {
                -1
            }
            val safeIdx = when {
                matchedIdx >= 0 -> matchedIdx
                initialChapterIndex in 1..book.chapters.size -> initialChapterIndex - 1
                else -> 0
            }
            currentChapterIndex = safeIdx
            val ch = book.chapters.getOrNull(safeIdx)
            if (ch != null) {
                onChapterChanged(safeIdx + 1, book.chapters.size, ch.href, ch.title)
            }
        }.onFailure { err ->
            loadError = err.message ?: "Gagal membuka berkas EPUB."
        }
        isLoading = false
    }

    val chapters = parsedBook?.chapters.orEmpty()
    val currentChapter = chapters.getOrNull(currentChapterIndex)

    LaunchedEffect(currentChapterIndex, chapters.size) {
        val ch = chapters.getOrNull(currentChapterIndex)
        if (ch != null && chapters.isNotEmpty()) {
            onChapterChanged(currentChapterIndex + 1, chapters.size, ch.href, ch.title)
        }
    }

    val bgColor = when (readerTheme) {
        "dark" -> Color(0xFF0F172A)
        "sepia" -> Color(0xFFF6EFDE)
        else -> Color(0xFFFFFFFF)
    }

    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = {
                    IconButton(onClick = onClose) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Kembali")
                    }
                },
                title = {
                    Column {
                        Text(
                            text = documentTitle,
                            maxLines = 1,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = if (chapters.isNotEmpty()) {
                                "Bab ${currentChapterIndex + 1}/${chapters.size} · ${currentChapter?.title.orEmpty()}"
                            } else {
                                "EPUB Reader Offline"
                            },
                            maxLines = 1,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                },
                actions = {
                    IconButton(onClick = { showTocDialog = true }, enabled = chapters.isNotEmpty()) {
                        Icon(Icons.Default.FormatListBulleted, contentDescription = "Daftar Isi")
                    }
                    IconButton(
                        enabled = currentChapter != null,
                        onClick = {
                            val chTitle = currentChapter?.title ?: "Bab ${currentChapterIndex + 1}"
                            bookmarkLabel = "$chTitle — $documentTitle"
                            showBookmarkDialog = true
                        },
                    ) {
                        Icon(Icons.Default.BookmarkAdd, contentDescription = "Tambah Bookmark")
                    }
                    IconButton(
                        enabled = currentChapter != null,
                        onClick = {
                            noteInput = ""
                            showNoteDialog = true
                        },
                    ) {
                        Icon(Icons.Default.NoteAdd, contentDescription = "Tambah Catatan")
                    }
                },
            )
        },
        bottomBar = {
            Surface(tonalElevation = 4.dp) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            listOf("light" to "Terang", "sepia" to "Sepia", "dark" to "Gelap").forEach { (id, lbl) ->
                                FilterChip(
                                    selected = readerTheme == id,
                                    onClick = { readerTheme = id },
                                    label = { Text(lbl) },
                                )
                            }
                        }
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            TextButton(onClick = { fontSizePx = (fontSizePx - 2).coerceAtLeast(13) }) {
                                Text("A-")
                            }
                            Text("${fontSizePx}px", style = MaterialTheme.typography.labelMedium)
                            TextButton(onClick = { fontSizePx = (fontSizePx + 2).coerceAtMost(26) }) {
                                Text("A+")
                            }
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OutlinedButton(
                            enabled = currentChapterIndex > 0,
                            onClick = { currentChapterIndex = (currentChapterIndex - 1).coerceAtLeast(0) },
                        ) {
                            Icon(Icons.Default.ChevronLeft, contentDescription = null)
                            Text("Bab Sebelumnya")
                        }
                        OutlinedButton(
                            enabled = currentChapterIndex < chapters.lastIndex,
                            onClick = {
                                currentChapterIndex = (currentChapterIndex + 1).coerceAtMost(chapters.lastIndex)
                            },
                        ) {
                            Text("Bab Berikutnya")
                            Icon(Icons.Default.ChevronRight, contentDescription = null)
                        }
                    }
                }
            }
        },
    ) { innerPadding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .background(bgColor),
            contentAlignment = Alignment.Center,
        ) {
            when {
                isLoading -> CircularProgressIndicator()
                loadError != null -> Column(
                    modifier = Modifier.padding(20.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = loadError ?: "Gagal membaca EPUB",
                        color = MaterialTheme.colorScheme.error,
                    )
                    Button(onClick = onClose) { Text("Kembali") }
                }
                parsedBook != null && currentChapter != null -> {
                    val book = parsedBook!!
                    val html = remember(book, currentChapter, readerTheme, fontSizePx) {
                        buildThemedChapterHtml(book, currentChapter, readerTheme, fontSizePx)
                    }
                    val baseUrl = remember(currentChapter) {
                        val dir = currentChapter.href.substringBeforeLast('/', "")
                        if (dir.isBlank()) "https://epub.local/" else "https://epub.local/$dir/"
                    }
                    EpubOfflineWebView(
                        html = html,
                        baseUrl = baseUrl,
                        cacheDir = book.cacheDir,
                        fileIndexLower = book.fileIndexLower,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
        }
    }

    if (showTocDialog) {
        AlertDialog(
            onDismissRequest = { showTocDialog = false },
            title = { Text("Daftar Isi EPUB (${chapters.size} bagian)") },
            text = {
                LazyColumn(modifier = Modifier.height(340.dp)) {
                    itemsIndexed(chapters) { idx, ch ->
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    currentChapterIndex = idx
                                    showTocDialog = false
                                }
                                .padding(vertical = 10.dp, horizontal = 4.dp),
                        ) {
                            Text(
                                text = "${idx + 1}. ${ch.title}",
                                fontWeight = if (idx == currentChapterIndex) FontWeight.Bold else FontWeight.Normal,
                                color = if (idx == currentChapterIndex) {
                                    MaterialTheme.colorScheme.primary
                                } else {
                                    MaterialTheme.colorScheme.onSurface
                                },
                                style = MaterialTheme.typography.bodyMedium,
                            )
                        }
                        HorizontalDivider()
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showTocDialog = false }) { Text("Tutup") }
            },
        )
    }

    if (showBookmarkDialog && currentChapter != null) {
        AlertDialog(
            onDismissRequest = { showBookmarkDialog = false },
            title = { Text("Simpan Bookmark Bab ${currentChapterIndex + 1}") },
            text = {
                OutlinedTextField(
                    value = bookmarkLabel,
                    onValueChange = { bookmarkLabel = it },
                    label = { Text("Label Bookmark") },
                    singleLine = true,
                )
            },
            confirmButton = {
                Button(onClick = {
                    onAddBookmark(currentChapterIndex + 1, currentChapter.href, bookmarkLabel)
                    showBookmarkDialog = false
                }) { Text("Simpan") }
            },
            dismissButton = {
                TextButton(onClick = { showBookmarkDialog = false }) { Text("Batal") }
            },
        )
    }

    if (showNoteDialog && currentChapter != null) {
        AlertDialog(
            onDismissRequest = { showNoteDialog = false },
            title = { Text("Catatan (${currentChapter.title})") },
            text = {
                OutlinedTextField(
                    value = noteInput,
                    onValueChange = { noteInput = it },
                    label = { Text("Isi catatan") },
                    minLines = 3,
                )
            },
            confirmButton = {
                Button(
                    enabled = noteInput.isNotBlank(),
                    onClick = {
                        onAddNote(currentChapterIndex + 1, currentChapter.href, noteInput)
                        showNoteDialog = false
                    },
                ) { Text("Simpan") }
            },
            dismissButton = {
                TextButton(onClick = { showNoteDialog = false }) { Text("Batal") }
            },
        )
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun EpubOfflineWebView(
    html: String,
    baseUrl: String,
    cacheDir: File,
    fileIndexLower: Map<String, File>,
    modifier: Modifier = Modifier,
) {
    val webViewRef = remember { mutableStateOf<WebView?>(null) }

    DisposableEffect(Unit) {
        onDispose {
            runCatching {
                webViewRef.value?.stopLoading()
                webViewRef.value?.destroy()
                webViewRef.value = null
            }
        }
    }

    AndroidView(
        modifier = modifier,
        factory = { ctx ->
            WebView(ctx).apply {
                settings.apply {
                    javaScriptEnabled = false
                    allowFileAccess = false
                    allowContentAccess = false
                    blockNetworkLoads = true
                    loadsImagesAutomatically = true
                    cacheMode = WebSettings.LOAD_NO_CACHE
                    defaultTextEncodingName = "utf-8"
                }
                webViewClient = object : WebViewClient() {
                    override fun shouldInterceptRequest(
                        view: WebView?,
                        request: WebResourceRequest?,
                    ): WebResourceResponse? {
                        val url = request?.url ?: return emptyDeniedResponse()
                        val host = url.host.orEmpty()
                        if (!host.equals("epub.local", ignoreCase = true)) {
                            return emptyDeniedResponse()
                        }
                        val rawPath = url.path.orEmpty().trimStart('/')
                        val path = runCatching { URLDecoder.decode(rawPath, "UTF-8") }
                            .getOrDefault(rawPath)
                            .replace("\\", "/")
                            .trimStart('/')
                        if (path.contains("..")) return emptyDeniedResponse()
                        val exact = File(cacheDir, path)
                        val target = when {
                            exact.isFile -> exact
                            else -> fileIndexLower[path.lowercase()]
                        } ?: return emptyDeniedResponse()
                        val mime = guessMimeType(path)
                        return runCatching {
                            WebResourceResponse(mime, "utf-8", BufferedInputStream(FileInputStream(target), 32 * 1024))
                        }.getOrElse { emptyDeniedResponse() }
                    }

                    override fun shouldOverrideUrlLoading(
                        view: WebView?,
                        request: WebResourceRequest?,
                    ): Boolean {
                        return true
                    }
                }
                webViewRef.value = this
            }
        },
        update = { webView ->
            webView.loadDataWithBaseURL(baseUrl, html, "text/html", "utf-8", null)
        },
    )
}

private fun emptyDeniedResponse(): WebResourceResponse =
    WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))

private fun guessMimeType(path: String): String {
    return when {
        path.endsWith(".css", true) -> "text/css"
        path.endsWith(".png", true) -> "image/png"
        path.endsWith(".jpg", true) || path.endsWith(".jpeg", true) -> "image/jpeg"
        path.endsWith(".gif", true) -> "image/gif"
        path.endsWith(".svg", true) -> "image/svg+xml"
        path.endsWith(".webp", true) -> "image/webp"
        path.endsWith(".xhtml", true) -> "application/xhtml+xml"
        path.endsWith(".html", true) || path.endsWith(".htm", true) -> "text/html"
        else -> "application/octet-stream"
    }
}

private fun resolveBookFile(book: ParsedEpubBook, relPath: String): File? {
    val clean = relPath.replace("\\", "/").trimStart('/')
    val direct = File(book.cacheDir, clean)
    if (direct.isFile) return direct
    return book.fileIndexLower[clean.lowercase()]
}

private fun buildThemedChapterHtml(
    book: ParsedEpubBook,
    chapter: EpubChapterEntry,
    theme: String,
    fontSizePx: Int,
): String {
    val rawFile = resolveBookFile(book, chapter.href)
    val rawHtml = runCatching { rawFile?.readText(Charsets.UTF_8) }.getOrNull()
        ?: "<p>Isi bab tidak ditemukan (${chapter.href}).</p>"
    val bg = when (theme) {
        "dark" -> "#0f172a"
        "sepia" -> "#f6efde"
        else -> "#ffffff"
    }
    val fg = when (theme) {
        "dark" -> "#e2e8f0"
        "sepia" -> "#3b2f21"
        else -> "#1e293b"
    }
    val styleInject = """
        <style>
          html, body {
            background-color: $bg !important;
            color: $fg !important;
            font-family: Georgia, "Times New Roman", serif;
            font-size: ${fontSizePx}px !important;
            line-height: 1.72 !important;
            margin: 0 !important;
            padding: 18px 18px 40px 18px !important;
            word-wrap: break-word;
          }
          p, div, span, li, h1, h2, h3, h4, blockquote {
            color: inherit !important;
            background-color: transparent !important;
            max-width: 100% !important;
          }
          img, svg { max-width: 100% !important; height: auto !important; }
          a { color: #38bdf8 !important; }
        </style>
    """.trimIndent()

    return if (rawHtml.contains("</head>", ignoreCase = true)) {
        rawHtml.replace(Regex("</head>", RegexOption.IGNORE_CASE), "$styleInject</head>")
    } else {
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\">$styleInject</head><body>$rawHtml</body></html>"
    }
}

private fun cleanupOtherEpubCaches(cacheRoot: File, keepDirName: String) {
    val stale = cacheRoot.listFiles()?.filter { child ->
        child.isDirectory && child.name.startsWith("epub_cache_") && child.name != keepDirName
    }.orEmpty()
    if (stale.isEmpty()) return
    Thread {
        stale.forEach { dir -> runCatching { dir.deleteRecursively() } }
    }.apply {
        isDaemon = true
        name = "uol-epub-cache-clean"
        start()
    }
}

private fun loadEpubBook(context: Context, documentId: Long, sourcePathOrUri: String): ParsedEpubBook {
    val cacheName = "epub_cache_$documentId"
    cleanupOtherEpubCaches(context.cacheDir, cacheName)
    val bookCacheDir = File(context.cacheDir, cacheName).apply {
        if (exists()) deleteRecursively()
        mkdirs()
    }
    val cacheCanonical = bookCacheDir.canonicalPath
    val fileIndexLower = mutableMapOf<String, File>()

    val inputStream = if (sourcePathOrUri.startsWith("content://")) {
        context.contentResolver.openInputStream(Uri.parse(sourcePathOrUri))
            ?: throw IllegalStateException("Tidak dapat membuka berkas EPUB dari SAF URI.")
    } else {
        val file = File(sourcePathOrUri)
        if (!file.exists()) {
            throw IllegalStateException("Berkas EPUB tidak ditemukan di perangkat ($sourcePathOrUri).")
        }
        FileInputStream(file)
    }

    val copyBuf = ByteArray(64 * 1024)
    inputStream.use { raw ->
        ZipInputStream(BufferedInputStream(raw, 64 * 1024)).use { zis ->
            var entry = zis.nextEntry
            while (entry != null) {
                if (!entry.isDirectory) {
                    val normalized = entry.name.replace("\\", "/").trimStart('/')
                    if (!normalized.contains("..") && normalized.isNotBlank()) {
                        val outFile = File(bookCacheDir, normalized)
                        val outCanonical = outFile.canonicalPath
                        if (outCanonical.startsWith(cacheCanonical + File.separator)) {
                            outFile.parentFile?.mkdirs()
                            outFile.outputStream().buffered(64 * 1024).use { out ->
                                while (true) {
                                    val r = zis.read(copyBuf)
                                    if (r < 0) break
                                    if (r > 0) out.write(copyBuf, 0, r)
                                }
                            }
                            fileIndexLower[normalized.lowercase()] = outFile
                        }
                    }
                }
                zis.closeEntry()
                entry = zis.nextEntry
            }
        }
    }

    val containerFile = fileIndexLower["meta-inf/container.xml"]
    val opfPath = if (containerFile != null && containerFile.isFile) {
        parseOpfPathFromContainer(containerFile.readBytes())
    } else {
        fileIndexLower.keys.firstOrNull { it.endsWith(".opf", ignoreCase = true) }
    } ?: throw IllegalStateException("Struktur META-INF/container.xml / OPF tidak ditemukan dalam EPUB.")

    val opfDir = opfPath.substringBeforeLast('/', "")
    val opfFile = fileIndexLower[opfPath.lowercase()] ?: File(bookCacheDir, opfPath)
    if (!opfFile.isFile) {
        throw IllegalStateException("Berkas OPF ($opfPath) tidak ditemukan.")
    }

    val chapters = parseSpineFromOpf(opfFile.readBytes(), opfDir, fileIndexLower)
    if (chapters.isEmpty()) {
        val fallbackHtml = fileIndexLower.keys
            .filter { it.endsWith(".xhtml", true) || it.endsWith(".html", true) || it.endsWith(".htm", true) }
            .sorted()
            .mapIndexed { idx, path ->
                EpubChapterEntry(idx + 1, "Bagian ${idx + 1}", path)
            }
        if (fallbackHtml.isEmpty()) {
            throw IllegalStateException("Tidak ada konten HTML/XHTML yang dapat ditampilkan di EPUB.")
        }
        return ParsedEpubBook(fallbackHtml, bookCacheDir, fileIndexLower)
    }
    return ParsedEpubBook(chapters, bookCacheDir, fileIndexLower)
}

private fun parseOpfPathFromContainer(bytes: ByteArray): String? {
    val factory = XmlPullParserFactory.newInstance().apply { isNamespaceAware = false }
    val parser = factory.newPullParser()
    parser.setInput(ByteArrayInputStream(bytes), "UTF-8")
    var event = parser.eventType
    while (event != XmlPullParser.END_DOCUMENT) {
        if (event == XmlPullParser.START_TAG && parser.name.equals("rootfile", ignoreCase = true)) {
            val fullPath = parser.getAttributeValue(null, "full-path")
            if (!fullPath.isNullOrBlank()) return fullPath.replace("\\", "/").trimStart('/')
        }
        event = parser.next()
    }
    return null
}

private fun parseSpineFromOpf(
    opfBytes: ByteArray,
    opfDir: String,
    fileIndexLower: Map<String, File>,
): List<EpubChapterEntry> {
    val manifestHrefs = mutableMapOf<String, String>()
    val manifestMedia = mutableMapOf<String, String>()
    val spineIds = mutableListOf<String>()
    var ncxId: String? = null

    val factory = XmlPullParserFactory.newInstance().apply { isNamespaceAware = false }
    val parser = factory.newPullParser()
    parser.setInput(ByteArrayInputStream(opfBytes), "UTF-8")

    var event = parser.eventType
    while (event != XmlPullParser.END_DOCUMENT) {
        if (event == XmlPullParser.START_TAG) {
            val tag = parser.name.substringAfter(':')
            when {
                tag.equals("item", ignoreCase = true) -> {
                    val id = parser.getAttributeValue(null, "id").orEmpty()
                    val href = parser.getAttributeValue(null, "href").orEmpty()
                    val media = parser.getAttributeValue(null, "media-type").orEmpty()
                    if (id.isNotBlank() && href.isNotBlank()) {
                        val decoded = runCatching { URLDecoder.decode(href, "UTF-8") }.getOrDefault(href)
                        val resolved = if (opfDir.isBlank()) decoded else "$opfDir/$decoded"
                        manifestHrefs[id] = resolved.replace("\\", "/").trimStart('/')
                        manifestMedia[id] = media
                    }
                }
                tag.equals("spine", ignoreCase = true) -> {
                    ncxId = parser.getAttributeValue(null, "toc")
                }
                tag.equals("itemref", ignoreCase = true) -> {
                    val idref = parser.getAttributeValue(null, "idref").orEmpty()
                    if (idref.isNotBlank()) spineIds.add(idref)
                }
            }
        }
        event = parser.next()
    }

    val tocTitles = mutableMapOf<String, String>()
    val ncxPath = ncxId?.let { manifestHrefs[it] }
        ?: manifestHrefs.values.firstOrNull { it.endsWith(".ncx", ignoreCase = true) }
    val ncxFile = ncxPath?.let { fileIndexLower[it.lowercase()] }
    if (ncxPath != null && ncxFile != null && ncxFile.isFile) {
        val ncxDir = ncxPath.substringBeforeLast('/', "")
        runCatching {
            parseNcxTitles(ncxFile.readBytes(), ncxDir, tocTitles)
        }
    }

    val chapters = mutableListOf<EpubChapterEntry>()
    spineIds.forEachIndexed { idx, idref ->
        val path = manifestHrefs[idref] ?: return@forEachIndexed
        val media = manifestMedia[idref].orEmpty()
        if (media.contains("html", ignoreCase = true) ||
            path.endsWith(".xhtml", true) ||
            path.endsWith(".html", true) ||
            path.endsWith(".htm", true)
        ) {
            val title = tocTitles[path]
                ?: path.substringAfterLast('/').substringBeforeLast('.').replace('_', ' ').replace('-', ' ')
            chapters.add(
                EpubChapterEntry(
                    index = chapters.size + 1,
                    title = title.ifBlank { "Bagian ${chapters.size + 1}" },
                    href = path,
                ),
            )
        }
    }
    return chapters
}

private fun parseNcxTitles(ncxBytes: ByteArray, ncxDir: String, outTitles: MutableMap<String, String>) {
    val factory = XmlPullParserFactory.newInstance().apply { isNamespaceAware = false }
    val parser = factory.newPullParser()
    parser.setInput(ByteArrayInputStream(ncxBytes), "UTF-8")

    var inNavLabel = false
    var inText = false
    var currentLabel = ""
    var event = parser.eventType
    while (event != XmlPullParser.END_DOCUMENT) {
        when (event) {
            XmlPullParser.START_TAG -> {
                val tag = parser.name.substringAfter(':')
                when {
                    tag.equals("navLabel", true) -> inNavLabel = true
                    tag.equals("text", true) && inNavLabel -> inText = true
                    tag.equals("content", true) -> {
                        val src = parser.getAttributeValue(null, "src").orEmpty().substringBefore('#')
                        if (src.isNotBlank() && currentLabel.isNotBlank()) {
                            val decoded = runCatching { URLDecoder.decode(src, "UTF-8") }.getOrDefault(src)
                            val resolved = if (ncxDir.isBlank()) decoded else "$ncxDir/$decoded"
                            outTitles.putIfAbsent(resolved.replace("\\", "/").trimStart('/'), currentLabel.trim())
                        }
                    }
                }
            }
            XmlPullParser.TEXT -> {
                if (inText) {
                    currentLabel = parser.text.orEmpty()
                }
            }
            XmlPullParser.END_TAG -> {
                val tag = parser.name.substringAfter(':')
                when {
                    tag.equals("text", true) -> inText = false
                    tag.equals("navLabel", true) -> inNavLabel = false
                    tag.equals("navPoint", true) -> currentLabel = ""
                }
            }
        }
        event = parser.next()
    }
}
