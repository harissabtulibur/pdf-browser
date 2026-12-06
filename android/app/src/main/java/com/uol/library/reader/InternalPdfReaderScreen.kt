package com.uol.library.reader

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.BookmarkAdd
import androidx.compose.material.icons.filled.ChevronLeft
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.DarkMode
import androidx.compose.material.icons.filled.LightMode
import androidx.compose.material.icons.filled.NoteAdd
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material.icons.filled.ZoomIn
import androidx.compose.material.icons.filled.ZoomOut
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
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
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

private val DARK_INVERT_COLOR_FILTER = ColorFilter.colorMatrix(
    ColorMatrix(
        floatArrayOf(
            -1f, 0f, 0f, 0f, 255f,
            0f, -1f, 0f, 0f, 255f,
            0f, 0f, -1f, 0f, 255f,
            0f, 0f, 0f, 1f, 0f,
        ),
    ),
)

/**
 * Offline single-page PDF reader built on native Android PdfRenderer (safe for 4 GB RAM).
 * Supports both local File paths and Android SAF content:// URIs, plus a non-destructive night
 * display filter synced with app theme (never modifies the original PDF binary).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun InternalPdfReaderScreen(
    documentId: Long,
    documentTitle: String,
    filePath: String,
    relativePath: String,
    initialPage: Int,
    initialDarkInvert: Boolean = false,
    onClose: () -> Unit,
    onPageChanged: (page: Int, totalPages: Int) -> Unit,
    onAddBookmark: (page: Int, label: String) -> Unit,
    onAddNote: (page: Int, noteText: String) -> Unit,
    onOpenExternalPdf: (sourcePathOrUri: String, page: Int) -> Unit,
) {
    val context = LocalContext.current
    var currentPage by remember(documentId, initialPage) { mutableIntStateOf(initialPage.coerceAtLeast(1)) }
    var totalPages by remember(documentId) { mutableIntStateOf(1) }
    var zoomScale by remember { mutableFloatStateOf(1.0f) }
    var nightInvert by remember(documentId, initialDarkInvert) { mutableStateOf(initialDarkInvert) }
    var renderedBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var renderError by remember { mutableStateOf<String?>(null) }
    var isLoading by remember { mutableStateOf(true) }

    var showBookmarkDialog by remember { mutableStateOf(false) }
    var bookmarkLabel by remember { mutableStateOf("") }
    var showNoteDialog by remember { mutableStateOf(false) }
    var noteInput by remember { mutableStateOf("") }

    LaunchedEffect(filePath, currentPage, zoomScale) {
        isLoading = true
        renderError = null
        val oldBitmap = renderedBitmap
        val result = withContext(Dispatchers.IO) {
            runCatching {
                val pfd = if (filePath.startsWith("content://")) {
                    context.contentResolver.openFileDescriptor(Uri.parse(filePath), "r")
                        ?: throw IllegalStateException("Tidak dapat membuka dokumen PDF dari folder SAF.")
                } else {
                    val file = File(filePath)
                    if (!file.exists()) {
                        throw IllegalStateException("Berkas PDF tidak ditemukan di perangkat ($relativePath). Gunakan Relink Folder jika file berada di penyimpanan lain.")
                    }
                    ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
                }
                pfd.use { descriptor ->
                    PdfRenderer(descriptor).use { renderer ->
                        val count = renderer.pageCount.coerceAtLeast(1)
                        val clampedPage = currentPage.coerceIn(1, count)
                        renderer.openPage(clampedPage - 1).use { page ->
                            val baseScale = 1.6f * zoomScale.coerceIn(0.75f, 2.25f)
                            val rawW = (page.width * baseScale).toInt().coerceAtLeast(1)
                            val rawH = (page.height * baseScale).toInt().coerceAtLeast(1)
                            val maxDim = if (zoomScale > 1.25f) 2048 else 1600
                            val ratio = minOf(1f, maxDim.toFloat() / maxOf(rawW, rawH).toFloat())
                            val w = (rawW * ratio).toInt().coerceAtLeast(1)
                            val h = (rawH * ratio).toInt().coerceAtLeast(1)
                            val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                            bmp.eraseColor(Color.WHITE)
                            page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                            Triple(bmp, count, clampedPage)
                        }
                    }
                }
            }
        }
        result.onSuccess { (bmp, count, clampedPage) ->
            totalPages = count
            if (clampedPage != currentPage) {
                currentPage = clampedPage
            }
            renderedBitmap = bmp
            oldBitmap?.recycle()
            onPageChanged(clampedPage, count)
        }.onFailure { err ->
            renderError = err.message ?: "Gagal merender halaman PDF."
        }
        isLoading = false
    }

    DisposableEffect(Unit) {
        onDispose {
            renderedBitmap?.recycle()
            renderedBitmap = null
        }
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
                            text = "Halaman $currentPage / $totalPages",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                },
                actions = {
                    IconButton(onClick = { nightInvert = !nightInvert }) {
                        Icon(
                            imageVector = if (nightInvert) Icons.Default.LightMode else Icons.Default.DarkMode,
                            contentDescription = if (nightInvert) "Tampilan Kertas Terang" else "Filter Mode Malam PDF",
                        )
                    }
                    IconButton(onClick = {
                        bookmarkLabel = "Halaman $currentPage — $documentTitle"
                        showBookmarkDialog = true
                    }) {
                        Icon(Icons.Default.BookmarkAdd, contentDescription = "Tambah Bookmark")
                    }
                    IconButton(onClick = {
                        noteInput = ""
                        showNoteDialog = true
                    }) {
                        Icon(Icons.Default.NoteAdd, contentDescription = "Tambah Catatan")
                    }
                    IconButton(onClick = { onOpenExternalPdf(filePath, currentPage) }) {
                        Icon(Icons.Default.OpenInNew, contentDescription = "Buka PDF Asli")
                    }
                },
            )
        },
        bottomBar = {
            Surface(tonalElevation = 4.dp) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        OutlinedButton(
                            enabled = currentPage > 1,
                            onClick = { currentPage = (currentPage - 1).coerceAtLeast(1) },
                        ) {
                            Icon(Icons.Default.ChevronLeft, contentDescription = null)
                            Text("Prev")
                        }
                        Spacer(Modifier.width(6.dp))
                        OutlinedButton(
                            enabled = currentPage < totalPages,
                            onClick = { currentPage = (currentPage + 1).coerceAtMost(totalPages) },
                        ) {
                            Text("Next")
                            Icon(Icons.Default.ChevronRight, contentDescription = null)
                        }
                    }

                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = { zoomScale = (zoomScale - 0.25f).coerceAtLeast(0.75f) }) {
                            Icon(Icons.Default.ZoomOut, contentDescription = "Perkecil")
                        }
                        Text("${(zoomScale * 100).toInt()}%", style = MaterialTheme.typography.labelMedium)
                        IconButton(onClick = { zoomScale = (zoomScale + 0.25f).coerceAtMost(2.5f) }) {
                            Icon(Icons.Default.ZoomIn, contentDescription = "Perbesar")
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
                .background(
                    if (nightInvert) androidx.compose.ui.graphics.Color(0xFF0B1120)
                    else MaterialTheme.colorScheme.surfaceVariant,
                ),
            contentAlignment = Alignment.Center,
        ) {
            when {
                isLoading && renderedBitmap == null -> CircularProgressIndicator()
                renderError != null -> Column(
                    modifier = Modifier.padding(20.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(renderError ?: "Error", color = MaterialTheme.colorScheme.error)
                    Button(onClick = { onOpenExternalPdf(filePath, currentPage) }) {
                        Text("Buka PDF Asli")
                    }
                }
                renderedBitmap != null -> {
                    val vScroll = rememberScrollState()
                    val hScroll = rememberScrollState()
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(vScroll)
                            .horizontalScroll(hScroll)
                            .padding(12.dp),
                        contentAlignment = Alignment.TopCenter,
                    ) {
                        Image(
                            bitmap = renderedBitmap!!.asImageBitmap(),
                            contentDescription = "Halaman $currentPage dari $documentTitle",
                            contentScale = ContentScale.Fit,
                            colorFilter = if (nightInvert) DARK_INVERT_COLOR_FILTER else null,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
        }
    }

    if (showBookmarkDialog) {
        AlertDialog(
            onDismissRequest = { showBookmarkDialog = false },
            title = { Text("Simpan Bookmark (Halaman $currentPage)") },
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
                    onAddBookmark(currentPage, bookmarkLabel)
                    showBookmarkDialog = false
                }) { Text("Simpan") }
            },
            dismissButton = {
                TextButton(onClick = { showBookmarkDialog = false }) { Text("Batal") }
            },
        )
    }

    if (showNoteDialog) {
        AlertDialog(
            onDismissRequest = { showNoteDialog = false },
            title = { Text("Catatan Halaman $currentPage") },
            text = {
                Column {
                    OutlinedTextField(
                        value = noteInput,
                        onValueChange = { noteInput = it },
                        label = { Text("Isi catatan") },
                        minLines = 3,
                    )
                    Spacer(Modifier.height(4.dp))
                }
            },
            confirmButton = {
                Button(
                    enabled = noteInput.isNotBlank(),
                    onClick = {
                        onAddNote(currentPage, noteInput)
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
