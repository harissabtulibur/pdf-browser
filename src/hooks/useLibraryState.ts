import { useCallback, useEffect, useState } from 'react';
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
  BackendLibraryStatistics,
  libraryBackendService,
} from '../services/libraryBackendService';
import {
  ActivityEvent,
  AppSettings,
  BookmarkItem,
  FolderNode,
  IndexingProgressSnapshot,
  LibraryDocument,
  NoteItem,
  ReadingHistoryItem,
} from '../types/library';

const STORAGE_KEYS = {
  settings: 'uol_settings_v1',
  bookmarks: 'uol_bookmarks_v1',
  notes: 'uol_notes_v1',
  history: 'uol_history_v1',
};

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function buildDemoInitialProgress(docs: LibraryDocument[]): IndexingProgressSnapshot {
  const totalPdf = docs.filter((d) => d.format === 'PDF').length;
  const totalEpub = docs.filter((d) => d.format === 'EPUB').length;
  const succeeded = docs.filter((d) => d.indexingStatus === 'TEXT_AVAILABLE').length;
  const failed = docs.filter(
    (d) =>
      d.indexingStatus === 'ERROR' ||
      d.indexingStatus === 'PROTECTED' ||
      d.indexingStatus === 'DRM_PROTECTED',
  ).length;
  const unindexed = docs.filter((d) => d.indexingStatus !== 'TEXT_AVAILABLE').length;
  return {
    state: 'completed',
    totalFiles: docs.length,
    totalPdf,
    totalEpub,
    processedFiles: docs.length,
    succeeded,
    failed,
    unindexed,
    skipped: 0,
    currentDocument: '',
    progressPercent: 100,
    elapsedSeconds: 1.4,
    duplicateCount: 0,
    newCount: docs.length,
    changedCount: 0,
    missingCount: 0,
    errors: [],
  };
}

