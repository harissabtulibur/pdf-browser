package com.uol.library.ui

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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.FindInPage
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.uol.library.data.AndroidBookmarkItem
import com.uol.library.data.AndroidDashboardSummary
import com.uol.library.data.AndroidDocumentItem
import com.uol.library.data.AndroidNoteItem
import com.uol.library.data.AndroidReadingHistoryItem
import com.uol.library.data.AndroidSearchResult
import com.uol.library.ocr.AndroidOcrCapabilities
import com.uol.library.ocr.AndroidOcrProgress
import com.uol.library.ocr.AndroidOcrRunState
import com.uol.library.reader.AndroidExternalPdfOpenResult
import kotlinx.coroutines.launch

enum class AndroidNavSection(val label: String, val icon: ImageVector) {
    DASHBOARD("Dashboard", Icons.Default.Home),
    DOCUMENTS("Dokumen & Impor", Icons.Default.Description),
    SEARCH("Pencarian", Icons.Default.Search),
    UNINDEXED("Belum Terindeks / OCR", Icons.Default.FindInPage),
    BOOKMARKS("Bookmark", Icons.Default.Bookmark),
    NOTES("Catatan", Icons.Default.Edit),
    HISTORY("Riwayat Membaca", Icons.Default.History),
    SETTINGS("Pengaturan", Icons.Default.Settings),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LibraryShellScreen(
    activeSection: AndroidNavSection,
    onSectionChange: (AndroidNavSection) -> Unit,
    summary: AndroidDashboardSummary,
    documents: List<AndroidDocumentItem>,
    unindexedDocuments: List<AndroidDocumentItem>,
    bookmarks: List<AndroidBookmarkItem>,
    notes: List<AndroidNoteItem>,
    readingHistory: List<AndroidReadingHistoryItem>,
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    onSubmitSearch: (String) -> Unit,
    searchResults: List<AndroidSearchResult>,
    ocrCapabilities: AndroidOcrCapabilities,
    ocrProgress: AndroidOcrProgress,
    ocrLanguage: String,
    onOcrLanguageChange: (String) -> Unit,
    statusMessage: String?,
    onDismissStatusMessage: () -> Unit,
    externalNotice: AndroidExternalPdfOpenResult?,
    externalNoticeDocumentId: Long?,
    onDismissExternalNotice: () -> Unit,
    onImportPdfClick: () -> Unit,
    onOpenInternalReader: (documentId: Long, pageNumber: Int) -> Unit,
    onOpenExternalPdf: (documentId: Long, relativePath: String, pageNumber: Int) -> Unit,
    onDeleteBookmark: (bookmarkId: Long) -> Unit,
    onDeleteNote: (noteId: Long) -> Unit,
    onStartOcr: () -> Unit,
    onPauseOcr: () -> Unit,
    onResumeOcr: () -> Unit,
    onCancelOcr: () -> Unit,
) {
    val drawerState = rememberDrawerState(initialValue = DrawerValue.Closed)
    val scope = rememberCoroutineScope()

    ModalNavigationDrawer(
        drawerState = drawerState,
        gesturesEnabled = true,
        drawerContent = {
            ModalDrawerSheet(modifier = Modifier.width(296.dp)) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState())
                        .padding(vertical = 12.dp),
                ) {
                    Text(
                        text = "UNIVERSAL OFFLINE LIBRARY",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
                    )
                    Text(
                        text = "Perpustakaan PDF Offline · OCR Android",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 20.dp, vertical = 2.dp),
                    )
                    Spacer(Modifier.height(8.dp))
                    HorizontalDivider()
                    Spacer(Modifier.height(8.dp))
                    AndroidNavSection.entries.forEach { section ->
                        NavigationDrawerItem(
                            icon = { Icon(section.icon, contentDescription = null) },
                            label = { Text(section.label) },
                            selected = activeSection == section,
                            onClick = {
                                onSectionChange(section)
                                scope.launch { drawerState.close() }
                            },
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp),
                        )
                    }
                }
            }
        },
    ) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = {
                        Text(
                            text = activeSection.label,
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                    },
                    navigationIcon = {
                        IconButton(
                            onClick = {
                                scope.launch {
                                    if (drawerState.isOpen) drawerState.close() else drawerState.open()
                                }
                            },
                        ) {
                            Icon(
                                imageVector = Icons.Default.Menu,
                                contentDescription = "Tampilkan atau sembunyikan menu navigasi",
                            )
                        }
                    },
                    actions = {
                        IconButton(onClick = onImportPdfClick) {
                            Icon(
                                imageVector = Icons.Default.FolderOpen,
                                contentDescription = "Impor File PDF",
                            )
                        }
                    },
                )
            },
        ) { innerPadding ->
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding)
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (!statusMessage.isNullOrBlank()) {
                    Card(
                        colors = CardDefaults.cardColors(
                            containerColor = MaterialTheme.colorScheme.tertiaryContainer,
                        ),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = statusMessage,
                                style = MaterialTheme.typography.bodySmall,
                                modifier = Modifier.weight(1f),
                            )
                            OutlinedButton(onClick = onDismissStatusMessage) {
                                Text("Tutup")
                            }
                        }
                    }
                }

                if (externalNotice != null) {
                    ExternalPdfFallbackBanner(
                        notice = externalNotice,
                        onDismiss = onDismissExternalNotice,
                        onJumpInternal = { docId ->
                            onDismissExternalNotice()
                            onOpenInternalReader(docId, externalNotice.targetPage)
                        },
                        firstMatchingDocId = externalNoticeDocumentId
                            ?: searchResults.firstOrNull()?.documentId
                            ?: documents.firstOrNull()?.id,
                    )
                }

                when (activeSection) {
                    AndroidNavSection.DASHBOARD -> {
                        DashboardSectionContent(
                            summary = summary,
                            documents = documents,
                            ocrCapabilities = ocrCapabilities,
                            ocrProgress = ocrProgress,
                            onImportPdf = onImportPdfClick,
                            onNavigate = onSectionChange,
                            onOpenInternal = onOpenInternalReader,
                            onOpenExternalPdf = { docId, rel, page -> onOpenExternalPdf(docId, rel, page) },
                        )
                    }

                    AndroidNavSection.DOCUMENTS -> {
                        DocumentsSectionContent(
                            documents = documents,
                            onImportPdf = onImportPdfClick,
                            onOpenInternal = onOpenInternalReader,
                            onOpenExternalPdf = { docId, rel, page -> onOpenExternalPdf(docId, rel, page) },
                        )
                    }

                    AndroidNavSection.SEARCH -> {
                        SearchSectionContent(
                            searchQuery = searchQuery,
                            onSearchQueryChange = onSearchQueryChange,
                            onSubmitSearch = onSubmitSearch,
                            searchResults = searchResults,
                            totalDocuments = documents.size,
                            onImportPdf = onImportPdfClick,
                            onOpenInternal = onOpenInternalReader,
                            onOpenExternalPdf = { docId, rel, page -> onOpenExternalPdf(docId, rel, page) },
                        )
                    }

                    AndroidNavSection.UNINDEXED -> {
                        UnindexedOcrSectionContent(
                            unindexedDocuments = unindexedDocuments,
                            ocrCapabilities = ocrCapabilities,
                            ocrProgress = ocrProgress,
                            onStartOcr = onStartOcr,
                            onPauseOcr = onPauseOcr,
                            onResumeOcr = onResumeOcr,
                            onCancelOcr = onCancelOcr,
                            onOpenInternal = onOpenInternalReader,
                        )
                    }

                    AndroidNavSection.BOOKMARKS -> {
                        BookmarksSectionContent(
                            bookmarks = bookmarks,
                            onOpenInternal = onOpenInternalReader,
                            onDeleteBookmark = onDeleteBookmark,
                        )
                    }

                    AndroidNavSection.NOTES -> {
                        NotesSectionContent(
                            notes = notes,
                            onOpenInternal = onOpenInternalReader,
                            onDeleteNote = onDeleteNote,
                        )
                    }

                    AndroidNavSection.HISTORY -> {
                        HistorySectionContent(
                            history = readingHistory,
                            onOpenInternal = onOpenInternalReader,
                        )
                    }

                    AndroidNavSection.SETTINGS -> {
                        SettingsSectionContent(
                            ocrCapabilities = ocrCapabilities,
                            ocrLanguage = ocrLanguage,
                            onOcrLanguageChange = onOcrLanguageChange,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ExternalPdfFallbackBanner(
    notice: AndroidExternalPdfOpenResult,
    onDismiss: () -> Unit,
    onJumpInternal: (Long) -> Unit,
    firstMatchingDocId: Long?,
) {
    Card(
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.secondaryContainer,
        ),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "Info Buka PDF Asli (Halaman ${notice.targetPage})",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = notice.message,
                style = MaterialTheme.typography.bodySmall,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (firstMatchingDocId != null) {
                    Button(onClick = { onJumpInternal(firstMatchingDocId) }) {
                        Text("Buka Halaman ${notice.targetPage} di Internal")
                    }
                }
                OutlinedButton(onClick = onDismiss) {
                    Text("Tutup")
                }
            }
        }
    }
}

