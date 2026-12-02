import {
  AlertTriangle,
  BookMarked,
  ChevronLeft,
  ChevronRight,
  FileText,
  FolderSearch,
  Maximize2,
  Minimize2,
  PanelRight,
  Search,
  StickyNote,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { HighlightText } from '../components/HighlightText';
import { StatusText } from '../components/StatusText';
import { parseSearchTerms } from '../services/searchService';
import {
  AppSettings,
  BookmarkItem,
  LibraryDocument,
  NoteItem,
  PdfPageContent,
  ReaderTarget,
  ReaderTheme,
} from '../types/library';

interface DocumentReaderModalProps {
  target: ReaderTarget | null;
  document: LibraryDocument | null;
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
  onClose: () => void;
  onAddBookmark: (bookmark: Omit<BookmarkItem, 'id' | 'createdAt'>) => void;
  onAddNote: (note: Omit<NoteItem, 'id' | 'createdAt'>) => void;
  onRecordHistory: (
    doc: LibraryDocument,
    details: { pageNumber?: number; chapterId?: string; chapterTitle?: string },
  ) => void;
  onRelocateDocument?: (documentId: string) => Promise<{ ok: boolean; message: string }>;
}

export function DocumentReaderModal({
  target,
  document: doc,
  settings,
  onUpdateSettings,
  onClose,
  onAddBookmark,
  onAddNote,
  onRecordHistory,
  onRelocateDocument,
}: DocumentReaderModalProps) {
  const [pdfPage, setPdfPage] = useState(1);
  const [zoomPct, setZoomPct] = useState(100);
  const [fitMode, setFitMode] = useState<'custom' | 'width' | 'page'>('width');
  const [showExtractedPanel, setShowExtractedPanel] = useState(true);
  const [showNoteDrawer, setShowNoteDrawer] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [inDocQuery, setInDocQuery] = useState('');
  const [noteQuote, setNoteQuote] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [chapterId, setChapterId] = useState<string>('');
  const readerBodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!doc || !target) return;
    if (doc.format === 'PDF') {
      const initialPage = target.pageNumber ?? 1;
      setPdfPage(initialPage);
      setInDocQuery(target.highlightQuery ?? '');
      onRecordHistory(doc, { pageNumber: initialPage });
    } else {
      const initialChapter = target.chapterId ?? doc.epubChapters?.[0]?.id ?? '';
      setChapterId(initialChapter);
      setInDocQuery(target.highlightQuery ?? '');
      const ch = doc.epubChapters?.find((c) => c.id === initialChapter);
      onRecordHistory(doc, { chapterId: initialChapter, chapterTitle: ch?.title });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.id, target?.pageNumber, target?.chapterId]);

  const activePdfPageObj = useMemo<PdfPageContent | null>(() => {
    if (!doc || doc.format !== 'PDF') return null;
    const isIndexedDoc =
      doc.indexingStatus === 'TEXT_AVAILABLE' || doc.indexingStatus === 'COMPLETED';
    return (
      doc.pdfPages?.find((p) => p.pageNumber === pdfPage) ?? {
        pageNumber: pdfPage,
        extractionStatus: isIndexedDoc ? 'TEXT_OK' : 'NO_TEXT',
        ocrStatus: 'NONE',
        extractedText: isIndexedDoc
          ? `Pratinjau halaman ${pdfPage} dari ${doc.totalPages} (${doc.title}). Pada aplikasi desktop Windows, berkas PDF asli dirender langsung per halaman dengan PDF.js / PDFium.`
          : doc.indexingMessage,
        ocrText: '',
      }
    );
  }, [doc, pdfPage]);

  const epubChapters = doc?.epubChapters ?? [];
  const activeChapterIdx = Math.max(
    0,
    epubChapters.findIndex((c) => c.id === chapterId),
  );
  const activeChapter = epubChapters[activeChapterIdx];

  useEffect(() => {
    if (!inDocQuery.trim() || !readerBodyRef.current) return;
    const timer = window.setTimeout(() => {
      const mark = readerBodyRef.current?.querySelector('mark');
      if (mark && typeof mark.scrollIntoView === 'function') {
        mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 80);
    return () => window.clearTimeout(timer);
  }, [pdfPage, chapterId, inDocQuery, doc?.id]);

  if (!target || !doc) return null;

  const showFeedback = (msg: string) => {
    setFeedback(msg);
    window.setTimeout(() => setFeedback(null), 2600);
  };

  const changePdfPage = (next: number) => {
    const clamped = Math.max(1, Math.min(Math.max(1, doc.totalPages), next));
    setPdfPage(clamped);
    onRecordHistory(doc, { pageNumber: clamped });
  };

  const selectChapter = (nextId: string) => {
    setChapterId(nextId);
    const ch = epubChapters.find((c) => c.id === nextId);
    onRecordHistory(doc, { chapterId: nextId, chapterTitle: ch?.title });
  };

  const handleBookmark = () => {
    if (doc.format === 'PDF') {
      onAddBookmark({
        documentId: doc.id,
        documentTitle: doc.title,
        format: 'PDF',
        pageNumber: pdfPage,
        label: `${doc.title} — Halaman ${pdfPage}`,
      });
      showFeedback(`Bookmark halaman ${pdfPage} disimpan.`);
    } else {
      onAddBookmark({
        documentId: doc.id,
        documentTitle: doc.title,
        format: 'EPUB',
        chapterId: activeChapter?.id,
        chapterTitle: activeChapter?.title,
        label: activeChapter?.title ?? doc.title,
      });
      showFeedback(`Bookmark "${activeChapter?.title ?? doc.title}" disimpan.`);
    }
  };

  const handleSaveNote = (e: FormEvent) => {
    e.preventDefault();
    if (!noteBody.trim()) return;
    onAddNote({
      documentId: doc.id,
      documentTitle: doc.title,
      format: doc.format,
      pageNumber: doc.format === 'PDF' ? pdfPage : undefined,
      chapterId: doc.format === 'EPUB' ? activeChapter?.id : undefined,
      chapterTitle: doc.format === 'EPUB' ? activeChapter?.title : undefined,
      quotedText: noteQuote.trim(),
      noteText: noteBody.trim(),
    });
    setNoteQuote('');
    setNoteBody('');
    setShowNoteDrawer(false);
    showFeedback('Catatan tersimpan dan terhubung ke lokasi dokumen.');
  };

  const readerThemeClass: Record<ReaderTheme, string> = {
    light: 'bg-white text-slate-900 border-slate-200',
    sepia: 'bg-[#f6f1e6] text-[#2c241b] border-[#e2d8c5]',
    dark: 'bg-slate-900 text-slate-100 border-slate-800',
  };

  const parsedInDoc = parseSearchTerms(inDocQuery);

  const matchesText = (haystack: string): boolean => {
    if (parsedInDoc.allTerms.length === 0) return false;
    const low = haystack.toLowerCase();
    return (
      parsedInDoc.phrases.every((p) => low.includes(p.toLowerCase())) &&
      parsedInDoc.words.every((w) => low.includes(w.toLowerCase()))
    );
  };

  const pdfInDocMatches =
    doc.format === 'PDF' && parsedInDoc.allTerms.length > 0 && doc.pdfPages
      ? doc.pdfPages.filter((p) => matchesText(`${p.extractedText}\n${p.ocrText ?? ''}`))
      : [];

  const epubInDocMatches =
    doc.format === 'EPUB' && parsedInDoc.allTerms.length > 0
      ? epubChapters.filter((ch) =>
          matchesText(`${ch.title} ${ch.subchapterTitle ?? ''} ${ch.plainText}`),
        )
      : [];

  const activePageTextCombined = [activePdfPageObj?.extractedText, activePdfPageObj?.ocrText]
    .filter(Boolean)
    .join('\n\n');
  const activePageMatchCount = useMemo(() => {
    if (!activePageTextCombined || parsedInDoc.allTerms.length === 0) return 0;
    const low = activePageTextCombined.toLowerCase();
    return parsedInDoc.allTerms.reduce(
      (sum, t) => sum + Math.max(0, low.split(t.toLowerCase()).length - 1),
      0,
    );
  }, [activePageTextCombined, parsedInDoc.allTerms]);

  const isMissingFile = doc.indexingStatus === 'MISSING' || doc.fileExistsOnDisk === false;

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
        {/* Reader Toolbar */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="min-w-0">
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
            {/* In-document Search */}
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={inDocQuery}
                onChange={(e) => setInDocQuery(e.target.value)}
                placeholder="Cari dalam dokumen..."
                className="w-44 rounded-md border border-slate-200 bg-slate-50 py-1.5 pr-2.5 pl-8 text-xs text-slate-900 focus:border-slate-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            {doc.format === 'PDF' && (
              <>
                <div className="flex items-center rounded-md border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-950">
                  <button
                    type="button"
                    onClick={() => {
                      setFitMode('custom');
                      setZoomPct((z) => Math.max(60, z - 15));
                    }}
                    className="p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                    title="Zoom Out"
                  >
                    <ZoomOut className="h-3.5 w-3.5" />
                  </button>
                  <span className="px-2 font-mono-data text-[11px] text-slate-700 dark:text-slate-300">
                    {fitMode === 'width' ? 'Fit W' : fitMode === 'page' ? 'Fit P' : `${zoomPct}%`}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setFitMode('custom');
                      setZoomPct((z) => Math.min(180, z + 15));
                    }}
                    className="p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                    title="Zoom In"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setFitMode('width');
                    setZoomPct(100);
                  }}
                  className={`rounded-md border px-2 py-1 text-[11px] font-medium ${
                    fitMode === 'width'
                      ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-950'
                      : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                  }`}
                >
                  Fit Width
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFitMode('page');
                    setZoomPct(85);
                  }}
                  className={`rounded-md border px-2 py-1 text-[11px] font-medium ${
                    fitMode === 'page'
                      ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-950'
                      : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                  }`}
                >
                  Fit Page
                </button>
                <button
                  type="button"
                  onClick={() => setShowExtractedPanel((s) => !s)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <PanelRight className="h-3.5 w-3.5" />
                  <span>Teks Ekstraksi</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={handleBookmark}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <BookMarked className="h-3.5 w-3.5" />
              <span>Bookmark</span>
            </button>

            <button
              type="button"
              onClick={() => setShowNoteDrawer((s) => !s)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <StickyNote className="h-3.5 w-3.5" />
              <span>Catatan</span>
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
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-900 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-200">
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
        <div ref={readerBodyRef} className="flex min-h-0 flex-1 overflow-hidden">
          {doc.format === 'PDF' ? (
            <>
              {/* PDF Page Canvas Area */}
              <div className="flex flex-1 flex-col overflow-hidden">
                <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/60">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={pdfPage <= 1}
                      onClick={() => changePdfPage(pdfPage - 1)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      <span>Prev</span>
                    </button>
                    <span className="font-mono-data text-slate-700 dark:text-slate-300">
                      Halaman{' '}
                      <input
                        type="number"
                        min={1}
                        max={Math.max(1, doc.totalPages)}
                        value={pdfPage}
                        onChange={(e) => changePdfPage(Number(e.target.value) || 1)}
                        className="mx-1 w-14 rounded-sm border border-slate-300 bg-white px-1.5 py-0.5 text-center text-xs dark:border-slate-700 dark:bg-slate-950"
                      />{' '}
                      / {Math.max(1, doc.totalPages)}
                    </span>
                    <button
                      type="button"
                      disabled={pdfPage >= Math.max(1, doc.totalPages)}
                      onClick={() => changePdfPage(pdfPage + 1)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    >
                      <span>Next</span>
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {pdfInDocMatches.length > 0 && (
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                      <span>Kecocokan halaman:</span>
                      {pdfInDocMatches.map((m) => (
                        <button
                          key={m.pageNumber}
                          type="button"
                          onClick={() => changePdfPage(m.pageNumber)}
                          className="rounded-sm bg-amber-100 px-1.5 py-0.5 font-mono-data font-medium text-amber-900 hover:bg-amber-200 dark:bg-amber-900/50 dark:text-amber-200"
                        >
                          Hal {m.pageNumber}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto p-6">
                  <div
                    className="mx-auto rounded-md border border-slate-300 bg-white p-8 shadow-sm dark:border-slate-700 dark:bg-slate-900"
                    style={{
                      maxWidth:
                        fitMode === 'width'
                          ? '820px'
                          : fitMode === 'page'
                            ? '640px'
                            : `${Math.round(7.4 * zoomPct)}px`,
                    }}
                  >
                    <div className="flex items-center justify-between border-b border-slate-100 pb-3 text-xs text-slate-400 dark:border-slate-800">
                      <span>{doc.fileName}</span>
                      <span className="font-mono-data tabular-nums">
                        Halaman {pdfPage}
                        {activePageMatchCount > 0
                          ? ` · ${activePageMatchCount} posisi kecocokan`
                          : ''}
                      </span>
                    </div>

                    <div className="mt-6 space-y-4 font-serif-reader text-base leading-relaxed text-slate-800 dark:text-slate-200">
                      {(doc.indexingStatus === 'LIKELY_SCANNED' ||
                        doc.indexingStatus === 'OCR_PENDING') &&
                      !activePdfPageObj?.ocrText ? (
                        <div className="rounded-md border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                          <div className="flex items-center gap-2 font-semibold">
                            <FileText className="h-4 w-4" />
                            <span>Dokumen PDF Hasil Pindai (Menunggu OCR Offline)</span>
                          </div>
                          <p className="mt-2 text-xs leading-relaxed">
                            Pada aplikasi desktop Windows, halaman citra asli tetap dirender penuh oleh PDFium/PDF.js, dan hasil OCR lokal akan disimpan ke indeks saat Tesseract tersedia.
                          </p>
                        </div>
                      ) : (
                        <p>
                          <HighlightText
                            text={
                              [activePdfPageObj?.extractedText, activePdfPageObj?.ocrText]
                                .filter(Boolean)
                                .join('\n\n') || doc.indexingMessage
                            }
                            query={inDocQuery}
                          />
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {showExtractedPanel && (
                <aside className="hidden w-80 shrink-0 flex-col border-l border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 md:flex">
                  <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Panel Teks Ekstraksi &amp; OCR Database
                  </h3>
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    Ekstraksi: {activePdfPageObj?.extractionStatus ?? 'NO_TEXT'}
                    {activePdfPageObj?.ocrStatus && activePdfPageObj.ocrStatus !== 'NONE'
                      ? ` · OCR: ${activePdfPageObj.ocrStatus}`
                      : ''}
                  </p>
                  <div className="mt-3 flex-1 overflow-y-auto rounded-md border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                    <HighlightText
                      text={
                        [activePdfPageObj?.extractedText, activePdfPageObj?.ocrText]
                          .filter(Boolean)
                          .join('\n\n[Hasil OCR]\n') || 'Tidak ada teks terekstrak.'
                      }
                      query={inDocQuery}
                    />
                  </div>
                </aside>
              )}
            </>
          ) : (
            /* EPUB Reader */
            <>
              <aside className="hidden w-72 shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 md:flex">
                <div className="border-b border-slate-200 px-4 py-3 text-xs font-semibold text-slate-700 dark:border-slate-800 dark:text-slate-300">
                  Daftar Isi EPUB
                </div>
                <div className="flex-1 overflow-y-auto p-2">
                  {epubChapters.length === 0 ? (
                    <p className="p-3 text-xs text-slate-500 dark:text-slate-400">
                      {doc.indexingMessage}
                    </p>
                  ) : (
                    <ul className="space-y-1">
                      {epubChapters.map((ch) => (
                        <li key={ch.id}>
                          <button
                            type="button"
                            onClick={() => selectChapter(ch.id)}
                            className={`w-full rounded-md px-3 py-2 text-left text-xs transition-colors ${
                              ch.id === activeChapter?.id
                                ? 'bg-slate-900 font-medium text-white dark:bg-slate-100 dark:text-slate-950'
                                : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                            }`}
                          >
                            <div>{ch.title}</div>
                            {ch.subchapterTitle && (
                              <div className="mt-0.5 text-[11px] opacity-75">
                                {ch.subchapterTitle}
                              </div>
                            )}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </aside>

              <div className="flex flex-1 flex-col overflow-hidden">
                {/* EPUB Typography & Theme Controls */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/60">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={activeChapterIdx <= 0}
                      onClick={() => selectChapter(epubChapters[activeChapterIdx - 1].id)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      <span>Prev Chapter</span>
                    </button>
                    <button
                      type="button"
                      disabled={activeChapterIdx >= epubChapters.length - 1}
                      onClick={() => selectChapter(epubChapters[activeChapterIdx + 1].id)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    >
                      <span>Next Chapter</span>
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                    {epubInDocMatches.length > 0 && (
                      <div className="ml-2 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                        <span>Bab cocok:</span>
                        {epubInDocMatches.slice(0, 5).map((ch) => (
                          <button
                            key={ch.id}
                            type="button"
                            onClick={() => selectChapter(ch.id)}
                            className={`rounded-sm px-1.5 py-0.5 font-medium ${
                              ch.id === activeChapter?.id
                                ? 'bg-amber-300 text-slate-950'
                                : 'bg-amber-100 text-amber-900 hover:bg-amber-200 dark:bg-amber-900/50 dark:text-amber-200'
                            }`}
                          >
                            {ch.title.slice(0, 24)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Tema EPUB"
                      value={settings.readerTheme}
                      onChange={(e) =>
                        onUpdateSettings({
                          ...settings,
                          readerTheme: e.target.value as ReaderTheme,
                        })
                      }
                      className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="light">Terang</option>
                      <option value="sepia">Sepia</option>
                      <option value="dark">Gelap</option>
                    </select>

                    <select
                      aria-label="Font EPUB"
                      value={settings.readerFontFamily}
                      onChange={(e) =>
                        onUpdateSettings({
                          ...settings,
                          readerFontFamily: e.target.value as 'serif' | 'sans',
                        })
                      }
                      className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="serif">Serif (Source Serif)</option>
                      <option value="sans">Sans (Jakarta Sans)</option>
                    </select>

                    <button
                      type="button"
                      onClick={() =>
                        onUpdateSettings({
                          ...settings,
                          readerFontSize: Math.max(13, settings.readerFontSize - 1),
                        })
                      }
                      className="rounded-md border border-slate-200 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
                    >
                      A-
                    </button>
                    <span className="font-mono-data">{settings.readerFontSize}px</span>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateSettings({
                          ...settings,
                          readerFontSize: Math.min(24, settings.readerFontSize + 1),
                        })
                      }
                      className="rounded-md border border-slate-200 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
                    >
                      A+
                    </button>

                    <select
                      aria-label="Spasi baris"
                      value={settings.readerLineHeight}
                      onChange={(e) =>
                        onUpdateSettings({
                          ...settings,
                          readerLineHeight: Number(e.target.value),
                        })
                      }
                      className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value={1.5}>Spasi 1.5</option>
                      <option value={1.7}>Spasi 1.7</option>
                      <option value={1.9}>Spasi 1.9</option>
                    </select>

                    <select
                      aria-label="Margin pembaca"
                      value={settings.readerMargin}
                      onChange={(e) =>
                        onUpdateSettings({
                          ...settings,
                          readerMargin: Number(e.target.value),
                        })
                      }
                      className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value={28}>Margin Sempit</option>
                      <option value={48}>Margin Sedang</option>
                      <option value={72}>Margin Lebar</option>
                    </select>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-4 sm:p-6">
                  <article
                    className={`mx-auto max-w-3xl rounded-md border shadow-xs ${readerThemeClass[settings.readerTheme]} ${
                      settings.readerFontFamily === 'serif' ? 'font-serif-reader' : ''
                    }`}
                    style={{
                      padding: `${settings.readerMargin}px`,
                      fontSize: `${settings.readerFontSize}px`,
                      lineHeight: settings.readerLineHeight,
                    }}
                  >
                    {activeChapter ? (
                      <>
                        <div className="mb-4 border-b border-current/15 pb-3">
                          <div className="text-xs opacity-65">
                            {activeChapter.sectionIdentifier}
                          </div>
                          <h3 className="mt-1 text-xl font-bold">{activeChapter.title}</h3>
                          {activeChapter.subchapterTitle && (
                            <div className="mt-0.5 text-sm font-medium opacity-80">
                              {activeChapter.subchapterTitle}
                            </div>
                          )}
                        </div>
                        <p>
                          <HighlightText text={activeChapter.plainText} query={inDocQuery} />
                        </p>
                      </>
                    ) : (
                      <p className="text-sm">{doc.indexingMessage}</p>
                    )}
                  </article>
                </div>
              </div>
            </>
          )}

          {/* Optional Slide-over Note Editor */}
          {showNoteDrawer && (
            <aside className="w-80 shrink-0 border-l border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Tambah Catatan Dokumen
                </h3>
                <button
                  type="button"
                  onClick={() => setShowNoteDrawer(false)}
                  className="text-slate-400 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Terhubung ke:{' '}
                {doc.format === 'PDF'
                  ? `Halaman ${pdfPage}`
                  : activeChapter?.title ?? doc.title}
              </p>

              <form onSubmit={handleSaveNote} className="mt-4 space-y-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Kutipan Teks (opsional)
                  </label>
                  <textarea
                    rows={3}
                    value={noteQuote}
                    onChange={(e) => setNoteQuote(e.target.value)}
                    placeholder="Salin kutipan penting..."
                    className="mt-1 w-full rounded-md border border-slate-200 bg-slate-50 p-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Catatan Pribadi
                  </label>
                  <textarea
                    rows={4}
                    required
                    value={noteBody}
                    onChange={(e) => setNoteBody(e.target.value)}
                    placeholder="Tulis ringkasan atau komentar..."
                    className="mt-1 w-full rounded-md border border-slate-200 bg-white p-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full rounded-md bg-slate-900 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950"
                >
                  Simpan Catatan
                </button>
              </form>
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
