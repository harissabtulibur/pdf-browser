package com.uol.library.ui

import android.os.Build
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.BrightnessAuto
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CloudDownload
import androidx.compose.material.icons.filled.CreateNewFolder
import androidx.compose.material.icons.filled.DarkMode
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.FindInPage
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.LightMode
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Storage
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.VerticalDivider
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.uol.library.BuildConfig
import com.uol.library.data.AndroidBookmarkItem
import com.uol.library.data.AndroidDashboardSummary
import com.uol.library.data.AndroidDatabaseProfile
import com.uol.library.data.AndroidDocumentItem
import com.uol.library.data.AndroidFolderItem
import com.uol.library.data.AndroidNoteItem
import com.uol.library.data.AndroidReadingHistoryItem
import com.uol.library.data.AndroidSearchResult
import com.uol.library.data.DirectDbInspection
import com.uol.library.data.SafRelinkReport
import com.uol.library.data.UolBackupImportReport
import com.uol.library.data.UolBackupInspection
import com.uol.library.data.UolImportMode
import com.uol.library.ocr.AndroidOcrCapabilities
import com.uol.library.ocr.AndroidOcrProgress
import com.uol.library.ocr.AndroidOcrRunState
import com.uol.library.reader.AndroidExternalPdfOpenResult
import kotlinx.coroutines.launch

