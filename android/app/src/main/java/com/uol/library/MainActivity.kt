package com.uol.library

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.lifecycleScope
import androidx.documentfile.provider.DocumentFile
import com.uol.library.data.AndroidBookmarkItem
import com.uol.library.data.AndroidDashboardSummary
import com.uol.library.data.AndroidDatabaseProfile
import com.uol.library.data.AndroidDatabaseProfileManager
import com.uol.library.data.AndroidDocumentItem
import com.uol.library.data.AndroidFolderItem
import com.uol.library.data.AndroidNoteItem
import com.uol.library.data.AndroidReadingHistoryItem
import com.uol.library.data.AndroidSearchResult
import com.uol.library.data.DirectDbInspection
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
    private lateinit var profileManager: AndroidDatabaseProfileManager
    private lateinit var repository: OcrCheckpointRepository
    private lateinit var backupImporter: UolBackupImporter

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        ocrEngine = AndroidTesseractOcrEngine(applicationContext)
        profileManager = AndroidDatabaseProfileManager(applicationContext)
        val initialProfile = profileManager.getActiveProfile()
        repository = OcrCheckpointRepository(applicationContext, initialProfile.dbFileName)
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
            var searchAllDatabases by remember { mutableStateOf(true) }
            var searchResults by remember { mutableStateOf<List<AndroidSearchResult>>(emptyList()) }
            var statusMessage by remember { mutableStateOf<String?>(null) }
            var externalNotice by remember { mutableStateOf<AndroidExternalPdfOpenResult?>(null) }
            var externalNoticeDocId by remember { mutableStateOf<Long?>(null) }
            var activeReader by remember { mutableStateOf<ActiveAndroidReaderState?>(null) }

            var databaseProfiles by remember { mutableStateOf(profileManager.listProfiles()) }
            var activeDatabaseProfile by remember { mutableStateOf(initialProfile) }
            var isScanningSafFolder by remember { mutableStateOf(false) }
            var safScanProgressFraction by remember { mutableStateOf<Float?>(null) }
            var safScanProgressText by remember { mutableStateOf<String?>(null) }
            var pendingSafAction by remember { mutableStateOf("relink") }
            var pendingSafNewDbName by remember { mutableStateOf<String?>(null) }

            var directDbInspection by remember { mutableStateOf<DirectDbInspection?>(null) }
            var backupInspection by remember { mutableStateOf<UolBackupInspection?>(null) }
            var isInspectingBackup by remember { mutableStateOf(false) }
            var inspectionProgressText by remember { mutableStateOf<String?>(null) }
            var isImportingBackup by remember { mutableStateOf(false) }
            var importProgressFraction by remember { mutableStateOf<Float?>(null) }
            var importProgressText by remember { mutableStateOf<String?>(null) }
            var importReport by remember { mutableStateOf<UolBackupImportReport?>(null) }
            var relinkReport by remember { mutableStateOf<SafRelinkReport?>(null) }
            var searchJob by remember { mutableStateOf<Job?>(null) }

            var hasStorageAccess by remember { mutableStateOf(hasRequiredStoragePermission()) }
            var showPermissionPopup by remember { mutableStateOf(!hasRequiredStoragePermission()) }

            DisposableEffect(Unit) {
                val observer = LifecycleEventObserver { _, event ->
                    if (event == Lifecycle.Event.ON_RESUME) {
                        val granted = hasRequiredStoragePermission()
                        hasStorageAccess = granted
                        if (granted) {
                            showPermissionPopup = false
                        }
                    }
                }
                this@MainActivity.lifecycle.addObserver(observer)
                onDispose {
                    this@MainActivity.lifecycle.removeObserver(observer)
                }
            }

            val ocrProgress by ocrEngine.progress.collectAsState()

            val systemDark = isSystemInDarkTheme()
            val effectiveDark = when (appThemeMode) {
                "dark" -> true
                "light" -> false
                else -> systemDark
            }

            suspend fun runSearchQuery(
                rawQuery: String,
                searchAll: Boolean,
                profiles: List<AndroidDatabaseProfile>,
                activeDb: AndroidDatabaseProfile,
            ): List<AndroidSearchResult> = withContext(Dispatchers.IO) {
                if (rawQuery.trim().length < 2) {
                    emptyList()
                } else if (searchAll && profiles.size > 1) {
                    runCatching { repository.searchAcrossDatabases(profiles, rawQuery) }.getOrDefault(emptyList())
                } else {
                    runCatching {
                        repository.searchLibrary(
                            query = rawQuery,
                            databaseId = activeDb.id,
                            databaseName = activeDb.name,
                        )
                    }.getOrDefault(emptyList())
                }
            }

            suspend fun refreshAllLibraryState(
                currentQuery: String = query,
                searchAll: Boolean = searchAllDatabases,
            ) {
                withContext(Dispatchers.IO) {
                    val nextProfiles = runCatching { profileManager.listProfiles() }.getOrDefault(databaseProfiles)
                    val nextActiveDb = runCatching { profileManager.getActiveProfile() }.getOrDefault(activeDatabaseProfile)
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
                        if (searchAll && nextProfiles.size > 1) {
                            runCatching { repository.searchAcrossDatabases(nextProfiles, currentQuery) }.getOrDefault(emptyList())
                        } else {
                            runCatching {
                                repository.searchLibrary(
                                    query = currentQuery,
                                    databaseId = nextActiveDb.id,
                                    databaseName = nextActiveDb.name,
                                )
                            }.getOrDefault(emptyList())
                        }
                    } else {
                        emptyList()
                    }
                    withContext(Dispatchers.Main) {
                        databaseProfiles = nextProfiles
                        activeDatabaseProfile = nextActiveDb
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
                        val recNotice = backupImporter.recoverFailedImportIfNeeded(profileManager)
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

            var legacyPermissionPromptTried by remember { mutableStateOf(false) }

            val requestLegacyStorageLauncher = rememberLauncherForActivityResult(
                contract = ActivityResultContracts.RequestMultiplePermissions(),
            ) { results ->
                val granted = results.values.any { it } || hasRequiredStoragePermission()
                hasStorageAccess = granted
                if (granted) {
                    showPermissionPopup = false
                    statusMessage = "Izin akses penyimpanan diberikan."
                } else {
                    legacyPermissionPromptTried = true
                    showPermissionPopup = true
                    statusMessage = "Izin penyimpanan belum diberikan. Mengarahkan ke Pengaturan Izin Android..."
                    openAppDetailsPermissionSettings()
                }
            }

            val triggerPermissionGrantOrSettings: () -> Unit = {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    openStoragePermissionSettings()
                } else if (!hasRequiredStoragePermission() && !legacyPermissionPromptTried) {
                    requestLegacyStorageLauncher.launch(
                        arrayOf(
                            Manifest.permission.READ_EXTERNAL_STORAGE,
                            Manifest.permission.WRITE_EXTERNAL_STORAGE,
                        ),
                    )
                } else {
                    openAppDetailsPermissionSettings()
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

            val pickDirectDbLauncher = rememberLauncherForActivityResult(
                contract = ActivityResultContracts.OpenDocument(),
            ) { uri: Uri? ->
                if (uri == null) return@rememberLauncherForActivityResult
                scope.launch {
                    isInspectingBackup = true
                    inspectionProgressText = "Memeriksa header SQLite (.db)..."
                    importReport = null
                    relinkReport = null
                    backupInspection = null
                    activeSection = AndroidNavSection.IMPORT_BACKUP
                    try {
                        val insp = withContext(Dispatchers.IO) {
                            val fileName = resolveDisplayName(uri)
                            backupImporter.inspectDirectDbUri(uri, fileName)
                        }
                        directDbInspection = insp
                        if (!insp.valid) {
                            statusMessage = insp.errorMessage ?: "File database .db tidak valid."
                        }
                    } catch (t: Throwable) {
                        val msg = t.message ?: "Gagal memeriksa file .db (${t.javaClass.simpleName})."
                        directDbInspection = DirectDbInspection(
                            sourceUri = uri.toString(),
                            sourceFileName = "library.db",
                            fileSizeBytes = 0L,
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

            val pickBackupLauncher = rememberLauncherForActivityResult(
                contract = ActivityResultContracts.OpenDocument(),
            ) { uri: Uri? ->
                if (uri == null) return@rememberLauncherForActivityResult
                scope.launch {
                    isInspectingBackup = true
                    inspectionProgressText = "Membuka berkas paket..."
                    importReport = null
                    relinkReport = null
                    directDbInspection = null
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
                val actionMode = pendingSafAction
                val requestedDbName = pendingSafNewDbName
                pendingSafAction = "relink"
                pendingSafNewDbName = null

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
                    if (actionMode == "scan_new" || actionMode == "scan_current") {
                        isScanningSafFolder = true
                        safScanProgressFraction = 0.02f
                        safScanProgressText = if (actionMode == "scan_new") {
                            "Membuat database baru dan memindai folder..."
                        } else {
                            "Memindai folder ke database aktif..."
                        }
                        try {
                            val scanReport = withContext(Dispatchers.IO) {
                                if (actionMode == "scan_new") {
                                    val folderTitle = DocumentFile.fromTreeUri(applicationContext, treeUri)?.name?.trim()
                                    val dbLabel = requestedDbName?.trim()?.takeIf { it.isNotBlank() }
                                        ?: folderTitle?.takeIf { it.isNotBlank() }
                                    val created = profileManager.createAndActivateProfile(dbLabel)
                                    repository.switchDatabaseFile(created.dbFileName)
                                }
                                backupImporter.scanSafTreeIntoActiveDatabase(treeUri, ocrLanguage) { frac, stepMsg ->
                                    scope.launch(Dispatchers.Main) {
                                        if (isScanningSafFolder) {
                                            safScanProgressFraction = frac.coerceIn(0f, 1f)
                                            safScanProgressText = stepMsg
                                        }
                                    }
                                }
                            }
                            if (actionMode == "scan_new") {
                                directDbInspection = null
                                backupInspection = null
                                importReport = null
                                relinkReport = null
                                query = ""
                                searchResults = emptyList()
                            }
                            refreshAllLibraryState("")
                            statusMessage = scanReport.message
                        } catch (err: Throwable) {
                            statusMessage = "Gagal memindai folder SAF: ${err.message ?: err.javaClass.simpleName}"
                        } finally {
                            isScanningSafFolder = false
                            safScanProgressFraction = null
                            safScanProgressText = null
                        }
                    } else {
                        withContext(Dispatchers.IO) {
                            repository.setSetting("android_saf_tree_uri", uriStr)
                        }
                        if (activeSection != AndroidNavSection.IMPORT_BACKUP || (backupInspection == null && directDbInspection == null)) {
                            runCatching {
                                statusMessage = "Memindai folder SAF untuk menautkan berkas..."
                                val relink = withContext(Dispatchers.IO) {
                                    backupImporter.relinkDocuments(treeUri, fastMode = true) { frac, stepMsg ->
                                        val pct = (frac * 100f).toInt().coerceIn(0, 100)
                                        scope.launch(Dispatchers.Main) {
                                            statusMessage = "$pct% · $stepMsg"
                                        }
                                    }
                                }
                                relinkReport = relink
                                refreshAllLibraryState()
                                statusMessage = "Folder SAF ditautkan. ${relink.linkedCount} file cocok, ${relink.missingCount} belum ditemukan."
                            }.onFailure { err ->
                                statusMessage = "Gagal menautkan folder SAF: ${err.message ?: err.javaClass.simpleName}"
                            }
                        } else {
                            refreshAllLibraryState()
                            statusMessage = "Folder SAF berhasil dipilih. Anda dapat melanjutkan memuat database."
                        }
                    }
                }
            }

            val triggerRelink: () -> Unit = {
                val existingSaf = safTreeUriString?.let { runCatching { Uri.parse(it) }.getOrNull() }
                if (existingSaf == null) {
                    pickSafTreeLauncher.launch(null)
                } else {
                    scope.launch {
                        runCatching {
                            statusMessage = "Memindai folder SAF untuk menautkan ulang berkas..."
                            val relink = withContext(Dispatchers.IO) {
                                backupImporter.relinkDocuments(existingSaf, fastMode = true) { frac, stepMsg ->
                                    val pct = (frac * 100f).toInt().coerceIn(0, 100)
                                    scope.launch(Dispatchers.Main) {
                                        statusMessage = "$pct% · $stepMsg"
                                    }
                                }
                            }
                            relinkReport = relink
                            refreshAllLibraryState()
                            statusMessage = "Relink selesai: ${relink.linkedCount} berkas tertaut, ${relink.missingCount} belum ditemukan."
                        }.onFailure { err ->
                            statusMessage = "Gagal melakukan relink SAF: ${err.message ?: err.javaClass.simpleName}"
                        }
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
                                    val nextRes = runSearchQuery(next, searchAllDatabases, databaseProfiles, activeDatabaseProfile)
                                    searchResults = nextRes
                                }
                            }
                        },
                        onSubmitSearch = { submitted ->
                            searchJob?.cancel()
                            searchJob = scope.launch {
                                val nextRes = runSearchQuery(submitted, searchAllDatabases, databaseProfiles, activeDatabaseProfile)
                                searchResults = nextRes
                            }
                        },
                        searchResults = searchResults,
                        searchAllDatabases = searchAllDatabases,
                        onSearchAllDatabasesChange = { nextAll ->
                            searchAllDatabases = nextAll
                            searchJob?.cancel()
                            if (query.trim().length < 2) {
                                searchResults = emptyList()
                            } else {
                                searchJob = scope.launch {
                                    val nextRes = runSearchQuery(query, nextAll, databaseProfiles, activeDatabaseProfile)
                                    searchResults = nextRes
                                }
                            }
                        },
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
                        databaseProfiles = databaseProfiles,
                        activeDatabaseProfile = activeDatabaseProfile,
                        isScanningSafFolder = isScanningSafFolder,
                        safScanProgressFraction = safScanProgressFraction,
                        safScanProgressText = safScanProgressText,
                        onSwitchDatabaseProfile = { profileId ->
                            if (ocrProgress.state == AndroidOcrRunState.RUNNING || ocrProgress.state == AndroidOcrRunState.PAUSED) {
                                statusMessage = "Hentikan proses OCR terlebih dahulu sebelum mengganti database."
                            } else if (isImportingBackup || isScanningSafFolder) {
                                statusMessage = "Tunggu proses impor atau pemindaian folder selesai terlebih dahulu."
                            } else {
                                scope.launch {
                                    val switched = withContext(Dispatchers.IO) {
                                        val target = profileManager.switchActiveProfile(profileId)
                                        if (target != null) {
                                            repository.switchDatabaseFile(target.dbFileName)
                                        }
                                        target
                                    }
                                    if (switched != null) {
                                        activeReader = null
                                        directDbInspection = null
                                        backupInspection = null
                                        importReport = null
                                        relinkReport = null
                                        query = ""
                                        searchResults = emptyList()
                                        refreshAllLibraryState("")
                                        statusMessage = "Beralih ke database '${switched.name}'."
                                    }
                                }
                            }
                        },
                        onCreateEmptyDatabaseProfile = { rawName ->
                            if (ocrProgress.state == AndroidOcrRunState.RUNNING || ocrProgress.state == AndroidOcrRunState.PAUSED) {
                                statusMessage = "Hentikan proses OCR terlebih dahulu sebelum membuat database baru."
                            } else if (isImportingBackup || isScanningSafFolder) {
                                statusMessage = "Tunggu proses impor atau pemindaian folder selesai terlebih dahulu."
                            } else {
                                scope.launch {
                                    val created = withContext(Dispatchers.IO) {
                                        val profile = profileManager.createAndActivateProfile(rawName)
                                        repository.switchDatabaseFile(profile.dbFileName)
                                        repository.openWritableDatabase().close()
                                        profile
                                    }
                                    activeReader = null
                                    directDbInspection = null
                                    backupInspection = null
                                    importReport = null
                                    relinkReport = null
                                    query = ""
                                    searchResults = emptyList()
                                    refreshAllLibraryState("")
                                    statusMessage = "Database baru '${created.name}' dibuat dan diaktifkan."
                                }
                            }
                        },
                        onScanSafToNewDatabase = { rawName ->
                            if (ocrProgress.state == AndroidOcrRunState.RUNNING || ocrProgress.state == AndroidOcrRunState.PAUSED) {
                                statusMessage = "Hentikan proses OCR terlebih dahulu sebelum memindai folder ke database baru."
                            } else if (isImportingBackup || isScanningSafFolder) {
                                statusMessage = "Tunggu proses yang sedang berjalan selesai terlebih dahulu."
                            } else {
                                pendingSafAction = "scan_new"
                                pendingSafNewDbName = rawName
                                pickSafTreeLauncher.launch(null)
                            }
                        },
                        onScanSafToActiveDatabase = {
                            if (isImportingBackup || isScanningSafFolder) {
                                statusMessage = "Tunggu proses yang sedang berjalan selesai terlebih dahulu."
                            } else {
                                pendingSafAction = "scan_current"
                                pendingSafNewDbName = null
                                pickSafTreeLauncher.launch(null)
                            }
                        },
                        onRenameDatabaseProfile = { profileId, newName ->
                            scope.launch {
                                withContext(Dispatchers.IO) {
                                    profileManager.renameProfile(profileId, newName)
                                }
                                refreshAllLibraryState()
                                statusMessage = "Nama database diperbarui menjadi '${newName.trim()}'."
                            }
                        },
                        onDeleteDatabaseProfile = { profileId ->
                            if (ocrProgress.state == AndroidOcrRunState.RUNNING || ocrProgress.state == AndroidOcrRunState.PAUSED) {
                                statusMessage = "Hentikan proses OCR terlebih dahulu sebelum menghapus database."
                            } else if (isImportingBackup || isScanningSafFolder) {
                                statusMessage = "Tunggu proses yang sedang berjalan selesai terlebih dahulu."
                            } else {
                                scope.launch {
                                    val (deleted, nextActive) = withContext(Dispatchers.IO) {
                                        val wasActive = profileManager.getActiveProfile().id == profileId
                                        if (wasActive) {
                                            repository.checkpointWal()
                                        }
                                        val res = profileManager.deleteProfile(profileId)
                                        if (res.first) {
                                            repository.switchDatabaseFile(res.second.dbFileName)
                                        }
                                        res
                                    }
                                    if (deleted) {
                                        activeReader = null
                                        directDbInspection = null
                                        backupInspection = null
                                        importReport = null
                                        relinkReport = null
                                        query = ""
                                        searchResults = emptyList()
                                        refreshAllLibraryState("")
                                        statusMessage = "Database dihapus. Aktif sekarang: '${nextActive.name}'."
                                    } else {
                                        statusMessage = "Database Utama tidak dapat dihapus."
                                    }
                                }
                            }
                        },
                        safTreeUriString = safTreeUriString,
                        directDbInspection = directDbInspection,
                        backupInspection = backupInspection,
                        isInspectingBackup = isInspectingBackup,
                        inspectionProgressText = inspectionProgressText,
                        isImportingBackup = isImportingBackup,
                        importProgressFraction = importProgressFraction,
                        importProgressText = importProgressText,
                        importReport = importReport,
                        relinkReport = relinkReport,
                        onPickDirectDbFile = {
                            pickDirectDbLauncher.launch(
                                arrayOf(
                                    "application/octet-stream",
                                    "application/x-sqlite3",
                                    "application/vnd.sqlite3",
                                    "*/*",
                                ),
                            )
                        },
                        onExecuteDirectDbImport = { mode, newDbName, runFastRelink ->
                            if (isImportingBackup) return@LibraryShellScreen
                            val insp = directDbInspection ?: return@LibraryShellScreen
                            val uri = runCatching { Uri.parse(insp.sourceUri) }.getOrNull() ?: return@LibraryShellScreen
                            val safUri = safTreeUriString?.let { runCatching { Uri.parse(it) }.getOrNull() }
                            scope.launch {
                                isImportingBackup = true
                                importProgressFraction = 0.05f
                                importProgressText = "Memulai pemuatan instan ${insp.sourceFileName}..."
                                try {
                                    val report = withContext(Dispatchers.IO) {
                                        backupImporter.executeDirectDbImport(
                                            uri = uri,
                                            sourceFileName = insp.sourceFileName,
                                            mode = mode,
                                            safTreeUri = safUri,
                                            runFastRelink = runFastRelink,
                                            profileManager = profileManager,
                                            newDatabaseName = newDbName,
                                        ) { frac, msg ->
                                            scope.launch(Dispatchers.Main) {
                                                if (isImportingBackup) {
                                                    importProgressFraction = frac.coerceIn(0f, 1f)
                                                    importProgressText = msg
                                                }
                                            }
                                        }
                                    }
                                    importProgressFraction = 0.99f
                                    importProgressText = "Memuat ulang daftar koleksi..."
                                    importReport = report
                                    if (report.ok) {
                                        directDbInspection = null
                                    }
                                    refreshAllLibraryState("")
                                    statusMessage = report.message
                                } catch (t: Throwable) {
                                    val msg = t.message ?: "Gagal memuat file .db (${t.javaClass.simpleName})."
                                    importReport = UolBackupImportReport(
                                        ok = false,
                                        mode = mode,
                                        exportScope = "sqlite_db",
                                        message = msg,
                                    )
                                    statusMessage = msg
                                } finally {
                                    isImportingBackup = false
                                    importProgressFraction = null
                                    importProgressText = null
                                }
                            }
                        },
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
                            pendingSafAction = "relink"
                            pendingSafNewDbName = null
                            pickSafTreeLauncher.launch(null)
                        },
                        onExecuteBackupImport = { mode, newDbName, autoRelink ->
                            if (isImportingBackup) return@LibraryShellScreen
                            val insp = backupInspection ?: return@LibraryShellScreen
                            val safUri = safTreeUriString?.let { runCatching { Uri.parse(it) }.getOrNull() }
                            scope.launch {
                                isImportingBackup = true
                                importProgressFraction = 0.02f
                                importProgressText = "Memulai proses impor..."
                                try {
                                    val report = withContext(Dispatchers.IO) {
                                        backupImporter.executeImport(
                                            inspection = insp,
                                            mode = mode,
                                            safTreeUri = safUri,
                                            profileManager = profileManager,
                                            newDatabaseName = newDbName,
                                            autoRelink = autoRelink,
                                            fastRelinkMode = true,
                                        ) { frac, msg ->
                                            scope.launch(Dispatchers.Main) {
                                                if (isImportingBackup) {
                                                    importProgressFraction = frac.coerceIn(0f, 1f)
                                                    importProgressText = msg
                                                }
                                            }
                                        }
                                    }
                                    importProgressFraction = 0.99f
                                    importProgressText = "Memuat ulang daftar koleksi..."
                                    importReport = report
                                    if (report.ok) {
                                        backupInspection = null
                                    }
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
                                    importProgressFraction = null
                                    importProgressText = null
                                }
                            }
                        },
                        onRelinkFolder = {
                            if (safTreeUriString == null) {
                                pendingSafAction = "relink"
                                pendingSafNewDbName = null
                            }
                            triggerRelink()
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
                            importDocsLauncher.launch(arrayOf("application/pdf", "application/epub+zip"))
                        },
                        onOpenInternalReader = { docId, page, secId ->
                            val target = documents.firstOrNull { it.id == docId }
                            if (target == null) {
                                statusMessage = "Dokumen tidak ditemukan dalam database lokal."
                            } else {
                                scope.launch {
                                    val resolvedSource = target.resolvedSourcePathOrUri
                                        ?: withContext(Dispatchers.IO) {
                                            repository.resolveDocumentSourcePathOrUri(docId, resolveLocalPath)
                                        }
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
                            }
                        },
                        onOpenExternalPdf = { docId, pathOrRel, page ->
                            scope.launch {
                                val doc = documents.firstOrNull { it.id == docId }
                                val resolved = doc?.resolvedSourcePathOrUri
                                    ?: withContext(Dispatchers.IO) {
                                        repository.resolveDocumentSourcePathOrUri(docId, resolveLocalPath)
                                    }
                                    ?: if (pathOrRel.startsWith("content://") || pathOrRel.startsWith("/")) pathOrRel else resolveLocalPath(pathOrRel)
                                val res = ExternalPdfOpener.openPdfAtPage(
                                    context = this@MainActivity,
                                    fileOrUri = resolved,
                                    pageNumber = page,
                                )
                                externalNoticeDocId = docId
                                externalNotice = res
                            }
                        },
                        onOpenSearchResultInternal = { resItem ->
                            val targetDbId = resItem.databaseId
                            if (targetDbId == activeDatabaseProfile.id) {
                                val target = documents.firstOrNull { it.id == resItem.documentId }
                                if (target == null) {
                                    statusMessage = "Dokumen tidak ditemukan dalam database lokal."
                                } else {
                                    scope.launch {
                                        val resolvedSource = target.resolvedSourcePathOrUri
                                            ?: withContext(Dispatchers.IO) {
                                                repository.resolveDocumentSourcePathOrUri(resItem.documentId, resolveLocalPath)
                                            }
                                        if (resolvedSource.isNullOrBlank()) {
                                            statusMessage = "Berkas fisik '${target.fileName}' belum ditautkan ke penyimpanan Android (status: MISSING). Indeks teks, hasil OCR, bookmark & catatan tetap tersedia. Gunakan menu 'Tautkan Ulang Folder (Relink)'."
                                        } else {
                                            activeReader = ActiveAndroidReaderState(
                                                documentId = target.id,
                                                title = target.title,
                                                format = target.format,
                                                sourcePathOrUri = resolvedSource,
                                                relativePath = target.relativePath,
                                                pageNumber = (resItem.pageNumber ?: 1).coerceAtLeast(1),
                                                sectionIdentifier = resItem.sectionIdentifier,
                                            )
                                        }
                                    }
                                }
                            } else if (ocrProgress.state == AndroidOcrRunState.RUNNING || ocrProgress.state == AndroidOcrRunState.PAUSED) {
                                statusMessage = "Hentikan proses OCR terlebih dahulu sebelum membuka dokumen dari database '${resItem.databaseName}'."
                            } else if (isImportingBackup || isScanningSafFolder) {
                                statusMessage = "Tunggu proses impor atau pemindaian folder selesai terlebih dahulu."
                            } else {
                                scope.launch {
                                    val switchedAndDoc = withContext(Dispatchers.IO) {
                                        val switched = profileManager.switchActiveProfile(targetDbId)
                                        if (switched != null) {
                                            repository.switchDatabaseFile(switched.dbFileName)
                                            val docsInDb = repository.listDocuments(onlyUnindexed = false, fallbackResolver = resolveLocalPath)
                                            val target = docsInDb.firstOrNull { it.id == resItem.documentId }
                                            val src = target?.resolvedSourcePathOrUri
                                                ?: repository.resolveDocumentSourcePathOrUri(resItem.documentId, resolveLocalPath)
                                            Triple(switched, target, src)
                                        } else {
                                            null
                                        }
                                    }
                                    if (switchedAndDoc == null) {
                                        statusMessage = "Database '${resItem.databaseName}' tidak ditemukan."
                                    } else {
                                        val (switched, target, resolvedSource) = switchedAndDoc
                                        refreshAllLibraryState(currentQuery = query, searchAll = searchAllDatabases)
                                        if (target == null) {
                                            statusMessage = "Beralih ke '${switched.name}', tetapi dokumen tidak ditemukan."
                                        } else if (resolvedSource.isNullOrBlank()) {
                                            statusMessage = "Beralih ke '${switched.name}'. Berkas fisik '${target.fileName}' belum ditautkan ke penyimpanan Android (status: MISSING). Gunakan 'Tautkan Ulang Folder (Relink)'."
                                        } else {
                                            activeReader = ActiveAndroidReaderState(
                                                documentId = target.id,
                                                title = target.title,
                                                format = target.format,
                                                sourcePathOrUri = resolvedSource,
                                                relativePath = target.relativePath,
                                                pageNumber = (resItem.pageNumber ?: 1).coerceAtLeast(1),
                                                sectionIdentifier = resItem.sectionIdentifier,
                                            )
                                        }
                                    }
                                }
                            }
                        },
                        onOpenSearchResultExternal = { resItem ->
                            val targetDbId = resItem.databaseId
                            val pageNum = (resItem.pageNumber ?: 1).coerceAtLeast(1)
                            if (targetDbId == activeDatabaseProfile.id) {
                                scope.launch {
                                    val doc = documents.firstOrNull { it.id == resItem.documentId }
                                    val resolved = doc?.resolvedSourcePathOrUri
                                        ?: withContext(Dispatchers.IO) {
                                            repository.resolveDocumentSourcePathOrUri(resItem.documentId, resolveLocalPath)
                                        }
                                        ?: if (resItem.relativePath.startsWith("content://") || resItem.relativePath.startsWith("/")) {
                                            resItem.relativePath
                                        } else {
                                            resolveLocalPath(resItem.relativePath)
                                        }
                                    val res = ExternalPdfOpener.openPdfAtPage(
                                        context = this@MainActivity,
                                        fileOrUri = resolved,
                                        pageNumber = pageNum,
                                    )
                                    externalNoticeDocId = resItem.documentId
                                    externalNotice = res
                                }
                            } else if (ocrProgress.state == AndroidOcrRunState.RUNNING || ocrProgress.state == AndroidOcrRunState.PAUSED) {
                                statusMessage = "Hentikan proses OCR terlebih dahulu sebelum membuka dokumen dari database '${resItem.databaseName}'."
                            } else if (isImportingBackup || isScanningSafFolder) {
                                statusMessage = "Tunggu proses impor atau pemindaian folder selesai terlebih dahulu."
                            } else {
                                scope.launch {
                                    val switchedAndSrc = withContext(Dispatchers.IO) {
                                        val switched = profileManager.switchActiveProfile(targetDbId)
                                        if (switched != null) {
                                            repository.switchDatabaseFile(switched.dbFileName)
                                            val resolved = repository.resolveDocumentSourcePathOrUri(resItem.documentId, resolveLocalPath)
                                                ?: if (resItem.relativePath.startsWith("content://") || resItem.relativePath.startsWith("/")) {
                                                    resItem.relativePath
                                                } else {
                                                    resolveLocalPath(resItem.relativePath)
                                                }
                                            Pair(switched, resolved)
                                        } else {
                                            null
                                        }
                                    }
                                    if (switchedAndSrc == null) {
                                        statusMessage = "Database '${resItem.databaseName}' tidak ditemukan."
                                    } else {
                                        val (switched, resolved) = switchedAndSrc
                                        refreshAllLibraryState(currentQuery = query, searchAll = searchAllDatabases)
                                        val res = ExternalPdfOpener.openPdfAtPage(
                                            context = this@MainActivity,
                                            fileOrUri = resolved,
                                            pageNumber = pageNum,
                                        )
                                        externalNoticeDocId = resItem.documentId
                                        externalNotice = res
                                        statusMessage = "Beralih ke database '${switched.name}'."
                                    }
                                }
                            }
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
                        hasStoragePermission = hasStorageAccess,
                        showStoragePermissionPopup = showPermissionPopup,
                        onShowStoragePermissionPopup = { showPermissionPopup = true },
                        onDismissStoragePermissionPopup = { showPermissionPopup = false },
                        onGrantStoragePermission = triggerPermissionGrantOrSettings,
                        onOpenStoragePermissionSettings = { openStoragePermissionSettings() },
                        onOpenAppPermissionSettings = { openAppDetailsPermissionSettings() },
                    )
                }
            }
        }
    }

    private fun hasRequiredStoragePermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.READ_EXTERNAL_STORAGE,
            ) == PackageManager.PERMISSION_GRANTED
        }
    }

    private fun openStoragePermissionSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val appAllFilesIntent = Intent(
                Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                Uri.parse("package:$packageName"),
            ).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val launched = runCatching {
                startActivity(appAllFilesIntent)
                true
            }.getOrDefault(false)
            if (launched) return

            val generalAllFilesIntent = Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val launchedGeneral = runCatching {
                startActivity(generalAllFilesIntent)
                true
            }.getOrDefault(false)
            if (launchedGeneral) return
        }
        openAppDetailsPermissionSettings()
    }

    private fun openAppDetailsPermissionSettings() {
        val intent = Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.fromParts("package", packageName, null),
        ).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runCatching { startActivity(intent) }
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
