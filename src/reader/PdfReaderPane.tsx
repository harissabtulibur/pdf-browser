import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Columns2,
  FileText,
  FolderSearch,
  PanelRight,
  RotateCcw,
  ScrollText,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HighlightText } from '../components/HighlightText';
import { libraryBackendService } from '../services/libraryBackendService';
import { parseSearchTerms } from '../services/searchService';
import {
  LibraryDocument,
  PdfInDocMatch,
  PdfPageContent,
  PdfViewMode,
  PdfZoomMode,
  ReaderSettingsConfig,
  ReaderTarget,
  ReadingHistoryItem,
} from '../types/library';
import { ActiveLocationSnapshot } from './ReaderNotesBookmarksDrawer';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

const PDF_RANGE_CHUNK_SIZE = 256 * 1024;
const MAX_RENDERED_CANVAS_PAGES = 5;

class IpcPdfRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private readonly documentId: string;
  private readonly maxSize: number;
  private aborted = false;

  constructor(documentId: string, length: number, initialData: Uint8Array | null) {
    super(length, initialData, false);
    this.documentId = documentId;
    this.maxSize = length;
  }

  override requestDataRange(begin: number, end: number): void {
    if (this.aborted) return;
    const totalNeeded = Math.max(0, Math.min(this.maxSize, end) - begin);
    if (totalNeeded === 0) {
      this.onDataRange(begin, new Uint8Array(0));
      return;
    }

    const fetchChunks = async () => {
      let cursor = begin;
      const limit = Math.min(this.maxSize, end);
      while (cursor < limit && !this.aborted) {
        const reqLen = Math.min(PDF_RANGE_CHUNK_SIZE, limit - cursor);
        const res = await libraryBackendService.readPdfByteRange(this.documentId, cursor, reqLen);
        if (this.aborted || res.bytes.length === 0) break;
        this.onDataRange(cursor, res.bytes);
        cursor += res.bytes.length;
      }
    };

    void fetchChunks().catch(() => {
      // PDF.js handles interrupted range requests cleanly via loadingTask error
    });
  }

  override abort(): void {
    this.aborted = true;
    super.abort();
  }
}

interface TextHighlightBox {
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
}

interface PdfPageCanvasSlotProps {
  pageNumber: number;
  pdfDoc: pdfjsLib.PDFDocumentProxy | null;
  zoomMode: PdfZoomMode;
  zoomPercent: number;
  containerWidth: number;
  containerHeight: number;
  shouldRender: boolean;
  highlightTerms: string[];
  onRegisterRender: (pageNumber: number, releaseFn: () => void) => void;
  onBecomeVisible?: (pageNumber: number) => void;
}