enum class AndroidNavSection(val label: String, val icon: ImageVector) {
    DASHBOARD("Dashboard", Icons.Default.Home),
    DOCUMENTS("Semua Dokumen", Icons.Default.Description),
    SEARCH("Pencarian", Icons.Default.Search),
    UNINDEXED("Belum Terindeks / OCR", Icons.Default.FindInPage),
    BOOKMARKS("Bookmark", Icons.Default.Bookmark),
    NOTES("Catatan", Icons.Default.Edit),
    HISTORY("Riwayat Membaca", Icons.Default.History),
    IMPORT_BACKUP("Impor dari Windows", Icons.Default.CloudDownload),
    SETTINGS("Pengaturan", Icons.Default.Settings),
    ABOUT("Tentang", Icons.Default.Info),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LibraryShellScreen(
    activeSection: AndroidNavSection,
    onSectionChange: (AndroidNavSection) -> Unit,
    summary: AndroidDashboardSummary,
    documents: List<AndroidDocumentItem>,
    unindexedDocuments: List<AndroidDocumentItem>,
    folders: List<AndroidFolderItem>,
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
    appThemeMode: String,
    onAppThemeModeChange: (String) -> Unit,
    syncReaderTheme: Boolean,
    onSyncReaderThemeChange: (Boolean) -> Unit,
    databaseProfiles: List<AndroidDatabaseProfile> = emptyList(),
    activeDatabaseProfile: AndroidDatabaseProfile? = null,
    isScanningSafFolder: Boolean = false,
    safScanProgressFraction: Float? = null,
    safScanProgressText: String? = null,
    onSwitchDatabaseProfile: (String) -> Unit = {},
    onCreateEmptyDatabaseProfile: (String?) -> Unit = {},
    onScanSafToNewDatabase: (String?) -> Unit = {},
    onScanSafToActiveDatabase: () -> Unit = {},
    onRenameDatabaseProfile: (String, String) -> Unit = { _, _ -> },
    onDeleteDatabaseProfile: (String) -> Unit = {},
    safTreeUriString: String?,
    directDbInspection: DirectDbInspection? = null,
    backupInspection: UolBackupInspection?,
    isInspectingBackup: Boolean,
    inspectionProgressText: String? = null,
    isImportingBackup: Boolean,
    importProgressFraction: Float? = null,
    importProgressText: String? = null,
    importReport: UolBackupImportReport?,
    relinkReport: SafRelinkReport?,
    onPickDirectDbFile: () -> Unit = {},
    onExecuteDirectDbImport: (UolImportMode, String?, Boolean) -> Unit = { _, _, _ -> },
    onPickBackupFile: () -> Unit,
    onPickSafTreeFolder: () -> Unit,
    onExecuteBackupImport: (UolImportMode, String?, Boolean) -> Unit,
    onRelinkFolder: () -> Unit,
    statusMessage: String?,
    onDismissStatusMessage: () -> Unit,
    externalNotice: AndroidExternalPdfOpenResult?,
    externalNoticeDocumentId: Long?,
    onDismissExternalNotice: () -> Unit,
    onImportPdfClick: () -> Unit,
    onOpenInternalReader: (documentId: Long, pageNumber: Int, sectionIdentifier: String?) -> Unit,
    onOpenExternalPdf: (documentId: Long, sourcePathOrUri: String, pageNumber: Int) -> Unit,
    searchAllDatabases: Boolean = true,
    onSearchAllDatabasesChange: (Boolean) -> Unit = {},
    onOpenSearchResultInternal: (AndroidSearchResult) -> Unit = { res ->
        onOpenInternalReader(res.documentId, res.pageNumber ?: 1, res.sectionIdentifier)
    },
    onOpenSearchResultExternal: (AndroidSearchResult) -> Unit = { res ->
        onOpenExternalPdf(res.documentId, res.relativePath, res.pageNumber ?: 1)
    },
    onDeleteBookmark: (bookmarkId: Long) -> Unit,
    onDeleteNote: (noteId: Long) -> Unit,
    onStartOcr: () -> Unit,
    onPauseOcr: () -> Unit,
    onResumeOcr: () -> Unit,
    onCancelOcr: () -> Unit,
    hasStoragePermission: Boolean = true,
    showStoragePermissionPopup: Boolean = false,
    onShowStoragePermissionPopup: () -> Unit = {},
    onDismissStoragePermissionPopup: () -> Unit = {},
    onGrantStoragePermission: () -> Unit = {},
    onOpenStoragePermissionSettings: () -> Unit = {},
    onOpenAppPermissionSettings: () -> Unit = {},
) {
    val drawerState = rememberDrawerState(initialValue = DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    var tabletSidebarExpanded by remember { mutableStateOf(true) }
    var topMenuExpanded by remember { mutableStateOf(false) }

    if (showStoragePermissionPopup && !hasStoragePermission) {
        StoragePermissionPopupDialog(
            onDismiss = onDismissStoragePermissionPopup,
            onGrantOrOpenSettings = onGrantStoragePermission,
            onOpenStorageSettings = onOpenStoragePermissionSettings,
            onOpenAppSettings = onOpenAppPermissionSettings,
        )
    }

    val cycleTheme = {
        val next = when (appThemeMode) {
            "light" -> "dark"
            "dark" -> "system"
            else -> "light"
        }
        onAppThemeModeChange(next)
    }

    val themeIcon = when (appThemeMode) {
        "light" -> Icons.Default.LightMode
        "dark" -> Icons.Default.DarkMode
        else -> Icons.Default.BrightnessAuto
    }

    ModalNavigationDrawer(
        drawerState = drawerState,
        gesturesEnabled = true,
        drawerContent = {
            ModalDrawerSheet(modifier = Modifier.width(284.dp)) {
                SidebarNavigationContent(
                    activeSection = activeSection,
                    summary = summary,
                    activeDatabaseName = activeDatabaseProfile?.name ?: "Database Utama",
                    onSelect = { section ->
                        onSectionChange(section)
                        scope.launch { drawerState.close() }
                    },
                )
            }
        },
    ) {
        BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
            val isWideTablet = maxWidth >= 760.dp

            Row(modifier = Modifier.fillMaxSize()) {
                if (isWideTablet && tabletSidebarExpanded) {
                    Surface(
                        modifier = Modifier
                            .width(264.dp)
                            .fillMaxHeight(),
                        color = MaterialTheme.colorScheme.surface,
                        tonalElevation = 1.dp,
                    ) {
                        SidebarNavigationContent(
                            activeSection = activeSection,
                            summary = summary,
                            activeDatabaseName = activeDatabaseProfile?.name ?: "Database Utama",
                            onSelect = onSectionChange,
                        )
                    }
                    VerticalDivider()
                }

                Scaffold(
                    modifier = Modifier.weight(1f),
                    topBar = {
                        TopAppBar(
                            title = {
                                Text(
                                    text = activeSection.label,
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            },
                            navigationIcon = {
                                IconButton(
                                    onClick = {
                                        if (isWideTablet) {
                                            tabletSidebarExpanded = !tabletSidebarExpanded
                                        } else {
                                            scope.launch {
                                                if (drawerState.isOpen) drawerState.close() else drawerState.open()
                                            }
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
                                IconButton(onClick = { onSectionChange(AndroidNavSection.SEARCH) }) {
                                    Icon(Icons.Default.Search, contentDescription = "Pencarian")
                                }
                                IconButton(onClick = cycleTheme) {
                                    Icon(themeIcon, contentDescription = "Ubah Tema")
                                }
                                Box {
                                    IconButton(onClick = { topMenuExpanded = true }) {
                                        Icon(Icons.Default.MoreVert, contentDescription = "Menu Lainnya")
                                    }
                                    DropdownMenu(
                                        expanded = topMenuExpanded,
                                        onDismissRequest = { topMenuExpanded = false },
                                    ) {
                                        DropdownMenuItem(
                                            text = { Text("Impor PDF / EPUB Lokal") },
                                            leadingIcon = { Icon(Icons.Default.FolderOpen, contentDescription = null) },
                                            onClick = {
                                                topMenuExpanded = false
                                                onImportPdfClick()
                                            },
                                        )
                                        DropdownMenuItem(
                                            text = { Text("Impor dari Windows (.uolbackup)") },
                                            leadingIcon = { Icon(Icons.Default.CloudDownload, contentDescription = null) },
                                            onClick = {
                                                topMenuExpanded = false
                                                onSectionChange(AndroidNavSection.IMPORT_BACKUP)
                                            },
                                        )
                                        DropdownMenuItem(
                                            text = { Text("Tautkan Ulang Folder (Relink)") },
                                            leadingIcon = { Icon(Icons.Default.Link, contentDescription = null) },
                                            onClick = {
                                                topMenuExpanded = false
                                                onRelinkFolder()
                                            },
                                        )
                                        DropdownMenuItem(
                                            text = { Text("Izin Penyimpanan Android") },
                                            leadingIcon = { Icon(Icons.Default.Security, contentDescription = null) },
                                            onClick = {
                                                topMenuExpanded = false
                                                onOpenStoragePermissionSettings()
                                            },
                                        )
                                        DropdownMenuItem(
                                            text = { Text("Tentang Aplikasi (v${BuildConfig.VERSION_NAME})") },
                                            leadingIcon = { Icon(Icons.Default.Info, contentDescription = null) },
                                            onClick = {
                                                topMenuExpanded = false
                                                onSectionChange(AndroidNavSection.ABOUT)
                                            },
                                        )
                                    }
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
                                    containerColor = MaterialTheme.colorScheme.secondaryContainer,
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
                                    Spacer(Modifier.width(8.dp))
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
                                    onOpenInternalReader(docId, externalNotice.targetPage, null)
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
                                    readingHistory = readingHistory,
                                    ocrCapabilities = ocrCapabilities,
                                    ocrProgress = ocrProgress,
                                    databaseProfiles = databaseProfiles,
                                    activeDatabaseProfile = activeDatabaseProfile,
                                    isScanningSafFolder = isScanningSafFolder,
                                    safScanProgressFraction = safScanProgressFraction,
                                    safScanProgressText = safScanProgressText,
                                    hasStoragePermission = hasStoragePermission,
                                    onOpenPermissionPopup = onShowStoragePermissionPopup,
                                    onOpenStoragePermissionSettings = onOpenStoragePermissionSettings,
                                    onSwitchDatabaseProfile = onSwitchDatabaseProfile,
                                    onScanSafToNewDatabase = onScanSafToNewDatabase,
                                    onScanSafToActiveDatabase = onScanSafToActiveDatabase,
                                    onImportPdf = onImportPdfClick,
                                    onNavigate = onSectionChange,
                                    onRelinkFolder = onRelinkFolder,
                                    onOpenInternal = onOpenInternalReader,
                                    onOpenExternalPdf = onOpenExternalPdf,
                                )
                            }

                            AndroidNavSection.DOCUMENTS -> {
                                DocumentsSectionContent(
                                    documents = documents,
                                    folders = folders,
                                    onImportPdf = onImportPdfClick,
                                    onOpenBackupImport = { onSectionChange(AndroidNavSection.IMPORT_BACKUP) },
                                    onRelinkFolder = onRelinkFolder,
                                    onOpenInternal = onOpenInternalReader,
                                    onOpenExternalPdf = onOpenExternalPdf,
                                )
                            }

                            AndroidNavSection.SEARCH -> {
                                SearchSectionContent(
                                    searchQuery = searchQuery,
                                    onSearchQueryChange = onSearchQueryChange,
                                    onSubmitSearch = onSubmitSearch,
                                    searchResults = searchResults,
                                    totalDocuments = documents.size,
                                    databaseCount = databaseProfiles.size.coerceAtLeast(1),
                                    activeDatabaseName = activeDatabaseProfile?.name ?: "Database Utama",
                                    searchAllDatabases = searchAllDatabases,
                                    onSearchAllDatabasesChange = onSearchAllDatabasesChange,
                                    onImportPdf = onImportPdfClick,
                                    onOpenInternalResult = onOpenSearchResultInternal,
                                    onOpenExternalResult = onOpenSearchResultExternal,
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
                                    onOpenInternal = { docId, page ->
                                        onOpenInternalReader(docId, page, null)
                                    },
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

                            AndroidNavSection.IMPORT_BACKUP -> {
                                ImportBackupSectionContent(
                                    safTreeUriString = safTreeUriString,
                                    directDbInspection = directDbInspection,
                                    inspection = backupInspection,
                                    isInspecting = isInspectingBackup,
                                    inspectionProgressText = inspectionProgressText,
                                    isImporting = isImportingBackup,
                                    importProgressFraction = importProgressFraction,
                                    importProgressText = importProgressText,
                                    importReport = importReport,
                                    relinkReport = relinkReport,
                                    onPickDirectDbFile = onPickDirectDbFile,
                                    onExecuteDirectDbImport = onExecuteDirectDbImport,
                                    onPickBackupFile = onPickBackupFile,
                                    onPickSafFolder = onPickSafTreeFolder,
                                    onExecuteImport = onExecuteBackupImport,
                                    onRelinkFolder = onRelinkFolder,
                                    onGoToDocuments = { onSectionChange(AndroidNavSection.DOCUMENTS) },
                                    onGoToSearch = { onSectionChange(AndroidNavSection.SEARCH) },
                                )
                            }

                            AndroidNavSection.SETTINGS -> {
                                SettingsSectionContent(
                                    databaseProfiles = databaseProfiles,
                                    activeDatabaseProfile = activeDatabaseProfile,
                                    isBusy = isImportingBackup || isScanningSafFolder,
                                    hasStoragePermission = hasStoragePermission,
                                    onGrantStoragePermission = onGrantStoragePermission,
                                    onOpenStoragePermissionSettings = onOpenStoragePermissionSettings,
                                    onOpenAppPermissionSettings = onOpenAppPermissionSettings,
                                    onOpenAbout = { onSectionChange(AndroidNavSection.ABOUT) },
                                    onSwitchDatabaseProfile = onSwitchDatabaseProfile,
                                    onCreateEmptyDatabaseProfile = onCreateEmptyDatabaseProfile,
                                    onScanSafToNewDatabase = onScanSafToNewDatabase,
                                    onScanSafToActiveDatabase = onScanSafToActiveDatabase,
                                    onPickDirectDbFile = onPickDirectDbFile,
                                    onRenameDatabaseProfile = onRenameDatabaseProfile,
                                    onDeleteDatabaseProfile = onDeleteDatabaseProfile,
                                    ocrCapabilities = ocrCapabilities,
                                    ocrLanguage = ocrLanguage,
                                    onOcrLanguageChange = onOcrLanguageChange,
                                    appThemeMode = appThemeMode,
                                    onAppThemeModeChange = onAppThemeModeChange,
                                    syncReaderTheme = syncReaderTheme,
                                    onSyncReaderThemeChange = onSyncReaderThemeChange,
                                    safTreeUriString = safTreeUriString,
                                    onPickSafFolder = onPickSafTreeFolder,
                                    onRelinkFolder = onRelinkFolder,
                                )
                            }

                            AndroidNavSection.ABOUT -> {
                                AboutSectionContent(
                                    hasStoragePermission = hasStoragePermission,
                                    onOpenStoragePermissionSettings = onOpenStoragePermissionSettings,
                                    onOpenAppPermissionSettings = onOpenAppPermissionSettings,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SidebarNavigationContent(
    activeSection: AndroidNavSection,
    summary: AndroidDashboardSummary,
    activeDatabaseName: String,
    onSelect: (AndroidNavSection) -> Unit,
) {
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
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
        )
        Text(
            text = "Offline · Windows-Parity · OCR Android",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 2.dp),
        )
        Text(
            text = "DB Aktif: $activeDatabaseName",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.primary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 2.dp),
        )
        Spacer(Modifier.height(8.dp))
        HorizontalDivider()
        Spacer(Modifier.height(8.dp))
        AndroidNavSection.entries.forEach { section ->
            val badge = when (section) {
                AndroidNavSection.DOCUMENTS -> summary.totalDocuments
                AndroidNavSection.UNINDEXED -> summary.pendingOcrPages
                AndroidNavSection.BOOKMARKS -> summary.bookmarkCount
                AndroidNavSection.NOTES -> summary.noteCount
                else -> 0
            }
            NavigationDrawerItem(
                icon = { Icon(section.icon, contentDescription = null) },
                label = {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(section.label, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (badge > 0) {
                            Text(
                                text = badge.toString(),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                },
                selected = activeSection == section,
                onClick = { onSelect(section) },
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp),
            )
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
    readingHistory: List<AndroidReadingHistoryItem>,
    ocrCapabilities: AndroidOcrCapabilities,
    ocrProgress: AndroidOcrProgress,
    databaseProfiles: List<AndroidDatabaseProfile>,
    activeDatabaseProfile: AndroidDatabaseProfile?,
    isScanningSafFolder: Boolean,
    safScanProgressFraction: Float?,
    safScanProgressText: String?,
    hasStoragePermission: Boolean,
    onOpenPermissionPopup: () -> Unit,
    onOpenStoragePermissionSettings: () -> Unit,
    onSwitchDatabaseProfile: (String) -> Unit,
    onScanSafToNewDatabase: (String?) -> Unit,
    onScanSafToActiveDatabase: () -> Unit,
    onImportPdf: () -> Unit,
    onNavigate: (AndroidNavSection) -> Unit,
    onRelinkFolder: () -> Unit,
    onOpenInternal: (Long, Int, String?) -> Unit,
    onOpenExternalPdf: (Long, String, Int) -> Unit,
) {
    var moreOpen by remember { mutableStateOf(false) }
    var dbSwitcherExpanded by remember { mutableStateOf(false) }
    var showNewDbScanBox by remember { mutableStateOf(false) }
    var newDbScanName by remember { mutableStateOf("") }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (!hasStoragePermission) {
            item {
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onOpenStoragePermissionSettings() },
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.secondaryContainer,
                    ),
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(Icons.Default.Security, contentDescription = null)
                            Text(
                                text = "Izin Penyimpanan Dibutuhkan",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                        Text(
                            text = "Ketuk kartu ini atau tombol di bawah untuk langsung membuka Pengaturan Izin Android agar aplikasi dapat mengakses file PDF, EPUB, dan paket .uolbackup di penyimpanan perangkat.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(onClick = onOpenStoragePermissionSettings) {
                                Text("Buka Pengaturan Izin")
                            }
                            OutlinedButton(onClick = onOpenPermissionPopup) {
                                Text("Detail Izin")
                            }
                        }
                    }
                }
            }
        }

        item {
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Database Aktif",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Text(
                                text = activeDatabaseProfile?.name ?: "Database Utama",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            if (activeDatabaseProfile != null) {
                                Text(
                                    text = "${activeDatabaseProfile.dbFileName} · ${formatBytesCompact(activeDatabaseProfile.sizeBytes)}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        Box {
                            OutlinedButton(
                                enabled = !isScanningSafFolder,
                                onClick = { dbSwitcherExpanded = true },
                            ) {
                                Icon(Icons.Default.Storage, contentDescription = null)
                                Spacer(Modifier.width(6.dp))
                                Text("Ganti DB (${databaseProfiles.size.coerceAtLeast(1)})")
                            }
                            DropdownMenu(
                                expanded = dbSwitcherExpanded,
                                onDismissRequest = { dbSwitcherExpanded = false },
                            ) {
                                databaseProfiles.forEach { profile ->
                                    DropdownMenuItem(
                                        text = {
                                            Column {
                                                Text(
                                                    text = profile.name,
                                                    fontWeight = if (profile.id == activeDatabaseProfile?.id) FontWeight.Bold else FontWeight.Normal,
                                                )
                                                Text(
                                                    text = "${profile.dbFileName} · ${formatBytesCompact(profile.sizeBytes)}",
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                )
                                            }
                                        },
                                        leadingIcon = {
                                            if (profile.id == activeDatabaseProfile?.id) {
                                                Icon(Icons.Default.Check, contentDescription = null)
                                            } else {
                                                Icon(Icons.Default.Storage, contentDescription = null)
                                            }
                                        },
                                        onClick = {
                                            dbSwitcherExpanded = false
                                            onSwitchDatabaseProfile(profile.id)
                                        },
                                    )
                                }
                                HorizontalDivider()
                                DropdownMenuItem(
                                    text = { Text("Kelola Semua Database...") },
                                    leadingIcon = { Icon(Icons.Default.Settings, contentDescription = null) },
                                    onClick = {
                                        dbSwitcherExpanded = false
                                        onNavigate(AndroidNavSection.SETTINGS)
                                    },
                                )
                            }
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Button(
                            enabled = !isScanningSafFolder,
                            onClick = { showNewDbScanBox = !showNewDbScanBox },
                            modifier = Modifier.weight(1f),
                        ) {
                            Icon(Icons.Default.CreateNewFolder, contentDescription = null)
                            Spacer(Modifier.width(6.dp))
                            Text("Scan Folder ke DB Baru")
                        }
                        OutlinedButton(
                            enabled = !isScanningSafFolder,
                            onClick = onScanSafToActiveDatabase,
                        ) {
                            Text("Scan ke DB Ini")
                        }
                    }

                    if (showNewDbScanBox) {
                        OutlinedTextField(
                            value = newDbScanName,
                            onValueChange = { newDbScanName = it },
                            label = { Text("Nama Database Baru (opsional)") },
                            placeholder = { Text("Kosong = pakai nama folder") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                enabled = !isScanningSafFolder,
                                onClick = {
                                    val chosen = newDbScanName.trim().ifBlank { null }
                                    showNewDbScanBox = false
                                    newDbScanName = ""
                                    onScanSafToNewDatabase(chosen)
                                },
                            ) {
                                Text("Pilih Folder & Scan")
                            }
                            OutlinedButton(
                                onClick = {
                                    showNewDbScanBox = false
                                    newDbScanName = ""
                                },
                            ) {
                                Text("Batal")
                            }
                        }
                    }

                    if (isScanningSafFolder) {
                        val frac = (safScanProgressFraction ?: 0f).coerceIn(0f, 1f)
                        val pct = (frac * 100f).toInt().coerceIn(0, 100)
                        LinearProgressIndicator(
                            progress = { frac },
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Text(
                            text = "$pct% · ${safScanProgressText ?: "Memindai folder ke database..."}",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
            }
        }

        item {
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = "Ringkasan Perpustakaan Digital",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        SummaryStatTile("Dokumen", summary.totalDocuments.toString(), Modifier.weight(1f))
                        SummaryStatTile("PDF / EPUB", "${summary.totalPdf}/${summary.totalEpub}", Modifier.weight(1f))
                        SummaryStatTile("Folder", summary.totalFolders.toString(), Modifier.weight(1f))
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        SummaryStatTile("Ter-OCR", summary.completedOcrPages.toString(), Modifier.weight(1f))
                        SummaryStatTile("Teks Ekstrak", summary.extractedTextPages.toString(), Modifier.weight(1f))
                        SummaryStatTile("File Hilang", summary.missingDocuments.toString(), Modifier.weight(1f))
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Button(onClick = { onNavigate(AndroidNavSection.SEARCH) }, modifier = Modifier.weight(1f)) {
                            Icon(Icons.Default.Search, contentDescription = null)
                            Spacer(Modifier.width(6.dp))
                            Text("Cari Dokumen")
                        }
                        OutlinedButton(onClick = onImportPdf, modifier = Modifier.weight(1f)) {
                            Icon(Icons.Default.FolderOpen, contentDescription = null)
                            Spacer(Modifier.width(6.dp))
                            Text("Impor File")
                        }
                        Box {
                            OutlinedButton(onClick = { moreOpen = true }) {
                                Text("Menu Lainnya")
                            }
                            DropdownMenu(expanded = moreOpen, onDismissRequest = { moreOpen = false }) {
                                DropdownMenuItem(
                                    text = { Text("Impor dari Windows (.uolbackup)") },
                                    leadingIcon = { Icon(Icons.Default.CloudDownload, contentDescription = null) },
                                    onClick = {
                                        moreOpen = false
                                        onNavigate(AndroidNavSection.IMPORT_BACKUP)
                                    },
                                )
                                DropdownMenuItem(
                                    text = { Text("Tautkan Ulang Folder (Relink SAF)") },
                                    leadingIcon = { Icon(Icons.Default.Link, contentDescription = null) },
                                    onClick = {
                                        moreOpen = false
                                        onRelinkFolder()
                                    },
                                )
                                DropdownMenuItem(
                                    text = {
                                        Text(
                                            if (ocrProgress.state == AndroidOcrRunState.RUNNING) {
                                                "Antrean OCR (${ocrProgress.processedPages}/${ocrProgress.totalPages})"
                                            } else {
                                                "Kelola OCR Offline (${ocrCapabilities.installedLanguages.joinToString("+").ifEmpty { "memuat..." }})"
                                            },
                                        )
                                    },
                                    leadingIcon = { Icon(Icons.Default.FindInPage, contentDescription = null) },
                                    onClick = {
                                        moreOpen = false
                                        onNavigate(AndroidNavSection.UNINDEXED)
                                    },
                                )
                            }
                        }
                    }
                }
            }
        }

        val lastOpened = readingHistory.firstOrNull()
        if (lastOpened != null) {
            item {
                Card(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "LANJUTKAN MEMBACA · ${lastOpened.format} (${lastOpened.progressPercent.toInt()}%)",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            Text(
                                text = lastOpened.documentTitle,
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = lastOpened.lastChapterTitle ?: "Halaman ${lastOpened.lastPage}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Spacer(Modifier.width(8.dp))
                        Button(
                            onClick = {
                                onOpenInternal(
                                    lastOpened.documentId,
                                    lastOpened.lastPage,
                                    lastOpened.lastSectionIdentifier,
                                )
                            },
                        ) {
                            Text("Buka")
                        }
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
                            text = "Anda dapat mengimpor perpustakaan lengkap dari Windows (.uolbackup) tanpa perlu mengindeks/OCR ulang, atau memilih file PDF/EPUB langsung dari penyimpanan perangkat.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(onClick = { onNavigate(AndroidNavSection.IMPORT_BACKUP) }) {
                                Text("Impor dari Windows (.uolbackup)")
                            }
                            OutlinedButton(onClick = onImportPdf) {
                                Text("Impor PDF/EPUB")
                            }
                        }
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
                    onOpenInternal = { onOpenInternal(doc.id, 1, null) },
                    onOpenExternalPdf = {
                        onOpenExternalPdf(doc.id, doc.resolvedSourcePathOrUri ?: doc.relativePath, 1)
                    },
                    onRelink = onRelinkFolder,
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
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(value, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text(
                label,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun DocumentsSectionContent(
    documents: List<AndroidDocumentItem>,
    folders: List<AndroidFolderItem>,
    onImportPdf: () -> Unit,
    onOpenBackupImport: () -> Unit,
    onRelinkFolder: () -> Unit,
    onOpenInternal: (Long, Int, String?) -> Unit,
    onOpenExternalPdf: (Long, String, Int) -> Unit,
) {
    var filterFormat by remember { mutableStateOf("ALL") }
    var filterFolderPath by remember { mutableStateOf<String?>(null) }
    var filterQuery by remember { mutableStateOf("") }
    var menuExpanded by remember { mutableStateOf(false) }

    val visibleDocs = remember(documents, filterFormat, filterFolderPath, filterQuery) {
        val q = filterQuery.trim().lowercase()
        documents.filter { doc ->
            val fmtOk = when (filterFormat) {
                "PDF" -> doc.format == "PDF"
                "EPUB" -> doc.format == "EPUB"
                "MISSING" -> doc.isMissing
                else -> true
            }
            val folderOk = filterFolderPath == null ||
                doc.folderPath.equals(filterFolderPath, ignoreCase = true) ||
                doc.relativePath.startsWith(filterFolderPath!! + "/", ignoreCase = true)
            val textOk = q.isEmpty() ||
                doc.title.lowercase().contains(q) ||
                doc.author.lowercase().contains(q) ||
                doc.relativePath.lowercase().contains(q)
            fmtOk && folderOk && textOk
        }
    }

    Column(modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                value = filterQuery,
                onValueChange = { filterQuery = it },
                placeholder = { Text("Saring judul atau folder...") },
                singleLine = true,
                modifier = Modifier.weight(1f),
            )
            Box {
                OutlinedButton(onClick = { menuExpanded = true }) {
                    Text("Menu")
                }
                DropdownMenu(expanded = menuExpanded, onDismissRequest = { menuExpanded = false }) {
                    DropdownMenuItem(
                        text = { Text("Impor PDF / EPUB") },
                        onClick = {
                            menuExpanded = false
                            onImportPdf()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text("Impor dari Windows (.uolbackup)") },
                        onClick = {
                            menuExpanded = false
                            onOpenBackupImport()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text("Tautkan Ulang Folder (Relink)") },
                        onClick = {
                            menuExpanded = false
                            onRelinkFolder()
                        },
                    )
                }
            }
        }

        val (pdfCount, epubCount, missingCount) = remember(documents) {
            var pdf = 0
            var epub = 0
            var missing = 0
            for (d in documents) {
                if (d.format == "PDF") pdf++
                else if (d.format == "EPUB") epub++
                if (d.isMissing) missing++
            }
            Triple(pdf, epub, missing)
        }

        LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            item {
                FilterChip(
                    selected = filterFormat == "ALL",
                    onClick = { filterFormat = "ALL" },
                    label = { Text("Semua (${documents.size})") },
                )
            }
            item {
                FilterChip(
                    selected = filterFormat == "PDF",
                    onClick = { filterFormat = "PDF" },
                    label = { Text("PDF ($pdfCount)") },
                )
            }
            item {
                FilterChip(
                    selected = filterFormat == "EPUB",
                    onClick = { filterFormat = "EPUB" },
                    label = { Text("EPUB ($epubCount)") },
                )
            }
            if (missingCount > 0) {
                item {
                    FilterChip(
                        selected = filterFormat == "MISSING",
                        onClick = { filterFormat = "MISSING" },
                        label = { Text("Belum Ditautkan ($missingCount)") },
                    )
                }
            }
        }

        if (folders.isNotEmpty()) {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                item {
                    FilterChip(
                        selected = filterFolderPath == null,
                        onClick = { filterFolderPath = null },
                        label = { Text("Semua Folder") },
                    )
                }
                items(folders, key = { it.id }) { folder ->
                    FilterChip(
                        selected = filterFolderPath == folder.relativePath,
                        onClick = {
                            filterFolderPath = if (filterFolderPath == folder.relativePath) null else folder.relativePath
                        },
                        label = { Text("${folder.relativePath} (${folder.documentCount})") },
                    )
                }
            }
        }

        if (visibleDocs.isEmpty()) {
            Card(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = "Belum ada dokumen yang cocok dengan filter ini. Gunakan Menu -> Impor PDF/EPUB atau Impor dari Windows (.uolbackup).",
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(16.dp),
                )
            }
        } else {
            LazyColumn(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                items(visibleDocs, key = { it.id }) { doc ->
                    DocumentCard(
                        doc = doc,
                        onOpenInternal = { onOpenInternal(doc.id, 1, null) },
                        onOpenExternalPdf = {
                            onOpenExternalPdf(doc.id, doc.resolvedSourcePathOrUri ?: doc.relativePath, 1)
                        },
                        onRelink = onRelinkFolder,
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
    onRelink: () -> Unit,
) {
    var moreExpanded by remember { mutableStateOf(false) }

    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            val scopeText = if (doc.format == "EPUB") {
                "${doc.totalSections} bab"
            } else {
                "${doc.totalPages} hal · Teks ${doc.extractedPages} · OCR ${doc.ocrPages}"
            }
            Text(
                text = "${doc.format} · $scopeText · ${doc.indexingStatus}",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary,
            )
            Text(
                text = doc.title,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = "${doc.author} · ${doc.relativePath}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (doc.isMissing) {
                Text(
                    text = "Status berkas: MISSING (Indeks pencarian, teks OCR, bookmark & catatan tetap aman. Tautkan folder untuk membuka dokumen.)",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (doc.isMissing) {
                    OutlinedButton(onClick = onRelink) {
                        Icon(Icons.Default.Link, contentDescription = null)
                        Spacer(Modifier.width(4.dp))
                        Text("Tautkan Folder")
                    }
                } else {
                    Button(onClick = onOpenInternal) {
                        Text("Buka")
                    }
                }
                if (doc.format == "PDF" && !doc.isMissing) {
                    Box {
                        OutlinedButton(onClick = { moreExpanded = true }) {
                            Text("Menu Lainnya")
                        }
                        DropdownMenu(expanded = moreExpanded, onDismissRequest = { moreExpanded = false }) {
                            DropdownMenuItem(
                                text = { Text("Buka PDF Asli (App Eksternal)") },
                                leadingIcon = { Icon(Icons.Default.OpenInNew, contentDescription = null) },
                                onClick = {
                                    moreExpanded = false
                                    onOpenExternalPdf()
                                },
                            )
                            DropdownMenuItem(
                                text = { Text("Buka di Pembaca Internal") },
                                onClick = {
                                    moreExpanded = false
                                    onOpenInternal()
                                },
                            )
                        }
                    }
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
    databaseCount: Int,
    activeDatabaseName: String,
    searchAllDatabases: Boolean,
    onSearchAllDatabasesChange: (Boolean) -> Unit,
    onImportPdf: () -> Unit,
    onOpenInternalResult: (AndroidSearchResult) -> Unit,
    onOpenExternalResult: (AndroidSearchResult) -> Unit,
) {
    val hasMultipleDatabases = databaseCount > 1
    val searchingMultiDb = hasMultipleDatabases && searchAllDatabases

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

        if (hasMultipleDatabases) {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                item {
                    FilterChip(
                        selected = searchAllDatabases,
                        onClick = { onSearchAllDatabasesChange(true) },
                        label = { Text("Semua Database ($databaseCount)") },
                    )
                }
                item {
                    FilterChip(
                        selected = !searchAllDatabases,
                        onClick = { onSearchAllDatabasesChange(false) },
                        label = { Text("DB Aktif: $activeDatabaseName") },
                    )
                }
            }
        }

        if (searchQuery.trim().length < 2) {
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = if (totalDocuments == 0 && !searchingMultiDb) {
                            "Impor perpustakaan dari Windows (.uolbackup) atau impor PDF/EPUB lokal terlebih dahulu."
                        } else if (searchingMultiDb) {
                            "Ketik minimal 2 huruf kata kunci untuk mencari seluruh teks PDF, hasil OCR, dan EPUB di semua $databaseCount database lokal secara bersamaan."
                        } else {
                            "Ketik minimal 2 huruf kata kunci di kotak pencarian untuk mencari seluruh teks PDF, hasil OCR Windows/Android, dan EPUB dari $totalDocuments dokumen lokal."
                        },
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    if (totalDocuments == 0 && !searchingMultiDb) {
                        Button(onClick = onImportPdf) {
                            Text("Impor PDF/EPUB Sekarang")
                        }
                    }
                }
            }
        } else if (searchResults.isEmpty()) {
            Card(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = if (searchingMultiDb) {
                        "Tidak ditemukan hasil untuk \"$searchQuery\" di $databaseCount database."
                    } else {
                        "Tidak ditemukan hasil untuk \"$searchQuery\"."
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(16.dp),
                )
            }
        } else {
            LazyColumn(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                items(
                    searchResults,
                    key = { "${it.databaseId}-${it.documentId}-${it.pageNumber}-${it.sectionIdentifier}-${it.matchType}" },
                ) { item ->
                    SearchResultCard(
                        item = item,
                        showDatabaseBadge = hasMultipleDatabases,
                        onOpenInternal = { onOpenInternalResult(item) },
                        onOpenExternalPdf = { onOpenExternalResult(item) },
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
                    text = "Tidak ada halaman tertunda untuk OCR saat ini. Dokumen hasil OCR dari Windows tetap dipertahankan dan siap dicari tanpa perlu OCR ulang.",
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
                                text = "Teks: ${doc.extractedPages} hal · OCR: ${doc.ocrPages}/${doc.totalPages} hal · Menunggu: ${doc.pendingPages} hal · Gagal: ${doc.failedOcrPages} hal",
                                style = MaterialTheme.typography.bodySmall,
                            )
                            if (!doc.isMissing) {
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
}

@Composable
private fun BookmarksSectionContent(
    bookmarks: List<AndroidBookmarkItem>,
    onOpenInternal: (Long, Int, String?) -> Unit,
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
                                "${bm.documentTitle} · ${bm.format} · Halaman/Bab ${bm.pageNumber}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Spacer(Modifier.height(6.dp))
                            Button(onClick = { onOpenInternal(bm.documentId, bm.pageNumber, bm.sectionIdentifier) }) {
                                Text("Buka Posisi")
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
    onOpenInternal: (Long, Int, String?) -> Unit,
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
                                "${note.documentTitle} · ${note.format} · Halaman/Bab ${note.pageNumber}",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            Text(note.noteText, style = MaterialTheme.typography.bodyMedium)
                            Spacer(Modifier.height(4.dp))
                            Button(onClick = { onOpenInternal(note.documentId, note.pageNumber, note.sectionIdentifier) }) {
                                Text("Buka Posisi")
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
    onOpenInternal: (Long, Int, String?) -> Unit,
) {
    if (history.isEmpty()) {
        Card(modifier = Modifier.fillMaxWidth()) {
            Text(
                text = "Riwayat membaca masih kosong.",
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
                            "Terakhir dibaca (${item.format}): ${item.lastChapterTitle ?: "Halaman ${item.lastPage}"} · ${item.progressPercent.toInt()}%",
                            style = MaterialTheme.typography.bodySmall,
                        )
                        Button(
                            onClick = {
                                onOpenInternal(item.documentId, item.lastPage, item.lastSectionIdentifier)
                            },
                        ) {
                            Text("Lanjutkan Membaca")
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ImportBackupSectionContent(
    safTreeUriString: String?,
    directDbInspection: DirectDbInspection? = null,
    inspection: UolBackupInspection?,
    isInspecting: Boolean,
    inspectionProgressText: String? = null,
    isImporting: Boolean,
    importProgressFraction: Float? = null,
    importProgressText: String? = null,
    importReport: UolBackupImportReport?,
    relinkReport: SafRelinkReport?,
    onPickDirectDbFile: () -> Unit,
    onExecuteDirectDbImport: (UolImportMode, String?, Boolean) -> Unit,
    onPickBackupFile: () -> Unit,
    onPickSafFolder: () -> Unit,
    onExecuteImport: (UolImportMode, String?, Boolean) -> Unit,
    onRelinkFolder: () -> Unit,
    onGoToDocuments: () -> Unit,
    onGoToSearch: () -> Unit,
) {
    var directDbMode by remember { mutableStateOf(UolImportMode.NEW_DATABASE) }
    var directDbName by remember { mutableStateOf("") }
    var directDbRunRelink by remember { mutableStateOf(false) }

    var selectedMode by remember { mutableStateOf(UolImportMode.NEW_DATABASE) }
    var newDatabaseName by remember { mutableStateOf("") }
    var runRelinkAfterImport by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Fastest Instant Direct .db Loader Card
        Card(
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(
                containerColor = MaterialTheme.colorScheme.secondaryContainer,
            ),
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "Muat File Database (.db) Langsung — Instan (Detik)",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = "Pilih langsung file .db hasil ekspor 'DB Langsung (.db)' dari Windows. Tanpa ekstrak ZIP, tanpa verifikasi ulang ribuan berkas, dan langsung bisa dicari dalam hitungan detik.",
                    style = MaterialTheme.typography.bodySmall,
                )
                Button(
                    enabled = !isInspecting && !isImporting,
                    onClick = onPickDirectDbFile,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(Icons.Default.Storage, contentDescription = null)
                    Spacer(Modifier.width(8.dp))
                    Text("Pilih File Database (.db) — Muat Instan")
                }

                if (directDbInspection != null) {
                    HorizontalDivider()
                    if (!directDbInspection.valid) {
                        Text(
                            text = directDbInspection.errorMessage ?: "File database tidak valid.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error,
                        )
                    } else {
                        Text(
                            text = "Berkas siap dimuat: ${directDbInspection.sourceFileName} (${formatBytesCompact(directDbInspection.fileSizeBytes)})",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                        )
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            item {
                                FilterChip(
                                    selected = directDbMode == UolImportMode.NEW_DATABASE,
                                    onClick = { directDbMode = UolImportMode.NEW_DATABASE },
                                    label = { Text("Buat DB Baru (Instan)") },
                                )
                            }
                            item {
                                FilterChip(
                                    selected = directDbMode == UolImportMode.NEW_LIBRARY,
                                    onClick = { directDbMode = UolImportMode.NEW_LIBRARY },
                                    label = { Text("Timpa DB Aktif") },
                                )
                            }
                            item {
                                FilterChip(
                                    selected = directDbMode == UolImportMode.MERGE,
                                    onClick = { directDbMode = UolImportMode.MERGE },
                                    label = { Text("Gabungkan") },
                                )
                            }
                        }
                        if (directDbMode == UolImportMode.NEW_DATABASE) {
                            OutlinedTextField(
                                value = directDbName,
                                onValueChange = { directDbName = it },
                                label = { Text("Nama Database Baru (opsional)") },
                                placeholder = { Text(directDbInspection.sourceFileName.substringBeforeLast('.')) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        if (!safTreeUriString.isNullOrBlank()) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "Tautkan folder SAF sekaligus (mode cepat)",
                                        style = MaterialTheme.typography.bodySmall,
                                        fontWeight = FontWeight.Medium,
                                    )
                                    Text(
                                        text = "Jika nonaktif, file PDF/EPUB akan ditautkan otomatis saat dibuka nanti.",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                Switch(
                                    checked = directDbRunRelink,
                                    onCheckedChange = { directDbRunRelink = it },
                                    enabled = !isImporting,
                                )
                            }
                        }
                        Button(
                            enabled = !isImporting,
                            onClick = {
                                val dbLabel = directDbName.trim().ifBlank { null }
                                onExecuteDirectDbImport(
                                    directDbMode,
                                    if (directDbMode == UolImportMode.NEW_DATABASE) dbLabel else null,
                                    directDbRunRelink,
                                )
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(if (isImporting) "Sedang Memasang Database..." else "Muat Database (.db) Sekarang — Instan")
                        }
                    }
                }
            }
        }

        if (isImporting) {
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val pct = ((importProgressFraction ?: 0f) * 100f).toInt().coerceIn(0, 100)
                    if (importProgressFraction != null) {
                        LinearProgressIndicator(
                            progress = { importProgressFraction.coerceIn(0f, 1f) },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    } else {
                        LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                    }
                    Text(
                        text = if (importProgressFraction != null) {
                            "$pct% · ${importProgressText ?: "Memproses database..."}"
                        } else {
                            importProgressText ?: "Memproses database..."
                        },
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }

        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "Atau Impor Paket Lengkap (.uolbackup / .zip)",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = "Gunakan opsi ini jika Anda mengekspor arsip .uolbackup atau .zip dari Windows.",
                    style = MaterialTheme.typography.bodySmall,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        enabled = !isInspecting && !isImporting,
                        onClick = onPickBackupFile,
                    ) {
                        Text("Pilih Paket .uolbackup / .zip")
                    }
                    OutlinedButton(
                        enabled = !isInspecting && !isImporting,
                        onClick = onPickSafFolder,
                    ) {
                        Text("Pilih Folder SAF")
                    }
                }
                if (isInspecting) {
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                    Text(
                        text = inspectionProgressText ?: "Memeriksa header, manifest, SHA-256, dan integritas SQLite...",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }

        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = "Folder Utama Penyimpanan Android (SAF)",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = if (safTreeUriString.isNullOrBlank()) {
                        "Belum dipilih. Pilih folder di HP/SD Card tempat menyimpan PDF & EPUB agar dokumen dapat dibuka langsung tanpa menunggu scan penuh."
                    } else {
                        "Terpilih: $safTreeUriString"
                    },
                    style = MaterialTheme.typography.bodySmall,
                )
                OutlinedButton(
                    enabled = !isImporting,
                    onClick = onRelinkFolder,
                ) {
                    Icon(Icons.Default.Link, contentDescription = null)
                    Spacer(Modifier.width(6.dp))
                    Text("Tautkan Ulang Folder Koleksi (Relink)")
                }
            }
        }

        if (inspection != null) {
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (!inspection.valid) {
                        Text(
                            text = "Validasi Paket Gagal",
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.error,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = inspection.errorMessage ?: "Paket .uolbackup tidak valid.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    } else {
                        Text(
                            text = "Ringkasan Isi Paket: ${inspection.sourceFileName}",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = "Cakupan: ${inspection.exportScope} · Skema v${inspection.schemaVersion} · SHA-256: ${if (inspection.sha256Verified) "Terverifikasi" else "Lewati"}",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.primary,
                        )
                        Text(
                            text = "Dokumen: ${inspection.documentCount} · Folder: ${inspection.folderCount} · Halaman: ${inspection.pageCount} (OCR: ${inspection.ocrPageCount}) · Chunk Pencarian: ${inspection.chunkCount}",
                            style = MaterialTheme.typography.bodySmall,
                        )
                        Text(
                            text = "Bookmark: ${inspection.bookmarkCount} · Catatan: ${inspection.noteCount} · Riwayat: ${inspection.historyCount} · Berkas terpaket: ${inspection.includedFilesCount}",
                            style = MaterialTheme.typography.bodySmall,
                        )

                        HorizontalDivider()
                        Text(
                            text = "Mode Impor",
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                        )
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            item {
                                FilterChip(
                                    selected = selectedMode == UolImportMode.NEW_DATABASE,
                                    onClick = { selectedMode = UolImportMode.NEW_DATABASE },
                                    label = { Text("Buat DB Baru (Cepat)") },
                                )
                            }
                            item {
                                FilterChip(
                                    selected = selectedMode == UolImportMode.NEW_LIBRARY,
                                    onClick = { selectedMode = UolImportMode.NEW_LIBRARY },
                                    label = { Text("Timpa Database Aktif") },
                                )
                            }
                            item {
                                FilterChip(
                                    selected = selectedMode == UolImportMode.MERGE,
                                    onClick = { selectedMode = UolImportMode.MERGE },
                                    label = { Text("Gabungkan Koleksi") },
                                )
                            }
                        }
                        if (selectedMode == UolImportMode.NEW_DATABASE) {
                            Text(
                                text = "Database lama tetap utuh tanpa diubah. Paket ini dipasang langsung sebagai profil database baru secara cepat.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            OutlinedTextField(
                                value = newDatabaseName,
                                onValueChange = { newDatabaseName = it },
                                label = { Text("Nama Database Baru (opsional)") },
                                placeholder = { Text(inspection.libraryName) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        } else if (selectedMode == UolImportMode.NEW_LIBRARY) {
                            Text(
                                text = "Database aktif saat ini akan dibackup otomatis sebelum diganti dengan library.db dari Windows.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        } else {
                            Text(
                                text = "Catatan: Mode Gabungkan memproses ulang baris per dokumen/halaman sehingga jauh lebih lambat pada koleksi besar dibanding Buat DB Baru.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }

                        if (!safTreeUriString.isNullOrBlank()) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "Tautkan semua file SAF setelah impor",
                                    style = MaterialTheme.typography.bodySmall,
                                    modifier = Modifier.weight(1f),
                                )
                                Switch(
                                    checked = runRelinkAfterImport || inspection.includesFiles,
                                    onCheckedChange = { runRelinkAfterImport = it },
                                    enabled = !isImporting && !inspection.includesFiles,
                                )
                            }
                        }

                        Button(
                            enabled = !isImporting,
                            onClick = {
                                val dbLabel = newDatabaseName.trim().ifBlank { null }
                                onExecuteImport(
                                    selectedMode,
                                    if (selectedMode == UolImportMode.NEW_DATABASE) dbLabel else null,
                                    runRelinkAfterImport,
                                )
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(if (isImporting) "Sedang Mengimpor..." else "Jalankan Impor Paket")
                        }
                    }
                }
            }
        }

        if (importReport != null) {
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = if (importReport.ok) "Laporan Akhir Impor Windows -> Android" else "Impor Gagal / Dibatalkan",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(importReport.message, style = MaterialTheme.typography.bodySmall)
                    if (importReport.ok) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(onClick = onGoToSearch) { Text("Uji Pencarian") }
                            OutlinedButton(onClick = onGoToDocuments) { Text("Lihat Dokumen") }
                        }
                    }
                }
            }
        }

        if (relinkReport != null) {
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = "Hasil Relink Folder SAF",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = "Dipindai: ${relinkReport.scannedFiles} file · Tertaut: ${relinkReport.linkedCount} · Belum ditemukan: ${relinkReport.missingCount} (path=${relinkReport.matchedByPath}, size+nama=${relinkReport.matchedBySizeAndName}, sha256=${relinkReport.matchedByHash}, nama=${relinkReport.matchedByNameOnly})",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }
    }
}

@Composable
private fun SettingsSectionContent(
    databaseProfiles: List<AndroidDatabaseProfile>,
    activeDatabaseProfile: AndroidDatabaseProfile?,
    isBusy: Boolean,
    hasStoragePermission: Boolean,
    onGrantStoragePermission: () -> Unit,
    onOpenStoragePermissionSettings: () -> Unit,
    onOpenAppPermissionSettings: () -> Unit,
    onOpenAbout: () -> Unit,
    onSwitchDatabaseProfile: (String) -> Unit,
    onCreateEmptyDatabaseProfile: (String?) -> Unit,
    onScanSafToNewDatabase: (String?) -> Unit,
    onScanSafToActiveDatabase: () -> Unit,
    onPickDirectDbFile: () -> Unit,
    onRenameDatabaseProfile: (String, String) -> Unit,
    onDeleteDatabaseProfile: (String) -> Unit,
    ocrCapabilities: AndroidOcrCapabilities,
    ocrLanguage: String,
    onOcrLanguageChange: (String) -> Unit,
    appThemeMode: String,
    onAppThemeModeChange: (String) -> Unit,
    syncReaderTheme: Boolean,
    onSyncReaderThemeChange: (Boolean) -> Unit,
    safTreeUriString: String?,
    onPickSafFolder: () -> Unit,
    onRelinkFolder: () -> Unit,
) {
    var newDbInputName by remember { mutableStateOf("") }
    var renameTarget by remember { mutableStateOf<AndroidDatabaseProfile?>(null) }
    var renameDraft by remember { mutableStateOf("") }
    var deleteTarget by remember { mutableStateOf<AndroidDatabaseProfile?>(null) }

    renameTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { renameTarget = null },
            title = { Text("Ubah Nama Database") },
            text = {
                OutlinedTextField(
                    value = renameDraft,
                    onValueChange = { renameDraft = it },
                    label = { Text("Nama Database") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val next = renameDraft.trim()
                        if (next.isNotBlank()) {
                            onRenameDatabaseProfile(target.id, next)
                        }
                        renameTarget = null
                    },
                ) {
                    Text("Simpan")
                }
            },
            dismissButton = {
                TextButton(onClick = { renameTarget = null }) {
                    Text("Batal")
                }
            },
        )
    }

    deleteTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { deleteTarget = null },
            title = { Text("Hapus Database?") },
            text = {
                Text(
                    "Database '${target.name}' (${target.dbFileName}) akan dihapus dari aplikasi. File PDF/EPUB asli di penyimpanan HP tidak akan terhapus.",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        onDeleteDatabaseProfile(target.id)
                        deleteTarget = null
                    },
                ) {
                    Text("Hapus", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { deleteTarget = null }) {
                    Text("Batal")
                }
            },
        )
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    text = "Kelola Multi-Database Terpisah",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = "Buat database terpisah untuk tiap folder koleksi agar saat memindai folder baru tidak perlu memeriksa ulang database yang sudah ada.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedTextField(
                    value = newDbInputName,
                    onValueChange = { newDbInputName = it },
                    label = { Text("Nama Database Baru (opsional)") },
                    placeholder = { Text("Contoh: Buku Hukum 2026") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Button(
                        enabled = !isBusy,
                        onClick = {
                            val desired = newDbInputName.trim().ifBlank { null }
                            newDbInputName = ""
                            onScanSafToNewDatabase(desired)
                        },
                        modifier = Modifier.weight(1f),
                    ) {
                        Icon(Icons.Default.CreateNewFolder, contentDescription = null)
                        Spacer(Modifier.width(6.dp))
                        Text("Scan Folder -> DB Baru")
                    }
                    OutlinedButton(
                        enabled = !isBusy,
                        onClick = {
                            val desired = newDbInputName.trim().ifBlank { null }
                            newDbInputName = ""
                            onCreateEmptyDatabaseProfile(desired)
                        },
                    ) {
                        Icon(Icons.Default.Add, contentDescription = null)
                        Spacer(Modifier.width(4.dp))
                        Text("DB Kosong")
                    }
                }
                OutlinedButton(
                    enabled = !isBusy,
                    onClick = onPickDirectDbFile,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(Icons.Default.Storage, contentDescription = null)
                    Spacer(Modifier.width(6.dp))
                    Text("Muat File .db dari Windows secara Instan")
                }
                HorizontalDivider()
                databaseProfiles.forEach { profile ->
                    val isActive = profile.id == activeDatabaseProfile?.id
                    Surface(
                        tonalElevation = if (isActive) 3.dp else 1.dp,
                        shape = MaterialTheme.shapes.small,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = if (isActive) "${profile.name} (Aktif)" else profile.name,
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = if (isActive) FontWeight.Bold else FontWeight.SemiBold,
                                        color = if (isActive) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                                    )
                                    Text(
                                        text = "${profile.dbFileName} · ${formatBytesCompact(profile.sizeBytes)}",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                Row {
                                    IconButton(
                                        enabled = !isBusy,
                                        onClick = {
                                            renameDraft = profile.name
                                            renameTarget = profile
                                        },
                                    ) {
                                        Icon(Icons.Default.Edit, contentDescription = "Ubah Nama Database")
                                    }
                                    if (!profile.isDefault) {
                                        IconButton(
                                            enabled = !isBusy,
                                            onClick = { deleteTarget = profile },
                                        ) {
                                            Icon(Icons.Default.Delete, contentDescription = "Hapus Database")
                                        }
                                    }
                                }
                            }
                            if (!isActive) {
                                OutlinedButton(
                                    enabled = !isBusy,
                                    onClick = { onSwitchDatabaseProfile(profile.id) },
                                ) {
                                    Text("Aktifkan Database Ini")
                                }
                            }
                        }
                    }
                }
            }
        }

        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "Tema Aplikasi & Reader",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf(
                        "light" to "Terang",
                        "dark" to "Gelap",
                        "system" to "Ikuti Sistem",
                    ).forEach { (id, lbl) ->
                        FilterChip(
                            selected = appThemeMode == id,
                            onClick = { onAppThemeModeChange(id) },
                            label = { Text(lbl) },
                        )
                    }
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "Sinkronkan tema Reader (PDF/EPUB) dengan tema aplikasi",
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.weight(1f),
                    )
                    Switch(
                        checked = syncReaderTheme,
                        onCheckedChange = onSyncReaderThemeChange,
                    )
                }
            }
        }

        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "Folder Koleksi Android (SAF)",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = safTreeUriString ?: "Belum ada folder SAF yang ditautkan.",
                    style = MaterialTheme.typography.bodySmall,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(enabled = !isBusy, onClick = onPickSafFolder) { Text("Pilih Folder SAF") }
                    OutlinedButton(enabled = !isBusy, onClick = onRelinkFolder) { Text("Relink Dokumen") }
                }
                OutlinedButton(enabled = !isBusy, onClick = onScanSafToActiveDatabase) {
                    Text("Scan PDF/EPUB Folder SAF ke Database Aktif")
                }
            }
        }

        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "Pengaturan OCR Offline Android",
                    style = MaterialTheme.typography.titleSmall,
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

        Card(
            modifier = Modifier
                .fillMaxWidth()
                .clickable { onOpenStoragePermissionSettings() },
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(Icons.Default.Security, contentDescription = null)
                    Text(
                        text = "Izin Penyimpanan & Sistem Android",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Text(
                    text = if (hasStoragePermission) {
                        "Status: Izin akses penyimpanan aktif. Ketuk untuk membuka pengaturan izin Android."
                    } else {
                        "Status: Izin penyimpanan belum aktif. Ketuk di sini untuk membuka Pengaturan Izin Android."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = if (hasStoragePermission) {
                        MaterialTheme.colorScheme.primary
                    } else {
                        MaterialTheme.colorScheme.error
                    },
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = onGrantStoragePermission) {
                        Text(if (hasStoragePermission) "Pengaturan Izin Penyimpanan" else "Izinkan Penyimpanan")
                    }
                    OutlinedButton(onClick = onOpenAppPermissionSettings) {
                        Text("Detail Izin Aplikasi")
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
                    text = "Aplikasi Android ini tidak memiliki izin akses internet dan memproses seluruh pencarian SQLite FTS5, pembacaan PDF/EPUB, migrasi .uolbackup, serta OCR secara lokal di perangkat.",
                    style = MaterialTheme.typography.bodySmall,
                )
                Spacer(Modifier.height(4.dp))
                OutlinedButton(onClick = onOpenAbout) {
                    Icon(Icons.Default.Info, contentDescription = null)
                    Spacer(Modifier.width(6.dp))
                    Text("Tentang Aplikasi & Versi (v${BuildConfig.VERSION_NAME})")
                }
            }
        }
    }
}

@Composable
private fun StoragePermissionPopupDialog(
    onDismiss: () -> Unit,
    onGrantOrOpenSettings: () -> Unit,
    onOpenStorageSettings: () -> Unit,
    onOpenAppSettings: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { Icon(Icons.Default.Security, contentDescription = null) },
        title = {
            Text(
                text = "Izin Penyimpanan Diperlukan",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
            )
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = "Agar aplikasi dapat memindai folder koleksi, membaca berkas PDF/EPUB, serta memuat database .db dan paket .uolbackup secara offline, aktifkan izin akses penyimpanan di Pengaturan Android.",
                    style = MaterialTheme.typography.bodySmall,
                )
                Surface(
                    tonalElevation = 2.dp,
                    shape = MaterialTheme.shapes.small,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onOpenStorageSettings() },
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Akses Penyimpanan Perangkat",
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                text = "Ketuk di sini untuk langsung menuju Pengaturan Izin Android",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.primary,
                            )
                        }
                        Icon(Icons.Default.OpenInNew, contentDescription = "Buka Pengaturan Izin")
                    }
                }
                Surface(
                    tonalElevation = 1.dp,
                    shape = MaterialTheme.shapes.small,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onOpenAppSettings() },
                ) {
                    Row(
                        modifier = Modifier.padding(10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "Buka Halaman Info & Semua Izin Aplikasi",
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.weight(1f),
                        )
                        Icon(Icons.Default.Settings, contentDescription = null)
                    }
                }
            }
        },
        confirmButton = {
            Button(onClick = onGrantOrOpenSettings) {
                Text("Buka Pengaturan Izin")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Nanti")
            }
        },
    )
}

