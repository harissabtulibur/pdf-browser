import {
  AlertTriangle,
  BookMarked,
  FolderSearch,
  Maximize2,
  Minimize2,
  Search,
  StickyNote,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { StatusText } from '../components/StatusText';
import {
  AppSettings,
  BookmarkItem,
  LibraryDocument,
  NoteItem,
  ReaderSettingsConfig,
  ReaderSettingsScopePayload,
  ReaderTarget,
  ReadingHistoryItem,
} from '../types/library';
import { EpubReaderPane } from './EpubReaderPane';
import { PdfReaderPane } from './PdfReaderPane';
import {
  ActiveLocationSnapshot,
  ReaderNotesBookmarksDrawer,
} from './ReaderNotesBookmarksDrawer';

interface DocumentReaderModalProps {
  target: ReaderTarget | null;
  document: LibraryDocument | null;
  isDesktopMode: boolean;
  settings: AppSettings;
  bookmarks: BookmarkItem[];
  notes: NoteItem[];
  history: ReadingHistoryItem[];
  onClose: () => void;
  onAddBookmark: (bookmark: Omit<BookmarkItem, 'id' | 'createdAt'>) => void;
  onRemoveBookmark: (id: string) => void;
  onAddNote: (note: Omit<NoteItem, 'id' | 'createdAt'>) => void;
  onUpdateNote: (id: string, noteText: string, quotedText?: string) => void;
  onRemoveNote: (id: string) => void;
  onRecordHistory: (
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
  ) => void;
  getReaderSettingsForDocument: (documentId: string) => Promise<ReaderSettingsScopePayload>;
  saveReaderSettingsScope: (
    config: ReaderSettingsConfig,
    scope: 'global' | 'document',
    documentId?: string,
  ) => Promise<ReaderSettingsScopePayload>;
  resetDocumentReaderSettings: (documentId: string) => Promise<ReaderSettingsScopePayload>;
  onRelocateDocument?: (documentId: string) => Promise<{ ok: boolean; message: string }>;
}

export function DocumentReaderModal({
  target,
  document: doc,
  isDesktopMode,
  settings,
  bookmarks,
  notes,
  history,
  onClose,
  onAddBookmark,
  onRemoveBookmark,
  onAddNote,
  onUpdateNote,
  onRemoveNote,
  onRecordHistory,
  getReaderSettingsForDocument,
  saveReaderSettingsScope,
  resetDocumentReaderSettings,
  onRelocateDocument,
}: DocumentReaderModalProps) {
  const [navTarget, setNavTarget] = useState<ReaderTarget | null>(target);
  const [inDocQuery, setInDocQuery] = useState('');
  const [fullscreen, setFullscreen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'bookmarks' | 'notes'>('bookmarks');
  const [activeLocation, setActiveLocation] = useState<ActiveLocationSnapshot>({});
  const [feedback, setFeedback] = useState<string | null>(null);
  const [hasOverride, setHasOverride] = useState(false);

  const fallbackConfig = useMemo<ReaderSettingsConfig>(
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

  const [effectiveReaderConfig, setEffectiveReaderConfig] =
    useState<ReaderSettingsConfig>(fallbackConfig);

  useEffect(() => {
    setNavTarget(target);
    if (target) {
      setInDocQuery(target.highlightQuery ?? '');
    }
  }, [target]);

  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    setEffectiveReaderConfig(fallbackConfig);
    void getReaderSettingsForDocument(doc.id)
      .then((res) => {
        if (cancelled) return;
        setEffectiveReaderConfig(res.effective);
        setHasOverride(res.hasOverride);
      })
      .catch(() => {
        if (!cancelled) {
          setEffectiveReaderConfig(fallbackConfig);
          setHasOverride(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [doc, fallbackConfig, getReaderSettingsForDocument]);

  const showFeedback = useCallback((msg: string) => {
    setFeedback(msg);
    window.setTimeout(() => setFeedback(null), 2800);
  }, []);

  const handleSaveScopedSettings = useCallback(
    (patch: Partial<ReaderSettingsConfig>, scope: 'global' | 'document') => {
      if (!doc) return;
      const merged: ReaderSettingsConfig = { ...effectiveReaderConfig, ...patch };
      setEffectiveReaderConfig(merged);
      if (scope === 'document') {
        setHasOverride(true);
      }
      void saveReaderSettingsScope(merged, scope, doc.id).then((res) => {
        setEffectiveReaderConfig(res.effective);
        setHasOverride(res.hasOverride);
      });
    },
    [doc, effectiveReaderConfig, saveReaderSettingsScope],
  );

  const handlePdfConfigChange = useCallback(
    (patch: Partial<ReaderSettingsConfig>) => {
      const targetScope: 'global' | 'document' = hasOverride ? 'document' : 'global';
      handleSaveScopedSettings(patch, targetScope);
    },
    [hasOverride, handleSaveScopedSettings],
  );

  const handleResetDocumentSettings = useCallback(() => {
    if (!doc) return;
    void resetDocumentReaderSettings(doc.id).then((res) => {
      setEffectiveReaderConfig(res.effective);
      setHasOverride(res.hasOverride);
      showFeedback('Pengaturan pembaca dokumen dikembalikan ke standar global.');
    });
  }, [doc, resetDocumentReaderSettings, showFeedback]);

  const historyItem = useMemo(
    () => (doc ? history.find((h) => h.documentId === doc.id) : undefined),
    [doc, history],
  );

  const docBookmarkCount = useMemo(
    () => (doc ? bookmarks.filter((b) => b.documentId === doc.id).length : 0),
    [bookmarks, doc],
  );
  const docNoteCount = useMemo(
    () => (doc ? notes.filter((n) => n.documentId === doc.id).length : 0),
    [notes, doc],
  );

  if (!target || !navTarget || !doc) return null;

  const isMissingFile = doc.indexingStatus === 'MISSING' || doc.fileExistsOnDisk === false;

  const toggleDrawer = (tab: 'bookmarks' | 'notes') => {
    if (drawerOpen && drawerTab === tab) {
      setDrawerOpen(false);
    } else {
      setDrawerTab(tab);
      setDrawerOpen(true);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-0 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Pembaca Dokumen: ${doc.title}`}
        className={`flex flex-col overflow-hidden border border-slate-200 bg-slate-100 shadow-2xl dark:border-slate-800 dark:bg-slate-950 ${
          fullscreen ? 'h-full w-full rounded-none' : 'h-[94vh] w-full max-w-7xl rounded-lg'
        }`}
      >
        {/* Top Reader Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-semibold text-slate-800 dark:text-slate-200">{doc.format}</span>
              <span aria-hidden="true">·</span>
              <span className="truncate font-mono-data">{doc.relativePath}</span>
              <span aria-hidden="true">·</span>
              <StatusText status={doc.indexingStatus} compact />
            </div>
            <h2 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
              {doc.title}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                aria-label="Cari dalam dokumen"
                value={inDocQuery}
                onChange={(e) => setInDocQuery(e.target.value)}
                placeholder="Cari dalam dokumen..."
                className="w-48 rounded-md border border-slate-200 bg-slate-50 py-1.5 pr-2.5 pl-8 text-xs text-slate-900 focus:border-slate-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <button
              type="button"
              onClick={() => toggleDrawer('bookmarks')}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap ${
                drawerOpen && drawerTab === 'bookmarks'
                  ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-950'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'
              }`}
            >
              <BookMarked className="h-3.5 w-3.5" />
              <span>Bookmark ({docBookmarkCount})</span>
            </button>

            <button
              type="button"
              onClick={() => toggleDrawer('notes')}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap ${
                drawerOpen && drawerTab === 'notes'
                  ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-950'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'
              }`}
            >
              <StickyNote className="h-3.5 w-3.5" />
              <span>Catatan ({docNoteCount})</span>
            </button>

            <button
              type="button"
              onClick={() => setFullscreen((f) => !f)}
              className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              title="Layar Penuh"
            >
              {fullscreen ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded-md bg-slate-900 p-1.5 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950"
              aria-label="Tutup pembaca dokumen"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {feedback && (
          <div className="border-b border-emerald-200 bg-emerald-50 px-4 py-1.5 text-xs font-medium text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300">
            {feedback}
          </div>
        )}

        {isMissingFile && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-900 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
              <span>
                <strong>Status MISSING:</strong> Berkas sumber tidak ditemukan di lokasi{' '}
                <span className="font-mono-data">{doc.relativePath}</span>.
              </span>
            </div>
            {onRelocateDocument && (
              <button
                type="button"
                onClick={async () => {
                  const res = await onRelocateDocument(doc.id);
                  showFeedback(res.message);
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-200 dark:hover:bg-rose-950"
              >
                <FolderSearch className="h-3.5 w-3.5" />
                <span>Perbaiki Lokasi File</span>
              </button>
            )}
          </div>
        )}

        {/* Reader Main Body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {doc.format === 'PDF' ? (
            <PdfReaderPane
              document={doc}
              isDesktopMode={isDesktopMode}
              target={navTarget}
              readerConfig={effectiveReaderConfig}
              historyItem={historyItem}
              inDocQuery={inDocQuery}
              onInDocQueryChange={setInDocQuery}
              onActiveLocationChange={setActiveLocation}
              onRecordHistory={onRecordHistory}
              onUpdateReaderConfig={handlePdfConfigChange}
              onRelocateDocument={onRelocateDocument}
              onFeedback={showFeedback}
            />
          ) : (
            <EpubReaderPane
              document={doc}
              isDesktopMode={isDesktopMode}
              target={navTarget}
              readerConfig={effectiveReaderConfig}
              hasOverride={hasOverride}
              historyItem={historyItem}
              inDocQuery={inDocQuery}
              onInDocQueryChange={setInDocQuery}
              onActiveLocationChange={setActiveLocation}
              onRecordHistory={onRecordHistory}
              onSaveReaderSettings={handleSaveScopedSettings}
              onResetDocumentSettings={handleResetDocumentSettings}
              onRelocateDocument={onRelocateDocument}
              onFeedback={showFeedback}
            />
          )}

          <ReaderNotesBookmarksDrawer
            open={drawerOpen}
            initialTab={drawerTab}
            document={doc}
            activeLocation={activeLocation}
            bookmarks={bookmarks}
            notes={notes}
            onClose={() => setDrawerOpen(false)}
            onJumpToLocation={(jumpLoc) => {
              setNavTarget({
                documentId: doc.id,
                ...jumpLoc,
                highlightQuery: inDocQuery || undefined,
                skipResumePrompt: true,
              });
            }}
            onAddBookmark={(bm) => {
              onAddBookmark(bm);
              showFeedback(`Bookmark "${bm.label}" disimpan.`);
            }}
            onRemoveBookmark={(id) => {
              onRemoveBookmark(id);
              showFeedback('Bookmark dihapus.');
            }}
            onAddNote={(n) => {
              onAddNote(n);
              showFeedback('Catatan tersimpan dan terhubung ke lokasi dokumen.');
            }}
            onUpdateNote={(id, text, quoted) => {
              onUpdateNote(id, text, quoted);
              showFeedback('Perubahan catatan disimpan.');
            }}
            onRemoveNote={(id) => {
              onRemoveNote(id);
              showFeedback('Catatan dihapus.');
            }}
          />
        </div>
      </div>
    </div>
  );
}
