import {
  AlertTriangle,
  BookMarked,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  FileUp,
  FolderOpen,
  FolderSearch,
  Maximize2,
  Minimize2,
  Search,
  StickyNote,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StatusText } from '../components/StatusText';
import { libraryBackendService } from '../services/libraryBackendService';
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
  onOpenDirectFile?: (files?: FileList) => void;
  onOpenWithDefaultReader?: (
    doc: LibraryDocument,
    resolvedPath?: string | null,
  ) => Promise<{ ok: boolean; message: string }>;
  onOpenWithSystemPicker?: (
    doc: LibraryDocument,
    resolvedPath?: string | null,
  ) => Promise<{ ok: boolean; message: string }>;
  onRevealInFolder?: (
    doc: LibraryDocument,
    resolvedPath?: string | null,
  ) => Promise<{ ok: boolean; message: string }>;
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
  onOpenDirectFile,
  onOpenWithDefaultReader,
  onOpenWithSystemPicker,
  onRevealInFolder,
}: DocumentReaderModalProps) {
  const [navTarget, setNavTarget] = useState<ReaderTarget | null>(target);
  const [inDocQuery, setInDocQuery] = useState('');
  const [fullscreen, setFullscreen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'bookmarks' | 'notes'>('bookmarks');
  const [prefillNoteQuote, setPrefillNoteQuote] = useState<{ text: string; key: number } | null>(
    null,
  );
  const [activeLocation, setActiveLocation] = useState<ActiveLocationSnapshot>({});
  const [feedback, setFeedback] = useState<string | null>(null);
  const [hasOverride, setHasOverride] = useState(false);
  const [resolvedAbsPath, setResolvedAbsPath] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [openWithMenuOpen, setOpenWithMenuOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const directFileInputRef = useRef<HTMLInputElement>(null);
  const openWithMenuRef = useRef<HTMLDivElement>(null);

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
    setResolvedAbsPath(doc?.absolutePath ?? null);
    setOpenWithMenuOpen(false);
    setCopiedPath(false);
    setPrefillNoteQuote(null);
  }, [doc?.id, doc?.absolutePath]);

  // Resolve real absolute path on disk for library documents in Desktop mode
  useEffect(() => {
    if (!doc || !isDesktopMode || doc.isDirectFile || doc.isDemo) return;
    if (doc.absolutePath) return;
    let cancelled = false;
    void libraryBackendService
      .resolveDocumentRealPath(doc.id)
      .then((res) => {
        if (!cancelled && res.absolutePath) {
          setResolvedAbsPath(res.absolutePath);
        }
      })
      .catch(() => {
        // Ignore if not resolved
      });
    return () => {
      cancelled = true;
    };
  }, [doc, isDesktopMode]);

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

  // Keyboard shortcuts (Ctrl+F focuses in-doc search, Escape closes menu/modal)
  useEffect(() => {
    if (!target || !doc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === 'Escape') {
        if (openWithMenuOpen) {
          setOpenWithMenuOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, doc, openWithMenuOpen]);

  // Close Open-with menu on outside click
  useEffect(() => {
    if (!openWithMenuOpen) return;
    const onClick = (e: globalThis.MouseEvent) => {
      if (openWithMenuRef.current && !openWithMenuRef.current.contains(e.target as Node)) {
        setOpenWithMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onClick);
    return () => window.removeEventListener('mousedown', onClick);
  }, [openWithMenuOpen]);

  const showFeedback = useCallback((msg: string) => {
    setFeedback(msg);
    window.setTimeout(() => setFeedback(null), 3200);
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

  const handleSaveSelectionAsNote = useCallback(
    (quotedText: string) => {
      if (!doc) return;
      if (doc.isDirectFile) {
        showFeedback(
          'Kutipan disalin dari file langsung. Pindai folder file ini terlebih dahulu untuk menyimpan catatan permanen.',
        );
      }
      setPrefillNoteQuote({ text: quotedText, key: Date.now() });
      setDrawerTab('notes');
      setDrawerOpen(true);
    },
    [doc, showFeedback],
  );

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
  const displayPath = resolvedAbsPath || doc.absolutePath || doc.relativePath;

  const toggleDrawer = (tab: 'bookmarks' | 'notes') => {
    if (drawerOpen && drawerTab === tab) {
      setDrawerOpen(false);
    } else {
      setDrawerTab(tab);
      setDrawerOpen(true);
    }
  };

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(displayPath);
      setCopiedPath(true);
      showFeedback(`Path file disalin: ${displayPath}`);
      window.setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      showFeedback(`Path file: ${displayPath}`);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-0 sm:p-3">
      <input
        ref={directFileInputRef}
        type="file"
        accept=".pdf,.epub"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0 && onOpenDirectFile) {
            onOpenDirectFile(e.target.files);
            e.target.value = '';
          }
        }}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Pembaca Dokumen: ${doc.title}`}
        className={`flex flex-col overflow-hidden border border-slate-700/90 bg-[#20242c] text-slate-100 shadow-2xl ${
          fullscreen ? 'h-full w-full rounded-none' : 'h-[95vh] w-full max-w-[1440px] rounded-lg'
        }`}
      >
        {/* Top Adobe-style Document Title & Actions Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-700/90 bg-[#1c2028] px-4 py-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[11px] text-slate-400">
              <span
                className={`font-semibold tracking-wide ${
                  doc.format === 'PDF' ? 'text-rose-400' : 'text-sky-400'
                }`}
              >
                {doc.format}
              </span>
              <span aria-hidden="true">·</span>
              <span
                className="max-w-md truncate font-mono-data text-slate-300"
                title={displayPath}
              >
                {displayPath}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyPath()}
                title="Salin path file asli"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                {copiedPath ? (
                  <Check className="h-3 w-3 text-emerald-400" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                <span>{copiedPath ? 'Disalin' : 'Salin Path'}</span>
              </button>
              <span aria-hidden="true">·</span>
              {doc.isDirectFile ? (
                <span className="font-medium text-emerald-400">File Langsung</span>
              ) : (
                <StatusText status={doc.indexingStatus} compact />
              )}
            </div>
            <h2 className="truncate text-sm font-semibold text-white">{doc.title}</h2>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Search inside current PDF/EPUB */}
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                ref={searchInputRef}
                type="search"
                aria-label="Cari dalam dokumen"
                value={inDocQuery}
                onChange={(e) => setInDocQuery(e.target.value)}
                placeholder="Cari di dokumen (Ctrl+F)..."
                className="w-44 rounded border border-slate-700 bg-[#252a34] py-1.5 pr-2.5 pl-8 text-xs text-white placeholder:text-slate-400 focus:border-rose-500 focus:outline-none sm:w-52"
              />
            </div>

            {/* Open any PDF/EPUB directly into Reader */}
            {onOpenDirectFile && (
              <button
                type="button"
                onClick={() => {
                  if (isDesktopMode) {
                    onOpenDirectFile();
                  } else {
                    directFileInputRef.current?.click();
                  }
                }}
                title="Buka file .pdf atau .epub langsung dari komputer ke Reader"
                className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-[#252a34] px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-slate-200 hover:bg-slate-700 hover:text-white"
              >
                <FileUp className="h-3.5 w-3.5" />
                <span>Buka File...</span>
              </button>
            )}

            {/* Open with External Reader / System Picker / Reveal in Explorer */}
            {(onOpenWithDefaultReader || onOpenWithSystemPicker || onRevealInFolder) && (
              <div ref={openWithMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setOpenWithMenuOpen((o) => !o)}
                  className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-[#252a34] px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-slate-200 hover:bg-slate-700 hover:text-white"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>Open with Reader</span>
                  <ChevronDown className="h-3 w-3 opacity-80" />
                </button>

                {openWithMenuOpen && (
                  <div className="absolute right-0 z-30 mt-1.5 w-72 rounded-md border border-slate-700 bg-[#252a34] p-1.5 text-xs text-slate-200 shadow-2xl">
                    <div className="border-b border-slate-700/80 px-2.5 py-1.5 text-[10px] text-slate-400">
                      <div className="font-semibold uppercase tracking-wide text-slate-300">
                        Path Asli Dokumen
                      </div>
                      <div className="mt-0.5 truncate font-mono-data" title={displayPath}>
                        {displayPath}
                      </div>
                    </div>

                    {onOpenWithDefaultReader && (
                      <button
                        type="button"
                        onClick={async () => {
                          setOpenWithMenuOpen(false);
                          const res = await onOpenWithDefaultReader(doc, resolvedAbsPath);
                          showFeedback(res.message);
                        }}
                        className="mt-1 flex w-full items-center gap-2 rounded px-2.5 py-2 text-left hover:bg-slate-700/70"
                      >
                        <ExternalLink className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                        <div>
                          <div className="font-medium text-white">
                            Buka di Reader Bawaan Sistem
                          </div>
                          <div className="text-[10px] text-slate-400">
                            Adobe Acrobat / Reader default pada OS
                          </div>
                        </div>
                      </button>
                    )}

                    {onOpenWithSystemPicker && (
                      <button
                        type="button"
                        onClick={async () => {
                          setOpenWithMenuOpen(false);
                          const res = await onOpenWithSystemPicker(doc, resolvedAbsPath);
                          showFeedback(res.message);
                        }}
                        className="flex w-full items-center gap-2 rounded px-2.5 py-2 text-left hover:bg-slate-700/70"
                      >
                        <FileUp className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                        <div>
                          <div className="font-medium text-white">
                            Pilih Aplikasi (Open With...)
                          </div>
                          <div className="text-[10px] text-slate-400">
                            Buka dialog Windows untuk memilih pembaca
                          </div>
                        </div>
                      </button>
                    )}

                    {onRevealInFolder && (
                      <button
                        type="button"
                        onClick={async () => {
                          setOpenWithMenuOpen(false);
                          const res = await onRevealInFolder(doc, resolvedAbsPath);
                          showFeedback(res.message);
                        }}
                        className="flex w-full items-center gap-2 rounded px-2.5 py-2 text-left hover:bg-slate-700/70"
                      >
                        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                        <div>
                          <div className="font-medium text-white">Tampilkan di Explorer</div>
                          <div className="text-[10px] text-slate-400">
                            Buka folder asli &amp; sorot file sumber
                          </div>
                        </div>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setOpenWithMenuOpen(false);
                        void handleCopyPath();
                      }}
                      className="flex w-full items-center gap-2 rounded px-2.5 py-2 text-left hover:bg-slate-700/70"
                    >
                      <Copy className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <div>
                        <div className="font-medium text-white">Salin Path File Asli</div>
                        <div className="text-[10px] text-slate-400">
                          Salin lokasi lengkap ke clipboard
                        </div>
                      </div>
                    </button>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => toggleDrawer('bookmarks')}
              className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap ${
                drawerOpen && drawerTab === 'bookmarks'
                  ? 'border-rose-500 bg-rose-600 text-white'
                  : 'border-slate-700 bg-[#252a34] text-slate-200 hover:bg-slate-700'
              }`}
            >
              <BookMarked className="h-3.5 w-3.5" />
              <span>Bookmark ({docBookmarkCount})</span>
            </button>

            <button
              type="button"
              onClick={() => toggleDrawer('notes')}
              className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap ${
                drawerOpen && drawerTab === 'notes'
                  ? 'border-rose-500 bg-rose-600 text-white'
                  : 'border-slate-700 bg-[#252a34] text-slate-200 hover:bg-slate-700'
              }`}
            >
              <StickyNote className="h-3.5 w-3.5" />
              <span>Catatan ({docNoteCount})</span>
            </button>

            <button
              type="button"
              onClick={() => setFullscreen((f) => !f)}
              className="rounded border border-slate-700 bg-[#252a34] p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white"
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
              className="rounded bg-slate-700 p-1.5 text-white hover:bg-rose-600"
              aria-label="Tutup pembaca dokumen"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {feedback && (
          <div className="border-b border-emerald-700/60 bg-emerald-950/70 px-4 py-1.5 text-xs font-medium text-emerald-200">
            {feedback}
          </div>
        )}

        {isMissingFile && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rose-700/70 bg-rose-950/70 px-4 py-2 text-xs text-rose-100">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
              <span>
                <strong>Status MISSING:</strong> Berkas sumber tidak ditemukan di lokasi{' '}
                <span className="font-mono-data">{displayPath}</span>.
              </span>
            </div>
            {onRelocateDocument && !doc.isDirectFile && (
              <button
                type="button"
                onClick={async () => {
                  const res = await onRelocateDocument(doc.id);
                  showFeedback(res.message);
                }}
                className="inline-flex items-center gap-1.5 rounded border border-rose-400/70 bg-[#20242c] px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-950"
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
              onResolvedAbsolutePath={(p) => setResolvedAbsPath(p)}
              onSaveSelectionAsNote={(q) => handleSaveSelectionAsNote(q)}
              onFocusInDocSearch={() => {
                searchInputRef.current?.focus();
                searchInputRef.current?.select();
              }}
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
              onResolvedAbsolutePath={(p) => setResolvedAbsPath(p)}
              onSaveSelectionAsNote={(q) => handleSaveSelectionAsNote(q)}
            />
          )}

          <ReaderNotesBookmarksDrawer
            open={drawerOpen}
            initialTab={drawerTab}
            prefillNoteQuote={prefillNoteQuote}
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
