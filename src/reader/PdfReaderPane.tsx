import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import {
  AlertTriangle,
  BookOpen,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Columns2,
  FileText,
  FolderSearch,
  Hand,
  Info,
  LayoutGrid,
  ListTree,
  MousePointer2,
  Printer,
  RotateCcw,
  RotateCw,
  ScrollText,
  Search,
  StickyNote,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HighlightText } from '../components/HighlightText';
import { formatBytes } from '../services/formatters';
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
const MAX_RENDERED_CANVAS_PAGES = 6;

type PdfLayoutMode = 'single' | 'scroll' | 'two-page';
type PdfCursorTool = 'select' | 'hand';
type PdfRailTab = 'thumbnails' | 'outline' | 'search' | 'text';

interface PdfOutlineItem {
  id: string;
  title: string;
  pageNumber: number | null;
  children: PdfOutlineItem[];
}

interface TextHighlightBox {
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
}

class IpcPdfRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private readonly maxSize: number;
  private readonly fetchRangeFn: (
    offset: number,
    length: number,
  ) => Promise<{ bytes: Uint8Array }>;
  private aborted = false;

  constructor(
    length: number,
    initialData: Uint8Array | null,
    fetchRangeFn: (offset: number, length: number) => Promise<{ bytes: Uint8Array }>,
  ) {
    super(length, initialData, false);
    this.maxSize = length;
    this.fetchRangeFn = fetchRangeFn;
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
        const res = await this.fetchRangeFn(cursor, reqLen);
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

interface PdfThumbnailTileProps {
  pageNumber: number;
  pdfDoc: pdfjsLib.PDFDocumentProxy | null;
  rotation: number;
  active: boolean;
  onSelect: (pageNumber: number) => void;
}

function PdfThumbnailTile({
  pageNumber,
  pdfDoc,
  rotation,
  active,
  onSelect,
}: PdfThumbnailTileProps) {
  const tileRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [renderedKey, setRenderedKey] = useState('');

  useEffect(() => {
    const el = tileRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setVisible(true);
            obs.disconnect();
            break;
          }
        }
      },
      { rootMargin: '220px' },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !pdfDoc) return;
    const nextKey = `${pageNumber}-${rotation}`;
    if (renderedKey === nextKey) return;

    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    void (async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const baseVp = page.getViewport({ scale: 1, rotation: (page.rotate + rotation) % 360 });
        const thumbW = 136;
        const scale = thumbW / Math.max(1, baseVp.width);
        const vp = page.getViewport({ scale, rotation: (page.rotate + rotation) % 360 });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        canvas.width = Math.max(1, Math.floor(vp.width));
        canvas.height = Math.max(1, Math.floor(vp.height));
        renderTask = page.render({ canvas, viewport: vp });
        await renderTask.promise;
        if (!cancelled) setRenderedKey(nextKey);
      } catch {
        // Ignore thumbnail cancel/evict
      }
    })();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // Ignore
      }
    };
  }, [visible, pdfDoc, pageNumber, rotation, renderedKey]);

  return (
    <button
      ref={tileRef}
      type="button"
      onClick={() => onSelect(pageNumber)}
      className={`group flex w-full flex-col items-center rounded-md p-2 text-center transition-colors ${
        active
          ? 'bg-slate-800 ring-2 ring-rose-500 dark:bg-slate-800'
          : 'hover:bg-slate-800/60'
      }`}
    >
      <div className="flex min-h-[140px] w-[136px] items-center justify-center overflow-hidden rounded-xs border border-slate-600/60 bg-white shadow-sm">
        {pdfDoc ? (
          <canvas ref={canvasRef} className="block max-w-full" />
        ) : (
          <div className="flex flex-col items-center gap-1 p-3 text-[10px] text-slate-400">
            <FileText className="h-5 w-5" />
            <span>Hal {pageNumber}</span>
          </div>
        )}
      </div>
      <span
        className={`mt-1.5 font-mono-data text-[11px] tabular-nums ${
          active ? 'font-semibold text-white' : 'text-slate-300 group-hover:text-white'
        }`}
      >
        {pageNumber}
      </span>
    </button>
  );
}

interface PdfPageCanvasSlotProps {
  pageNumber: number;
  pdfDoc: pdfjsLib.PDFDocumentProxy | null;
  zoomMode: PdfZoomMode;
  zoomPercent: number;
  rotation: number;
  containerWidth: number;
  containerHeight: number;
  shouldRender: boolean;
  cursorTool: PdfCursorTool;
  highlightTerms: string[];
  spreadCols?: number;
  onRegisterRender: (pageNumber: number, releaseFn: () => void) => void;
  onBecomeVisible?: (pageNumber: number) => void;
}

