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
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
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
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.uol.library.data.AndroidSearchResult
import com.uol.library.ocr.AndroidOcrCapabilities
import com.uol.library.ocr.AndroidOcrProgress
import com.uol.library.ocr.AndroidOcrRunState
import com.uol.library.reader.AndroidExternalPdfOpenResult
import kotlinx.coroutines.launch

enum class AndroidNavSection(val label: String) {
    DASHBOARD("Dashboard"),
    SEARCH("Pencarian"),
    UNINDEXED("Belum Terindeks / OCR"),
    BOOKMARKS("Bookmark"),
    NOTES("Catatan"),
    HISTORY("Riwayat Membaca"),
    SETTINGS("Pengaturan"),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LibraryShellScreen(
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    onSubmitSearch: (String) -> Unit,
    searchResults: List<AndroidSearchResult>,
    ocrCapabilities: AndroidOcrCapabilities,
    ocrProgress: AndroidOcrProgress,
    externalNotice: AndroidExternalPdfOpenResult?,
    onDismissExternalNotice: () -> Unit,
    onOpenInternalReader: (documentId: Long, pageNumber: Int) -> Unit,
    onOpenExternalPdf: (relativePath: String, pageNumber: Int) -> Unit,
    onStartOcr: () -> Unit,
    onPauseOcr: () -> Unit,
    onResumeOcr: () -> Unit,
    onCancelOcr: () -> Unit,
) {
    val drawerState = rememberDrawerState(initialValue = DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    var activeSection by remember { mutableStateOf(AndroidNavSection.SEARCH) }

    ModalNavigationDrawer(
        drawerState = drawerState,
        drawerContent = {
            ModalDrawerSheet {
                Spacer(Modifier.height(16.dp))
                Text(
                    text = "UNIVERSAL OFFLINE LIBRARY",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                )
                HorizontalDivider()
                Spacer(Modifier.height(8.dp))
                AndroidNavSection.entries.forEach { section ->
                    NavigationDrawerItem(
                        label = { Text(section.label) },
                        selected = activeSection == section,
                        onClick = {
                            activeSection = section
                            scope.launch { drawerState.close() }
                        },
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp),
                    )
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
                FocusClearingSearchBar(
                    query = searchQuery,
                    onQueryChange = onSearchQueryChange,
                    onSearchSubmit = {
                        if (searchQuery.isNotBlank()) {
                            onSubmitSearch(searchQuery)
                        }
                    },
                )

                OcrControlCard(
                    capabilities = ocrCapabilities,
                    progress = ocrProgress,
                    onStart = onStartOcr,
                    onPause = onPauseOcr,
                    onResume = onResumeOcr,
                    onCancel = onCancelOcr,
                )

                if (externalNotice != null) {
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
                                text = "Info Buka PDF Asli (Halaman ${externalNotice.targetPage})",
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.Bold,
                            )
                            Text(
                                text = externalNotice.message,
                                style = MaterialTheme.typography.bodySmall,
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(onClick = onDismissExternalNotice) {
                                    Text("Tutup")
                                }
                            }
                        }
                    }
                }

                LazyColumn(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    items(searchResults, key = { "${it.documentId}-${it.pageNumber}-${it.matchType}" }) { item ->
                        SearchResultCard(
                            item = item,
                            onOpenInternal = {
                                onOpenInternalReader(item.documentId, item.pageNumber ?: 1)
                            },
                            onOpenExternalPdf = {
                                onOpenExternalPdf(item.relativePath, item.pageNumber ?: 1)
                            },
                        )
                    }
                }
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
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = "OCR Offline Android (Tesseract4Android · ${capabilities.installedLanguages.joinToString("+").ifEmpty { "menunggu tessdata" }})",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
            )
            if (progress.message.isNotBlank()) {
                Text(
                    text = progress.message,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (progress.state != AndroidOcrRunState.RUNNING && progress.state != AndroidOcrRunState.PAUSED) {
                    OutlinedButton(onClick = onStart) { Text("Mulai OCR") }
                }
                if (progress.state == AndroidOcrRunState.RUNNING) {
                    OutlinedButton(onClick = onPause) { Text("Pause") }
                }
                if (progress.state == AndroidOcrRunState.PAUSED) {
                    OutlinedButton(onClick = onResume) { Text("Lanjutkan") }
                }
                if (progress.state == AndroidOcrRunState.RUNNING || progress.state == AndroidOcrRunState.PAUSED) {
                    OutlinedButton(onClick = onCancel) { Text("Batalkan") }
                }
            }
        }
    }
}
