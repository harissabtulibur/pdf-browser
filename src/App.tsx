/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect, useState } from 'react';
import { ExportModal } from './components/ExportModal';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { useLibraryState } from './hooks/useLibraryState';
import { AboutPage } from './pages/AboutPage';
import { BookmarksView, HistoryView, NotesView } from './pages/CollectionsPage';
import { DashboardPage } from './pages/DashboardPage';
import { DocumentsPage } from './pages/DocumentsPage';
import { FoldersPage } from './pages/FoldersPage';
import { ImportLibraryPage } from './pages/ImportLibraryPage';
import { SearchPage } from './pages/SearchPage';
import { SettingsPage } from './pages/SettingsPage';
import { UnindexedPage } from './pages/UnindexedPage';
import { DocumentReaderModal } from './reader/DocumentReaderModal';
import { isDocumentIndexed } from './services/formatters';
import { NavSection, ReaderTarget } from './types/library';

export default function App() {
  const {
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
    clearBackendError,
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
  } = useLibraryState();

  const [activeNav, setActiveNav] = useState<NavSection>('dashboard');
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [desktopSidebarCollapsed, setDesktopSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('uol_desktop_sidebar_collapsed_v1') === '1';
    } catch {
      return false;
    }
  });
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [readerTarget, setReaderTarget] = useState<ReaderTarget | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const handleToggleSidebar = () => {
    if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
      setDesktopSidebarCollapsed((prev) => {
        const next = !prev;
        try {
          localStorage.setItem('uol_desktop_sidebar_collapsed_v1', next ? '1' : '0');
        } catch {
          // Ignore storage quota errors
        }
        return next;
      });
    } else {
      setMobileMenuOpen((prev) => !prev);
    }
  };

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg(null), 4000);
  };

  useEffect(() => {
    if (!directReaderDoc) return;
    setReaderTarget({
      documentId: directReaderDoc.id,
      pageNumber: directReaderDoc.format === 'PDF' ? 1 : undefined,
      skipResumePrompt: true,
    });
  }, [directReaderDoc]);

  const ensureDatabaseActive = async (targetDatabaseId?: string): Promise<boolean> => {
    if (!isDesktopMode || !targetDatabaseId || targetDatabaseId === activeDatabaseId) {
      return true;
    }
    if (indexingProgress.state === 'running' || indexingProgress.state === 'paused') {
      showToast(
        'Hentikan proses indexing atau OCR terlebih dahulu untuk membuka hasil dari database lain.',
      );
      return false;
    }
    const res = await switchDatabaseProfile(targetDatabaseId);
    showToast(res.message);
    return res.ok;
  };

  const handleOpenReader = async (target: ReaderTarget) => {
    const ready = await ensureDatabaseActive(target.databaseId);
    if (!ready) return;
    setReaderTarget(target);
    if (isDesktopMode) {
      await loadDocumentDetailsForReader(target.documentId);
    }
  };

  const handleOpenDirectFile = async (files?: FileList) => {
    const opened = await openDirectLocalFile(files);
    if (opened) {
      setReaderTarget({
        documentId: opened.id,
        pageNumber: opened.format === 'PDF' ? 1 : undefined,
        skipResumePrompt: true,
      });
      showToast(`Membuka langsung di Reader: ${opened.absolutePath || opened.fileName}`);
    } else if (files && files.length > 0) {
      showToast('Pilih berkas dengan format .pdf atau .epub.');
    }
  };

  const handleFilesSelected = (files: FileList) => {
    const addedCount = registerLocalPreviewFiles(files);
    if (addedCount > 0) {
      showToast(
        `${addedCount} berkas PDF/EPUB ditambahkan ke daftar pratinjau. Ekstraksi teks & OCR lokal dijalankan oleh backend Python desktop.`,
      );
      setActiveNav('semua-dokumen');
    } else {
      showToast('Tidak ditemukan berkas .pdf atau .epub pada folder yang dipilih.');
    }
  };

  const activeReaderDoc = readerTarget
    ? directReaderDoc && directReaderDoc.id === readerTarget.documentId
      ? directReaderDoc
      : documents.find((d) => d.id === readerTarget.documentId) ?? null
    : null;

  const counts = {
    all: documents.length,
    pdf: documents.filter((d) => d.format === 'PDF').length,
    epub: documents.filter((d) => d.format === 'EPUB').length,
    unindexed: documents.filter((d) => !isDocumentIndexed(d.indexingStatus)).length,
    bookmarks: bookmarks.length,
    notes: notes.length,
  };

  return (
    <div className="flex h-screen w-full overflow-hidden bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <Sidebar
        activeNav={activeNav}
        onSelectNav={setActiveNav}
        counts={counts}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        desktopCollapsed={desktopSidebarCollapsed}
        isDesktopMode={isDesktopMode}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar
          activeNav={activeNav}
          quickQuery={searchQuery}
          onQuickQueryChange={setSearchQuery}
          onQuickSearchSubmit={() => setActiveNav('pencarian')}
          theme={settings.theme}
          onToggleTheme={() =>
            setSettings({
              ...settings,
              theme:
                settings.theme === 'light'
                  ? 'dark'
                  : settings.theme === 'dark'
                    ? 'system'
                    : 'light',
            })
          }
          onOpenMobileMenu={handleToggleSidebar}
          sidebarCollapsed={desktopSidebarCollapsed}
          onFilesSelected={handleFilesSelected}
          isDesktopMode={isDesktopMode}
          onSelectDesktopFolder={() => {
            void selectAndScanDesktopFolder();
          }}
          onOpenDirectFile={(files) => {
            void handleOpenDirectFile(files);
          }}
        />

        {toastMsg && (
          <div className="border-b border-slate-200 bg-slate-900 px-6 py-2 text-xs text-white dark:border-slate-800 dark:bg-slate-100 dark:text-slate-950">
            {toastMsg}
          </div>
        )}

        <main className="flex-1 overflow-y-auto p-4 sm:p-6">
          {activeNav === 'dashboard' && (
            <DashboardPage
              isDesktopMode={isDesktopMode}
              runtimeInfo={runtimeInfo}
              databaseProfiles={databaseProfiles}
              activeDatabaseId={activeDatabaseId}
              onSwitchDatabase={async (profileId) => {
                const res = await switchDatabaseProfile(profileId);
                showToast(res.message);
                return res;
              }}
              onCreateDatabaseAndScanFolder={async (customName) => {
                const res = await createDatabaseAndScanFolder(customName);
                showToast(res.message);
                return res;
              }}
              desktopStats={desktopStats}
              ocrCapabilities={ocrCapabilities}
              validationReport={validationReport}
              backendError={backendError}
              onDismissBackendError={clearBackendError}
              onRetryBackend={() => {
                void refreshDesktopLibrary();
              }}
              documents={documents}
              folders={folders}
              activities={activities}
              indexingProgress={indexingProgress}
              onStartIndexing={() => {
                void startIndexing();
              }}
              onPauseIndexing={() => {
                if (indexingProgress.phase === 'ocr') {
                  void pauseOcr();
                } else {
                  void pauseIndexing();
                }
              }}
              onResumeIndexing={() => {
                if (indexingProgress.phase === 'ocr') {
                  void resumeOcr();
                } else {
                  void resumeIndexing();
                }
              }}
              onCancelIndexing={() => {
                if (indexingProgress.phase === 'ocr') {
                  void cancelOcr();
                } else {
                  void cancelIndexing();
                }
              }}
              onRetryFailed={() => {
                void retryFailed();
              }}
              onStartOcr={() => {
                void startOrRetryOcr(undefined, false);
              }}
              onSelectDesktopFolder={() => {
                void selectAndScanDesktopFolder();
              }}
              onNavigate={setActiveNav}
              onOpenExportModal={() => setExportModalOpen(true)}
              onFilesSelected={handleFilesSelected}
              onOpenDirectFile={(files) => {
                void handleOpenDirectFile(files);
              }}
              lastOpenedDocument={lastOpenedDocument}
              onOpenReader={handleOpenReader}
              onResetDatabase={async () => {
                const res = await resetDatabase();
                showToast(res.message);
                return res;
              }}
            />
          )}

          {activeNav === 'pencarian' && (
            <SearchPage
              isDesktopMode={isDesktopMode}
              databaseProfiles={databaseProfiles}
              activeDatabaseId={activeDatabaseId}
              documents={documents}
              folders={folders}
              authors={searchAuthors}
              indexingProgress={indexingProgress}
              initialQuery={searchQuery}
              searchHistory={searchHistory}
              onQueryChange={setSearchQuery}
              onRecordSearchHistory={(q, count) => {
                void recordSearchHistory(q, count);
              }}
              onDeleteSearchHistory={(id) => {
                void deleteSearchHistoryItem(id);
              }}
              onClearSearchHistory={() => {
                void clearSearchHistory();
              }}
              onOpenReader={handleOpenReader}
              onOpenPdfAtPage={async (target) => {
                const ready = await ensureDatabaseActive(target.databaseId);
                if (!ready) {
                  return {
                    ok: false,
                    launched: false,
                    pageNavigationSupported: false,
                    viewerName: 'Aplikasi Eksternal',
                    targetPage: Math.max(1, target.pageNumber ?? 1),
                    filePath: '',
                    message:
                      'Hentikan proses indexing atau OCR terlebih dahulu untuk membuka hasil dari database lain.',
                  };
                }
                const res = await openPdfAtPage({
                  documentId: target.documentId,
                  pageNumber: target.pageNumber,
                  fileExistsOnDisk: target.fileExistsOnDisk,
                });
                showToast(res.message);
                return res;
              }}
              onOpenWithDefaultReader={async (doc, databaseId) => {
                const ready = await ensureDatabaseActive(databaseId);
                if (!ready) {
                  return {
                    ok: false,
                    message:
                      'Hentikan proses indexing atau OCR terlebih dahulu untuk membuka hasil dari database lain.',
                  };
                }
                const res = await openWithDefaultReader(doc);
                showToast(res.message);
                return res;
              }}
              onOpenWithSystemPicker={async (doc, databaseId) => {
                const ready = await ensureDatabaseActive(databaseId);
                if (!ready) {
                  return {
                    ok: false,
                    message:
                      'Hentikan proses indexing atau OCR terlebih dahulu untuk membuka hasil dari database lain.',
                  };
                }
                const res = await openWithSystemPicker(doc);
                showToast(res.message);
                return res;
              }}
              onRevealInFolder={async (doc, databaseId) => {
                const ready = await ensureDatabaseActive(databaseId);
                if (!ready) {
                  return {
                    ok: false,
                    message:
                      'Hentikan proses indexing atau OCR terlebih dahulu untuk membuka hasil dari database lain.',
                  };
                }
                const res = await revealDocumentInFolder(doc);
                showToast(res.message);
                return res;
              }}
              onRelocateDocument={async (docId, databaseId) => {
                const ready = await ensureDatabaseActive(databaseId);
                if (!ready) {
                  return {
                    ok: false,
                    message:
                      'Hentikan proses indexing atau OCR terlebih dahulu untuk memperbarui file dari database lain.',
                  };
                }
                return relocateMissingDocument(docId);
              }}
              onNavigate={setActiveNav}
            />
          )}

          {activeNav === 'semua-dokumen' && (
            <DocumentsPage
              title="Semua Dokumen"
              subtitle="Seluruh berkas PDF dan EPUB yang tercatat dalam perpustakaan lokal."
              documents={documents}
              isDesktopMode={isDesktopMode}
              onOpenReader={handleOpenReader}
              onOpenWithDefaultReader={async (doc) => {
                const res = await openWithDefaultReader(doc);
                showToast(res.message);
                return res;
              }}
              onOpenWithSystemPicker={async (doc) => {
                const res = await openWithSystemPicker(doc);
                showToast(res.message);
                return res;
              }}
              onRevealInFolder={async (doc) => {
                const res = await revealDocumentInFolder(doc);
                showToast(res.message);
                return res;
              }}
            />
          )}

          {activeNav === 'pdf' && (
            <DocumentsPage
              title="Koleksi Dokumen PDF"
              subtitle="Dokumen PDF dengan pelacakan ekstraksi teks per halaman (PyMuPDF) dan OCR lokal."
              documents={documents}
              forcedFormat="PDF"
              isDesktopMode={isDesktopMode}
              onOpenReader={handleOpenReader}
              onOpenWithDefaultReader={async (doc) => {
                const res = await openWithDefaultReader(doc);
                showToast(res.message);
                return res;
              }}
              onOpenWithSystemPicker={async (doc) => {
                const res = await openWithSystemPicker(doc);
                showToast(res.message);
                return res;
              }}
              onRevealInFolder={async (doc) => {
                const res = await revealDocumentInFolder(doc);
                showToast(res.message);
                return res;
              }}
            />
          )}

          {activeNav === 'epub' && (
            <DocumentsPage
              title="Koleksi Buku EPUB"
              subtitle="Buku digital EPUB lengkap dengan struktur bab, subbab, dan identitas bagian."
              documents={documents}
              forcedFormat="EPUB"
              isDesktopMode={isDesktopMode}
              onOpenReader={handleOpenReader}
              onOpenWithDefaultReader={async (doc) => {
                const res = await openWithDefaultReader(doc);
                showToast(res.message);
                return res;
              }}
              onOpenWithSystemPicker={async (doc) => {
                const res = await openWithSystemPicker(doc);
                showToast(res.message);
                return res;
              }}
              onRevealInFolder={async (doc) => {
                const res = await revealDocumentInFolder(doc);
                showToast(res.message);
                return res;
              }}
            />
          )}

          {activeNav === 'folder' && (
            <FoldersPage
              folders={folders}
              documents={documents}
              onOpenReader={handleOpenReader}
              onOpenWithDefaultReader={async (doc) => {
                const res = await openWithDefaultReader(doc);
                showToast(res.message);
                return res;
              }}
              onOpenWithSystemPicker={async (doc) => {
                const res = await openWithSystemPicker(doc);
                showToast(res.message);
                return res;
              }}
              onRevealInFolder={async (doc) => {
                const res = await revealDocumentInFolder(doc);
                showToast(res.message);
                return res;
              }}
            />
          )}

          {activeNav === 'belum-terindeks' && (
            <UnindexedPage
              documents={documents}
              folders={folders}
              ocrCapabilities={ocrCapabilities}
              indexingProgress={indexingProgress}
              onOpenReader={handleOpenReader}
              onRetryIndex={(id) => {
                void retryFailed(id);
              }}
              onStartOcr={() => {
                void startOrRetryOcr(undefined, false);
              }}
              onPauseOcr={() => {
                void pauseOcr();
              }}
              onResumeOcr={() => {
                void resumeOcr();
              }}
              onCancelOcr={() => {
                void cancelOcr();
              }}
              onRetryOcr={(id) => {
                void startOrRetryOcr(id, true);
              }}
              onToggleNeedsReview={(id) => {
                void toggleNeedsReview(id);
              }}
              onGetDocumentErrors={getDocumentErrors}
              onExportCsv={exportUnindexedCsv}
            />
          )}

          {activeNav === 'riwayat' && (
            <HistoryView
              history={history}
              documents={documents}
              onOpenReader={handleOpenReader}
            />
          )}

          {activeNav === 'bookmark' && (
            <BookmarksView
              bookmarks={bookmarks}
              onOpenReader={handleOpenReader}
              onRemoveBookmark={removeBookmark}
            />
          )}

          {activeNav === 'catatan' && (
            <NotesView
              notes={notes}
              documents={documents}
              onAddNote={addNote}
              onUpdateNote={updateNote}
              onRemoveNote={removeNote}
              onOpenReader={handleOpenReader}
            />
          )}

          {activeNav === 'impor' && (
            <ImportLibraryPage
              documents={documents}
              isDesktopMode={isDesktopMode}
              activeLibraryRoot={settings.libraryRootPath}
              onOpenExportModal={() => setExportModalOpen(true)}
              onSelectImportSource={selectImportSource}
              onSelectImportTargetFolder={selectImportTargetFolder}
              onValidateDesktopImport={validateDesktopImport}
              onStartDesktopImport={startDesktopImport}
              onPollImportProgress={pollDesktopImportProgress}
              onCancelDesktopImport={cancelDesktopImport}
              onRefreshLibrary={refreshDesktopLibrary}
              onCreateEmptyDatabase={async (customName) => {
                const res = await createEmptyDatabaseProfile(customName);
                showToast(res.message);
                return res;
              }}
              onImportValidated={(summary) => {
                logActivity('import', summary);
                showToast(summary);
              }}
            />
          )}

          {activeNav === 'pengaturan' && (
            <SettingsPage
              settings={settings}
              onUpdateSettings={setSettings}
              totalDocs={documents.length}
              ocrCapabilities={ocrCapabilities}
              isDesktopMode={isDesktopMode}
              runtimeInfo={runtimeInfo}
              databaseProfiles={databaseProfiles}
              activeDatabaseId={activeDatabaseId}
              onSwitchDatabase={async (profileId) => {
                const res = await switchDatabaseProfile(profileId);
                showToast(res.message);
                return res;
              }}
              onCreateEmptyDatabase={async (customName) => {
                const res = await createEmptyDatabaseProfile(customName);
                showToast(res.message);
                return res;
              }}
              onCreateDatabaseAndScanFolder={async (customName) => {
                const res = await createDatabaseAndScanFolder(customName);
                showToast(res.message);
                return res;
              }}
              onRenameDatabase={async (profileId, name) => {
                const res = await renameDatabaseProfile(profileId, name);
                showToast(res.message);
                return res;
              }}
              onDeleteDatabase={async (profileId) => {
                const res = await deleteDatabaseProfile(profileId);
                showToast(res.message);
                return res;
              }}
              onOpenExportModal={() => setExportModalOpen(true)}
              onRefreshOcrCapabilities={refreshOcrCapabilities}
              onRebuildFtsIndex={rebuildFtsIndex}
              onResetDatabase={async () => {
                const res = await resetDatabase();
                showToast(res.message);
                return res;
              }}
              onOptimizeDatabase={async () => {
                const res = await optimizeDatabase();
                showToast(res.message);
                return res;
              }}
            />
          )}

          {activeNav === 'tentang' && <AboutPage />}
        </main>
      </div>

      <ExportModal
        open={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        documents={documents}
        folders={folders}
        isDesktopMode={isDesktopMode}
        activeLibraryRoot={settings.libraryRootPath}
        databaseSizeBytes={desktopStats?.database_size_bytes ?? 0}
        onSelectExportDestination={selectExportDestination}
        onStartDesktopExport={startDesktopExport}
        onPollExportProgress={pollDesktopExportProgress}
        onCancelExport={cancelDesktopExport}
        onExported={(msg) => {
          logActivity('import', msg);
          showToast(msg);
        }}
      />

      <DocumentReaderModal
        target={readerTarget}
        document={activeReaderDoc}
        isDesktopMode={isDesktopMode}
        settings={settings}
        bookmarks={bookmarks}
        notes={notes}
        history={history}
        onClose={() => {
          if (directReaderDoc && readerTarget?.documentId === directReaderDoc.id) {
            setDirectReaderDoc(null);
          }
          setReaderTarget(null);
        }}
        onAddBookmark={addBookmark}
        onRemoveBookmark={removeBookmark}
        onAddNote={addNote}
        onUpdateNote={updateNote}
        onRemoveNote={removeNote}
        onRecordHistory={recordReadingHistory}
        getReaderSettingsForDocument={getReaderSettingsForDocument}
        saveReaderSettingsScope={saveReaderSettingsScope}
        resetDocumentReaderSettings={resetDocumentReaderSettings}
        onRelocateDocument={relocateMissingDocument}
        onOpenDirectFile={(files) => {
          void handleOpenDirectFile(files);
        }}
        onOpenWithDefaultReader={openWithDefaultReader}
        onOpenWithSystemPicker={openWithSystemPicker}
        onRevealInFolder={revealDocumentInFolder}
      />
    </div>
  );
}