@Composable
private fun DashboardSectionContent(
    summary: AndroidDashboardSummary,
    documents: List<AndroidDocumentItem>,
    ocrCapabilities: AndroidOcrCapabilities,
    ocrProgress: AndroidOcrProgress,
    onImportPdf: () -> Unit,
    onNavigate: (AndroidNavSection) -> Unit,
    onOpenInternal: (Long, Int) -> Unit,
    onOpenExternalPdf: (Long, String, Int) -> Unit,
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = "Ringkasan Perpustakaan Offline",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        SummaryStatTile("Dokumen", summary.totalDocuments.toString(), Modifier.weight(1f))
                        SummaryStatTile("Ter-OCR", "${summary.completedOcrPages}/${summary.totalPages}", Modifier.weight(1f))
                        SummaryStatTile("Menunggu", summary.pendingOcrPages.toString(), Modifier.weight(1f))
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        SummaryStatTile("Bookmark", summary.bookmarkCount.toString(), Modifier.weight(1f))
                        SummaryStatTile("Catatan", summary.noteCount.toString(), Modifier.weight(1f))
                        SummaryStatTile("Riwayat", summary.historyCount.toString(), Modifier.weight(1f))
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Button(onClick = onImportPdf, modifier = Modifier.weight(1f)) {
                            Icon(Icons.Default.FolderOpen, contentDescription = null)
                            Spacer(Modifier.width(6.dp))
                            Text("Impor PDF")
                        }
                        OutlinedButton(
                            onClick = { onNavigate(AndroidNavSection.SEARCH) },
                            modifier = Modifier.weight(1f),
                        ) {
                            Icon(Icons.Default.Search, contentDescription = null)
                            Spacer(Modifier.width(6.dp))
                            Text("Pencarian")
                        }
                    }
                    OutlinedButton(
                        onClick = { onNavigate(AndroidNavSection.UNINDEXED) },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            if (ocrProgress.state == AndroidOcrRunState.RUNNING) {
                                "Antrean OCR Berjalan (${ocrProgress.processedPages}/${ocrProgress.totalPages})"
                            } else {
                                "Kelola OCR Offline (${ocrCapabilities.installedLanguages.joinToString("+").ifEmpty { "memuat..." }})"
                            },
                        )
                    }
                }
            }
        }

        if (documents.isEmpty()) {
            item {
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = "Belum Ada Dokumen di Koleksi Android",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = "Tekan \"Impor PDF\" untuk memilih file PDF dari penyimpanan HP, microSD, atau Downloads. Setelah diimpor, Anda dapat membaca di aplikasi internal, menjalankan OCR offline (ind+eng), mencari kata, menambah bookmark/catatan, atau membuka PDF asli.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
            }
        } else {
            item {
                Text(
                    text = "Dokumen Terbaru (${documents.size})",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            items(documents.take(8), key = { it.id }) { doc ->
                DocumentCard(
                    doc = doc,
                    onOpenInternal = { onOpenInternal(doc.id, 1) },
                    onOpenExternalPdf = { onOpenExternalPdf(doc.id, doc.relativePath, 1) },
                )
            }
        }
    }
}