@Composable
private fun AboutSectionContent(
    hasStoragePermission: Boolean,
    onOpenStoragePermissionSettings: () -> Unit,
    onOpenAppPermissionSettings: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Card(
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(
                containerColor = MaterialTheme.colorScheme.secondaryContainer,
            ),
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Icon(Icons.Default.Info, contentDescription = null)
                    Column {
                        Text(
                            text = "UNIVERSAL OFFLINE LIBRARY",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = "Versi ${BuildConfig.VERSION_NAME} (Build ${BuildConfig.VERSION_CODE})",
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.primary,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
                Text(
                    text = "Revisi Git: ${BuildConfig.GIT_REVISION} · Build: ${BuildConfig.BUILD_TIMESTAMP_UTC}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(Icons.Default.Person, contentDescription = null)
                    Text(
                        text = "Author & Pengembang",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Text(
                    text = BuildConfig.APP_AUTHOR,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = "Email: ${BuildConfig.APP_AUTHOR_EMAIL}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    text = "ID Paket: ${BuildConfig.APPLICATION_ID} · Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "Tentang Aplikasi",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = "Universal Offline Library adalah aplikasi perpustakaan digital pribadi dan mesin pencari isi dokumen 100% offline untuk koleksi PDF dan EPUB.",
                    style = MaterialTheme.typography.bodySmall,
                )
                Text(
                    text = "• Pencarian teks penuh berkecepatan tinggi berbasis SQLite FTS5 (unicode61) lintas dokumen dan multi-database.",
                    style = MaterialTheme.typography.bodySmall,
                )
                Text(
                    text = "• Pembaca PDF (PdfRenderer) dan EPUB (WebView offline) lengkap dengan bookmark, catatan, serta riwayat membaca.",
                    style = MaterialTheme.typography.bodySmall,
                )
                Text(
                    text = "• OCR offline native menggunakan Tesseract4Android (bahasa Indonesia + Inggris) langsung di perangkat tanpa koneksi internet.",
                    style = MaterialTheme.typography.bodySmall,
                )
                Text(
                    text = "• Mendukung impor langsung database .db serta paket cadangan .uolbackup/.zip dari versi Windows Desktop.",
                    style = MaterialTheme.typography.bodySmall,
                )
                Text(
                    text = "• Nol izin internet (offline murni): seluruh berkas dan indeks tetap aman di perangkat Anda.",
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }

        Card(
            modifier = Modifier
                .fillMaxWidth()
                .clickable { onOpenStoragePermissionSettings() },
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "Status Izin Penyimpanan",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = if (hasStoragePermission) {
                        "Izin akses penyimpanan sudah aktif. Ketuk untuk meninjau atau mengubah pengaturan izin."
                    } else {
                        "Izin penyimpanan belum aktif. Ketuk untuk membuka Pengaturan Izin Android."
                    },
                    style = MaterialTheme.typography.bodySmall,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = onOpenStoragePermissionSettings) {
                        Text("Pengaturan Penyimpanan")
                    }
                    OutlinedButton(onClick = onOpenAppPermissionSettings) {
                        Text("Info Izin Aplikasi")
                    }
                }
            }
        }
    }
}

private fun formatBytesCompact(bytes: Long): String {
    if (bytes <= 0L) return "0 B"
    val kb = bytes / 1024.0
    if (kb < 1024.0) return "${kb.toInt().coerceAtLeast(1)} KB"
    val mb = kb / 1024.0
    if (mb < 1024.0) return String.format(java.util.Locale.US, "%.1f MB", mb)
    val gb = mb / 1024.0
    return String.format(java.util.Locale.US, "%.2f GB", gb)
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
    showDatabaseBadge: Boolean = false,
    onOpenInternal: () -> Unit,
    onOpenExternalPdf: () -> Unit,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            val locText = buildString {
                if (showDatabaseBadge) {
                    append("${item.databaseName} · ")
                }
                append("${item.format} · ${item.matchType}")
                item.pageNumber?.let { append(" · Halaman $it") }
                item.chapterTitle?.let { append(" · $it") }
                if (item.isMissing) append(" · File belum ditautkan")
            }
            Text(
                text = locText,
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
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Button(onClick = onOpenInternal) {
                    Text("Buka di Aplikasi Internal")
                }
                if (item.format == "PDF") {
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
