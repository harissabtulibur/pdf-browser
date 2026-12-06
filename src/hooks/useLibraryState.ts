import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_SETTINGS,
  DEMO_ACTIVITIES,
  DEMO_BOOKMARKS,
  DEMO_DOCUMENTS,
  DEMO_FOLDERS,
  DEMO_HISTORY,
  DEMO_NOTES,
} from '../data/demoLibrary';
import {
  consumePendingDesktopExternalFile,
  ExternalReaderFileDescriptor,
  onDesktopOpenExternalFile,
} from '../services/desktopBridge';
import { isDocumentIndexed } from '../services/formatters';
import {
  BackendLibraryStatistics,
  libraryBackendService,
} from '../services/libraryBackendService';
import {
  ActivityEvent,
  AppSettings,
  BookmarkItem,
  DatabaseProfileInfo,
  DesktopRuntimeInfo,
  DocumentErrorItem,
  ExportFormat,
  ExportProgressSnapshot,
  ExportScope,
  ExternalPdfOpenResult,
  FolderNode,
  ImportMode,
  ImportProgressSnapshot,
  ImportValidationResult,
  IndexingProgressSnapshot,
  LibraryDocument,
  NoteItem,
  OcrCapabilities,
  ReaderSettingsConfig,
  ReaderSettingsScopePayload,
  ReadingHistoryItem,
  SearchHistoryItem,
  ValidationReport,
} from '../types/library';

const STORAGE_KEYS = {
  settings: 'uol_settings_v2',
  docReaderSettings: 'uol_doc_reader_settings_v1',
  bookmarks: 'uol_bookmarks_v1',
  notes: 'uol_notes_v1',
  history: 'uol_history_v1',
  searchHistory: 'uol_search_history_v1',
};

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return { ...fallback, ...(JSON.parse(raw) as Partial<T>) };
  } catch {
    return fallback;
  }
}