function PdfPageCanvasSlot({
  pageNumber,
  pdfDoc,
  zoomMode,
  zoomPercent,
  containerWidth,
  containerHeight,
  shouldRender,
  highlightTerms,
  onRegisterRender,
  onBecomeVisible,
}: PdfPageCanvasSlotProps) {
  const slotRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>({
    width: 680,
    height: 920,
  });
  const [rendered, setRendered] = useState(false);
  const [highlightBoxes, setHighlightBoxes] = useState<TextHighlightBox[]>([]);

  const releaseCanvas = useCallback(() => {
    if (renderTaskRef.current) {
      try {
        renderTaskRef.current.cancel();
      } catch {
        // Ignore cancellation race
      }
      renderTaskRef.current = null;
    }
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    setRendered(false);
  }, []);

  useEffect(() => {
    if (!onBecomeVisible || !slotRef.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.25) {
            onBecomeVisible(pageNumber);
          }
        }
      },
      { threshold: [0.25, 0.6] },
    );
    observer.observe(slotRef.current);
    return () => observer.disconnect();
  }, [pageNumber, onBecomeVisible]);

  useEffect(() => {
    if (!pdfDoc || !shouldRender) {
      releaseCanvas();
      return;
    }

    let cancelled = false;
    onRegisterRender(pageNumber, releaseCanvas);

    const renderPage = async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseVp = page.getViewport({ scale: 1 });
        const usableW = Math.max(320, containerWidth - 48);
        const usableH = Math.max(360, containerHeight - 48);

        let scale = zoomPercent / 100;
        if (zoomMode === 'width') {
          scale = usableW / baseVp.width;
        } else if (zoomMode === 'page') {
          scale = Math.min(usableW / baseVp.width, usableH / baseVp.height);
        }
        scale = Math.max(0.45, Math.min(3.0, scale));

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cssViewport = page.getViewport({ scale });
        const pixelViewport = page.getViewport({ scale: scale * dpr });

        if (cancelled) return;
        setDimensions({
          width: Math.round(cssViewport.width),
          height: Math.round(cssViewport.height),
        });

        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = Math.max(1, Math.floor(pixelViewport.width));
        canvas.height = Math.max(1, Math.floor(pixelViewport.height));
        canvas.style.width = `${Math.round(cssViewport.width)}px`;
        canvas.style.height = `${Math.round(cssViewport.height)}px`;

        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {
            // Ignore
          }
        }
        const task = page.render({
          canvas,
          viewport: pixelViewport,
        });
        renderTaskRef.current = task;
        await task.promise;
        if (cancelled) return;
        setRendered(true);

        if (highlightTerms.length > 0) {
          const textContent = await page.getTextContent();
          if (cancelled) return;
          const termsLow = highlightTerms.map((t) => t.toLowerCase()).filter(Boolean);
          const boxes: TextHighlightBox[] = [];
          for (const rawItem of textContent.items) {
            if (!('str' in rawItem) || !rawItem.str) continue;
            const textLow = rawItem.str.toLowerCase();
            if (!termsLow.some((t) => textLow.includes(t))) continue;
            const tx = pdfjsLib.Util.transform(cssViewport.transform, rawItem.transform);
            const fontHeight = Math.max(10, Math.hypot(tx[2], tx[3]) || rawItem.height * scale);
            const left = tx[4];
            const top = tx[5] - fontHeight;
            const width = Math.max(14, rawItem.width * scale);
            boxes.push({
              leftPct: (left / cssViewport.width) * 100,
              topPct: (top / cssViewport.height) * 100,
              widthPct: (width / cssViewport.width) * 100,
              heightPct: ((fontHeight * 1.15) / cssViewport.height) * 100,
            });
          }
          setHighlightBoxes(boxes);
        } else {
          setHighlightBoxes([]);
        }
      } catch {
        // Ignore cancelled renders on rapid page switches
      }
    };

    void renderPage();
    return () => {
      cancelled = true;
      releaseCanvas();
    };
  }, [
    pdfDoc,
    pageNumber,
    zoomMode,
    zoomPercent,
    containerWidth,
    containerHeight,
    shouldRender,
    highlightTerms,
    onRegisterRender,
    releaseCanvas,
  ]);

  return (
    <div
      ref={slotRef}
      data-pdf-page={pageNumber}
      style={{ width: `${dimensions.width}px`, minHeight: `${dimensions.height}px` }}
      className="relative mx-auto overflow-hidden rounded-sm border border-slate-300 bg-white shadow-sm dark:border-slate-700"
    >
      <canvas ref={canvasRef} className="block" />
      {highlightBoxes.map((box, idx) => (
        <div
          key={`${pageNumber}-hl-${idx}`}
          style={{
            left: `${box.leftPct}%`,
            top: `${box.topPct}%`,
            width: `${box.widthPct}%`,
            height: `${box.heightPct}%`,
          }}
          className="pointer-events-none absolute rounded-xs bg-amber-300/45 ring-1 ring-amber-500/70"
        />
      ))}
      {!rendered && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-50 text-xs text-slate-400 dark:bg-slate-900">
          Merender halaman {pageNumber}...
        </div>
      )}
    </div>
  );
}

interface PdfReaderPaneProps {
  document: LibraryDocument;
  isDesktopMode: boolean;
  target: ReaderTarget;
  readerConfig: ReaderSettingsConfig;
  historyItem?: ReadingHistoryItem;
  inDocQuery: string;
  onInDocQueryChange: (q: string) => void;
  onActiveLocationChange: (loc: ActiveLocationSnapshot) => void;
  onRecordHistory: (
    doc: LibraryDocument,
    details: { pageNumber?: number; progressPercent?: number },
  ) => void;
  onUpdateReaderConfig: (patch: Partial<ReaderSettingsConfig>) => void;
  onRelocateDocument?: (documentId: string) => Promise<{ ok: boolean; message: string }>;
  onFeedback: (msg: string) => void;
}