export function useLibraryState() {
  const isDesktopMode = libraryBackendService.isAvailable();

  const [folders, setFolders] = useState<FolderNode[]>(isDesktopMode ? [] : DEMO_FOLDERS);
  const [documents, setDocuments] = useState<LibraryDocument[]>(
    isDesktopMode ? [] : DEMO_DOCUMENTS,
  );
  const [desktopStats, setDesktopStats] = useState<BackendLibraryStatistics | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);

  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>(() =>
    loadJson(STORAGE_KEYS.bookmarks, isDesktopMode ? [] : DEMO_BOOKMARKS),
  );
  const [notes, setNotes] = useState<NoteItem[]>(() =>
    loadJson(STORAGE_KEYS.notes, isDesktopMode ? [] : DEMO_NOTES),
  );
  const [history, setHistory] = useState<ReadingHistoryItem[]>(() =>
    loadJson(STORAGE_KEYS.history, isDesktopMode ? [] : DEMO_HISTORY),
  );
  const [activities, setActivities] = useState<ActivityEvent[]>(
    isDesktopMode ? [] : DEMO_ACTIVITIES,
  );
  const [settings, setSettings] = useState<AppSettings>(() =>
    loadJson(STORAGE_KEYS.settings, DEFAULT_SETTINGS),
  );

  const [indexingProgress, setIndexingProgress] = useState<IndexingProgressSnapshot>(() =>
    isDesktopMode
      ? {
          state: 'idle',
          totalFiles: 0,
          totalPdf: 0,
          totalEpub: 0,
          processedFiles: 0,
          succeeded: 0,
          failed: 0,
          unindexed: 0,
          skipped: 0,
          currentDocument: '',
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

  const refreshDesktopLibrary = useCallback(async () => {
    if (!isDesktopMode) return;
    try {
      const [{ stats, folders: loadedFolders }, loadedDocs, progress] = await Promise.all([
        libraryBackendService.getLibraryStatistics(),
        libraryBackendService.getDocuments(),
        libraryBackendService.getIndexingProgress(),
      ]);
      setDesktopStats(stats);
      setFolders(loadedFolders);
      setDocuments(loadedDocs);
      setIndexingProgress(progress);
      if (stats.active_library_root) {
        setSettings((prev) =>
          prev.libraryRootPath === stats.active_library_root
            ? prev
            : { ...prev, libraryRootPath: stats.active_library_root },
        );
      }
      setBackendError(null);
    } catch (err) {
      setBackendError(err instanceof Error ? err.message : String(err));
    }
  }, [isDesktopMode]);

  useEffect(() => {
    if (isDesktopMode) {
      refreshDesktopLibrary();
    }
  }, [isDesktopMode, refreshDesktopLibrary]);

  // Poll desktop Python backend progress while indexing is active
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
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    const fontMap = { small: '14px', medium: '15px', large: '16.5px' };
    root.style.fontSize = fontMap[settings.uiFontScale];
    try {
      localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(settings));
    } catch {
      // Ignore storage quota errors
    }
  }, [settings]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.bookmarks, JSON.stringify(bookmarks));
    } catch {
      // Ignore
    }
  }, [bookmarks]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.notes, JSON.stringify(notes));
    } catch {
      // Ignore
    }
  }, [notes]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(history));
    } catch {
      // Ignore
    }
  }, [history]);

  // Step-by-step DEMO indexing loop (only used when running in browser preview without Electron)
  useEffect(() => {
    if (isDesktopMode) return;
    if (indexingProgress.state !== 'running') return;

    if (indexingProgress.processedFiles >= indexingProgress.totalFiles) {
      setIndexingProgress((prev) => ({
        ...prev,
        state: 'completed',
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
        let nextFailed = prev.failed;
        let nextUnindexed = prev.unindexed;
        const nextErrors = [...prev.errors];

        if (doc) {
          if (
            doc.indexingStatus === 'ERROR' ||
            doc.indexingStatus === 'PROTECTED' ||
            doc.indexingStatus === 'DRM_PROTECTED'
          ) {
            nextFailed += 1;
            nextUnindexed += 1;
            nextErrors.push(`${doc.relativePath}: ${doc.indexingMessage}`);
          } else if (
            doc.indexingStatus === 'LIKELY_SCANNED' ||
            doc.indexingStatus === 'MIXED_CONTENT'
          ) {
            nextSucceeded += 1;
            nextUnindexed += 1;
          } else {
            nextSucceeded += 1;
          }
        }

        return {
          ...prev,
          state: isDone ? 'completed' : 'running',
          processedFiles: nextProcessed,
          succeeded: nextSucceeded,
          failed: nextFailed,
          unindexed: nextUnindexed,
          currentDocument: isDone ? '' : documents[nextProcessed]?.relativePath ?? '',
          progressPercent:
            prev.totalFiles > 0 ? Math.round((nextProcessed / prev.totalFiles) * 100) : 100,
          elapsedSeconds: Number((prev.elapsedSeconds + 0.25).toFixed(2)),
          errors: nextErrors,
        };
      });
    }, 260);

    return () => window.clearTimeout(timer);
  }, [isDesktopMode, indexingProgress.state, indexingProgress.processedFiles, indexingProgress.totalFiles, documents]);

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
      setSettings((prev) => ({ ...prev, libraryRootPath: chosen }));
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
        logActivity('index', `Memulai indexing backend Python pada ${settings.libraryRootPath}`);
      } catch (err) {
        setBackendError(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    const totalPdf = documents.filter((d) => d.format === 'PDF').length;
    const totalEpub = documents.filter((d) => d.format === 'EPUB').length;
    setIndexingProgress({
      state: 'running',
      totalFiles: documents.length,
      totalPdf,
      totalEpub,
      processedFiles: 0,
      succeeded: 0,
      failed: 0,
      unindexed: 0,
      skipped: 0,
      currentDocument: documents[0]?.relativePath ?? '',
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
        const snap = await libraryBackendService.retryFailed(settings.libraryRootPath);
        setIndexingProgress(snap);
        logActivity('index', 'Menjalankan ulang indexing dokumen yang sebelumnya gagal.');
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

  const loadDocumentDetailsForReader = async (
    docId: string,
  ): Promise<LibraryDocument | null> => {
    const localDoc = documents.find((d) => d.id === docId) ?? null;
    if (!isDesktopMode) return localDoc;
    try {
      const detailed = await libraryBackendService.getDocumentDetails(docId);
      setDocuments((prev) => prev.map((d) => (d.id === docId ? detailed : d)));
      return detailed;
    } catch (err) {
      setBackendError(err instanceof Error ? err.message : String(err));
      return localDoc;
    }
  };

  const addBookmark = (bookmark: Omit<BookmarkItem, 'id' | 'createdAt'>) => {
    const newItem: BookmarkItem = {
      ...bookmark,
      id: `bm-${Date.now()}`,
      createdAt: new Date().toISOString(),
    };
    setBookmarks((prev) => [newItem, ...prev]);
    logActivity('bookmark', `Menambahkan bookmark pada ${bookmark.documentTitle}`);
  };

  const removeBookmark = (id: string) => {
    setBookmarks((prev) => prev.filter((b) => b.id !== id));
  };

  const addNote = (note: Omit<NoteItem, 'id' | 'createdAt'>) => {
    const newNote: NoteItem = {
      ...note,
      id: `note-${Date.now()}`,
      createdAt: new Date().toISOString(),
    };
    setNotes((prev) => [newNote, ...prev]);
    logActivity('note', `Menyimpan catatan pada ${note.documentTitle}`);
  };

  const removeNote = (id: string) => {
    setNotes((prev) => prev.filter((n) => n.id !== id));
  };

  const recordReadingHistory = (
    doc: LibraryDocument,
    details: { pageNumber?: number; chapterId?: string; chapterTitle?: string },
  ) => {
    let progressPercent = 100;
    if (doc.format === 'PDF' && doc.totalPages > 0 && details.pageNumber) {
      progressPercent = Math.min(100, Math.round((details.pageNumber / doc.totalPages) * 100));
    } else if (doc.format === 'EPUB' && doc.epubChapters && details.chapterId) {
      const idx = doc.epubChapters.findIndex((c) => c.id === details.chapterId);
      if (idx >= 0) {
        progressPercent = Math.round(((idx + 1) / doc.epubChapters.length) * 100);
      }
    }

    const entry: ReadingHistoryItem = {
      documentId: doc.id,
      lastPage: details.pageNumber,
      lastChapterId: details.chapterId,
      lastChapterTitle: details.chapterTitle,
      progressPercent,
      lastOpenedAt: new Date().toISOString(),
    };

    setHistory((prev) => [entry, ...prev.filter((h) => h.documentId !== doc.id)]);
  };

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
        totalSections: 0,
        indexingStatus: 'PENDING',
        indexingMessage:
          'Ditambahkan melalui pratinjau browser. Ekstraksi penuh PyMuPDF / EbookLib dijalankan oleh backend Python desktop.',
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

  return {
    isDesktopMode,
    desktopStats,
    backendError,
    clearBackendError: () => setBackendError(null),
    folders,
    documents,
    bookmarks,
    notes,
    history,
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
    loadDocumentDetailsForReader,
    addBookmark,
    removeBookmark,
    addNote,
    removeNote,
    recordReadingHistory,
    registerLocalPreviewFiles,
    logActivity,
  };
}