function loadArrayJson<T>(key: string, fallback: T[]): T[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function buildDemoInitialProgress(docs: LibraryDocument[]): IndexingProgressSnapshot {
  const totalPdf = docs.filter((d) => d.format === 'PDF').length;
  const totalEpub = docs.filter((d) => d.format === 'EPUB').length;
  const succeeded = docs.filter((d) => isDocumentIndexed(d.indexingStatus)).length;
  const partial = docs.filter(
    (d) => d.indexingStatus === 'PARTIAL' || d.indexingStatus === 'MIXED_CONTENT',
  ).length;
  const failed = docs.filter(
    (d) =>
      d.indexingStatus === 'FAILED' ||
      d.indexingStatus === 'ERROR' ||
      d.indexingStatus === 'PROTECTED' ||
      d.indexingStatus === 'DRM_PROTECTED',
  ).length;
  const unindexed = docs.filter((d) => !isDocumentIndexed(d.indexingStatus)).length;
  const ocrSucceededPages = docs.reduce((acc, d) => acc + (d.ocrPages ?? 0), 0);
  const ocrFailedPages = docs.reduce((acc, d) => acc + (d.failedOcrPages ?? 0), 0);
  const ocrPendingDocs = docs.filter(
    (d) => d.indexingStatus === 'OCR_PENDING' || d.indexingStatus === 'LIKELY_SCANNED',
  ).length;

  return {
    state: 'completed',
    phase: 'completed',
    totalFiles: docs.length,
    totalPdf,
    totalEpub,
    processedFiles: docs.length,
    succeeded,
    partial,
    failed,
    unindexed,
    skipped: 0,
    ocrTotalPages: ocrSucceededPages + ocrFailedPages,
    ocrProcessedPages: ocrSucceededPages + ocrFailedPages,
    ocrSucceededPages,
    ocrFailedPages,
    ocrPendingDocuments: ocrPendingDocs,
    currentDocument: '',
    currentPage: 0,
    progressPercent: 100,
    elapsedSeconds: 1.4,
    duplicateCount: 0,
    newCount: docs.length,
    changedCount: 0,
    missingCount: 0,
    errors: [],
  };
}

function buildDemoValidationReport(docs: LibraryDocument[]): ValidationReport {
  const indexedFully = docs.filter((d) => isDocumentIndexed(d.indexingStatus)).length;
  const indexedViaOcrDocs = docs.filter((d) => (d.ocrPages ?? 0) > 0).length;
  const indexedViaOcrPages = docs.reduce((acc, d) => acc + (d.ocrPages ?? 0), 0);
  const partialDocuments = docs.filter(
    (d) => d.indexingStatus === 'PARTIAL' || d.indexingStatus === 'MIXED_CONTENT',
  ).length;
  const ocrPendingDocuments = docs.filter(
    (d) =>
      d.indexingStatus === 'OCR_PENDING' ||
      d.indexingStatus === 'OCR_PROCESSING' ||
      d.indexingStatus === 'LIKELY_SCANNED',
  ).length;
  const failedDocuments = docs.filter(
    (d) => d.indexingStatus === 'FAILED' || d.indexingStatus === 'ERROR',
  ).length;
  const protectedDocuments = docs.filter(
    (d) => d.indexingStatus === 'PROTECTED' || d.indexingStatus === 'DRM_PROTECTED',
  ).length;
  const skippedDocuments = docs.filter((d) => d.indexingStatus === 'SKIPPED').length;
  const missingDocuments = docs.filter((d) => d.indexingStatus === 'MISSING').length;
  const unsearchableContentDocuments = docs.filter(
    (d) =>
      !isDocumentIndexed(d.indexingStatus) &&
      d.indexingStatus !== 'PARTIAL' &&
      d.indexingStatus !== 'MIXED_CONTENT',
  ).length;

  return {
    total_documents: docs.length,
    indexed_fully: indexedFully,
    indexed_via_ocr_docs: indexedViaOcrDocs,
    indexed_via_ocr_pages: indexedViaOcrPages,
    partial_documents: partialDocuments,
    ocr_pending_documents: ocrPendingDocuments,
    failed_documents: failedDocuments,
    protected_documents: protectedDocuments,
    skipped_documents: skippedDocuments,
    missing_documents: missingDocuments,
    unsearchable_content_documents: unsearchableContentDocuments,
    content_chunks_count: docs.length * 4,
    content_fts_count: docs.length * 4,
    metadata_fts_count: docs.length,
    pending_ocr_jobs: docs.reduce((acc, d) => acc + (d.pendingPages ?? 0), 0),
    fts_in_sync: true,
  };
}

const DEMO_OCR_CAPABILITIES: OcrCapabilities = {
  tesseract_installed: false,
  tesseract_path: null,
  installed_languages: [],
  has_ind: false,
  has_eng: false,
  missing_languages: ['ind', 'eng'],
  ready: false,
  notice:
    'Mode Pratinjau Browser (DATA DEMO): Komponen Tesseract OCR (v5.5.0) dan bahasa Indonesia + Inggris (tessdata_fast) sudah dibundel di dalam installer Windows Desktop tanpa perlu instalasi terpisah.',
  install_instructions: [
    'Pada aplikasi Windows Desktop terinstal, komponen resources/ocr/tesseract.exe dan tessdata (ind, eng, osd) terdeteksi otomatis saat aplikasi dijalankan.',
  ],
  tesseract_version: null,
  tessdata_dir: null,
  dll_dir: null,
  has_osd: false,
  bundled: false,
  source: 'demo',
  executable_ok: false,
  error_details: [],
};

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function useLibraryState() {
  const isDesktopMode = libraryBackendService.isAvailable();

  const [folders, setFolders] = useState<FolderNode[]>(isDesktopMode ? [] : DEMO_FOLDERS);
  const [documents, setDocuments] = useState<LibraryDocument[]>(
    isDesktopMode ? [] : DEMO_DOCUMENTS,
  );
  const [desktopStats, setDesktopStats] = useState<BackendLibraryStatistics | null>(null);
  const [desktopValidationReport, setDesktopValidationReport] =
    useState<ValidationReport | null>(null);
  const [ocrCapabilities, setOcrCapabilities] = useState<OcrCapabilities>(
    isDesktopMode
      ? {
          tesseract_installed: false,
          tesseract_path: null,
          installed_languages: [],
          has_ind: false,
          has_eng: false,
          missing_languages: [],
          ready: false,
          notice: 'Memeriksa komponen Tesseract OCR terbundel...',
          install_instructions: [],
          tesseract_version: null,
          tessdata_dir: null,
          dll_dir: null,
          has_osd: false,
          bundled: false,
          source: 'checking',
          executable_ok: false,
          error_details: [],
        }
      : DEMO_OCR_CAPABILITIES,
  );
  const [backendError, setBackendError] = useState<string | null>(null);

  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>(() =>
    isDesktopMode ? [] : loadArrayJson(STORAGE_KEYS.bookmarks, DEMO_BOOKMARKS),
  );
  const [notes, setNotes] = useState<NoteItem[]>(() =>
    isDesktopMode ? [] : loadArrayJson(STORAGE_KEYS.notes, DEMO_NOTES),
  );
  const [history, setHistory] = useState<ReadingHistoryItem[]>(() =>
    isDesktopMode ? [] : loadArrayJson(STORAGE_KEYS.history, DEMO_HISTORY),
  );
  const [desktopLastOpened, setDesktopLastOpened] = useState<ReadingHistoryItem | null>(null);
  const [searchHistory, setSearchHistory] = useState<SearchHistoryItem[]>(() =>
    isDesktopMode ? [] : loadArrayJson<SearchHistoryItem>(STORAGE_KEYS.searchHistory, []),
  );
  const [desktopAuthors, setDesktopAuthors] = useState<string[]>([]);
  const [runtimeInfo, setRuntimeInfo] = useState<DesktopRuntimeInfo | null>(null);
  const [databaseProfiles, setDatabaseProfiles] = useState<DatabaseProfileInfo[]>([]);
  const [activeDatabaseId, setActiveDatabaseId] = useState<string>('default');
  const [activities, setActivities] = useState<ActivityEvent[]>(
    isDesktopMode ? [] : DEMO_ACTIVITIES,
  );
  const [settings, setSettingsState] = useState<AppSettings>(() =>
    loadJson(STORAGE_KEYS.settings, DEFAULT_SETTINGS),
  );
  const [directReaderDoc, setDirectReaderDoc] = useState<LibraryDocument | null>(null);
  const historySyncTimerRef = useRef<number | null>(null);

  const [indexingProgress, setIndexingProgress] = useState<IndexingProgressSnapshot>(() =>
    isDesktopMode
      ? {
          state: 'idle',
          phase: 'idle',
          totalFiles: 0,
          totalPdf: 0,
          totalEpub: 0,
          processedFiles: 0,
          succeeded: 0,
          partial: 0,
          failed: 0,
          unindexed: 0,
          skipped: 0,
          ocrTotalPages: 0,
          ocrProcessedPages: 0,
          ocrSucceededPages: 0,
          ocrFailedPages: 0,
          ocrPendingDocuments: 0,
          currentDocument: '',
          currentPage: 0,
          progressPercent: 0,
          elapsedSeconds: 0,
          duplicateCount: 0,
          newCount: 0,
          changedCount: 0,
          missingCount: 0,
          errors: [],
        }
      : buildDemoInitialProgress(DEMO_DOCUMENTS),
  );

  const validationReport = useMemo<ValidationReport>(
    () =>
      isDesktopMode && desktopValidationReport
        ? desktopValidationReport
        : buildDemoValidationReport(documents),
    [isDesktopMode, desktopValidationReport, documents],
  );

  const refreshDesktopLibrary = useCallback(async () => {
    if (!isDesktopMode) return;
    try {
      let statsResult: { stats: BackendLibraryStatistics; folders: FolderNode[] } | null = null;
      let lastCoreError: unknown = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          statsResult = await libraryBackendService.getLibraryStatistics();
          lastCoreError = null;
          break;
        } catch (err) {
          lastCoreError = err;
          if (attempt < 2) {
            await new Promise((resolve) => window.setTimeout(resolve, 400 * (attempt + 1)));
          }
        }
      }

      const [
        docsRes,
        progressRes,
        capRes,
        reportRes,
        ocrCfgRes,
        facetsRes,
        recentSearchesRes,
        bookmarksRes,
        notesRes,
        historyRes,
        lastOpenedRes,
        readerCfgRes,
        rtInfoRes,
        profilesRes,
      ] = await Promise.allSettled([
        libraryBackendService.getDocuments({ limit: 50000, include_missing: true }),
        libraryBackendService.getIndexingProgress(),
        libraryBackendService.getOcrCapabilities(),
        libraryBackendService.getValidationReport(),
        libraryBackendService.getOcrSettings(),
        libraryBackendService.getSearchFacets(),
        libraryBackendService.getSearchHistory(15),
        libraryBackendService.listBookmarks(),
        libraryBackendService.listNotes(),
        libraryBackendService.getReadingHistory(),
        libraryBackendService.getLastOpenedDocument(),
        libraryBackendService.getReaderSettings(),
        libraryBackendService.getRuntimeInfo(),
        libraryBackendService.listDatabaseProfiles(),
      ]);

      if (statsResult) {
        setDesktopStats(statsResult.stats);
        setFolders(statsResult.folders);
      }
      if (docsRes.status === 'fulfilled') {
        setDocuments(docsRes.value);
      }
      if (progressRes.status === 'fulfilled') {
        setIndexingProgress(progressRes.value);
      }
      if (capRes.status === 'fulfilled') {
        setOcrCapabilities(capRes.value);
      }
      if (reportRes.status === 'fulfilled') {
        setDesktopValidationReport(reportRes.value);
      }
      if (facetsRes.status === 'fulfilled') {
        setDesktopAuthors(facetsRes.value.authors);
      }
      if (recentSearchesRes.status === 'fulfilled') {
        setSearchHistory(recentSearchesRes.value);
      }
      if (bookmarksRes.status === 'fulfilled') {
        setBookmarks(bookmarksRes.value);
      }
      if (notesRes.status === 'fulfilled') {
        setNotes(notesRes.value);
      }
      if (historyRes.status === 'fulfilled') {
        setHistory(historyRes.value);
      }
      if (lastOpenedRes.status === 'fulfilled') {
        setDesktopLastOpened(lastOpenedRes.value);
      }
      if (rtInfoRes.status === 'fulfilled') {
        setRuntimeInfo(rtInfoRes.value);
        if (rtInfoRes.value?.activeProfileId) {
          setActiveDatabaseId(rtInfoRes.value.activeProfileId);
        }
      }
      if (profilesRes.status === 'fulfilled' && profilesRes.value) {
        setDatabaseProfiles(profilesRes.value.profiles);
        setActiveDatabaseId(profilesRes.value.activeId);
      }

      const rtInfo = rtInfoRes.status === 'fulfilled' ? rtInfoRes.value : null;
      const ocrCfg = ocrCfgRes.status === 'fulfilled' ? ocrCfgRes.value : null;
      const readerCfgScope = readerCfgRes.status === 'fulfilled' ? readerCfgRes.value : null;

      setSettingsState((prev) => ({
        ...prev,
        libraryRootPath: statsResult?.stats.active_library_root ?? '',
        databasePath: rtInfo?.dbPath || prev.databasePath,
        ...(readerCfgScope
          ? {
              readerTheme: readerCfgScope.global.theme,
              readerFontFamily: readerCfgScope.global.fontFamily,
              readerFontSize: readerCfgScope.global.fontSize,
              readerLineHeight: readerCfgScope.global.lineHeight,
              readerMargin: readerCfgScope.global.pageMargin,
              readerWidth: readerCfgScope.global.readingWidth,
              readerMode: readerCfgScope.global.readingMode,
              pdfViewMode: readerCfgScope.global.pdfViewMode,
              pdfZoomMode: readerCfgScope.global.pdfZoomMode,
              pdfZoomPercent: readerCfgScope.global.pdfZoomPercent,
            }
          : {}),
        ...(ocrCfg
          ? {
              ocrEnabled: ocrCfg.enabled,
              ocrLanguage: ocrCfg.language,
              ocrDpi: ocrCfg.dpi,
              ocrParallelWorkers: ocrCfg.parallel_workers,
              ocrAuto: ocrCfg.auto_ocr,
              ocrRetryFailed: ocrCfg.retry_failed_ocr,
              ocrMaxMemoryMb: ocrCfg.max_memory_mb,
            }
          : {}),
      }));

      if (lastCoreError && docsRes.status === 'rejected') {
        const msg =
          lastCoreError instanceof Error ? lastCoreError.message : String(lastCoreError);
        setBackendError(msg);
      } else if (lastCoreError) {
        setBackendError(
          lastCoreError instanceof Error ? lastCoreError.message : String(lastCoreError),
        );
      } else if (docsRes.status === 'rejected') {
        setBackendError(
          docsRes.reason instanceof Error ? docsRes.reason.message : String(docsRes.reason),
        );
      } else {
        setBackendError(null);
      }
    } catch (err) {
      setBackendError(err instanceof Error ? err.message : String(err));
    }
  }, [isDesktopMode]);

  useEffect(() => {
    if (isDesktopMode) {
      void refreshDesktopLibrary();
    }
  }, [isDesktopMode, refreshDesktopLibrary]);

  const toDirectDesktopDoc = useCallback((desc: ExternalReaderFileDescriptor): LibraryDocument => {
    const folderPath = desc.filePath.replace(/[\\/][^\\/]+$/, '') || 'Berkas Langsung';
    return {
      id: `direct:${desc.filePath}`,
      folderId: 'direct-file',
      folderPath,
      title: desc.fileName.replace(/\.(pdf|epub)$/i, ''),
      author: 'Berkas Langsung dari Disk',
      format: desc.format,
      fileName: desc.fileName,
      relativePath: desc.fileName,
      absolutePath: desc.filePath,
      fileHash: '',
      fileSizeBytes: desc.sizeBytes,
      totalPages: desc.format === 'PDF' ? 1 : 0,
      extractedPages: 0,
      ocrPages: 0,
      totalSections: 0,
      indexingStatus: 'TEXT_AVAILABLE',
      ocrStatus: 'NOT_NEEDED',
      indexingMessage: `Dibuka langsung dari path asli: ${desc.filePath}`,
      indexedAt: null,
      modifiedAt: new Date().toISOString(),
      isDemo: false,
      isDirectFile: true,
    };
  }, []);

  useEffect(() => {
    if (!isDesktopMode) return;
    let active = true;
    void consumePendingDesktopExternalFile().then((desc) => {
      if (active && desc) {
        setDirectReaderDoc(toDirectDesktopDoc(desc));
      }
    });
    const unsubscribe = onDesktopOpenExternalFile((desc) => {
      if (active && desc) {
        setDirectReaderDoc(toDirectDesktopDoc(desc));
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [isDesktopMode, toDirectDesktopDoc]);

  // Poll desktop Python backend progress while indexing or OCR is active
  useEffect(() => {
    if (!isDesktopMode) return;
    if (indexingProgress.state !== 'running' && indexingProgress.state !== 'paused') {
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        const snap = await libraryBackendService.getIndexingProgress();
        setIndexingProgress(snap);
        if (snap.state === 'completed' || snap.state === 'cancelled' || snap.state === 'error') {
          await refreshDesktopLibrary();
        }
      } catch (err) {
        setBackendError(err instanceof Error ? err.message : String(err));
      }
    }, 450);
    return () => window.clearInterval(timer);
  }, [isDesktopMode, indexingProgress.state, refreshDesktopLibrary]);

  useEffect(() => {
    const root = document.documentElement;
    const mql =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;

    const applyTheme = (systemDark: boolean) => {
      const useDark =
        settings.theme === 'dark' || (settings.theme === 'system' && systemDark);
      if (useDark) {
        root.classList.add('dark');
      } else {
        root.classList.remove('dark');
      }
      if (settings.syncReaderThemeWithApp !== false && settings.readerTheme !== 'sepia') {
        const expectedReaderTheme = useDark ? 'dark' : 'light';
        if (settings.readerTheme !== expectedReaderTheme) {
          setSettingsState((prev) => ({
            ...prev,
            readerTheme: expectedReaderTheme,
          }));
        }
      }
    };

    applyTheme(Boolean(mql?.matches));
    const fontMap = { small: '14px', medium: '15px', large: '16.5px' };
    root.style.fontSize = fontMap[settings.uiFontScale];
    try {
      localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(settings));
    } catch {
      // Ignore storage quota errors
    }

    if (!mql || settings.theme !== 'system') {
      return;
    }
    const onSystemChange = (event: MediaQueryListEvent) => applyTheme(event.matches);
    mql.addEventListener('change', onSystemChange);
    return () => mql.removeEventListener('change', onSystemChange);
  }, [settings]);

  const setSettings = (next: AppSettings) => {
    let adjusted = next;
    if (
      next.theme !== settings.theme &&
      next.syncReaderThemeWithApp !== false
    ) {
      const sysDark =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches;
      const isDark = next.theme === 'dark' || (next.theme === 'system' && sysDark);
      adjusted = { ...next, readerTheme: isDark ? 'dark' : 'light' };
    }
    setSettingsState(adjusted);
    if (isDesktopMode) {
      if (adjusted.readerTheme !== settings.readerTheme) {
        void libraryBackendService
          .saveReaderSettings({
            theme: adjusted.readerTheme,
            fontFamily: adjusted.readerFontFamily,
            fontSize: adjusted.readerFontSize,
            lineHeight: adjusted.readerLineHeight,
            pageMargin: adjusted.readerMargin,
            readingWidth: adjusted.readerWidth,
            readingMode: adjusted.readerMode,
            pdfZoomMode: adjusted.pdfZoomMode,
            pdfZoomPercent: adjusted.pdfZoomPercent,
            pdfViewMode: adjusted.pdfViewMode,
          })
          .catch(() => {
            // Non-fatal
          });
      }
      void libraryBackendService
        .updateOcrSettings({
          enabled: adjusted.ocrEnabled,
          language: adjusted.ocrLanguage,
          dpi: adjusted.ocrDpi,
          parallel_workers: adjusted.ocrParallelWorkers,
          auto_ocr: adjusted.ocrAuto,
          retry_failed_ocr: adjusted.ocrRetryFailed,
          max_memory_mb: adjusted.ocrMaxMemoryMb,
        })
        .then(() => libraryBackendService.getOcrCapabilities())
        .then((cap) => setOcrCapabilities(cap))
        .catch((err) => setBackendError(err instanceof Error ? err.message : String(err)));
    }
  };

  useEffect(() => {
    if (isDesktopMode) return;
    try {
      localStorage.setItem(STORAGE_KEYS.bookmarks, JSON.stringify(bookmarks));
    } catch {
      // Ignore
    }
  }, [isDesktopMode, bookmarks]);

  useEffect(() => {
    if (isDesktopMode) return;
    try {
      localStorage.setItem(STORAGE_KEYS.notes, JSON.stringify(notes));
    } catch {
      // Ignore
    }
  }, [isDesktopMode, notes]);

  useEffect(() => {
    if (isDesktopMode) return;
    try {
      localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(history));
    } catch {
      // Ignore
    }
  }, [isDesktopMode, history]);

  useEffect(() => {
    if (isDesktopMode) return;
    try {
      localStorage.setItem(STORAGE_KEYS.searchHistory, JSON.stringify(searchHistory));
    } catch {
      // Ignore
    }
  }, [isDesktopMode, searchHistory]);

  const searchAuthors = useMemo(() => {
    if (isDesktopMode && desktopAuthors.length > 0) {
      return desktopAuthors;
    }
    const set = new Set<string>();
    for (const d of documents) {
      const author = d.author?.trim();
      if (author && author !== 'Tidak Diketahui') {
        set.add(author);
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id'));
  }, [isDesktopMode, desktopAuthors, documents]);

  // Step-by-step DEMO indexing loop (only used when running in browser preview without Electron)
  useEffect(() => {
    if (isDesktopMode) return;
    if (indexingProgress.state !== 'running') return;

    if (indexingProgress.processedFiles >= indexingProgress.totalFiles) {
      setIndexingProgress((prev) => ({
        ...prev,
        state: 'completed',
        phase: 'completed',
        currentDocument: '',
        progressPercent: 100,
      }));
      return;
    }

    const timer = window.setTimeout(() => {
      setIndexingProgress((prev) => {
        if (prev.state !== 'running') return prev;
        const idx = prev.processedFiles;
        const doc = documents[idx];
        const nextProcessed = idx + 1;
        const isDone = nextProcessed >= prev.totalFiles;

        let nextSucceeded = prev.succeeded;
        let nextPartial = prev.partial ?? 0;
        let nextFailed = prev.failed;
        let nextUnindexed = prev.unindexed;
        let nextOcrSucceeded = prev.ocrSucceededPages ?? 0;
        let nextOcrFailed = prev.ocrFailedPages ?? 0;
        const nextErrors = [...prev.errors];

        if (doc) {
          nextOcrSucceeded += doc.ocrPages ?? 0;
          nextOcrFailed += doc.failedOcrPages ?? 0;
          if (
            doc.indexingStatus === 'FAILED' ||
            doc.indexingStatus === 'ERROR' ||
            doc.indexingStatus === 'PROTECTED' ||
            doc.indexingStatus === 'DRM_PROTECTED'
          ) {
            nextFailed += 1;
            nextUnindexed += 1;
            nextErrors.push(`${doc.relativePath}: ${doc.indexingMessage}`);
          } else if (
            doc.indexingStatus === 'OCR_PENDING' ||
            doc.indexingStatus === 'LIKELY_SCANNED' ||
            doc.indexingStatus === 'PARTIAL' ||
            doc.indexingStatus === 'MIXED_CONTENT'
          ) {
            nextPartial += 1;
            nextUnindexed += 1;
          } else {
            nextSucceeded += 1;
          }
        }

        return {
          ...prev,
          state: isDone ? 'completed' : 'running',
          phase: isDone ? 'completed' : 'extracting',
          processedFiles: nextProcessed,
          succeeded: nextSucceeded,
          partial: nextPartial,
          failed: nextFailed,
          unindexed: nextUnindexed,
          ocrSucceededPages: nextOcrSucceeded,
          ocrFailedPages: nextOcrFailed,
          ocrProcessedPages: nextOcrSucceeded + nextOcrFailed,
          currentDocument: isDone ? '' : documents[nextProcessed]?.relativePath ?? '',
          progressPercent:
            prev.totalFiles > 0 ? Math.round((nextProcessed / prev.totalFiles) * 100) : 100,
          elapsedSeconds: Number((prev.elapsedSeconds + 0.2).toFixed(2)),
          errors: nextErrors,
        };
      });
    }, 220);

    return () => window.clearTimeout(timer);
  }, [
    isDesktopMode,
    indexingProgress.state,
    indexingProgress.processedFiles,
    indexingProgress.totalFiles,
    documents,
  ]);

  const logActivity = (type: ActivityEvent['type'], description: string) => {
    setActivities((prev) => [
      {
        id: `act-${Date.now()}`,
        type,
        description,
        timestamp: new Date().toISOString(),
      },
      ...prev.slice(0, 14),
    ]);
  };

  const selectAndScanDesktopFolder = async (): Promise<string | null> => {
    try {
      setBackendError(null);
      const chosen = await libraryBackendService.selectFolder();
      if (!chosen) return null;
      setSettingsState((prev) => ({ ...prev, libraryRootPath: chosen }));
      const diff = await libraryBackendService.scanFolder(chosen);
      logActivity(
        'index',
        `Memindai folder ${chosen}: ${diff.total_files} berkas (${diff.new_count} baru, ${diff.changed_count} berubah, ${diff.duplicate_count} duplikat).`,
      );
      const snap = await libraryBackendService.startIndexing(chosen);
      setIndexingProgress(snap);
      return chosen;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBackendError(msg);
      return null;
    }
  };

  const startIndexing = async () => {
    if (isDesktopMode) {
      try {
        setBackendError(null);
        const snap = await libraryBackendService.startIndexing(settings.libraryRootPath);
        setIndexingProgress(snap);
        logActivity('index', `Memulai indexing + OCR offline pada ${settings.libraryRootPath}`);
      } catch (err) {
        setBackendError(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    const totalPdf = documents.filter((d) => d.format === 'PDF').length;
    const totalEpub = documents.filter((d) => d.format === 'EPUB').length;
    setIndexingProgress({
      state: 'running',
      phase: 'extracting',
      totalFiles: documents.length,
      totalPdf,
      totalEpub,
      processedFiles: 0,
      succeeded: 0,
      partial: 0,
      failed: 0,
      unindexed: 0,
      skipped: 0,
      ocrTotalPages: documents.reduce(
        (acc, d) => acc + (d.ocrPages ?? 0) + (d.failedOcrPages ?? 0),
        0,
      ),
      ocrProcessedPages: 0,
      ocrSucceededPages: 0,
      ocrFailedPages: 0,
      ocrPendingDocuments: documents.filter((d) => d.indexingStatus === 'OCR_PENDING').length,
      currentDocument: documents[0]?.relativePath ?? '',
      currentPage: 0,
      progressPercent: 0,
      elapsedSeconds: 0,
      duplicateCount: 0,
      newCount: documents.length,
      changedCount: 0,
      missingCount: 0,
      errors: [],
    });
    logActivity('index', `Memulai simulasi indexing bertahap (${documents.length} dokumen DEMO)`);
  };

  const pauseIndexing = async () => {
    if (isDesktopMode) {
      try {
        setBackendError(null);
        setIndexingProgress(await libraryBackendService.pauseIndexing());
      } catch (err) {
        setBackendError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    setIndexingProgress((prev) =>
      prev.state === 'running' ? { ...prev, state: 'paused' } : prev,
    );
  };

  const resumeIndexing = async () => {
    if (isDesktopMode) {
      try {
        setBackendError(null);
        setIndexingProgress(await libraryBackendService.resumeIndexing());
      } catch (err) {
        setBackendError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    setIndexingProgress((prev) =>
      prev.state === 'paused' ? { ...prev, state: 'running' } : prev,
    );
  };

  const cancelIndexing = async () => {
    if (isDesktopMode) {
      try {
        setBackendError(null);
        setIndexingProgress(await libraryBackendService.cancelIndexing());
        await refreshDesktopLibrary();
      } catch (err) {
        setBackendError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    setIndexingProgress((prev) => ({
      ...prev,
      state: 'cancelled',
      currentDocument: '',
    }));
    logActivity('index', 'Simulasi indexing dibatalkan oleh pengguna.');
  };

  const retryFailed = async (docId?: string) => {
    if (isDesktopMode) {
      try {
        setBackendError(null);
        if (docId) {
          await libraryBackendService.reindexDocument(docId);
          await refreshDesktopLibrary();
          logActivity('index', `Menjalankan ulang indexing dokumen ID ${docId}.`);
        } else {
          const snap = await libraryBackendService.retryFailed(settings.libraryRootPath);
          setIndexingProgress(snap);
          logActivity('index', 'Menjalankan ulang indexing dokumen yang sebelumnya gagal.');
        }
      } catch (err) {
        setBackendError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    const targetName = docId
      ? documents.find((d) => d.id === docId)?.fileName ?? docId
      : `${indexingProgress.failed} dokumen gagal`;
    logActivity(
      'index',
      `Mencoba ulang (${targetName}) — pemrosesan ulang nyata dijalankan oleh backend Python desktop.`,
    );
  };

  const startOrRetryOcr = async (docId?: string, retryOnly = true) => {
    if (isDesktopMode) {
      try {
        setBackendError(null);
        const snap = retryOnly
          ? await libraryBackendService.retryOcr(docId)
          : await libraryBackendService.startOcr(docId);
        setIndexingProgress(snap);
        logActivity(
          'index',
          docId ? `Menjalankan OCR ulang untuk dokumen ID ${docId}.` : 'Menjalankan antrean OCR lokal.',
        );
      } catch (err) {
        setBackendError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    const targetName = docId
      ? documents.find((d) => d.id === docId)?.fileName ?? docId
      : 'antrean OCR';
    logActivity(
      'index',
      `Permintaan OCR (${targetName}) — OCR offline dijalankan menggunakan Tesseract lokal pada desktop Windows.`,
    );
  };

  const pauseOcr = async () => {
    if (isDesktopMode) {
      try {
        setBackendError(null);
        setIndexingProgress(await libraryBackendService.pauseOcr());
        logActivity('index', 'Antrean OCR lokal dijeda (checkpoint halaman tersimpan di library.db).');
      } catch (err) {
        setBackendError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    setIndexingProgress((prev) =>
      prev.state === 'running' ? { ...prev, state: 'paused' } : prev,
    );
    logActivity('index', 'Simulasi OCR dijeda.');
  };

  const resumeOcr = async () => {
    if (isDesktopMode) {
      try {
        setBackendError(null);
        setIndexingProgress(await libraryBackendService.resumeOcr());
        logActivity('index', 'Melanjutkan OCR lokal dari halaman yang belum selesai.');
      } catch (err) {
        setBackendError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    setIndexingProgress((prev) =>
      prev.state === 'paused' || prev.state === 'cancelled'
        ? { ...prev, state: 'running', phase: 'ocr' }
        : prev,
    );
  };

  const cancelOcr = async () => {
    if (isDesktopMode) {
      try {
        setBackendError(null);
        setIndexingProgress(await libraryBackendService.cancelOcr());
        await refreshDesktopLibrary();
        logActivity(
          'index',
          'Proses OCR dibatalkan. Halaman OCR yang sudah selesai, bookmark, catatan, dan riwayat tetap tersimpan.',
        );
      } catch (err) {
        setBackendError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    setIndexingProgress((prev) => ({
      ...prev,
      state: 'cancelled',
      currentDocument: '',
    }));
    logActivity('index', 'Simulasi OCR dibatalkan (data yang tersimpan tetap aman).');
  };

  const toggleNeedsReview = async (docId: string) => {
    const target = documents.find((d) => d.id === docId);
    const nextValue = !target?.needsReview;
    setDocuments((prev) =>
      prev.map((d) => (d.id === docId ? { ...d, needsReview: nextValue } : d)),
    );
    if (isDesktopMode) {
      try {
        await libraryBackendService.markNeedsReview(docId, nextValue);
      } catch (err) {
        setBackendError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const getDocumentErrors = async (docId: string): Promise<DocumentErrorItem[]> => {
    const localDoc = documents.find((d) => d.id === docId);
    if (!isDesktopMode) {
      return localDoc?.errorDetails ?? [];
    }
    try {
      return await libraryBackendService.getDocumentErrors(docId);
    } catch {
      return localDoc?.errorDetails ?? [];
    }
  };

  const exportUnindexedCsv = async (targetDocs: LibraryDocument[]): Promise<void> => {
    let csvContent: string;
    if (isDesktopMode) {
      csvContent = await libraryBackendService.exportUnindexedCsv();
    } else {
      const headers = [
        'Nama File',
        'Judul',
        'Format',
        'Lokasi File',
        'Status',
        'Status OCR',
        'Total Halaman',
        'Halaman Teks',
        'Halaman OCR',
        'Halaman Gagal',
        'Perlu Diperiksa',
        'Alasan / Detail Error',
        'Percobaan Terakhir',
      ];
      const rows = targetDocs.map((d) => [
        d.fileName,
        d.title,
        d.format,
        d.relativePath,
        d.indexingStatus,
        d.ocrStatus ?? 'NOT_NEEDED',
        d.totalPages,
        d.extractedPages,
        d.ocrPages ?? 0,
        (d.failedExtractPages ?? 0) + (d.failedOcrPages ?? 0),
        d.needsReview ? 'Ya' : 'Tidak',
        d.indexingMessage,
        d.lastAttemptAt ?? '',
      ]);
      csvContent = [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');
    }

    const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `dokumen-belum-terindeks-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    logActivity('import', `Mengekspor ${targetDocs.length} daftar dokumen belum terindeks ke CSV.`);
  };

  const isDirectDocId = (docId?: string) =>
    Boolean(docId && (docId.startsWith('direct:') || docId.startsWith('local-direct:')));

  const loadDocumentDetailsForReader = async (
    docId: string,
  ): Promise<LibraryDocument | null> => {
    if (isDirectDocId(docId)) {
      return directReaderDoc && directReaderDoc.id === docId ? directReaderDoc : null;
    }
    const localDoc = documents.find((d) => d.id === docId) ?? null;
    if (!isDesktopMode) return localDoc;
    try {
      const detailed = await libraryBackendService.getDocumentDetails(docId);
      setDocuments((prev) =>
        prev.some((d) => d.id === docId)
          ? prev.map((d) => (d.id === docId ? detailed : d))
          : [detailed, ...prev],
      );
      return detailed;
    } catch (err) {
      setBackendError(err instanceof Error ? err.message : String(err));
      return localDoc;
    }
  };

  const addBookmark = useCallback(
    async (bookmark: Omit<BookmarkItem, 'id' | 'createdAt'>) => {
      if (isDirectDocId(bookmark.documentId)) return;
      if (isDesktopMode) {
        try {
          const saved = await libraryBackendService.addBookmark(bookmark);
          setBookmarks((prev) => [saved, ...prev]);
          logActivity('bookmark', `Menambahkan bookmark pada ${bookmark.documentTitle}`);
          return;
        } catch (err) {
          setBackendError(err instanceof Error ? err.message : String(err));
          return;
        }
      }
      const newItem: BookmarkItem = {
        ...bookmark,
        id: `bm-${Date.now()}`,
        createdAt: new Date().toISOString(),
      };
      setBookmarks((prev) => [newItem, ...prev]);
      logActivity('bookmark', `Menambahkan bookmark pada ${bookmark.documentTitle}`);
    },
    [isDesktopMode],
  );

  const removeBookmark = useCallback(
    async (id: string) => {
      setBookmarks((prev) => prev.filter((b) => b.id !== id));
      if (isDesktopMode) {
        try {
          await libraryBackendService.deleteBookmark(id);
        } catch (err) {
          setBackendError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [isDesktopMode],
  );

  const addNote = useCallback(
    async (note: Omit<NoteItem, 'id' | 'createdAt'>) => {
      if (isDirectDocId(note.documentId)) return;
      if (isDesktopMode) {
        try {
          const saved = await libraryBackendService.addNote(note);
          setNotes((prev) => [saved, ...prev]);
          logActivity('note', `Menyimpan catatan pada ${note.documentTitle}`);
          return;
        } catch (err) {
          setBackendError(err instanceof Error ? err.message : String(err));
          return;
        }
      }
      const newNote: NoteItem = {
        ...note,
        id: `note-${Date.now()}`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setNotes((prev) => [newNote, ...prev]);
      logActivity('note', `Menyimpan catatan pada ${note.documentTitle}`);
    },
    [isDesktopMode],
  );

  const updateNote = useCallback(
    async (id: string, noteText: string, quotedText?: string) => {
      const cleanNote = noteText.trim();
      if (!cleanNote) return;
      if (isDesktopMode) {
        try {
          const updated = await libraryBackendService.updateNote(id, cleanNote, quotedText);
          setNotes((prev) => prev.map((n) => (n.id === id ? updated : n)));
          return;
        } catch (err) {
          setBackendError(err instanceof Error ? err.message : String(err));
          return;
        }
      }
      setNotes((prev) =>
        prev.map((n) =>
          n.id === id
            ? {
                ...n,
                noteText: cleanNote,
                quotedText: quotedText !== undefined ? quotedText.trim() : n.quotedText,
                updatedAt: new Date().toISOString(),
              }
            : n,
        ),
      );
    },
    [isDesktopMode],
  );

  const removeNote = useCallback(
    async (id: string) => {
      setNotes((prev) => prev.filter((n) => n.id !== id));
      if (isDesktopMode) {
        try {
          await libraryBackendService.deleteNote(id);
        } catch (err) {
          setBackendError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [isDesktopMode],
  );

  const recordReadingHistory = useCallback(
    (
      doc: LibraryDocument,
      details: {
        pageNumber?: number;
        chapterId?: string;
        chapterTitle?: string;
        sectionIdentifier?: string;
        anchorId?: string;
        cfiLocator?: string;
        excerpt?: string;
        scrollPosition?: number;
        progressPercent?: number;
      },
    ) => {
      if (doc.isDirectFile || isDirectDocId(doc.id)) {
        return;
      }

      let progressPercent = details.progressPercent ?? 0;
      if (!progressPercent) {
        if (doc.format === 'PDF' && doc.totalPages > 0 && details.pageNumber) {
          progressPercent = Math.min(100, Math.round((details.pageNumber / doc.totalPages) * 100));
        } else if (doc.format === 'EPUB' && doc.epubChapters && doc.epubChapters.length > 0 && details.chapterId) {
          const idx = doc.epubChapters.findIndex((c) => c.id === details.chapterId);
          if (idx >= 0) {
            progressPercent = Math.round(((idx + 1) / doc.epubChapters.length) * 100);
          }
        }
      }

      const entry: ReadingHistoryItem = {
        documentId: doc.id,
        documentTitle: doc.title,
        format: doc.format,
        lastPage: details.pageNumber,
        lastChapterId: details.chapterId,
        lastChapterTitle: details.chapterTitle,
        lastSectionIdentifier: details.sectionIdentifier,
        lastAnchorId: details.anchorId,
        lastCfiLocator: details.cfiLocator,
        lastExcerpt: details.excerpt,
        scrollPosition: details.scrollPosition ?? 0,
        progressPercent,
        lastOpenedAt: new Date().toISOString(),
      };

      setHistory((prev) => [entry, ...prev.filter((h) => h.documentId !== doc.id)]);
      setDesktopLastOpened(entry);

      if (isDesktopMode) {
        if (historySyncTimerRef.current !== null) {
          window.clearTimeout(historySyncTimerRef.current);
        }
        historySyncTimerRef.current = window.setTimeout(() => {
          void libraryBackendService
            .upsertReadingHistory({
              documentId: doc.id,
              lastPage: details.pageNumber,
              lastChapterId: details.chapterId,
              lastSectionIdentifier: details.sectionIdentifier,
              lastAnchorId: details.anchorId,
              lastCfiLocator: details.cfiLocator,
              lastChapterTitle: details.chapterTitle,
              lastExcerpt: details.excerpt,
              scrollPosition: details.scrollPosition ?? 0,
              progressPercent,
            })
            .then((saved) => {
              setHistory((prev) => [saved, ...prev.filter((h) => h.documentId !== doc.id)]);
              setDesktopLastOpened(saved);
            })
            .catch(() => {
              // Keep reading smooth even if background history sync warns
            });
        }, 280);
      }
    },
    [isDesktopMode],
  );

  const globalReaderConfig = useMemo<ReaderSettingsConfig>(
    () => ({
      theme: settings.readerTheme,
      fontFamily: settings.readerFontFamily,
      fontSize: settings.readerFontSize,
      lineHeight: settings.readerLineHeight,
      pageMargin: settings.readerMargin,
      readingWidth: settings.readerWidth,
      readingMode: settings.readerMode,
      pdfZoomMode: settings.pdfZoomMode,
      pdfZoomPercent: settings.pdfZoomPercent,
      pdfViewMode: settings.pdfViewMode,
    }),
    [settings],
  );

  const getReaderSettingsForDocument = useCallback(
    async (documentId: string): Promise<ReaderSettingsScopePayload> => {
      if (isDirectDocId(documentId)) {
        return {
          global: globalReaderConfig,
          documentOverride: null,
          hasOverride: false,
          effective: globalReaderConfig,
        };
      }
      if (isDesktopMode) {
        return libraryBackendService.getReaderSettings(documentId);
      }
      const overrides = loadJson<Record<string, ReaderSettingsConfig>>(
        STORAGE_KEYS.docReaderSettings,
        {},
      );
      const docOverride = overrides[documentId] ?? null;
      return {
        global: globalReaderConfig,
        documentOverride: docOverride,
        hasOverride: Boolean(docOverride),
        effective: docOverride ?? globalReaderConfig,
      };
    },
    [isDesktopMode, globalReaderConfig],
  );

  const saveReaderSettingsScope = useCallback(
    async (
      config: ReaderSettingsConfig,
      scope: 'global' | 'document',
      documentId?: string,
    ): Promise<ReaderSettingsScopePayload> => {
      if (scope === 'global') {
        setSettingsState((prev) => ({
          ...prev,
          readerTheme: config.theme,
          readerFontFamily: config.fontFamily,
          readerFontSize: config.fontSize,
          readerLineHeight: config.lineHeight,
          readerMargin: config.pageMargin,
          readerWidth: config.readingWidth,
          readerMode: config.readingMode,
          pdfViewMode: config.pdfViewMode,
          pdfZoomMode: config.pdfZoomMode,
          pdfZoomPercent: config.pdfZoomPercent,
        }));
      }
      if (isDesktopMode && (!documentId || !isDirectDocId(documentId))) {
        return libraryBackendService.saveReaderSettings(
          config,
          scope === 'document' ? documentId : undefined,
        );
      }
      if (scope === 'document' && documentId && !isDirectDocId(documentId)) {
        const overrides = loadJson<Record<string, ReaderSettingsConfig>>(
          STORAGE_KEYS.docReaderSettings,
          {},
        );
        const nextOverrides = { ...overrides, [documentId]: config };
        try {
          localStorage.setItem(STORAGE_KEYS.docReaderSettings, JSON.stringify(nextOverrides));
        } catch {
          // Ignore storage quota
        }
        return {
          global: globalReaderConfig,
          documentOverride: config,
          hasOverride: true,
          effective: config,
        };
      }
      return {
        global: config,
        documentOverride: null,
        hasOverride: false,
        effective: config,
      };
    },
    [isDesktopMode, globalReaderConfig],
  );

  const resetDocumentReaderSettings = useCallback(
    async (documentId: string): Promise<ReaderSettingsScopePayload> => {
      if (isDirectDocId(documentId)) {
        return {
          global: globalReaderConfig,
          documentOverride: null,
          hasOverride: false,
          effective: globalReaderConfig,
        };
      }
      if (isDesktopMode) {
        return libraryBackendService.resetDocumentReaderSettings(documentId);
      }
      const overrides = loadJson<Record<string, ReaderSettingsConfig>>(
        STORAGE_KEYS.docReaderSettings,
        {},
      );
      delete overrides[documentId];
      try {
        localStorage.setItem(STORAGE_KEYS.docReaderSettings, JSON.stringify(overrides));
      } catch {
        // Ignore
      }
      return {
        global: globalReaderConfig,
        documentOverride: null,
        hasOverride: false,
        effective: globalReaderConfig,
      };
    },
    [isDesktopMode, globalReaderConfig],
  );

  const lastOpenedDocument = useMemo<ReadingHistoryItem | null>(() => {
    const candidate = isDesktopMode ? desktopLastOpened ?? history[0] ?? null : history[0] ?? null;
    if (!candidate) return null;
    const matchDoc = documents.find((d) => d.id === candidate.documentId);
    if (!matchDoc || matchDoc.indexingStatus === 'MISSING' || matchDoc.fileExistsOnDisk === false) {
      return null;
    }
    return {
      ...candidate,
      documentTitle: candidate.documentTitle ?? matchDoc.title,
      format: candidate.format ?? matchDoc.format,
    };
  }, [isDesktopMode, desktopLastOpened, history, documents]);

  const recordSearchHistory = useCallback(
    async (query: string, resultCount: number) => {
      const cleaned = query.trim().replace(/\s+/g, ' ');
      if (cleaned.replace(/[^\p{L}\p{N}]/gu, '').length < 2) return;
      if (isDesktopMode) {
        try {
          await libraryBackendService.recordSearchHistory(cleaned, resultCount);
          const updated = await libraryBackendService.getSearchHistory(15);
          setSearchHistory(updated);
        } catch {
          // Non-fatal
        }
        return;
      }
      setSearchHistory((prev) => {
        const key = cleaned.toLowerCase();
        const existing = prev.find((h) => h.queryText.toLowerCase() === key);
        const nextItem: SearchHistoryItem = {
          id: existing?.id ?? `sh-${Date.now()}`,
          queryText: cleaned,
          resultCount,
          searchCount: (existing?.searchCount ?? 0) + 1,
          lastSearchedAt: new Date().toISOString(),
        };
        return [nextItem, ...prev.filter((h) => h.queryText.toLowerCase() !== key)].slice(0, 15);
      });
    },
    [isDesktopMode],
  );

  const deleteSearchHistoryItem = useCallback(
    async (historyId: string) => {
      setSearchHistory((prev) => prev.filter((item) => item.id !== historyId));
      if (isDesktopMode) {
        try {
          await libraryBackendService.deleteSearchHistoryItem(historyId);
        } catch {
          // Non-fatal
        }
      }
    },
    [isDesktopMode],
  );

  const clearSearchHistory = useCallback(async () => {
    setSearchHistory([]);
    if (isDesktopMode) {
      try {
        await libraryBackendService.clearSearchHistory();
      } catch {
        // Non-fatal
      }
    }
  }, [isDesktopMode]);

  const relocateMissingDocument = useCallback(
    async (docId: string): Promise<{ ok: boolean; message: string }> => {
      if (!isDesktopMode) {
        return {
          ok: false,
          message:
            'Pemilihan ulang berkas fisik di disk tersedia pada aplikasi desktop Windows Electron.',
        };
      }
      try {
        setBackendError(null);
        const chosenFile = await libraryBackendService.selectDocumentFile();
        if (!chosenFile) {
          return { ok: false, message: 'Pemilihan lokasi berkas dibatalkan.' };
        }
        const relocated = await libraryBackendService.relocateDocument(docId, chosenFile);
        await refreshDesktopLibrary();
        logActivity('index', `Memperbarui lokasi berkas: ${relocated.relative_path}`);
        return {
          ok: true,
          message: `Lokasi berkas diperbarui ke ${relocated.relative_path}.`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setBackendError(msg);
        return { ok: false, message: msg };
      }
    },
    [isDesktopMode, refreshDesktopLibrary],
  );

  const resetDatabase = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    try {
      setBackendError(null);
      if (isDesktopMode) {
        await libraryBackendService.resetDatabase();
      }
      setBookmarks([]);
      setNotes([]);
      setHistory([]);
      setDesktopLastOpened(null);
      setSearchHistory([]);
      setDesktopAuthors([]);
      setDocuments([]);
      setFolders([]);
      setDesktopStats(null);
      setDesktopValidationReport(null);
      setSettingsState((prev) => ({ ...prev, libraryRootPath: '' }));
      setIndexingProgress({
        state: 'idle',
        phase: 'idle',
        totalFiles: 0,
        totalPdf: 0,
        totalEpub: 0,
        processedFiles: 0,
        succeeded: 0,
        partial: 0,
        failed: 0,
        unindexed: 0,
        skipped: 0,
        ocrTotalPages: 0,
        ocrProcessedPages: 0,
        ocrSucceededPages: 0,
        ocrFailedPages: 0,
        ocrPendingDocuments: 0,
        currentDocument: '',
        currentPage: 0,
        progressPercent: 0,
        elapsedSeconds: 0,
        duplicateCount: 0,
        newCount: 0,
        changedCount: 0,
        missingCount: 0,
        errors: [],
      });
      try {
        localStorage.removeItem(STORAGE_KEYS.bookmarks);
        localStorage.removeItem(STORAGE_KEYS.notes);
        localStorage.removeItem(STORAGE_KEYS.history);
        localStorage.removeItem(STORAGE_KEYS.searchHistory);
        localStorage.removeItem(STORAGE_KEYS.docReaderSettings);
      } catch {
        // Ignore storage restrictions
      }
      if (isDesktopMode) {
        await refreshDesktopLibrary();
      }
      setActivities([
        {
          id: `act-${Date.now()}`,
          type: 'index',
          description: isDesktopMode
            ? 'Database library.db berhasil dihapus dan dibuat ulang kosong (berkas asli di disk tetap aman).'
            : 'Database pratinjau berhasil dikosongkan untuk pengujian ulang.',
          timestamp: new Date().toISOString(),
        },
      ]);
      return {
        ok: true,
        message: isDesktopMode
          ? 'Database library.db berhasil direset ke kondisi kosong. Berkas PDF/EPUB asli di disk tetap aman dan siap dipindai ulang.'
          : 'Database pratinjau berhasil dikosongkan. Silakan tambahkan folder atau berkas baru untuk pengujian ulang.',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBackendError(msg);
      return { ok: false, message: msg };
    }
  }, [isDesktopMode, refreshDesktopLibrary]);

  const optimizeDatabase = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    if (!isDesktopMode) {
      return {
        ok: true,
        message:
          'Optimasi FTS5 (content_chunks_fts + documents_metadata_fts + VACUUM) dijalankan otomatis pada SQLite desktop.',
      };
    }
    try {
      setBackendError(null);
      await libraryBackendService.optimizeDatabase();
      await refreshDesktopLibrary();
      logActivity('index', 'Optimasi indeks FTS5 dan pemadatan (VACUUM) library.db selesai.');
      return {
        ok: true,
        message: 'Optimasi FTS5 dan pemadatan (VACUUM) library.db selesai dijalankan.',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBackendError(msg);
      return { ok: false, message: msg };
    }
  }, [isDesktopMode, refreshDesktopLibrary]);

  const registerLocalPreviewFiles = (files: FileList) => {
    const newDocs: LibraryDocument[] = [];
    const newFolders = [...folders];

    Array.from(files).forEach((file, idx) => {
      const lowerName = file.name.toLowerCase();
      if (!lowerName.endsWith('.pdf') && !lowerName.endsWith('.epub')) return;
      const format = lowerName.endsWith('.pdf') ? 'PDF' : 'EPUB';
      const rel = file.webkitRelativePath || `Impor Browser/${file.name}`;
      const parts = rel.split('/');
      const folderPath = parts.length > 1 ? parts.slice(0, -1).join('/') : 'Impor Browser';

      let folderObj = newFolders.find((f) => f.relativePath === folderPath);
      if (!folderObj) {
        folderObj = {
          id: `f-local-${Date.now()}-${idx}`,
          parentId: null,
          name: folderPath.split('/').pop() || folderPath,
          relativePath: folderPath,
        };
        newFolders.push(folderObj);
      }

      newDocs.push({
        id: `local-${Date.now()}-${idx}`,
        folderId: folderObj.id,
        folderPath,
        title: file.name.replace(/\.(pdf|epub)$/i, ''),
        author: 'Berkas Lokal (Pratinjau Browser)',
        format,
        fileName: file.name,
        relativePath: rel,
        fileHash: 'browser-preview-pending-sha256',
        fileSizeBytes: file.size,
        totalPages: format === 'PDF' ? 1 : 0,
        extractedPages: 0,
        ocrPages: 0,
        totalSections: 0,
        indexingStatus: 'QUEUED',
        ocrStatus: 'NOT_NEEDED',
        indexingMessage:
          'Ditambahkan melalui pratinjau browser. Ekstraksi teks & OCR lokal dijalankan oleh backend Python desktop.',
        indexedAt: null,
        modifiedAt: new Date(file.lastModified || Date.now()).toISOString(),
        isDemo: false,
      });
    });

    if (newDocs.length > 0) {
      setFolders(newFolders);
      setDocuments((prev) => [...newDocs, ...prev]);
      logActivity(
        'import',
        `Menambahkan ${newDocs.length} berkas lokal ke daftar pratinjau browser`,
      );
    }
    return newDocs.length;
  };

  const openDirectLocalFile = useCallback(
    async (files?: FileList): Promise<LibraryDocument | null> => {
      if (isDesktopMode) {
        try {
          const picked = await libraryBackendService.openReaderFileDialog();
          if (!picked) return null;
          const docObj = toDirectDesktopDoc(picked);
          setDirectReaderDoc(docObj);
          logActivity('index', `Membuka berkas langsung di Reader: ${picked.filePath}`);
          return docObj;
        } catch (err) {
          setBackendError(err instanceof Error ? err.message : String(err));
          return null;
        }
      }

      const file = files?.[0];
      if (!file) return null;
      const lower = file.name.toLowerCase();
      if (!lower.endsWith('.pdf') && !lower.endsWith('.epub')) return null;
      const format = lower.endsWith('.pdf') ? 'PDF' : 'EPUB';
      const docObj: LibraryDocument = {
        id: `local-direct:${Date.now()}-${file.name}`,
        folderId: 'local-direct',
        folderPath: 'Berkas Lokal',
        title: file.name.replace(/\.(pdf|epub)$/i, ''),
        author: 'Berkas Lokal',
        format,
        fileName: file.name,
        relativePath: file.name,
        absolutePath: file.name,
        fileHash: '',
        fileSizeBytes: file.size,
        totalPages: format === 'PDF' ? 1 : 0,
        extractedPages: 0,
        ocrPages: 0,
        totalSections: 0,
        indexingStatus: 'TEXT_AVAILABLE',
        ocrStatus: 'NOT_NEEDED',
        indexingMessage: `Berkas lokal dibuka langsung: ${file.name}`,
        indexedAt: null,
        modifiedAt: new Date(file.lastModified || Date.now()).toISOString(),
        isDemo: false,
        isDirectFile: true,
        sourceFile: file,
      };
      setDirectReaderDoc(docObj);
      logActivity('index', `Membuka berkas lokal langsung di Reader: ${file.name}`);
      return docObj;
    },
    [isDesktopMode, toDirectDesktopDoc],
  );

  const openWithDefaultReader = useCallback(
    async (
      doc: LibraryDocument,
      resolvedPath?: string | null,
    ): Promise<{ ok: boolean; message: string }> => {
      if (!isDesktopMode) {
        return {
          ok: false,
          message:
            'Membuka path asli di aplikasi OS eksternal (seperti Adobe Acrobat Reader) memerlukan mode Desktop Windows Electron.',
        };
      }
      try {
        const res = await libraryBackendService.openWithDefaultReader(
          doc.isDirectFile || isDirectDocId(doc.id)
            ? { filePath: resolvedPath || doc.absolutePath || undefined }
            : { documentId: doc.id },
        );
        if (!res?.ok) {
          return { ok: false, message: 'Gagal membuka berkas pada aplikasi reader sistem.' };
        }
        return {
          ok: true,
          message: `Membuka file asli dengan reader bawaan sistem: ${res.filePath}`,
        };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },
    [isDesktopMode],
  );

  const openPdfAtPage = useCallback(
    async (target: {
      documentId: string;
      pageNumber?: number;
      absolutePath?: string | null;
      fileExistsOnDisk?: boolean;
    }): Promise<ExternalPdfOpenResult> => {
      const targetPage = Math.max(1, Number(target.pageNumber || 1));
      if (!isDesktopMode) {
        return {
          ok: false,
          launched: false,
          pageNavigationSupported: false,
          noExternalViewer: true,
          viewerName: 'Pratinjau Browser Web',
          targetPage,
          filePath: target.absolutePath || '',
          message: `Aplikasi pembaca PDF eksternal OS tidak dapat diluncurkan langsung dari pratinjau Browser Web. Gunakan "Buka di Aplikasi Internal" untuk langsung menuju Halaman ${targetPage}.`,
        };
      }
      try {
        const res = await libraryBackendService.openPdfAtPage({
          documentId: isDirectDocId(target.documentId) ? undefined : target.documentId,
          filePath: target.absolutePath || undefined,
          pageNumber: targetPage,
        });
        if (!res) {
          return {
            ok: false,
            launched: false,
            pageNavigationSupported: false,
            noExternalViewer: true,
            viewerName: 'Aplikasi Eksternal',
            targetPage,
            filePath: target.absolutePath || '',
            message: `Tidak dapat membuka pembaca PDF eksternal. Silakan buka Halaman ${targetPage} di Aplikasi Internal.`,
          };
        }
        return res;
      } catch (err) {
        return {
          ok: false,
          launched: false,
          pageNavigationSupported: false,
          noExternalViewer: true,
          viewerName: 'Aplikasi Eksternal',
          targetPage,
          filePath: target.absolutePath || '',
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },
    [isDesktopMode],
  );

  const openWithSystemPicker = useCallback(
    async (
      doc: LibraryDocument,
      resolvedPath?: string | null,
    ): Promise<{ ok: boolean; message: string }> => {
      if (!isDesktopMode) {
        return {
          ok: false,
          message:
            'Dialog pilihan aplikasi sistem (Open With...) memerlukan mode Desktop Windows Electron.',
        };
      }
      try {
        const res = await libraryBackendService.openWithSystemPicker(
          doc.isDirectFile || isDirectDocId(doc.id)
            ? { filePath: resolvedPath || doc.absolutePath || undefined }
            : { documentId: doc.id },
        );
        if (!res?.ok) {
          return { ok: false, message: 'Gagal membuka dialog pilihan aplikasi.' };
        }
        return {
          ok: true,
          message: `Menampilkan dialog "Open With" sistem untuk: ${res.filePath}`,
        };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },
    [isDesktopMode],
  );

  const revealDocumentInFolder = useCallback(
    async (
      doc: LibraryDocument,
      resolvedPath?: string | null,
    ): Promise<{ ok: boolean; message: string }> => {
      if (!isDesktopMode) {
        return {
          ok: false,
          message: 'Menampilkan berkas di Windows Explorer memerlukan mode Desktop Electron.',
        };
      }
      try {
        const res = await libraryBackendService.revealInFolder(
          doc.isDirectFile || isDirectDocId(doc.id)
            ? { filePath: resolvedPath || doc.absolutePath || undefined }
            : { documentId: doc.id },
        );
        if (!res?.ok) {
          return { ok: false, message: 'Gagal menampilkan berkas di folder Explorer.' };
        }
        return {
          ok: true,
          message: `Menampilkan berkas asli di Explorer: ${res.filePath}`,
        };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },
    [isDesktopMode],
  );

  const selectExportDestination = async (format: ExportFormat): Promise<string | null> => {
    if (!isDesktopMode) return null;
    if (format === 'zip' || format === 'uolbackup' || format === 'sqlite_db') {
      return libraryBackendService.selectExportZipPath(format);
    }
    return libraryBackendService.selectFolder('Pilih Folder Tujuan Ekspor Perpustakaan');
  };

  const startDesktopExport = async (options: {
    exportFormat: ExportFormat;
    exportScope?: ExportScope;
    destinationPath: string;
    folderPrefix?: string;
  }): Promise<ExportProgressSnapshot> => {
    return libraryBackendService.startExportAsync({
      exportFormat: options.exportFormat,
      exportScope: options.exportScope ?? 'full',
      ...(options.exportFormat === 'zip' ||
      options.exportFormat === 'uolbackup' ||
      options.exportFormat === 'sqlite_db'
        ? { zipFilePath: options.destinationPath }
        : { exportTargetDir: options.destinationPath }),
      folderPrefix: options.folderPrefix || undefined,
    });
  };

  const pollDesktopExportProgress = async (): Promise<ExportProgressSnapshot> =>
    libraryBackendService.getExportProgress();

  const cancelDesktopExport = async (): Promise<ExportProgressSnapshot> =>
    libraryBackendService.cancelExport();

  const selectImportSource = async (sourceType: 'folder' | 'zip'): Promise<string | null> => {
    if (!isDesktopMode) return null;
    if (sourceType === 'zip') {
      return libraryBackendService.selectImportZipFile();
    }
    return libraryBackendService.selectFolder('Pilih Folder Paket UniversalOfflineLibrary_Export');
  };

  const selectImportTargetFolder = async (): Promise<string | null> => {
    if (!isDesktopMode) return null;
    return libraryBackendService.selectFolder('Pilih Folder Tujuan Penyimpanan Dokumen Impor');
  };

  const validateDesktopImport = async (packagePath: string): Promise<ImportValidationResult> =>
    libraryBackendService.validateImportPackage(packagePath, true);

  const startDesktopImport = async (options: {
    packagePath: string;
    mode: ImportMode;
    targetDocumentsDir?: string;
  }): Promise<ImportProgressSnapshot> =>
    libraryBackendService.startImportAsync({
      packagePath: options.packagePath,
      mode: options.mode,
      targetDocumentsDir: options.targetDocumentsDir,
      verifyHashes: true,
    });

  const pollDesktopImportProgress = async (): Promise<ImportProgressSnapshot> =>
    libraryBackendService.getImportProgress();

  const cancelDesktopImport = async (): Promise<ImportProgressSnapshot> =>
    libraryBackendService.cancelImport();

  const rebuildFtsIndex = async (): Promise<{ ok: boolean; message: string }> => {
    if (!isDesktopMode) {
      return {
        ok: true,
        message: 'Rebuild FTS5 hanya dijalankan pada database SQLite desktop.',
      };
    }
    try {
      const res = await libraryBackendService.rebuildFtsIndex();
      await refreshDesktopLibrary();
      return {
        ok: true,
        message: `Indeks FTS5 dibangun ulang (${res.content_fts_count} chunk teks, ${res.metadata_fts_count} metadata).`,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  };

  const refreshOcrCapabilities = async (): Promise<OcrCapabilities> => {
    if (!isDesktopMode) {
      return ocrCapabilities;
    }
    const cap = await libraryBackendService.getOcrCapabilities();
    setOcrCapabilities(cap);
    return cap;
  };

  const clearInMemoryLibraryState = useCallback(() => {
    setBookmarks([]);
    setNotes([]);
    setHistory([]);
    setDesktopLastOpened(null);
    setSearchHistory([]);
    setDesktopAuthors([]);
    setDocuments([]);
    setFolders([]);
    setDesktopStats(null);
    setDesktopValidationReport(null);
    setSettingsState((prev) => ({ ...prev, libraryRootPath: '' }));
    setIndexingProgress({
      state: 'idle',
      phase: 'idle',
      totalFiles: 0,
      totalPdf: 0,
      totalEpub: 0,
      processedFiles: 0,
      succeeded: 0,
      partial: 0,
      failed: 0,
      unindexed: 0,
      skipped: 0,
      ocrTotalPages: 0,
      ocrProcessedPages: 0,
      ocrSucceededPages: 0,
      ocrFailedPages: 0,
      ocrPendingDocuments: 0,
      currentDocument: '',
      currentPage: 0,
      progressPercent: 0,
      elapsedSeconds: 0,
      duplicateCount: 0,
      newCount: 0,
      changedCount: 0,
      missingCount: 0,
      errors: [],
    });
  }, []);

  const switchDatabaseProfile = useCallback(
    async (profileId: string): Promise<{ ok: boolean; message: string }> => {
      if (!isDesktopMode) {
        return {
          ok: false,
          message: 'Multi-database SQLite tersedia pada aplikasi desktop Windows atau Android.',
        };
      }
      try {
        setBackendError(null);
        const res = await libraryBackendService.switchDatabaseProfile(profileId);
        setDatabaseProfiles(res.profiles);
        setActiveDatabaseId(res.activeId);
        clearInMemoryLibraryState();
        await refreshDesktopLibrary();
        const activeName =
          res.activeProfile?.name ??
          res.profiles.find((p) => p.id === res.activeId)?.name ??
          profileId;
        logActivity('index', `Beralih ke database aktif: ${activeName}.`);
        return { ok: true, message: `Berhasil beralih ke database "${activeName}".` };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setBackendError(msg);
        return { ok: false, message: msg };
      }
    },
    [isDesktopMode, clearInMemoryLibraryState, refreshDesktopLibrary],
  );

  const createEmptyDatabaseProfile = useCallback(
    async (
      customName?: string,
    ): Promise<{ ok: boolean; message: string; profile?: DatabaseProfileInfo }> => {
      if (!isDesktopMode) {
        return {
          ok: false,
          message: 'Pembuatan database SQLite baru tersedia pada aplikasi desktop Windows atau Android.',
        };
      }
      try {
        setBackendError(null);
        const res = await libraryBackendService.createAndSwitchDatabase(customName);
        setDatabaseProfiles(res.profiles);
        setActiveDatabaseId(res.activeId);
        clearInMemoryLibraryState();
        await refreshDesktopLibrary();
        const created =
          res.activeProfile ?? res.profiles.find((p) => p.id === res.activeId);
        logActivity(
          'index',
          `Membuat dan mengaktifkan database baru: ${created?.name ?? 'Database Baru'}.`,
        );
        return {
          ok: true,
          message: `Database baru "${created?.name ?? 'Database Baru'}" aktif dan siap dipindai atau diimpor.`,
          profile: created,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setBackendError(msg);
        return { ok: false, message: msg };
      }
    },
    [isDesktopMode, clearInMemoryLibraryState, refreshDesktopLibrary],
  );

  const createDatabaseAndScanFolder = useCallback(
    async (customName?: string): Promise<{ ok: boolean; message: string }> => {
      if (!isDesktopMode) {
        return {
          ok: false,
          message: 'Pemindaian folder ke database baru tersedia pada aplikasi desktop Windows atau Android.',
        };
      }
      try {
        setBackendError(null);
        const chosen = await libraryBackendService.selectFolder(
          'Pilih Folder Koleksi untuk Database Baru',
        );
        if (!chosen) {
          return { ok: false, message: 'Pemilihan folder dibatalkan.' };
        }
        const folderBase = chosen.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
        const targetName = (customName ?? '').trim() || folderBase || undefined;

        const res = await libraryBackendService.createAndSwitchDatabase(targetName);
        setDatabaseProfiles(res.profiles);
        setActiveDatabaseId(res.activeId);
        clearInMemoryLibraryState();
        setSettingsState((prev) => ({ ...prev, libraryRootPath: chosen }));

        const diff = await libraryBackendService.scanFolder(chosen);
        const activeName =
          res.activeProfile?.name ??
          res.profiles.find((p) => p.id === res.activeId)?.name ??
          'Database Baru';
        logActivity(
          'index',
          `Membuat DB "${activeName}" & memindai ${chosen}: ${diff.total_files} berkas (${diff.new_count} baru).`,
        );
        const snap = await libraryBackendService.startIndexing(chosen);
        setIndexingProgress(snap);
        await refreshDesktopLibrary();
        return {
          ok: true,
          message: `Database baru "${activeName}" dibuat & memindai ${diff.total_files} berkas dari ${chosen}.`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setBackendError(msg);
        return { ok: false, message: msg };
      }
    },
    [isDesktopMode, clearInMemoryLibraryState, refreshDesktopLibrary],
  );

  const renameDatabaseProfile = useCallback(
    async (profileId: string, name: string): Promise<{ ok: boolean; message: string }> => {
      if (!isDesktopMode) {
        return { ok: false, message: 'Fitur ini tersedia pada aplikasi desktop Windows atau Android.' };
      }
      try {
        setBackendError(null);
        const res = await libraryBackendService.renameDatabaseProfile(profileId, name);
        setDatabaseProfiles(res.profiles);
        await refreshDesktopLibrary();
        return { ok: true, message: `Nama database diperbarui menjadi "${name.trim()}".` };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setBackendError(msg);
        return { ok: false, message: msg };
      }
    },
    [isDesktopMode, refreshDesktopLibrary],
  );

  const deleteDatabaseProfile = useCallback(
    async (profileId: string): Promise<{ ok: boolean; message: string }> => {
      if (!isDesktopMode) {
        return { ok: false, message: 'Fitur ini tersedia pada aplikasi desktop Windows atau Android.' };
      }
      try {
        setBackendError(null);
        const res = await libraryBackendService.deleteDatabaseProfile(profileId);
        setDatabaseProfiles(res.profiles);
        setActiveDatabaseId(res.activeId);
        if (res.activeChanged) {
          clearInMemoryLibraryState();
        }
        await refreshDesktopLibrary();
        logActivity('index', 'Menghapus profil database terpisah (berkas PDF/EPUB asli di disk tetap aman).');
        return {
          ok: true,
          message: 'Database terpisah berhasil dihapus. Berkas PDF/EPUB asli di disk tetap aman.',
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setBackendError(msg);
        return { ok: false, message: msg };
      }
    },
    [isDesktopMode, clearInMemoryLibraryState, refreshDesktopLibrary],
  );

  return {
    isDesktopMode,
    runtimeInfo,
    databaseProfiles,
    activeDatabaseId,
    switchDatabaseProfile,
    createEmptyDatabaseProfile,
    createDatabaseAndScanFolder,
    renameDatabaseProfile,
    deleteDatabaseProfile,
    desktopStats,
    ocrCapabilities,
    refreshOcrCapabilities,
    validationReport,
    backendError,
    clearBackendError: () => setBackendError(null),
    folders,
    documents,
    bookmarks,
    notes,
    history,
    lastOpenedDocument,
    searchHistory,
    searchAuthors,
    activities,
    settings,
    setSettings,
    indexingProgress,
    selectAndScanDesktopFolder,
    startIndexing,
    pauseIndexing,
    resumeIndexing,
    cancelIndexing,
    retryFailed,
    startOrRetryOcr,
    pauseOcr,
    resumeOcr,
    cancelOcr,
    toggleNeedsReview,
    getDocumentErrors,
    exportUnindexedCsv,
    loadDocumentDetailsForReader,
    recordSearchHistory,
    deleteSearchHistoryItem,
    clearSearchHistory,
    relocateMissingDocument,
    resetDatabase,
    optimizeDatabase,
    rebuildFtsIndex,
    refreshDesktopLibrary,
    selectExportDestination,
    startDesktopExport,
    pollDesktopExportProgress,
    cancelDesktopExport,
    selectImportSource,
    selectImportTargetFolder,
    validateDesktopImport,
    startDesktopImport,
    pollDesktopImportProgress,
    cancelDesktopImport,
    addBookmark,
    removeBookmark,
    addNote,
    updateNote,
    removeNote,
    recordReadingHistory,
    getReaderSettingsForDocument,
    saveReaderSettingsScope,
    resetDocumentReaderSettings,
    registerLocalPreviewFiles,
    directReaderDoc,
    setDirectReaderDoc,
    openDirectLocalFile,
    openWithDefaultReader,
    openPdfAtPage,
    openWithSystemPicker,
    revealDocumentInFolder,
    logActivity,
  };
}