export function PdfReaderPane({
  document: doc,
  isDesktopMode,
  target,
  readerConfig,
  historyItem,
  inDocQuery,
  onInDocQueryChange,
  onActiveLocationChange,
  onRecordHistory,
  onUpdateReaderConfig,
  onRelocateDocument,
  onFeedback,
}: PdfReaderPaneProps) {
  const [currentPage, setCurrentPage] = useState<number>(target.pageNumber ?? 1);
  const [pageInput, setPageInput] = useState<string>(String(target.pageNumber ?? 1));
  const [totalPages, setTotalPages] = useState<number>(Math.max(1, doc.totalPages || 1));
  const [showTextPanel, setShowTextPanel] = useState(true);
  const [resumePromptPage, setResumePromptPage] = useState<number | null>(null);

  // Real PDF.js desktop document state
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);
  const [isMissingOnDisk, setIsMissingOnDisk] = useState(
    doc.indexingStatus === 'MISSING' || doc.fileExistsOnDisk === false,
  );

  // Extracted / OCR page text (lazy-loaded on demand per page)
  const [activePageContent, setActivePageContent] = useState<PdfPageContent | null>(null);

  // In-PDF search matches (SQLite pages or demo pages; never triggers OCR)
  const [inDocMatches, setInDocMatches] = useState<PdfInDocMatch[]>([]);
  const [inDocTotalOccurrences, setInDocTotalOccurrences] = useState(0);
  const [inDocSearchable, setInDocSearchable] = useState(true);
  const [inDocSearchNotice, setInDocSearchNotice] = useState<string | null>(null);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);

  // Bounded canvas tracking for Virtualized Vertical Scroll mode
  const [visibleScrollPage, setVisibleScrollPage] = useState(1);
  const canvasReleasersRef = useRef<Map<number, () => void>>(new Map());
  const renderOrderRef = useRef<number[]>([]);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState({ width: 800, height: 700 });

  const zoomMode: PdfZoomMode = readerConfig.pdfZoomMode ?? 'width';
  const zoomPercent = readerConfig.pdfZoomPercent ?? 100;
  const viewMode: PdfViewMode = readerConfig.pdfViewMode ?? 'single';

  const parsedQuery = useMemo(() => parseSearchTerms(inDocQuery), [inDocQuery]);

  // Measure PDF viewport for Fit Width / Fit Page calculation
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () =>
      setViewportSize({
        width: el.clientWidth || 800,
        height: el.clientHeight || 700,
      });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [showTextPanel]);

  // Initialize page + Resume Prompt on target/document change
  useEffect(() => {
    const initial = Math.max(1, target.pageNumber ?? 1);
    setCurrentPage(initial);
    setVisibleScrollPage(initial);
    setPageInput(String(initial));
    setTotalPages(Math.max(1, doc.totalPages || 1));

    const hasSavedHistory =
      historyItem?.lastPage &&
      historyItem.lastPage > 1 &&
      !target.skipResumePrompt &&
      !target.pageNumber &&
      !target.highlightQuery;
    setResumePromptPage(hasSavedHistory ? historyItem.lastPage! : null);
    onActiveLocationChange({ pageNumber: initial });
    onRecordHistory(doc, { pageNumber: initial });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id, target.pageNumber, target.skipResumePrompt]);

  // Load real PDF via IPC byte-range stream when Desktop Mode is active
  useEffect(() => {
    if (!isDesktopMode || doc.isDemo) {
      setPdfDoc(null);
      setPdfLoading(false);
      setPdfLoadError(null);
      setIsMissingOnDisk(doc.indexingStatus === 'MISSING' || doc.fileExistsOnDisk === false);
      return;
    }

    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let loadedProxy: pdfjsLib.PDFDocumentProxy | null = null;
    let transport: IpcPdfRangeTransport | null = null;

    const loadPdfStream = async () => {
      setPdfLoading(true);
      setPdfLoadError(null);
      try {
        const info = await libraryBackendService.getPdfFileInfo(doc.id);
        if (cancelled) return;
        if (!info.fileExistsOnDisk) {
          setIsMissingOnDisk(true);
          setPdfLoadError(info.error || 'Berkas PDF sumber tidak ditemukan di disk.');
          setPdfLoading(false);
          return;
        }
        setIsMissingOnDisk(false);
        const initialBytes = Math.min(PDF_RANGE_CHUNK_SIZE, info.fileSize);
        const firstChunk =
          initialBytes > 0
            ? (await libraryBackendService.readPdfByteRange(doc.id, 0, initialBytes)).bytes
            : new Uint8Array(0);
        if (cancelled) return;

        transport = new IpcPdfRangeTransport(doc.id, info.fileSize, firstChunk);
        loadingTask = pdfjsLib.getDocument({
          range: transport,
          rangeChunkSize: PDF_RANGE_CHUNK_SIZE,
          disableAutoFetch: true,
          disableStream: true,
        });

        const proxy = await loadingTask.promise;
        if (cancelled) {
          await proxy.cleanup().catch(() => undefined);
          await loadingTask.destroy().catch(() => undefined);
          return;
        }
        loadedProxy = proxy;
        setPdfDoc(proxy);
        setTotalPages(proxy.numPages);
        setPdfLoading(false);
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (
          err instanceof pdfjsLib.PasswordException ||
          msg.toLowerCase().includes('password')
        ) {
          setPdfLoadError(
            'Dokumen PDF ini dilindungi kata sandi sehingga tidak dapat dibuka secara langsung.',
          );
        } else if (
          err instanceof pdfjsLib.InvalidPDFException ||
          msg.toLowerCase().includes('invalid pdf')
        ) {
          setPdfLoadError('Berkas PDF rusak atau struktur PDF tidak valid.');
        } else {
          setPdfLoadError(msg || 'Gagal membuka berkas PDF lokal.');
        }
        setPdfLoading(false);
      }
    };

    void loadPdfStream();

    return () => {
      cancelled = true;
      for (const release of canvasReleasersRef.current.values()) {
        release();
      }
      canvasReleasersRef.current.clear();
      renderOrderRef.current = [];
      if (transport) {
        transport.abort();
      }
      if (loadedProxy) {
        try {
          void loadedProxy.cleanup().catch(() => undefined);
        } catch {
          // Ignore cleanup errors
        }
      }
      if (loadingTask) {
        void loadingTask.destroy().catch(() => undefined);
      }
      setPdfDoc(null);
    };
  }, [doc.id, doc.isDemo, doc.indexingStatus, doc.fileExistsOnDisk, isDesktopMode]);

  // Lazy load SQLite page text + OCR text for active page
  useEffect(() => {
    if (!isDesktopMode || doc.isDemo) {
      const isIndexed =
        doc.indexingStatus === 'TEXT_AVAILABLE' || doc.indexingStatus === 'COMPLETED';
      const demoPage = doc.pdfPages?.find((p) => p.pageNumber === currentPage) ?? {
        pageNumber: currentPage,
        extractionStatus: isIndexed ? 'TEXT_OK' : 'NO_TEXT',
        ocrStatus: 'NONE',
        extractedText: isIndexed
          ? `Pratinjau halaman ${currentPage} dari ${totalPages} (${doc.title}). Pada aplikasi Windows Desktop, halaman ini dirender oleh PDF.js via byte-range IPC.`
          : doc.indexingMessage,
        ocrText: '',
      };
      setActivePageContent(demoPage);
      return;
    }

    let cancelled = false;
    libraryBackendService
      .getPdfPageText(doc.id, currentPage)
      .then((pageData) => {
        if (!cancelled) setActivePageContent(pageData);
      })
      .catch(() => {
        if (!cancelled) setActivePageContent(null);
      });
    return () => {
      cancelled = true;
    };
  }, [doc.id, doc.isDemo, doc.pdfPages, doc.indexingStatus, doc.indexingMessage, totalPages, currentPage, isDesktopMode]);

  // Search within active PDF using SQLite indexed text + OCR text (never triggers OCR)
  useEffect(() => {
    const q = inDocQuery.trim();
    if (!q || parsedQuery.allTerms.length === 0) {
      setInDocMatches([]);
      setInDocTotalOccurrences(0);
      setInDocSearchable(true);
      setInDocSearchNotice(null);
      setActiveMatchIndex(0);
      return;
    }

    if (!isDesktopMode || doc.isDemo) {
      const pages = doc.pdfPages ?? [];
      const anyText = pages.some(
        (p) => p.extractedText.trim() || (p.ocrText ?? '').trim(),
      );
      if (!anyText) {
        setInDocSearchable(false);
        setInDocMatches([]);
        setInDocTotalOccurrences(0);
        setInDocSearchNotice(
          'Pencarian isi dokumen belum tersedia karena PDF hasil pindai ini belum memiliki teks OCR.',
        );
        return;
      }
      const phrasesLow = parsedQuery.phrases.map((p) => p.toLowerCase());
      const wordsLow = parsedQuery.words.map((w) => w.toLowerCase());
      const allLow = parsedQuery.allTerms.map((t) => t.toLowerCase());
      const hits: PdfInDocMatch[] = [];
      let totalOcc = 0;
      for (const p of pages) {
        const combined = [p.extractedText, p.ocrText].filter(Boolean).join('\n');
        const low = combined.toLowerCase();
        if (
          phrasesLow.every((ph) => low.includes(ph)) &&
          wordsLow.every((w) => low.includes(w))
        ) {
          const count = allLow.reduce(
            (s, t) => s + Math.max(0, low.split(t).length - 1),
            0,
          );
          totalOcc += Math.max(1, count);
          hits.push({
            pageNumber: p.pageNumber,
            matchCount: Math.max(1, count),
            sourceType: p.ocrText && !p.extractedText ? 'OCR' : 'TEXT',
            snippet: combined.slice(0, 140),
          });
        }
      }
      setInDocSearchable(true);
      setInDocSearchNotice(null);
      setInDocMatches(hits);
      setInDocTotalOccurrences(totalOcc);
      setActiveMatchIndex(0);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      libraryBackendService
        .searchWithinPdf(doc.id, q)
        .then((res) => {
          if (cancelled) return;
          setInDocSearchable(res.searchableAvailable);
          setInDocSearchNotice(res.notice);
          setInDocMatches(res.matches);
          setInDocTotalOccurrences(res.totalOccurrences);
          setActiveMatchIndex(0);
        })
        .catch(() => {
          if (!cancelled) setInDocMatches([]);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [doc.id, doc.isDemo, doc.pdfPages, inDocQuery, parsedQuery, isDesktopMode]);

  const goToPage = useCallback(
    (nextPage: number) => {
      const clamped = Math.max(1, Math.min(totalPages, nextPage));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      setVisibleScrollPage(clamped);
      onActiveLocationChange({ pageNumber: clamped });
      onRecordHistory(doc, {
        pageNumber: clamped,
        progressPercent: Math.min(100, Math.round((clamped / totalPages) * 100)),
      });

      if (viewMode === 'scroll' && viewportRef.current) {
        const slot = viewportRef.current.querySelector(`[data-pdf-page="${clamped}"]`);
        if (slot && typeof slot.scrollIntoView === 'function') {
          slot.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    },
    [totalPages, viewMode, doc, onActiveLocationChange, onRecordHistory],
  );

  // Bounded canvas eviction (keep max 5 canvases in RAM)
  const registerCanvasRender = useCallback((pageNum: number, releaseFn: () => void) => {
    canvasReleasersRef.current.set(pageNum, releaseFn);
    renderOrderRef.current = [
      ...renderOrderRef.current.filter((p) => p !== pageNum),
      pageNum,
    ];
    while (renderOrderRef.current.length > MAX_RENDERED_CANVAS_PAGES) {
      const evicted = renderOrderRef.current.shift();
      if (evicted !== undefined && evicted !== pageNum) {
        const fn = canvasReleasersRef.current.get(evicted);
        if (fn) {
          fn();
          canvasReleasersRef.current.delete(evicted);
        }
      }
    }
  }, []);

  // Keyboard navigation in Single Page mode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        goToPage(currentPage + 1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        goToPage(currentPage - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentPage, goToPage]);

  const jumpMatch = (delta: number) => {
    if (inDocMatches.length === 0) return;
    const nextIdx = (activeMatchIndex + delta + inDocMatches.length) % inDocMatches.length;
    setActiveMatchIndex(nextIdx);
    goToPage(inDocMatches[nextIdx].pageNumber);
  };

  const activeCombinedText = [activePageContent?.extractedText, activePageContent?.ocrText]
    .filter(Boolean)
    .join('\n\n');

  const scrollVisibleWindow = useMemo(() => {
    const anchor = visibleScrollPage;
    return new Set([
      Math.max(1, anchor - 2),
      Math.max(1, anchor - 1),
      anchor,
      Math.min(totalPages, anchor + 1),
      Math.min(totalPages, anchor + 2),
    ]);
  }, [visibleScrollPage, totalPages]);

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* PDF Secondary Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/60">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => goToPage(currentPage - 1)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 whitespace-nowrap text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>Prev</span>
            </button>
            <span className="font-mono-data text-slate-700 tabular-nums dark:text-slate-300">
              Hal{' '}
              <input
                type="number"
                aria-label="Lompat ke halaman PDF"
                min={1}
                max={totalPages}
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                onBlur={() => goToPage(Number(pageInput) || currentPage)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    goToPage(Number(pageInput) || currentPage);
                  }
                }}
                className="mx-1 w-14 rounded-sm border border-slate-300 bg-white px-1.5 py-0.5 text-center text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              / {totalPages}
            </span>
            <button
              type="button"
              disabled={currentPage >= totalPages}
              onClick={() => goToPage(currentPage + 1)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 whitespace-nowrap text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <span>Next</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>

            <span className="mx-1 h-4 w-px bg-slate-200 dark:bg-slate-700" aria-hidden="true" />

            {/* Zoom & Fit Controls */}
            <div className="flex items-center rounded-md border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-950">
              <button
                type="button"
                onClick={() =>
                  onUpdateReaderConfig({
                    pdfZoomMode: 'custom',
                    pdfZoomPercent: Math.max(50, zoomPercent - 15),
                  })
                }
                className="p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                title="Perkecil (Zoom Out)"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <span className="px-2 font-mono-data text-[11px] text-slate-700 tabular-nums dark:text-slate-300">
                {zoomMode === 'width' ? 'Fit W' : zoomMode === 'page' ? 'Fit P' : `${zoomPercent}%`}
              </span>
              <button
                type="button"
                onClick={() =>
                  onUpdateReaderConfig({
                    pdfZoomMode: 'custom',
                    pdfZoomPercent: Math.min(250, zoomPercent + 15),
                  })
                }
                className="p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                title="Perbesar (Zoom In)"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => onUpdateReaderConfig({ pdfZoomMode: 'width', pdfZoomPercent: 100 })}
              className={`rounded-md border px-2 py-1 text-[11px] font-medium whitespace-nowrap ${
                zoomMode === 'width'
                  ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-950'
                  : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
              }`}
            >
              Fit Width
            </button>
            <button
              type="button"
              onClick={() => onUpdateReaderConfig({ pdfZoomMode: 'page', pdfZoomPercent: 85 })}
              className={`rounded-md border px-2 py-1 text-[11px] font-medium whitespace-nowrap ${
                zoomMode === 'page'
                  ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-950'
                  : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
              }`}
            >
              Fit Page
            </button>

            <button
              type="button"
              onClick={() =>
                onUpdateReaderConfig({
                  pdfViewMode: viewMode === 'single' ? 'scroll' : 'single',
                })
              }
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              title="Ubah mode halaman tunggal atau gulir vertikal"
            >
              {viewMode === 'single' ? (
                <>
                  <Columns2 className="h-3.5 w-3.5" />
                  <span>Mode: 1 Halaman</span>
                </>
              ) : (
                <>
                  <ScrollText className="h-3.5 w-3.5" />
                  <span>Mode: Gulir Vertikal</span>
                </>
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowTextPanel((s) => !s)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <PanelRight className="h-3.5 w-3.5" />
            <span>Teks &amp; OCR Halaman</span>
          </button>
        </div>

        {/* Resume Last Page Banner */}
        {resumePromptPage && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-900 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-200">
            <span>
              Terakhir dibaca pada <strong>Halaman {resumePromptPage}</strong>. Lanjutkan dari posisi tersebut?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  goToPage(resumePromptPage);
                  setResumePromptPage(null);
                }}
                className="rounded-md bg-sky-700 px-3 py-1 text-xs font-semibold text-white hover:bg-sky-800 dark:bg-sky-500 dark:text-slate-950"
              >
                Lanjutkan Halaman {resumePromptPage}
              </button>
              <button
                type="button"
                onClick={() => setResumePromptPage(null)}
                className="rounded-md border border-sky-300 px-2.5 py-1 text-xs font-medium dark:border-sky-800"
              >
                Tetap di Halaman {currentPage}
              </button>
            </div>
          </div>
        )}

        {/* In-PDF Search Bar Feedback */}
        {inDocQuery.trim() && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-amber-50/70 px-4 py-2 text-xs text-slate-800 dark:border-slate-800 dark:bg-amber-950/25 dark:text-amber-100">
            {!inDocSearchable && inDocSearchNotice ? (
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span>{inDocSearchNotice}</span>
              </div>
            ) : inDocMatches.length === 0 ? (
              <span>
                Tidak ada kecocokan untuk &ldquo;{inDocQuery.trim()}&rdquo; dalam dokumen PDF ini.
              </span>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium tabular-nums">
                  {inDocTotalOccurrences} kecocokan pada {inDocMatches.length} halaman:
                </span>
                {inDocMatches.slice(0, 8).map((m, i) => (
                  <button
                    key={m.pageNumber}
                    type="button"
                    onClick={() => {
                      setActiveMatchIndex(i);
                      goToPage(m.pageNumber);
                    }}
                    className={`rounded-sm px-2 py-0.5 font-mono-data text-[11px] font-medium ${
                      i === activeMatchIndex
                        ? 'bg-slate-900 text-white dark:bg-amber-400 dark:text-slate-950'
                        : 'bg-amber-100 text-amber-950 hover:bg-amber-200 dark:bg-amber-900/50 dark:text-amber-200'
                    }`}
                  >
                    Hal {m.pageNumber} ({m.matchCount})
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-center gap-1.5">
              {inDocMatches.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => jumpMatch(-1)}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    Prev Match
                  </button>
                  <button
                    type="button"
                    onClick={() => jumpMatch(1)}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    Next Match
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => onInDocQueryChange('')}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Hapus Sorotan</span>
              </button>
            </div>
          </div>
        )}

        {/* PDF Canvas Viewport */}
        <div ref={viewportRef} className="flex-1 overflow-y-auto bg-slate-200/70 p-4 sm:p-6 dark:bg-slate-950">
          {isMissingOnDisk ? (
            <div className="mx-auto max-w-xl rounded-lg border border-rose-200 bg-white p-6 text-xs text-rose-900 dark:border-rose-900/70 dark:bg-slate-900 dark:text-rose-200">
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="h-4 w-4 text-rose-600" />
                <span>Berkas PDF Tidak Ditemukan (MISSING)</span>
              </div>
              <p className="mt-2 leading-relaxed">
                Berkas <span className="font-mono-data">{doc.relativePath}</span> tidak lagi tersedia pada folder perpustakaan.
              </p>
              {onRelocateDocument && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await onRelocateDocument(doc.id);
                    onFeedback(res.message);
                  }}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-md border border-rose-300 px-3 py-1.5 font-semibold hover:bg-rose-50 dark:border-rose-800 dark:hover:bg-rose-950"
                >
                  <FolderSearch className="h-3.5 w-3.5" />
                  <span>Perbaiki Lokasi File</span>
                </button>
              )}
            </div>
          ) : pdfLoadError ? (
            <div className="mx-auto max-w-xl rounded-lg border border-rose-200 bg-white p-6 text-xs text-rose-900 dark:border-rose-900/70 dark:bg-slate-900 dark:text-rose-200">
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="h-4 w-4 text-rose-600" />
                <span>Tidak Dapat Merender PDF</span>
              </div>
              <p className="mt-2 leading-relaxed">{pdfLoadError}</p>
            </div>
          ) : isDesktopMode && !doc.isDemo ? (
            pdfLoading ? (
              <div className="flex h-64 items-center justify-center text-xs text-slate-600 dark:text-slate-400">
                Membuka stream PDF byte-range lokal ({doc.fileName})...
              </div>
            ) : pdfDoc ? (
              viewMode === 'single' ? (
                <PdfPageCanvasSlot
                  pageNumber={currentPage}
                  pdfDoc={pdfDoc}
                  zoomMode={zoomMode}
                  zoomPercent={zoomPercent}
                  containerWidth={viewportSize.width}
                  containerHeight={viewportSize.height}
                  shouldRender={true}
                  highlightTerms={parsedQuery.allTerms}
                  onRegisterRender={registerCanvasRender}
                />
              ) : (
                <div className="space-y-4">
                  {Array.from({ length: totalPages }, (_, idx) => idx + 1).map((pageNum) => (
                    <PdfPageCanvasSlot
                      key={pageNum}
                      pageNumber={pageNum}
                      pdfDoc={pdfDoc}
                      zoomMode={zoomMode}
                      zoomPercent={zoomPercent}
                      containerWidth={viewportSize.width}
                      containerHeight={viewportSize.height}
                      shouldRender={scrollVisibleWindow.has(pageNum)}
                      highlightTerms={parsedQuery.allTerms}
                      onRegisterRender={registerCanvasRender}
                      onBecomeVisible={(p) => {
                        setVisibleScrollPage(p);
                        setCurrentPage(p);
                        setPageInput(String(p));
                        onActiveLocationChange({ pageNumber: p });
                      }}
                    />
                  ))}
                </div>
              )
            ) : null
          ) : (
            /* Browser Preview Fallback Sheet (when Electron Desktop is inactive or doc is DEMO) */
            <div
              className="mx-auto rounded-md border border-slate-300 bg-white p-8 shadow-sm dark:border-slate-700 dark:bg-slate-900"
              style={{
                maxWidth:
                  zoomMode === 'width'
                    ? '820px'
                    : zoomMode === 'page'
                      ? '640px'
                      : `${Math.round(7.4 * zoomPercent)}px`,
              }}
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-3 text-xs text-slate-400 dark:border-slate-800">
                <span className="font-mono-data">{doc.fileName}</span>
                <span className="font-mono-data tabular-nums">
                  Halaman {currentPage} / {totalPages}
                </span>
              </div>
              <div className="mt-6 space-y-4 font-serif-reader text-base leading-relaxed text-slate-800 dark:text-slate-200">
                {(doc.indexingStatus === 'LIKELY_SCANNED' ||
                  doc.indexingStatus === 'OCR_PENDING') &&
                !activePageContent?.ocrText ? (
                  <div className="rounded-md border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                    <div className="flex items-center gap-2 font-semibold">
                      <FileText className="h-4 w-4" />
                      <span>Dokumen PDF Hasil Pindai (Menunggu OCR Offline)</span>
                    </div>
                    <p className="mt-2 text-xs leading-relaxed">
                      Pada aplikasi Desktop Windows, halaman citra PDF asli dirender halaman demi halaman oleh PDF.js via IPC byte-range stream.
                    </p>
                  </div>
                ) : (
                  <p className="whitespace-pre-wrap">
                    <HighlightText
                      text={activeCombinedText || doc.indexingMessage}
                      query={inDocQuery}
                    />
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Synchronized Extracted Text + OCR Panel */}
      {showTextPanel && (
        <aside className="hidden w-80 shrink-0 flex-col border-l border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 md:flex">
          <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            Teks Halaman {currentPage} (Indeks SQLite)
          </h3>
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Ekstraksi: {activePageContent?.extractionStatus ?? 'NO_TEXT'}
            {activePageContent?.ocrStatus && activePageContent.ocrStatus !== 'NONE'
              ? ` · OCR: ${activePageContent.ocrStatus}`
              : ''}
          </p>
          <div className="mt-3 flex-1 overflow-y-auto rounded-md border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed whitespace-pre-wrap text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
            <HighlightText
              text={
                [
                  activePageContent?.extractedText,
                  activePageContent?.ocrText
                    ? `[Hasil OCR Lokal]\n${activePageContent.ocrText}`
                    : '',
                ]
                  .filter(Boolean)
                  .join('\n\n') || 'Belum ada teks terekstrak pada halaman ini.'
              }
              query={inDocQuery}
            />
          </div>
        </aside>
      )}
    </div>
  );
}