function PdfPageCanvasSlot({
  pageNumber,
  pdfDoc,
  zoomMode,
  zoomPercent,
  rotation,
  containerWidth,
  containerHeight,
  shouldRender,
  cursorTool,
  highlightTerms,
  spreadCols = 1,
  onRegisterRender,
  onBecomeVisible,
}: PdfPageCanvasSlotProps) {
  const slotRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);
  const textLayerTaskRef = useRef<pdfjsLib.TextLayer | null>(null);
  const [dimensions, setDimensions] = useState<{ width: number; height: number; scale: number }>({
    width: 680,
    height: 920,
    scale: 1,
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
    if (textLayerTaskRef.current) {
      try {
        textLayerTaskRef.current.cancel();
      } catch {
        // Ignore
      }
      textLayerTaskRef.current = null;
    }
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    if (textLayerRef.current) {
      textLayerRef.current.innerHTML = '';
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

        const effectiveRotation = (page.rotate + rotation) % 360;
        const baseVp = page.getViewport({ scale: 1, rotation: effectiveRotation });
        const horizontalChrome = spreadCols === 2 ? 72 : 48;
        const usableW = Math.max(260, (containerWidth - horizontalChrome) / spreadCols);
        const usableH = Math.max(360, containerHeight - 48);

        let scale = zoomPercent / 100;
        if (zoomMode === 'width') {
          scale = usableW / baseVp.width;
        } else if (zoomMode === 'page') {
          scale = Math.min(usableW / baseVp.width, usableH / baseVp.height);
        }
        scale = Math.max(0.35, Math.min(3.5, scale));

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cssViewport = page.getViewport({ scale, rotation: effectiveRotation });
        const pixelViewport = page.getViewport({
          scale: scale * dpr,
          rotation: effectiveRotation,
        });

        if (cancelled) return;
        setDimensions({
          width: Math.round(cssViewport.width),
          height: Math.round(cssViewport.height),
          scale,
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

        const textContent = await page.getTextContent();
        if (cancelled) return;

        // Render selectable Adobe-style TextLayer on top of canvas
        const layerEl = textLayerRef.current;
        if (layerEl) {
          layerEl.innerHTML = '';
          layerEl.style.width = `${Math.round(cssViewport.width)}px`;
          layerEl.style.height = `${Math.round(cssViewport.height)}px`;
          layerEl.style.setProperty('--total-scale-factor', String(scale));
          layerEl.style.setProperty('--scale-round-x', '1px');
          layerEl.style.setProperty('--scale-round-y', '1px');
          if (textLayerTaskRef.current) {
            try {
              textLayerTaskRef.current.cancel();
            } catch {
              // Ignore
            }
          }
          const tl = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: layerEl,
            viewport: cssViewport,
          });
          textLayerTaskRef.current = tl;
          await tl.render().catch(() => undefined);
          if (cancelled) return;
        }

        if (highlightTerms.length > 0) {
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
    rotation,
    containerWidth,
    containerHeight,
    shouldRender,
    highlightTerms,
    spreadCols,
    onRegisterRender,
    releaseCanvas,
  ]);

  return (
    <div
      ref={slotRef}
      data-pdf-page={pageNumber}
      className="relative mx-auto overflow-hidden border border-slate-700/60 bg-white shadow-xl"
      style={{ width: dimensions.width, height: dimensions.height }}
    >
      <canvas ref={canvasRef} className="block" />
      {!rendered && shouldRender && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-100/90 text-xs text-slate-600">
          Merender halaman {pageNumber}...
        </div>
      )}
      <div
        ref={textLayerRef}
        className={`uol-pdf-text-layer ${cursorTool === 'hand' ? 'hand-tool' : ''}`}
      />
      {highlightBoxes.length > 0 && (
        <div className="pointer-events-none absolute inset-0 z-10">
          {highlightBoxes.map((b, i) => (
            <div
              key={`${pageNumber}-${i}`}
              className="absolute rounded-xs bg-amber-300/45 ring-1 ring-amber-500/70"
              style={{
                left: `${b.leftPct}%`,
                top: `${b.topPct}%`,
                width: `${b.widthPct}%`,
                height: `${b.heightPct}%`,
              }}
            />
          ))}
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
    details: {
      pageNumber?: number;
      progressPercent?: number;
    },
  ) => void;
  onUpdateReaderConfig: (patch: Partial<ReaderSettingsConfig>) => void;
  onRelocateDocument?: (documentId: string) => Promise<{ ok: boolean; message: string }>;
  onFeedback: (msg: string) => void;
  onResolvedAbsolutePath?: (absPath: string) => void;
  onSaveSelectionAsNote?: (quotedText: string, pageNumber: number) => void;
  onFocusInDocSearch?: () => void;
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
  onResolvedAbsolutePath,
  onSaveSelectionAsNote,
  onFocusInDocSearch,
}: PdfReaderPaneProps) {
  const initialPage = Math.max(1, target.pageNumber ?? 1);
  const [currentPage, setCurrentPage] = useState(initialPage);
  const [pageInput, setPageInput] = useState(String(initialPage));
  const [totalPages, setTotalPages] = useState(Math.max(1, doc.totalPages || 1));
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);
  const [isMissingOnDisk, setIsMissingOnDisk] = useState(false);
  const [activePageContent, setActivePageContent] = useState<PdfPageContent | null>(null);
  const [resumePromptPage, setResumePromptPage] = useState<number | null>(null);

  // Adobe Acrobat Reader workspace controls
  const [railOpen, setRailOpen] = useState(true);
  const [railTab, setRailTab] = useState<PdfRailTab>('thumbnails');
  const [layoutMode, setLayoutMode] = useState<PdfLayoutMode>(readerConfig.pdfViewMode);
  const [cursorTool, setCursorTool] = useState<PdfCursorTool>('select');
  const [rotation, setRotation] = useState<number>(0);
  const [outlineItems, setOutlineItems] = useState<PdfOutlineItem[]>([]);
  const [pdfMetaInfo, setPdfMetaInfo] = useState<{
    title?: string;
    author?: string;
    producer?: string;
    pdfVersion?: string;
    fileSize?: number;
  }>({});
  const [showPropertiesModal, setShowPropertiesModal] = useState(false);
  const [selectedQuote, setSelectedQuote] = useState<string>('');
  const [printingPage, setPrintingPage] = useState(false);

  // In-PDF search state
  const [inDocMatches, setInDocMatches] = useState<PdfInDocMatch[]>([]);
  const [inDocTotalOccurrences, setInDocTotalOccurrences] = useState(0);
  const [inDocSearchable, setInDocSearchable] = useState(true);
  const [inDocSearchNotice, setInDocSearchNotice] = useState<string | null>(null);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);

  // Viewport tracking & Hand-tool drag state
  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState({ width: 920, height: 680 });
  const [visibleScrollPage, setVisibleScrollPage] = useState(initialPage);
  const [isDraggingPan, setIsDraggingPan] = useState(false);
  const panOriginRef = useRef<{ x: number; y: number; scrollLeft: number; scrollTop: number } | null>(
    null,
  );

  // Bounded canvas eviction (max 6 rendered canvases in RAM)
  const canvasReleasersRef = useRef<Map<number, () => void>>(new Map());
  const renderOrderRef = useRef<number[]>([]);

  const parsedQuery = useMemo(() => parseSearchTerms(inDocQuery), [inDocQuery]);
  const zoomMode = readerConfig.pdfZoomMode;
  const zoomPercent = readerConfig.pdfZoomPercent;

  // Keep layoutMode synced when persisted readerConfig changes (except transient two-page mode)
  useEffect(() => {
    setLayoutMode((prev) => (prev === 'two-page' ? 'two-page' : readerConfig.pdfViewMode));
  }, [readerConfig.pdfViewMode]);

  // Measure viewport container dynamically
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => {
      setViewportSize({ width: el.clientWidth || 920, height: el.clientHeight || 680 });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [railOpen]);

  // Reset page & check resume prompt on document/target change
  useEffect(() => {
    const initial = Math.max(1, target.pageNumber ?? 1);
    setCurrentPage(initial);
    setPageInput(String(initial));
    setVisibleScrollPage(initial);
    setTotalPages(Math.max(1, doc.totalPages || 1));
    setRotation(0);

    const hasSavedHistory =
      !doc.isDirectFile &&
      historyItem?.lastPage &&
      historyItem.lastPage > 1 &&
      !target.skipResumePrompt &&
      !target.pageNumber &&
      !target.highlightQuery;
    setResumePromptPage(hasSavedHistory ? historyItem.lastPage! : null);
    onActiveLocationChange({ pageNumber: initial });
    if (!doc.isDirectFile) {
      onRecordHistory(doc, { pageNumber: initial });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id, target.pageNumber, target.skipResumePrompt]);

  // Resolve real PDF document using:
  // 1) Desktop direct file byte-range IPC
  // 2) Desktop indexed library byte-range IPC
  // 3) Browser real File ArrayBuffer (when user picked a local PDF file in Browser Preview)
  const canRenderRealPdf = Boolean(
    (isDesktopMode && (!doc.isDemo || doc.isDirectFile)) || doc.sourceFile,
  );

  useEffect(() => {
    if (!canRenderRealPdf) {
      setPdfDoc(null);
      setOutlineItems([]);
      setPdfLoading(false);
      setPdfLoadError(null);
      setIsMissingOnDisk(doc.indexingStatus === 'MISSING' || doc.fileExistsOnDisk === false);
      return;
    }

    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let loadedProxy: pdfjsLib.PDFDocumentProxy | null = null;
    let transport: IpcPdfRangeTransport | null = null;

    const loadPdfDocument = async () => {
      setPdfLoading(true);
      setPdfLoadError(null);
      setOutlineItems([]);
      try {
        if (doc.sourceFile) {
          const buf = await doc.sourceFile.arrayBuffer();
          if (cancelled) return;
          setPdfMetaInfo({ fileSize: doc.sourceFile.size });
          loadingTask = pdfjsLib.getDocument({
            data: new Uint8Array(buf),
          });
        } else if (doc.isDirectFile && doc.absolutePath) {
          const info = await libraryBackendService.getDirectPdfFileInfo(doc.absolutePath);
          if (cancelled) return;
          if (info.absolutePath) {
            onResolvedAbsolutePath?.(info.absolutePath);
          }
          setPdfMetaInfo({ fileSize: info.fileSize });
          setIsMissingOnDisk(false);
          const initialBytes = Math.min(PDF_RANGE_CHUNK_SIZE, info.fileSize);
          const firstChunk =
            initialBytes > 0
              ? (
                  await libraryBackendService.readDirectPdfByteRange(
                    doc.absolutePath,
                    0,
                    initialBytes,
                  )
                ).bytes
              : new Uint8Array(0);
          if (cancelled) return;
          const filePath = doc.absolutePath;
          transport = new IpcPdfRangeTransport(info.fileSize, firstChunk, (off, len) =>
            libraryBackendService.readDirectPdfByteRange(filePath, off, len),
          );
          loadingTask = pdfjsLib.getDocument({
            range: transport,
            rangeChunkSize: PDF_RANGE_CHUNK_SIZE,
            disableAutoFetch: true,
            disableStream: true,
          });
        } else {
          const info = await libraryBackendService.getPdfFileInfo(doc.id);
          if (cancelled) return;
          if (info.absolutePath) {
            onResolvedAbsolutePath?.(info.absolutePath);
          }
          setPdfMetaInfo({ fileSize: info.fileSize });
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
          transport = new IpcPdfRangeTransport(info.fileSize, firstChunk, (off, len) =>
            libraryBackendService.readPdfByteRange(doc.id, off, len),
          );
          loadingTask = pdfjsLib.getDocument({
            range: transport,
            rangeChunkSize: PDF_RANGE_CHUNK_SIZE,
            disableAutoFetch: true,
            disableStream: true,
          });
        }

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

        // Extract Adobe-style PDF Outline & Metadata asynchronously without blocking first paint
        void (async () => {
          try {
            const meta = await proxy.getMetadata();
            if (!cancelled && meta?.info) {
              const infoRec = meta.info as Record<string, unknown>;
              setPdfMetaInfo((prev) => ({
                ...prev,
                title: typeof infoRec.Title === 'string' ? infoRec.Title : undefined,
                author: typeof infoRec.Author === 'string' ? infoRec.Author : undefined,
                producer: typeof infoRec.Producer === 'string' ? infoRec.Producer : undefined,
                pdfVersion:
                  typeof infoRec.PDFFormatVersion === 'string'
                    ? infoRec.PDFFormatVersion
                    : undefined,
              }));
            }
          } catch {
            // Ignore metadata extraction issues
          }

          try {
            const rawOutline = await proxy.getOutline();
            if (cancelled || !rawOutline) return;

            const resolveDestPage = async (
              dest: string | unknown[] | null | undefined,
            ): Promise<number | null> => {
              try {
                let explicitDest: unknown[] | null = null;
                if (typeof dest === 'string') {
                  explicitDest = await proxy.getDestination(dest);
                } else if (Array.isArray(dest)) {
                  explicitDest = dest;
                }
                if (explicitDest && explicitDest[0]) {
                  const idx = await proxy.getPageIndex(
                    explicitDest[0] as Parameters<typeof proxy.getPageIndex>[0],
                  );
                  return idx + 1;
                }
              } catch {
                // Ignore unresolvable dest
              }
              return null;
            };

            let outlineCounter = 0;
            const mapNodes = async (
              nodes: NonNullable<typeof rawOutline>,
            ): Promise<PdfOutlineItem[]> => {
              const out: PdfOutlineItem[] = [];
              for (const node of nodes.slice(0, 120)) {
                outlineCounter += 1;
                const pageNum = await resolveDestPage(
                  node.dest as string | unknown[] | null,
                );
                const children =
                  node.items && node.items.length > 0 ? await mapNodes(node.items) : [];
                out.push({
                  id: `ol-${outlineCounter}`,
                  title: node.title || 'Bagian Tanpa Judul',
                  pageNumber: pageNum,
                  children,
                });
              }
              return out;
            };

            const mapped = await mapNodes(rawOutline);
            if (!cancelled) {
              setOutlineItems(mapped);
            }
          } catch {
            // PDF has no outline
          }
        })();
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

    void loadPdfDocument();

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id, doc.isDemo, doc.isDirectFile, doc.absolutePath, doc.sourceFile, doc.indexingStatus, doc.fileExistsOnDisk, canRenderRealPdf]);

  // Load SQLite/live text for active page panel
  useEffect(() => {
    if (pdfDoc && (!isDesktopMode || doc.isDirectFile || doc.sourceFile)) {
      let cancelled = false;
      void pdfDoc
        .getPage(currentPage)
        .then((page) => page.getTextContent())
        .then((tc) => {
          if (cancelled) return;
          const text = tc.items
            .map((item) => ('str' in item ? item.str : ''))
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
          setActivePageContent({
            pageNumber: currentPage,
            extractionStatus: text ? 'TEXT_OK' : 'NO_TEXT',
            ocrStatus: 'NONE',
            extractedText: text,
            ocrText: '',
          });
        })
        .catch(() => {
          if (!cancelled) setActivePageContent(null);
        });
      return () => {
        cancelled = true;
      };
    }

    if (!isDesktopMode || doc.isDemo) {
      const isIndexed =
        doc.indexingStatus === 'TEXT_AVAILABLE' || doc.indexingStatus === 'COMPLETED';
      const demoPage = doc.pdfPages?.find((p) => p.pageNumber === currentPage) ?? {
        pageNumber: currentPage,
        extractionStatus: isIndexed ? 'TEXT_OK' : 'NO_TEXT',
        ocrStatus: 'NONE',
        extractedText: isIndexed
          ? `Pratinjau halaman ${currentPage} dari ${totalPages} (${doc.title}).`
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
  }, [
    doc.id,
    doc.isDemo,
    doc.isDirectFile,
    doc.sourceFile,
    doc.pdfPages,
    doc.indexingStatus,
    doc.indexingMessage,
    pdfDoc,
    totalPages,
    currentPage,
    isDesktopMode,
  ]);

  // Search within PDF (library SQLite, direct file via PyMuPDF, local File via PDF.js, or Demo)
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

    if (doc.sourceFile && pdfDoc) {
      let cancelled = false;
      const timer = window.setTimeout(() => {
        void (async () => {
          const phrasesLow = parsedQuery.phrases.map((p) => p.toLowerCase());
          const wordsLow = parsedQuery.words.map((w) => w.toLowerCase());
          const allLow = parsedQuery.allTerms.map((t) => t.toLowerCase());
          const hits: PdfInDocMatch[] = [];
          let totalOcc = 0;
          let anyText = false;
          for (let p = 1; p <= pdfDoc.numPages; p += 1) {
            if (cancelled) return;
            const page = await pdfDoc.getPage(p);
            const tc = await page.getTextContent();
            const txt = tc.items
              .map((it) => ('str' in it ? it.str : ''))
              .join(' ')
              .replace(/\s+/g, ' ')
              .trim();
            if (txt) anyText = true;
            else continue;
            const low = txt.toLowerCase();
            if (
              phrasesLow.every((ph) => low.includes(ph)) &&
              wordsLow.every((w) => low.includes(w))
            ) {
              const count = allLow.reduce(
                (s, t) => s + Math.max(0, low.split(t).length - 1),
                0,
              );
              totalOcc += Math.max(1, count);
              const firstPos = Math.max(0, low.indexOf(allLow[0] ?? ''));
              const start = Math.max(0, firstPos - 55);
              const end = Math.min(txt.length, firstPos + 130);
              hits.push({
                pageNumber: p,
                matchCount: Math.max(1, count),
                sourceType: 'TEXT',
                snippet: txt.slice(start, end),
              });
            }
          }
          if (cancelled) return;
          setInDocSearchable(anyText);
          setInDocSearchNotice(
            anyText ? null : 'Berkas PDF ini tidak memiliki layer teks (kemungkinan hasil pindai).',
          );
          setInDocMatches(hits);
          setInDocTotalOccurrences(totalOcc);
          setActiveMatchIndex(0);
        })();
      }, 220);
      return () => {
        cancelled = true;
        window.clearTimeout(timer);
      };
    }

    if (doc.isDirectFile && doc.absolutePath && isDesktopMode) {
      let cancelled = false;
      const filePath = doc.absolutePath;
      const timer = window.setTimeout(() => {
        libraryBackendService
          .searchDirectPdfText(filePath, q)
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
  }, [
    doc.id,
    doc.isDemo,
    doc.isDirectFile,
    doc.absolutePath,
    doc.sourceFile,
    doc.pdfPages,
    pdfDoc,
    inDocQuery,
    parsedQuery,
    isDesktopMode,
  ]);

  // Listen for text selection inside PDF viewport for Selection-to-Note
  useEffect(() => {
    const handleMouseUp = () => {
      if (cursorTool !== 'select') {
        setSelectedQuote('');
        return;
      }
      const sel = window.getSelection();
      const text = sel?.toString().trim().replace(/\s+/g, ' ') ?? '';
      if (
        text.length >= 4 &&
        viewportRef.current &&
        sel?.anchorNode &&
        viewportRef.current.contains(sel.anchorNode)
      ) {
        setSelectedQuote(text.slice(0, 400));
      } else {
        setSelectedQuote('');
      }
    };
    window.addEventListener('mouseup', handleMouseUp);
    return () => window.removeEventListener('mouseup', handleMouseUp);
  }, [cursorTool]);

  const goToPage = useCallback(
    (nextPage: number) => {
      const clamped = Math.max(1, Math.min(totalPages, nextPage));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      setVisibleScrollPage(clamped);
      onActiveLocationChange({ pageNumber: clamped });
      if (!doc.isDirectFile) {
        onRecordHistory(doc, {
          pageNumber: clamped,
          progressPercent: Math.min(100, Math.round((clamped / totalPages) * 100)),
        });
      }

      if (layoutMode === 'scroll' && viewportRef.current) {
        const slot = viewportRef.current.querySelector(`[data-pdf-page="${clamped}"]`);
        if (slot && typeof slot.scrollIntoView === 'function') {
          slot.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    },
    [totalPages, layoutMode, doc, onActiveLocationChange, onRecordHistory],
  );

  // Bounded canvas eviction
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

  // Keyboard shortcuts (Ctrl+F, arrow navigation, zoom +/-)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setRailOpen(true);
        setRailTab('search');
        onFocusInDocSearch?.();
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const step = layoutMode === 'two-page' ? 2 : 1;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        goToPage(currentPage + step);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        goToPage(currentPage - step);
      } else if (e.key === 'Home') {
        e.preventDefault();
        goToPage(1);
      } else if (e.key === 'End') {
        e.preventDefault();
        goToPage(totalPages);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentPage, totalPages, layoutMode, goToPage, onFocusInDocSearch]);

  // Hand-tool pan handlers
  const handleViewportMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (cursorTool !== 'hand' || !viewportRef.current) return;
    setIsDraggingPan(true);
    panOriginRef.current = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: viewportRef.current.scrollLeft,
      scrollTop: viewportRef.current.scrollTop,
    };
  };

  const handleViewportMouseMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!isDraggingPan || !panOriginRef.current || !viewportRef.current) return;
    const dx = e.clientX - panOriginRef.current.x;
    const dy = e.clientY - panOriginRef.current.y;
    viewportRef.current.scrollLeft = panOriginRef.current.scrollLeft - dx;
    viewportRef.current.scrollTop = panOriginRef.current.scrollTop - dy;
  };

  const stopViewportPan = () => {
    setIsDraggingPan(false);
    panOriginRef.current = null;
  };

  const jumpMatch = (delta: number) => {
    if (inDocMatches.length === 0) return;
    const nextIdx = (activeMatchIndex + delta + inDocMatches.length) % inDocMatches.length;
    setActiveMatchIndex(nextIdx);
    goToPage(inDocMatches[nextIdx].pageNumber);
  };

  const handleLayoutModeChange = (nextMode: PdfLayoutMode) => {
    setLayoutMode(nextMode);
    const persistedMode: PdfViewMode = nextMode === 'scroll' ? 'scroll' : 'single';
    if (persistedMode !== readerConfig.pdfViewMode) {
      onUpdateReaderConfig({ pdfViewMode: persistedMode });
    }
  };

  const handleZoomPresetChange = (val: string) => {
    if (val === 'width') {
      onUpdateReaderConfig({ pdfZoomMode: 'width', pdfZoomPercent: 100 });
    } else if (val === 'page') {
      onUpdateReaderConfig({ pdfZoomMode: 'page', pdfZoomPercent: 85 });
    } else {
      const pct = Number(val);
      if (Number.isFinite(pct)) {
        onUpdateReaderConfig({ pdfZoomMode: 'custom', pdfZoomPercent: pct });
      }
    }
  };

  const handlePrintCurrentPage = async () => {
    if (!pdfDoc) {
      window.print();
      return;
    }
    setPrintingPage(true);
    try {
      const page = await pdfDoc.getPage(currentPage);
      const vp = page.getViewport({ scale: 1.8, rotation: (page.rotate + rotation) % 360 });
      const offscreen = window.document.createElement('canvas');
      offscreen.width = Math.floor(vp.width);
      offscreen.height = Math.floor(vp.height);
      await page.render({ canvas: offscreen, viewport: vp }).promise;
      const dataUrl = offscreen.toDataURL('image/png');

      const iframe = window.document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      window.document.body.appendChild(iframe);
      const docWin = iframe.contentWindow;
      const docHtml = iframe.contentDocument;
      if (docHtml && docWin) {
        docHtml.open();
        docHtml.write(
          `<!doctype html><html><head><title>${doc.title} - Halaman ${currentPage}</title>` +
            `<style>@page{margin:0}body{margin:0;display:flex;justify-content:center;align-items:center}img{max-width:100%;height:auto}</style>` +
            `</head><body><img src="${dataUrl}" /></body></html>`,
        );
        docHtml.close();
        iframe.onload = () => {
          docWin.focus();
          docWin.print();
          window.setTimeout(() => iframe.remove(), 1200);
        };
      } else {
        iframe.remove();
      }
      onFeedback(`Menyiapkan cetak halaman ${currentPage}...`);
    } catch {
      onFeedback('Gagal menyiapkan pratinjau cetak halaman PDF.');
    } finally {
      setPrintingPage(false);
    }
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

  const twoPageLeft = layoutMode === 'two-page' ? currentPage : currentPage;
  const twoPageRight =
    layoutMode === 'two-page' && currentPage + 1 <= totalPages ? currentPage + 1 : null;

  const zoomSelectValue =
    zoomMode === 'width' ? 'width' : zoomMode === 'page' ? 'page' : String(zoomPercent);
  const zoomPresets = [50, 75, 100, 125, 150, 200];
  const progressPct = Math.min(100, Math.round((currentPage / Math.max(1, totalPages)) * 100));

  const renderOutlineTree = (nodes: PdfOutlineItem[], depth = 0) => (
    <ul className="space-y-0.5">
      {nodes.map((node) => (
        <li key={node.id}>
          <button
            type="button"
            disabled={node.pageNumber === null}
            onClick={() => {
              if (node.pageNumber !== null) goToPage(node.pageNumber);
            }}
            style={{ paddingLeft: `${10 + Math.min(4, depth) * 12}px` }}
            className={`flex w-full items-center justify-between gap-2 rounded py-1.5 pr-2 text-left text-xs transition-colors ${
              node.pageNumber === currentPage
                ? 'bg-rose-600/20 font-medium text-white'
                : 'text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-50'
            }`}
          >
            <span className="truncate">{node.title}</span>
            {node.pageNumber !== null && (
              <span className="shrink-0 font-mono-data text-[10px] text-slate-400 tabular-nums">
                {node.pageNumber}
              </span>
            )}
          </button>
          {node.children.length > 0 && renderOutlineTree(node.children, depth + 1)}
        </li>
      ))}
    </ul>
  );

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-[#2b303a] text-slate-100">
      {/* Adobe Acrobat-style Left Icon Rail */}
      <div className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-slate-700/80 bg-[#20242c] py-2">
        <button
          type="button"
          onClick={() => {
            if (railOpen && railTab === 'thumbnails') {
              setRailOpen(false);
            } else {
              setRailTab('thumbnails');
              setRailOpen(true);
            }
          }}
          title="Thumbnail Halaman"
          className={`flex h-8 w-8 items-center justify-center rounded transition-colors ${
            railOpen && railTab === 'thumbnails'
              ? 'bg-rose-600 text-white'
              : 'text-slate-400 hover:bg-slate-800 hover:text-white'
          }`}
        >
          <LayoutGrid className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => {
            if (railOpen && railTab === 'outline') {
              setRailOpen(false);
            } else {
              setRailTab('outline');
              setRailOpen(true);
            }
          }}
          title="Daftar Isi PDF (Outline)"
          className={`flex h-8 w-8 items-center justify-center rounded transition-colors ${
            railOpen && railTab === 'outline'
              ? 'bg-rose-600 text-white'
              : 'text-slate-400 hover:bg-slate-800 hover:text-white'
          }`}
        >
          <ListTree className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => {
            if (railOpen && railTab === 'search') {
              setRailOpen(false);
            } else {
              setRailTab('search');
              setRailOpen(true);
            }
          }}
          title="Hasil Pencarian PDF"
          className={`flex h-8 w-8 items-center justify-center rounded transition-colors ${
            railOpen && railTab === 'search'
              ? 'bg-rose-600 text-white'
              : 'text-slate-400 hover:bg-slate-800 hover:text-white'
          }`}
        >
          <Search className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => {
            if (railOpen && railTab === 'text') {
              setRailOpen(false);
            } else {
              setRailTab('text');
              setRailOpen(true);
            }
          }}
          title="Teks & OCR Halaman"
          className={`flex h-8 w-8 items-center justify-center rounded transition-colors ${
            railOpen && railTab === 'text'
              ? 'bg-rose-600 text-white'
              : 'text-slate-400 hover:bg-slate-800 hover:text-white'
          }`}
        >
          <FileText className="h-4 w-4" />
        </button>
      </div>

      {/* Collapsible Left Navigation Drawer */}
      {railOpen && (
        <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-700/80 bg-[#252a34] md:flex">
          <div className="flex items-center justify-between border-b border-slate-700/80 px-3 py-2.5 text-xs font-semibold text-slate-200">
            <span>
              {railTab === 'thumbnails'
                ? `Thumbnail Halaman (${totalPages})`
                : railTab === 'outline'
                  ? 'Daftar Isi PDF'
                  : railTab === 'search'
                    ? 'Cari dalam PDF'
                    : `Teks & OCR (Hal ${currentPage})`}
            </span>
            <button
              type="button"
              onClick={() => setRailOpen(false)}
              className="rounded px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              Tutup
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5">
            {railTab === 'thumbnails' && (
              <div className="space-y-2">
                {Array.from({ length: totalPages }, (_, idx) => idx + 1).map((pageNum) => (
                  <PdfThumbnailTile
                    key={pageNum}
                    pageNumber={pageNum}
                    pdfDoc={pdfDoc}
                    rotation={rotation}
                    active={
                      pageNum === currentPage ||
                      (layoutMode === 'two-page' && pageNum === twoPageRight)
                    }
                    onSelect={goToPage}
                  />
                ))}
              </div>
            )}

            {railTab === 'outline' &&
              (outlineItems.length > 0 ? (
                renderOutlineTree(outlineItems)
              ) : (
                <div className="rounded border border-slate-700/80 bg-slate-900/40 p-3 text-xs leading-relaxed text-slate-400">
                  Dokumen PDF ini tidak menyertakan bookmark/outline internal. Gunakan tab
                  Thumbnail Halaman atau kotak Pencarian untuk menavigasi halaman.
                </div>
              ))}

            {railTab === 'search' && (
              <div className="space-y-3 text-xs">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={inDocQuery}
                    onChange={(e) => onInDocQueryChange(e.target.value)}
                    placeholder="Kata atau frasa di PDF..."
                    className="w-full rounded border border-slate-600 bg-slate-900 py-1.5 pr-2.5 pl-8 text-xs text-white placeholder:text-slate-400 focus:border-rose-500 focus:outline-none"
                  />
                </div>
                {!inDocQuery.trim() ? (
                  <p className="text-slate-400">
                    Ketik kata kunci untuk mencari halaman yang cocok di dokumen ini.
                  </p>
                ) : !inDocSearchable && inDocSearchNotice ? (
                  <div className="rounded border border-amber-500/40 bg-amber-950/40 p-2.5 text-amber-200">
                    {inDocSearchNotice}
                  </div>
                ) : inDocMatches.length === 0 ? (
                  <p className="text-slate-400">
                    Tidak ada hasil untuk &ldquo;{inDocQuery.trim()}&rdquo;.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-slate-300 tabular-nums">
                      <span>
                        {inDocTotalOccurrences} kecocokan ({inDocMatches.length} hal)
                      </span>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => jumpMatch(-1)}
                          className="rounded border border-slate-600 px-1.5 py-0.5 hover:bg-slate-800"
                        >
                          Prev
                        </button>
                        <button
                          type="button"
                          onClick={() => jumpMatch(1)}
                          className="rounded border border-slate-600 px-1.5 py-0.5 hover:bg-slate-800"
                        >
                          Next
                        </button>
                      </div>
                    </div>
                    {inDocMatches.map((m, idx) => (
                      <button
                        key={m.pageNumber}
                        type="button"
                        onClick={() => {
                          setActiveMatchIndex(idx);
                          goToPage(m.pageNumber);
                        }}
                        className={`w-full rounded border p-2 text-left transition-colors ${
                          idx === activeMatchIndex
                            ? 'border-rose-500 bg-rose-600/20 text-white'
                            : 'border-slate-700/80 bg-slate-900/40 text-slate-300 hover:bg-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between font-mono-data text-[11px]">
                          <span className="font-semibold">Halaman {m.pageNumber}</span>
                          <span className="text-slate-400">
                            {m.matchCount}× · {m.sourceType}
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[11px] text-slate-300">
                          <HighlightText text={m.snippet} query={inDocQuery} />
                        </p>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {railTab === 'text' && (
              <div className="space-y-2 text-xs">
                <div className="text-[11px] text-slate-400">
                  Ekstraksi: {activePageContent?.extractionStatus ?? 'NO_TEXT'}
                  {activePageContent?.ocrStatus && activePageContent.ocrStatus !== 'NONE'
                    ? ` · OCR: ${activePageContent.ocrStatus}`
                    : ''}
                </div>
                <div className="rounded border border-slate-700 bg-slate-900/60 p-2.5 leading-relaxed whitespace-pre-wrap text-slate-200">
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
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Main Adobe Reader Workstation Column */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Adobe-Style Secondary Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700/80 bg-[#2b303a] px-3 py-1.5 text-xs">
          {/* Left: Cursor tool + Page navigation */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex items-center rounded border border-slate-700 bg-[#20242c] p-0.5">
              <button
                type="button"
                onClick={() => setCursorTool('select')}
                title="Alat Pilih Teks (Select & Copy)"
                className={`inline-flex items-center gap-1 rounded-xs px-2 py-1 text-[11px] font-medium whitespace-nowrap ${
                  cursorTool === 'select'
                    ? 'bg-rose-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <MousePointer2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Pilih Teks</span>
              </button>
              <button
                type="button"
                onClick={() => setCursorTool('hand')}
                title="Alat Geser Halaman (Hand Tool)"
                className={`inline-flex items-center gap-1 rounded-xs px-2 py-1 text-[11px] font-medium whitespace-nowrap ${
                  cursorTool === 'hand'
                    ? 'bg-rose-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Hand className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Geser</span>
              </button>
            </div>

            <span className="mx-0.5 h-4 w-px bg-slate-700" aria-hidden="true" />

            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => goToPage(1)}
              title="Halaman Pertama"
              className="rounded p-1 text-slate-300 hover:bg-slate-700 hover:text-white disabled:opacity-35"
            >
              <ChevronFirst className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => goToPage(currentPage - (layoutMode === 'two-page' ? 2 : 1))}
              title="Halaman Sebelumnya"
              className="rounded p-1 text-slate-300 hover:bg-slate-700 hover:text-white disabled:opacity-35"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <div className="flex items-center gap-1 font-mono-data text-slate-200 tabular-nums">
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
                className="w-12 rounded border border-slate-600 bg-[#20242c] px-1.5 py-0.5 text-center text-xs text-white focus:border-rose-500 focus:outline-none"
              />
              <span className="text-slate-400">/ {totalPages}</span>
            </div>
            <button
              type="button"
              disabled={currentPage >= totalPages}
              onClick={() => goToPage(currentPage + (layoutMode === 'two-page' ? 2 : 1))}
              title="Halaman Berikutnya"
              className="rounded p-1 text-slate-300 hover:bg-slate-700 hover:text-white disabled:opacity-35"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={currentPage >= totalPages}
              onClick={() => goToPage(totalPages)}
              title="Halaman Terakhir"
              className="rounded p-1 text-slate-300 hover:bg-slate-700 hover:text-white disabled:opacity-35"
            >
              <ChevronLast className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Center: Zoom & Fit */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                onUpdateReaderConfig({
                  pdfZoomMode: 'custom',
                  pdfZoomPercent: Math.max(45, zoomPercent - 15),
                })
              }
              title="Perkecil (Zoom Out)"
              className="rounded border border-slate-700 bg-[#20242c] p-1 text-slate-300 hover:bg-slate-700 hover:text-white"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <select
              aria-label="Tingkat zoom PDF"
              value={zoomSelectValue}
              onChange={(e) => handleZoomPresetChange(e.target.value)}
              className="rounded border border-slate-700 bg-[#20242c] px-2 py-1 font-mono-data text-[11px] text-slate-100 focus:border-rose-500 focus:outline-none"
            >
              <option value="width">Sesuai Lebar</option>
              <option value="page">Satu Halaman Penuh</option>
              {!zoomPresets.includes(zoomPercent) && zoomMode === 'custom' && (
                <option value={String(zoomPercent)}>{zoomPercent}%</option>
              )}
              {zoomPresets.map((pct) => (
                <option key={pct} value={String(pct)}>
                  {pct}%
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                onUpdateReaderConfig({
                  pdfZoomMode: 'custom',
                  pdfZoomPercent: Math.min(250, zoomPercent + 15),
                })
              }
              title="Perbesar (Zoom In)"
              className="rounded border border-slate-700 bg-[#20242c] p-1 text-slate-300 hover:bg-slate-700 hover:text-white"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>

            <span className="mx-0.5 h-4 w-px bg-slate-700" aria-hidden="true" />

            {/* Adobe View Modes: 1 Page, Continuous Scroll, 2 Page Spread */}
            <div className="flex items-center rounded border border-slate-700 bg-[#20242c] p-0.5">
              <button
                type="button"
                onClick={() => handleLayoutModeChange('single')}
                title="Mode 1 Halaman"
                className={`inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                  layoutMode === 'single'
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <FileText className="h-3 w-3" />
                <span className="hidden lg:inline">1 Hal</span>
              </button>
              <button
                type="button"
                onClick={() => handleLayoutModeChange('scroll')}
                title="Gulir Berkelanjutan (Continuous)"
                className={`inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                  layoutMode === 'scroll'
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <ScrollText className="h-3 w-3" />
                <span className="hidden lg:inline">Gulir</span>
              </button>
              <button
                type="button"
                onClick={() => handleLayoutModeChange('two-page')}
                title="2 Halaman Berdampingan"
                className={`inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                  layoutMode === 'two-page'
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Columns2 className="h-3 w-3" />
                <span className="hidden lg:inline">2 Hal</span>
              </button>
            </div>
          </div>

          {/* Right: Rotate, Print, Info */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setRotation((r) => (r + 270) % 360)}
              title="Putar Kiri 90°"
              className="rounded border border-slate-700 bg-[#20242c] p-1 text-slate-300 hover:bg-slate-700 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setRotation((r) => (r + 90) % 360)}
              title="Putar Kanan 90°"
              className="rounded border border-slate-700 bg-[#20242c] p-1 text-slate-300 hover:bg-slate-700 hover:text-white"
            >
              <RotateCw className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              disabled={printingPage}
              onClick={() => void handlePrintCurrentPage()}
              title="Cetak Halaman Aktif"
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-[#20242c] px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              <Printer className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Cetak</span>
            </button>

            <button
              type="button"
              onClick={() => setShowPropertiesModal((s) => !s)}
              title="Properti & Path Asli Dokumen"
              className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
                showPropertiesModal
                  ? 'border-rose-500 bg-rose-600/20 text-white'
                  : 'border-slate-700 bg-[#20242c] text-slate-200 hover:bg-slate-700'
              }`}
            >
              <Info className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Properti</span>
            </button>
          </div>
        </div>

        {/* Document Properties Strip */}
        {showPropertiesModal && (
          <div className="border-b border-slate-700 bg-[#20242c] px-4 py-2.5 text-xs text-slate-200">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>
                  <strong className="text-slate-400">Judul:</strong> {pdfMetaInfo.title || doc.title}
                </span>
                <span>
                  <strong className="text-slate-400">Penulis:</strong>{' '}
                  {pdfMetaInfo.author || doc.author}
                </span>
                <span>
                  <strong className="text-slate-400">Halaman:</strong> {totalPages}
                </span>
                <span>
                  <strong className="text-slate-400">Ukuran:</strong>{' '}
                  {formatBytes(pdfMetaInfo.fileSize ?? doc.fileSizeBytes)}
                </span>
                {pdfMetaInfo.pdfVersion && (
                  <span>
                    <strong className="text-slate-400">PDF:</strong> v{pdfMetaInfo.pdfVersion}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowPropertiesModal(false)}
                className="text-[11px] text-slate-400 hover:text-white"
              >
                Tutup
              </button>
            </div>
            <div className="mt-1 font-mono-data text-[11px] text-slate-400">
              Path Asli: {doc.absolutePath || doc.relativePath}
            </div>
          </div>
        )}

        {/* Resume Last Page Banner */}
        {resumePromptPage && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-800/70 bg-sky-950/70 px-4 py-2 text-xs text-sky-100">
            <span>
              Terakhir dibaca pada <strong>Halaman {resumePromptPage}</strong>. Lanjutkan dari
              posisi tersebut?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  goToPage(resumePromptPage);
                  setResumePromptPage(null);
                }}
                className="rounded bg-sky-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                Lanjutkan Halaman {resumePromptPage}
              </button>
              <button
                type="button"
                onClick={() => setResumePromptPage(null)}
                className="rounded border border-sky-700 px-2.5 py-1 text-xs font-medium text-sky-200 hover:bg-sky-900"
              >
                Tetap di Halaman {currentPage}
              </button>
            </div>
          </div>
        )}

        {/* Contextual Selection-to-Note Action */}
        {selectedQuote && onSaveSelectionAsNote && (
          <div className="flex items-center justify-between gap-3 border-b border-amber-700/60 bg-amber-950/70 px-4 py-1.5 text-xs text-amber-100">
            <span className="truncate">
              Kutipan dipilih: &ldquo;{selectedQuote}&rdquo;
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onSaveSelectionAsNote(selectedQuote, currentPage);
                  setSelectedQuote('');
                }}
                className="inline-flex items-center gap-1 rounded bg-amber-400 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-300"
              >
                <StickyNote className="h-3.5 w-3.5" />
                <span>Simpan Kutipan ke Catatan</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedQuote('')}
                className="text-[11px] text-amber-200 hover:text-white"
              >
                Batal
              </button>
            </div>
          </div>
        )}

        {/* In-PDF Quick Search Feedback */}
        {inDocQuery.trim() && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700 bg-[#252a34] px-4 py-1.5 text-xs text-slate-200">
            {!inDocSearchable && inDocSearchNotice ? (
              <div className="flex items-center gap-2 text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{inDocSearchNotice}</span>
              </div>
            ) : inDocMatches.length === 0 ? (
              <span>
                Tidak ada kecocokan untuk &ldquo;{inDocQuery.trim()}&rdquo; dalam dokumen PDF ini.
              </span>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium tabular-nums text-amber-300">
                  {inDocTotalOccurrences} kecocokan pada {inDocMatches.length} halaman:
                </span>
                {inDocMatches.slice(0, 7).map((m, i) => (
                  <button
                    key={m.pageNumber}
                    type="button"
                    onClick={() => {
                      setActiveMatchIndex(i);
                      goToPage(m.pageNumber);
                    }}
                    className={`rounded-xs px-2 py-0.5 font-mono-data text-[11px] font-medium ${
                      i === activeMatchIndex
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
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
                    className="rounded border border-slate-600 bg-[#20242c] px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                  >
                    Prev Match
                  </button>
                  <button
                    type="button"
                    onClick={() => jumpMatch(1)}
                    className="rounded border border-slate-600 bg-[#20242c] px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                  >
                    Next Match
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => onInDocQueryChange('')}
                className="inline-flex items-center gap-1 rounded border border-slate-600 bg-[#20242c] px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Hapus Sorotan</span>
              </button>
            </div>
          </div>
        )}

        {/* PDF Canvas Viewport (Adobe Acrobat neutral dark desk) */}
        <div
          ref={viewportRef}
          onMouseDown={handleViewportMouseDown}
          onMouseMove={handleViewportMouseMove}
          onMouseUp={stopViewportPan}
          onMouseLeave={stopViewportPan}
          className={`flex-1 overflow-auto bg-[#363c48] p-4 sm:p-6 ${
            cursorTool === 'hand' ? (isDraggingPan ? 'cursor-grabbing' : 'cursor-grab') : ''
          }`}
        >
          {isMissingOnDisk ? (
            <div className="mx-auto max-w-xl rounded-lg border border-rose-500/40 bg-[#20242c] p-6 text-xs text-rose-100 shadow-lg">
              <div className="flex items-center gap-2 font-semibold text-rose-300">
                <AlertTriangle className="h-4 w-4" />
                <span>Berkas PDF Tidak Ditemukan (MISSING)</span>
              </div>
              <p className="mt-2 leading-relaxed text-slate-300">
                Berkas <span className="font-mono-data">{doc.relativePath}</span> tidak lagi
                tersedia pada folder perpustakaan.
              </p>
              {onRelocateDocument && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await onRelocateDocument(doc.id);
                    onFeedback(res.message);
                  }}
                  className="mt-4 inline-flex items-center gap-1.5 rounded border border-rose-400/60 px-3 py-1.5 font-semibold text-rose-200 hover:bg-rose-950/60"
                >
                  <FolderSearch className="h-3.5 w-3.5" />
                  <span>Perbaiki Lokasi File</span>
                </button>
              )}
            </div>
          ) : pdfLoadError ? (
            <div className="mx-auto max-w-xl rounded-lg border border-rose-500/40 bg-[#20242c] p-6 text-xs text-rose-100 shadow-lg">
              <div className="flex items-center gap-2 font-semibold text-rose-300">
                <AlertTriangle className="h-4 w-4" />
                <span>Tidak Dapat Merender PDF</span>
              </div>
              <p className="mt-2 leading-relaxed text-slate-300">{pdfLoadError}</p>
            </div>
          ) : canRenderRealPdf ? (
            pdfLoading ? (
              <div className="flex h-64 items-center justify-center text-xs text-slate-300">
                Memuat dokumen PDF ({doc.fileName})...
              </div>
            ) : pdfDoc ? (
              layoutMode === 'single' ? (
                <PdfPageCanvasSlot
                  pageNumber={currentPage}
                  pdfDoc={pdfDoc}
                  zoomMode={zoomMode}
                  zoomPercent={zoomPercent}
                  rotation={rotation}
                  containerWidth={viewportSize.width}
                  containerHeight={viewportSize.height}
                  shouldRender={true}
                  cursorTool={cursorTool}
                  highlightTerms={parsedQuery.allTerms}
                  onRegisterRender={registerCanvasRender}
                />
              ) : layoutMode === 'two-page' ? (
                <div className="mx-auto flex flex-wrap items-start justify-center gap-4">
                  <PdfPageCanvasSlot
                    pageNumber={twoPageLeft}
                    pdfDoc={pdfDoc}
                    zoomMode={zoomMode}
                    zoomPercent={zoomPercent}
                    rotation={rotation}
                    containerWidth={viewportSize.width}
                    containerHeight={viewportSize.height}
                    shouldRender={true}
                    cursorTool={cursorTool}
                    highlightTerms={parsedQuery.allTerms}
                    spreadCols={twoPageRight ? 2 : 1}
                    onRegisterRender={registerCanvasRender}
                  />
                  {twoPageRight && (
                    <PdfPageCanvasSlot
                      pageNumber={twoPageRight}
                      pdfDoc={pdfDoc}
                      zoomMode={zoomMode}
                      zoomPercent={zoomPercent}
                      rotation={rotation}
                      containerWidth={viewportSize.width}
                      containerHeight={viewportSize.height}
                      shouldRender={true}
                      cursorTool={cursorTool}
                      highlightTerms={parsedQuery.allTerms}
                      spreadCols={2}
                      onRegisterRender={registerCanvasRender}
                    />
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  {Array.from({ length: totalPages }, (_, idx) => idx + 1).map((pageNum) => (
                    <PdfPageCanvasSlot
                      key={pageNum}
                      pageNumber={pageNum}
                      pdfDoc={pdfDoc}
                      zoomMode={zoomMode}
                      zoomPercent={zoomPercent}
                      rotation={rotation}
                      containerWidth={viewportSize.width}
                      containerHeight={viewportSize.height}
                      shouldRender={scrollVisibleWindow.has(pageNum)}
                      cursorTool={cursorTool}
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
            /* Browser Preview Fallback Sheet for built-in DEMO docs */
            <div
              className="mx-auto rounded-xs border border-slate-600 bg-white p-8 shadow-2xl transition-transform"
              style={{
                maxWidth:
                  zoomMode === 'width'
                    ? '820px'
                    : zoomMode === 'page'
                      ? '640px'
                      : `${Math.round(7.4 * zoomPercent)}px`,
                transform: rotation ? `rotate(${rotation}deg)` : undefined,
              }}
            >
              <div className="flex items-center justify-between border-b border-slate-200 pb-3 text-xs text-slate-500">
                <span className="font-mono-data">{doc.fileName}</span>
                <span className="font-mono-data tabular-nums">
                  Halaman {currentPage} / {totalPages}
                </span>
              </div>
              <div className="mt-6 space-y-4 font-serif-reader text-base leading-relaxed text-slate-800">
                {(doc.indexingStatus === 'LIKELY_SCANNED' ||
                  doc.indexingStatus === 'OCR_PENDING') &&
                !activePageContent?.ocrText ? (
                  <div className="rounded-md border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
                    <div className="flex items-center gap-2 font-semibold">
                      <BookOpen className="h-4 w-4" />
                      <span>Dokumen PDF Hasil Pindai (Menunggu OCR Offline)</span>
                    </div>
                    <p className="mt-2 text-xs leading-relaxed">
                      Klik tombol <strong>&ldquo;Buka File...&rdquo;</strong> di atas untuk membuka
                      file <code>.pdf</code> nyata dari komputer Anda langsung di Reader ini, atau
                      jalankan versi Desktop Windows untuk mengakses koleksi folder perpustakaan.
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

        {/* Bottom Adobe Reader Status Bar */}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-700/80 bg-[#20242c] px-4 py-1.5 text-[11px] text-slate-300">
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 font-semibold text-rose-400">PDF</span>
            <span className="truncate font-mono-data text-slate-400">
              {doc.absolutePath || doc.relativePath}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-3 font-mono-data tabular-nums text-slate-300">
            <span>
              Hal {currentPage}/{totalPages} ({progressPct}%)
            </span>
            <span>
              {zoomMode === 'width'
                ? 'Fit Width'
                : zoomMode === 'page'
                  ? 'Fit Page'
                  : `${zoomPercent}%`}
            </span>
            {rotation !== 0 && <span>Rotasi {rotation}°</span>}
          </div>
        </footer>
      </div>
    </div>
  );
}