@Composable
private fun SummaryStatTile(label: String, value: String, modifier: Modifier = Modifier) {
    Surface(
        modifier = modifier,
        tonalElevation = 2.dp,
        shape = MaterialTheme.shapes.small,
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(value, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun DocumentsSectionContent(
    documents: List<AndroidDocumentItem>,
    onImportPdf: () -> Unit,
    onOpenInternal: (Long, Int) -> Unit,
    onOpenExternalPdf: (Long, String, Int) -> Unit,
) {
    Column(modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Button(onClick = onImportPdf, modifier = Modifier.fillMaxWidth()) {
            Icon(Icons.Default.FolderOpen, contentDescription = null)
            Spacer(Modifier.width(8.dp))
            Text("Pilih & Impor File PDF dari HP")
        }
        if (documents.isEmpty()) {
            Card(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = "Belum ada berkas PDF diimpor. Gunakan tombol di atas untuk memilih satu atau beberapa PDF dari perangkat Anda.",
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(16.dp),
                )
            }
        } else {
            LazyColumn(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                items(documents, key = { it.id }) { doc ->
                    DocumentCard(
                        doc = doc,
                        onOpenInternal = { onOpenInternal(doc.id, 1) },
                        onOpenExternalPdf = { onOpenExternalPdf(doc.id, doc.relativePath, 1) },
                    )
                }
            }
        }
    }
}

@Composable
private fun DocumentCard(
    doc: AndroidDocumentItem,
    onOpenInternal: () -> Unit,
    onOpenExternalPdf: () -> Unit,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = "${doc.format} · ${doc.totalPages} halaman · OCR ${doc.ocrPages}/${doc.totalPages} (${doc.ocrStatus})",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary,
            )
            Text(
                text = doc.title,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            if (doc.pendingPages > 0 || doc.failedOcrPages > 0) {
                Text(
                    text = "Menunggu OCR: ${doc.pendingPages} hal · Gagal: ${doc.failedOcrPages} hal",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Button(onClick = onOpenInternal) {
                    Text("Buka di Aplikasi Internal")
                }
                OutlinedButton(onClick = onOpenExternalPdf) {
                    Icon(Icons.Default.OpenInNew, contentDescription = null)
                    Spacer(Modifier.width(4.dp))
                    Text("Buka PDF Asli")
                }
            }
        }
    }
}

@Composable
private fun SearchSectionContent(
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    onSubmitSearch: (String) -> Unit,
    searchResults: List<AndroidSearchResult>,
    totalDocuments: Int,
    onImportPdf: () -> Unit,
    onOpenInternal: (Long, Int) -> Unit,
    onOpenExternalPdf: (Long, String, Int) -> Unit,
) {
    Column(modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        FocusClearingSearchBar(
            query = searchQuery,
            onQueryChange = onSearchQueryChange,
            onSearchSubmit = {
                if (searchQuery.isNotBlank()) {
                    onSubmitSearch(searchQuery)
                }
            },
        )

        if (searchQuery.trim().length < 2) {
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = if (totalDocuments == 0) {
                            "Impor file PDF terlebih dahulu, lalu jalankan OCR untuk mencari isi halaman secara offline."
                        } else {
                            "Ketik minimal 2 huruf kata kunci di kotak pencarian untuk menemukan halaman pada $totalDocuments dokumen lokal."
                        },
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    if (totalDocuments == 0) {
                        Button(onClick = onImportPdf) {
                            Text("Impor PDF Sekarang")
                        }
                    }
                }
            }
        } else if (searchResults.isEmpty()) {
            Card(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = "Tidak ditemukan hasil untuk \"$searchQuery\". Jika dokumen berupa PDF hasil scan, pastikan OCR offline sudah dijalankan di menu Belum Terindeks / OCR.",
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(16.dp),
                )
            }
        } else {
            LazyColumn(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                items(searchResults, key = { "${it.documentId}-${it.pageNumber}-${it.matchType}" }) { item ->
                    SearchResultCard(
                        item = item,
                        onOpenInternal = {
                            onOpenInternal(item.documentId, item.pageNumber ?: 1)
                        },
                        onOpenExternalPdf = {
                            onOpenExternalPdf(item.documentId, item.relativePath, item.pageNumber ?: 1)
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun UnindexedOcrSectionContent(
    unindexedDocuments: List<AndroidDocumentItem>,
    ocrCapabilities: AndroidOcrCapabilities,
    ocrProgress: AndroidOcrProgress,
    onStartOcr: () -> Unit,
    onPauseOcr: () -> Unit,
    onResumeOcr: () -> Unit,
    onCancelOcr: () -> Unit,
    onOpenInternal: (Long, Int) -> Unit,
) {
    Column(modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        OcrControlCard(
            capabilities = ocrCapabilities,
            progress = ocrProgress,
            onStart = onStartOcr,
            onPause = onPauseOcr,
            onResume = onResumeOcr,
            onCancel = onCancelOcr,
        )

        if (unindexedDocuments.isEmpty()) {
            Card(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = "Tidak ada halaman tertunda untuk OCR saat ini. Impor PDF baru jika Anda ingin menjalankan OCR offline.",
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(16.dp),
                )
            }
        } else {
            LazyColumn(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                items(unindexedDocuments, key = { it.id }) { doc ->
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = doc.title,
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                text = "Selesai OCR: ${doc.ocrPages}/${doc.totalPages} hal · Menunggu: ${doc.pendingPages} hal · Gagal: ${doc.failedOcrPages} hal",
                                style = MaterialTheme.typography.bodySmall,
                            )
                            OutlinedButton(onClick = { onOpenInternal(doc.id, 1) }) {
                                Text("Buka di Pembaca Internal")
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun BookmarksSectionContent(
    bookmarks: List<AndroidBookmarkItem>,
    onOpenInternal: (Long, Int) -> Unit,
    onDeleteBookmark: (Long) -> Unit,
) {
    if (bookmarks.isEmpty()) {
        Card(modifier = Modifier.fillMaxWidth()) {
            Text(
                text = "Belum ada bookmark. Buka dokumen di pembaca internal lalu tekan ikon tambah bookmark.",
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(16.dp),
            )
        }
    } else {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            items(bookmarks, key = { it.id }) { bm ->
                Card(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(bm.label, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                            Text(
                                "${bm.documentTitle} · Halaman ${bm.pageNumber}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Spacer(Modifier.height(6.dp))
                            Button(onClick = { onOpenInternal(bm.documentId, bm.pageNumber) }) {
                                Text("Buka Halaman ${bm.pageNumber}")
                            }
                        }
                        IconButton(onClick = { onDeleteBookmark(bm.id) }) {
                            Icon(Icons.Default.Delete, contentDescription = "Hapus Bookmark")
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun NotesSectionContent(
    notes: List<AndroidNoteItem>,
    onOpenInternal: (Long, Int) -> Unit,
    onDeleteNote: (Long) -> Unit,
) {
    if (notes.isEmpty()) {
        Card(modifier = Modifier.fillMaxWidth()) {
            Text(
                text = "Belum ada catatan. Buka dokumen di pembaca internal lalu tekan ikon tambah catatan.",
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(16.dp),
            )
        }
    } else {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            items(notes, key = { it.id }) { note ->
                Card(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.Top,
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                "${note.documentTitle} · Halaman ${note.pageNumber}",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            Text(note.noteText, style = MaterialTheme.typography.bodyMedium)
                            Spacer(Modifier.height(4.dp))
                            Button(onClick = { onOpenInternal(note.documentId, note.pageNumber) }) {
                                Text("Buka Halaman ${note.pageNumber}")
                            }
                        }
                        IconButton(onClick = { onDeleteNote(note.id) }) {
                            Icon(Icons.Default.Delete, contentDescription = "Hapus Catatan")
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HistorySectionContent(
    history: List<AndroidReadingHistoryItem>,
    onOpenInternal: (Long, Int) -> Unit,
) {
    if (history.isEmpty()) {
        Card(modifier = Modifier.fillMaxWidth()) {
            Text(
                text = "Riwayat membaca masih kosong. Dokumen yang dibuka di pembaca internal akan tercatat di sini.",
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(16.dp),
            )
        }
    } else {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            items(history, key = { it.id }) { item ->
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(item.documentTitle, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                        Text(
                            "Terakhir dibaca: Halaman ${item.lastPage}/${item.totalPages} (${item.progressPercent.toInt()}%)",
                            style = MaterialTheme.typography.bodySmall,
                        )
                        Button(onClick = { onOpenInternal(item.documentId, item.lastPage) }) {
                            Text("Lanjutkan Halaman ${item.lastPage}")
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SettingsSectionContent(
    ocrCapabilities: AndroidOcrCapabilities,
    ocrLanguage: String,
    onOcrLanguageChange: (String) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "Pengaturan OCR Offline Android",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = "Engine: Tesseract4Android (JNI native Android, terpisah dari Windows).",
                    style = MaterialTheme.typography.bodySmall,
                )
                Text(
                    text = "Model terpasang: ${ocrCapabilities.installedLanguages.joinToString(", ").ifEmpty { "Belum ditemukan" }}",
                    style = MaterialTheme.typography.bodySmall,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("ind+eng", "ind", "eng").forEach { lang ->
                        FilterChip(
                            selected = ocrLanguage == lang,
                            onClick = { onOcrLanguageChange(lang) },
                            label = { Text(lang) },
                        )
                    }
                }
            }
        }
        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = "Mode Privasi & Offline Penuh",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = "Aplikasi Android ini tidak memiliki izin akses internet dan memproses seluruh pencarian SQLite, pembacaan PDF, serta OCR secara lokal di perangkat.",
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
    }
}

/**
 * Search input displaying "Cari di sini" ONLY while unfocused & empty;
 * clears placeholder immediately when tapped/focused with active cursor.
 */
@Composable
private fun FocusClearingSearchBar(
    query: String,
    onQueryChange: (String) -> Unit,
    onSearchSubmit: () -> Unit,
) {
    var isFocused by remember { mutableStateOf(false) }
    val focusManager = LocalFocusManager.current

    Surface(
        tonalElevation = 2.dp,
        shape = MaterialTheme.shapes.medium,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = Icons.Default.Search,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.width(10.dp))
            Box(modifier = Modifier.weight(1f)) {
                if (query.isEmpty() && !isFocused) {
                    Text(
                        text = "Cari di sini",
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                BasicTextField(
                    value = query,
                    onValueChange = onQueryChange,
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodyLarge.copy(
                        color = MaterialTheme.colorScheme.onSurface,
                    ),
                    cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(
                        onSearch = {
                            focusManager.clearFocus()
                            onSearchSubmit()
                        },
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .onFocusChanged { focusState ->
                            isFocused = focusState.isFocused
                        },
                )
            }
        }
    }
}

@Composable
private fun SearchResultCard(
    item: AndroidSearchResult,
    onOpenInternal: () -> Unit,
    onOpenExternalPdf: () -> Unit,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = "${item.format} · ${item.matchType}${item.pageNumber?.let { " · Halaman $it" } ?: ""}",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary,
            )
            Text(
                text = item.title,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = item.snippet,
                style = MaterialTheme.typography.bodyMedium,
            )
            if (item.format == "PDF") {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Button(onClick = onOpenInternal) {
                        Text("Buka di Aplikasi Internal")
                    }
                    OutlinedButton(onClick = onOpenExternalPdf) {
                        Text("Buka PDF Asli")
                    }
                }
            }
        }
    }
}

@Composable
private fun OcrControlCard(
    capabilities: AndroidOcrCapabilities,
    progress: AndroidOcrProgress,
    onStart: () -> Unit,
    onPause: () -> Unit,
    onResume: () -> Unit,
    onCancel: () -> Unit,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "OCR Offline Android (Tesseract4Android · ${capabilities.installedLanguages.joinToString("+").ifEmpty { "memeriksa tessdata..." }})",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
            )
            if (progress.totalPages > 0) {
                val fraction = (progress.processedPages.toFloat() / progress.totalPages.toFloat()).coerceIn(0f, 1f)
                LinearProgressIndicator(
                    progress = { fraction },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (progress.message.isNotBlank()) {
                Text(
                    text = progress.message,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (progress.state != AndroidOcrRunState.RUNNING && progress.state != AndroidOcrRunState.PAUSED) {
                    Button(onClick = onStart) { Text("Mulai OCR") }
                }
                if (progress.state == AndroidOcrRunState.RUNNING) {
                    OutlinedButton(onClick = onPause) { Text("Pause") }
                }
                if (progress.state == AndroidOcrRunState.PAUSED) {
                    Button(onClick = onResume) { Text("Lanjutkan") }
                }
                if (progress.state == AndroidOcrRunState.RUNNING || progress.state == AndroidOcrRunState.PAUSED) {
                    OutlinedButton(onClick = onCancel) { Text("Batalkan") }
                }
            }
        }
    }
}
