import DOMPurify from 'dompurify';
import {
  AlertTriangle,
  BookOpen,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Columns2,
  FolderSearch,
  Info,
  ListTree,
  Printer,
  RotateCcw,
  ScrollText,
  Search,
  SlidersHorizontal,
  StickyNote,
} from 'lucide-react';
import { MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HighlightText } from '../components/HighlightText';
import { ParsedBrowserEpub, parseLocalEpubFile } from '../services/clientEpubParser';
import { formatBytes } from '../services/formatters';
import { libraryBackendService } from '../services/libraryBackendService';
import { parseSearchTerms } from '../services/searchService';
import {
  EpubChapterPayload,
  EpubInDocMatch,
  EpubMetadataResponse,
  LibraryDocument,
  ReaderFontFamily,
  ReaderMode,
  ReaderSettingsConfig,
  ReaderTarget,
  ReaderTheme,
  ReaderWidth,
  ReadingHistoryItem,
} from '../types/library';
import { ActiveLocationSnapshot } from './ReaderNotesBookmarksDrawer';

type EpubRailTab = 'toc' | 'search' | 'info';

interface EpubReaderPaneProps {
  document: LibraryDocument;
  isDesktopMode: boolean;
  target: ReaderTarget;
  readerConfig: ReaderSettingsConfig;
  hasOverride: boolean;
  historyItem?: ReadingHistoryItem;
  inDocQuery: string;
  onInDocQueryChange: (q: string) => void;
  onActiveLocationChange: (loc: ActiveLocationSnapshot) => void;
  onRecordHistory: (
    doc: LibraryDocument,
    details: {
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
  onSaveReaderSettings: (
    patch: Partial<ReaderSettingsConfig>,
    scope: 'global' | 'document',
  ) => void;
  onResetDocumentSettings: () => void;
  onRelocateDocument?: (documentId: string) => Promise<{ ok: boolean; message: string }>;
  onFeedback: (msg: string) => void;
  onResolvedAbsolutePath?: (absPath: string) => void;
  onSaveSelectionAsNote?: (quotedText: string, chapterTitle?: string) => void;
}

function sanitizeChapterHtmlClient(rawHtml: string): string {
  return DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      'script',
      'style',
      'iframe',
      'object',
      'embed',
      'form',
      'input',
      'button',
      'textarea',
      'select',
      'meta',
      'link',
      'base',
      'svg',
      'math',
    ],
    FORBID_ATTR: [
      'style',
      'onerror',
      'onload',
      'onclick',
      'onmouseover',
      'onfocus',
      'srcset',
      'action',
      'formaction',
    ],
    ALLOW_DATA_ATTR: true,
  });
}

function applyTextHighlightsToDom(container: HTMLElement, terms: string[]): HTMLElement | null {
  const existing = container.querySelectorAll('mark.uol-search-hit');
  existing.forEach((mark) => {
    const parent = mark.parentNode;
    if (parent) {
      parent.replaceChild(document.createTextNode(mark.textContent ?? ''), mark);
      parent.normalize();
    }
  });

  if (terms.length === 0) return null;
  const escaped = terms
    .filter((t) => t.trim().length > 0)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (escaped.length === 0) return null;

  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let node: Node | null = walker.nextNode();
  while (node) {
    if (
      node.nodeValue &&
      node.nodeValue.trim().length > 0 &&
      node.parentElement &&
      !node.parentElement.closest('script, style, mark')
    ) {
      textNodes.push(node as Text);
    }
    node = walker.nextNode();
  }

  let firstMark: HTMLElement | null = null;
  for (const textNode of textNodes) {
    const val = textNode.nodeValue ?? '';
    regex.lastIndex = 0;
    if (!regex.test(val)) continue;
    regex.lastIndex = 0;

    const frag = document.createDocumentFragment();
    let lastIdx = 0;
    let match: RegExpExecArray | null = regex.exec(val);
    while (match) {
      if (match.index > lastIdx) {
        frag.appendChild(document.createTextNode(val.slice(lastIdx, match.index)));
      }
      const mark = document.createElement('mark');
      mark.className = 'uol-search-hit';
      mark.textContent = match[0];
      if (!firstMark) firstMark = mark;
      frag.appendChild(mark);
      lastIdx = match.index + match[0].length;
      match = regex.exec(val);
    }
    if (lastIdx < val.length) {
      frag.appendChild(document.createTextNode(val.slice(lastIdx)));
    }
    textNode.parentNode?.replaceChild(frag, textNode);
  }
  return firstMark;
}

export function EpubReaderPane({
  document: doc,
  isDesktopMode,
  target,
  readerConfig,
  hasOverride,
  historyItem,
  inDocQuery,
  onInDocQueryChange,
  onActiveLocationChange,
  onRecordHistory,
  onSaveReaderSettings,
  onResetDocumentSettings,
  onRelocateDocument,
  onFeedback,
  onResolvedAbsolutePath,
  onSaveSelectionAsNote,
}: EpubReaderPaneProps) {
  const [metadata, setMetadata] = useState<EpubMetadataResponse | null>(null);
  const [activeChapter, setActiveChapter] = useState<EpubChapterPayload | null>(null);
  const [pendingAnchorId, setPendingAnchorId] = useState<string | null>(target.anchorId ?? null);
  const [pendingExcerpt, setPendingExcerpt] = useState<string | null>(target.excerpt ?? null);
  const [pendingCfi, setPendingCfi] = useState<string | null>(target.cfiLocator ?? null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Adobe-style left rail & typography popover
  const [railOpen, setRailOpen] = useState(true);
  const [railTab, setRailTab] = useState<EpubRailTab>('toc');
  const [typographyOpen, setTypographyOpen] = useState(false);
  const [settingsScope, setSettingsScope] = useState<'global' | 'document'>(
    hasOverride ? 'document' : 'global',
  );
  const [resumePrompt, setResumePrompt] = useState<ReadingHistoryItem | null>(null);
  const [externalNotice, setExternalNotice] = useState<string | null>(null);
  const [selectedQuote, setSelectedQuote] = useState('');
  const [printingChapter, setPrintingChapter] = useState(false);

  // In-EPUB search across chapters
  const [inDocMatches, setInDocMatches] = useState<EpubInDocMatch[]>([]);
  const [inDocTotalOcc, setInDocTotalOcc] = useState(0);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);

  // Paginated column navigation within single chapter
  const [pageCol, setPageCol] = useState(1);
  const [totalPageCols, setTotalPageCols] = useState(1);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const objectUrlsRef = useRef<string[]>([]);
  const browserEpubRef = useRef<ParsedBrowserEpub | null>(null);

  const parsedQuery = useMemo(() => parseSearchTerms(inDocQuery), [inDocQuery]);
  const isDirectDesktop = Boolean(doc.isDirectFile && doc.absolutePath && isDesktopMode);
  const isDirectBrowserFile = Boolean(doc.sourceFile);

  useEffect(() => {
    setSettingsScope(hasOverride ? 'document' : 'global');
  }, [hasOverride, doc.id]);

  const revokeAllObjectUrls = useCallback(() => {
    for (const url of objectUrlsRef.current) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore
      }
    }
    objectUrlsRef.current = [];
  }, []);

  // Capture text selection for "Simpan Kutipan ke Catatan"
  useEffect(() => {
    const handleMouseUp = () => {
      const sel = window.getSelection()?.toString().trim() ?? '';
      if (sel.length >= 4 && sel.length <= 800 && contentRef.current) {
        const anchorNode = window.getSelection()?.anchorNode;
        if (anchorNode && contentRef.current.contains(anchorNode)) {
          setSelectedQuote(sel);
        }
      }
    };
    document.addEventListener('mouseup', handleMouseUp);
    return () => document.removeEventListener('mouseup', handleMouseUp);
  }, []);

  // Load EPUB metadata + cover + TOC + initial chapter from:
  // (1) Browser local File object, (2) Desktop Direct Real Path, (3) Desktop Library DB, or (4) Demo
  useEffect(() => {
    revokeAllObjectUrls();
    browserEpubRef.current = null;
    setLoadError(null);
    setSelectedQuote('');

    const hasResume =
      !doc.isDirectFile &&
      historyItem &&
      (historyItem.lastChapterId || historyItem.lastSectionIdentifier || historyItem.lastExcerpt) &&
      !target.skipResumePrompt &&
      !target.chapterId &&
      !target.sectionIdentifier &&
      !target.highlightQuery;
    setResumePrompt(hasResume ? historyItem! : null);

    // 1. Browser local File EPUB via client ZIP/OPF parser
    if (doc.sourceFile) {
      let cancelled = false;
      setLoading(true);
      void parseLocalEpubFile(doc.sourceFile, doc.id)
        .then(async (parsed) => {
          if (cancelled) return;
          browserEpubRef.current = parsed;
          setMetadata(parsed.metadata);
          if (parsed.metadata.error) {
            setLoadError(parsed.metadata.error);
            setActiveChapter(null);
            setLoading(false);
            return;
          }
          const payload = await parsed.loadChapter({
            chapterId: target.chapterId ?? parsed.metadata.chapters[0]?.id,
            sectionIdentifier: target.sectionIdentifier,
          });
          if (cancelled) return;
          setActiveChapter(payload);
          setPendingAnchorId(target.anchorId ?? null);
          setPendingExcerpt(target.excerpt ?? null);
          setPendingCfi(target.cfiLocator ?? null);
          onActiveLocationChange({
            chapterId: payload.chapterId,
            chapterTitle: payload.title,
            sectionIdentifier: payload.sectionIdentifier,
            anchorId: target.anchorId,
            cfiLocator: target.cfiLocator ?? payload.cfiBase,
            excerpt: target.excerpt,
          });
          setLoading(false);
        })
        .catch((err) => {
          if (cancelled) return;
          setLoadError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        });
      return () => {
        cancelled = true;
        revokeAllObjectUrls();
      };
    }

    // 2. Demo fallback in Browser Preview when no real File was chosen
    if (!isDesktopMode || doc.isDemo) {
      const demoChapters = doc.epubChapters ?? [];
      const demoMeta: EpubMetadataResponse = {
        documentId: doc.id,
        title: doc.title,
        author: doc.author,
        relativePath: doc.relativePath,
        absolutePath: doc.absolutePath ?? null,
        fileExistsOnDisk: doc.indexingStatus !== 'MISSING' && doc.fileExistsOnDisk !== false,
        error: doc.indexingStatus === 'DRM_PROTECTED' ? doc.indexingMessage : null,
        coverDataUrl: null,
        chapters: demoChapters.map((c, idx) => ({
          id: c.id,
          title: c.title,
          subchapterTitle: c.subchapterTitle ?? null,
          sectionOrder: c.order,
          sectionIdentifier: c.sectionIdentifier,
          spineIndex: idx + 1,
        })),
        toc: demoChapters.map((c) => ({
          label: c.title,
          sectionIdentifier: c.sectionIdentifier,
          anchorId: null,
          depth: 0,
          chapterId: c.id,
        })),
      };
      setMetadata(demoMeta);
      if (demoMeta.error) {
        setLoadError(demoMeta.error);
        setActiveChapter(null);
        return;
      }
      const chosen =
        demoChapters.find(
          (c) =>
            (target.chapterId && c.id === target.chapterId) ||
            (target.sectionIdentifier && c.sectionIdentifier === target.sectionIdentifier),
        ) ?? demoChapters[0];
      if (chosen) {
        const chPayload: EpubChapterPayload = {
          documentId: doc.id,
          chapterId: chosen.id,
          title: chosen.title,
          subchapterTitle: chosen.subchapterTitle ?? null,
          sectionOrder: chosen.order,
          sectionIdentifier: chosen.sectionIdentifier,
          spineIndex: chosen.order,
          cfiBase: `epubcfi(/6/${chosen.order * 2}!/4)`,
          anchors: [],
          htmlContent: chosen.htmlContent,
          plainText: chosen.plainText,
        };
        setActiveChapter(chPayload);
        onActiveLocationChange({
          chapterId: chPayload.chapterId,
          chapterTitle: chPayload.title,
          sectionIdentifier: chPayload.sectionIdentifier,
          anchorId: target.anchorId,
          cfiLocator: target.cfiLocator ?? chPayload.cfiBase,
          excerpt: target.excerpt,
        });
        if (!doc.isDirectFile) {
          onRecordHistory(doc, {
            chapterId: chPayload.chapterId,
            chapterTitle: chPayload.title,
            sectionIdentifier: chPayload.sectionIdentifier,
            anchorId: target.anchorId,
            cfiLocator: target.cfiLocator ?? chPayload.cfiBase,
          });
        }
      }
      return;
    }

    // 3. Desktop Mode: either direct real path on disk OR library database doc ID
    let cancelled = false;
    setLoading(true);
    const metaPromise = isDirectDesktop
      ? libraryBackendService.getDirectEpubMetadataAndToc(doc.absolutePath!)
      : libraryBackendService.getEpubMetadataAndToc(doc.id);

    metaPromise
      .then(async (meta) => {
        if (cancelled) return;
        setMetadata(meta);
        if (meta.absolutePath && onResolvedAbsolutePath) {
          onResolvedAbsolutePath(meta.absolutePath);
        }
        if (!meta.fileExistsOnDisk || meta.error) {
          setLoadError(meta.error || 'Berkas EPUB tidak tersedia di disk.');
          setLoading(false);
          return;
        }
        const initialChapterId = target.chapterId ?? meta.chapters[0]?.id;
        const payload = isDirectDesktop
          ? await libraryBackendService.getDirectEpubChapterContent(doc.absolutePath!, {
              chapterId: initialChapterId,
              sectionIdentifier: target.sectionIdentifier,
            })
          : await libraryBackendService.getEpubChapterContent(doc.id, {
              chapterId: initialChapterId,
              sectionIdentifier: target.sectionIdentifier,
            });
        if (cancelled) return;
        setActiveChapter(payload);
        setPendingAnchorId(target.anchorId ?? null);
        setPendingExcerpt(target.excerpt ?? null);
        setPendingCfi(target.cfiLocator ?? null);
        onActiveLocationChange({
          chapterId: payload.chapterId,
          chapterTitle: payload.title,
          sectionIdentifier: payload.sectionIdentifier,
          anchorId: target.anchorId,
          cfiLocator: target.cfiLocator ?? payload.cfiBase,
          excerpt: target.excerpt,
        });
        if (!doc.isDirectFile) {
          onRecordHistory(doc, {
            chapterId: payload.chapterId,
            chapterTitle: payload.title,
            sectionIdentifier: payload.sectionIdentifier,
            anchorId: target.anchorId,
            cfiLocator: target.cfiLocator ?? payload.cfiBase,
          });
        }
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });

    return () => {
      cancelled = true;
      revokeAllObjectUrls();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    doc.id,
    doc.absolutePath,
    doc.sourceFile,
    isDesktopMode,
    target.chapterId,
    target.sectionIdentifier,
  ]);

  const loadChapter = useCallback(
    async (opts: {
      chapterId?: string;
      sectionIdentifier?: string;
      anchorId?: string | null;
      excerpt?: string | null;
      cfiLocator?: string | null;
    }) => {
      revokeAllObjectUrls();
      setExternalNotice(null);
      setPendingAnchorId(opts.anchorId ?? null);
      setPendingExcerpt(opts.excerpt ?? null);
      setPendingCfi(opts.cfiLocator ?? null);
      setPageCol(1);
      setSelectedQuote('');

      if (doc.sourceFile && browserEpubRef.current) {
        setLoading(true);
        try {
          const nextPayload = await browserEpubRef.current.loadChapter({
            chapterId: opts.chapterId,
            sectionIdentifier: opts.sectionIdentifier,
          });
          setActiveChapter(nextPayload);
          onActiveLocationChange({
            chapterId: nextPayload.chapterId,
            chapterTitle: nextPayload.title,
            sectionIdentifier: nextPayload.sectionIdentifier,
            anchorId: opts.anchorId ?? undefined,
            cfiLocator: opts.cfiLocator ?? nextPayload.cfiBase,
          });
        } catch (err) {
          setLoadError(err instanceof Error ? err.message : String(err));
        } finally {
          setLoading(false);
        }
        return;
      }

      if (!isDesktopMode || doc.isDemo) {
        const list = doc.epubChapters ?? [];
        const match =
          list.find(
            (c) =>
              (opts.chapterId && c.id === opts.chapterId) ||
              (opts.sectionIdentifier && c.sectionIdentifier === opts.sectionIdentifier),
          ) ?? list[0];
        if (!match) return;
        const nextPayload: EpubChapterPayload = {
          documentId: doc.id,
          chapterId: match.id,
          title: match.title,
          subchapterTitle: match.subchapterTitle ?? null,
          sectionOrder: match.order,
          sectionIdentifier: match.sectionIdentifier,
          spineIndex: match.order,
          cfiBase: `epubcfi(/6/${match.order * 2}!/4)`,
          anchors: [],
          htmlContent: match.htmlContent,
          plainText: match.plainText,
        };
        setActiveChapter(nextPayload);
        onActiveLocationChange({
          chapterId: nextPayload.chapterId,
          chapterTitle: nextPayload.title,
          sectionIdentifier: nextPayload.sectionIdentifier,
          anchorId: opts.anchorId ?? undefined,
          cfiLocator: opts.cfiLocator ?? nextPayload.cfiBase,
        });
        if (!doc.isDirectFile) {
          onRecordHistory(doc, {
            chapterId: nextPayload.chapterId,
            chapterTitle: nextPayload.title,
            sectionIdentifier: nextPayload.sectionIdentifier,
            anchorId: opts.anchorId ?? undefined,
            cfiLocator: opts.cfiLocator ?? nextPayload.cfiBase,
          });
        }
        return;
      }

      setLoading(true);
      try {
        const nextPayload =
          doc.isDirectFile && doc.absolutePath
            ? await libraryBackendService.getDirectEpubChapterContent(doc.absolutePath, {
                chapterId: opts.chapterId,
                sectionIdentifier: opts.sectionIdentifier,
              })
            : await libraryBackendService.getEpubChapterContent(doc.id, {
                chapterId: opts.chapterId,
                sectionIdentifier: opts.sectionIdentifier,
              });
        setActiveChapter(nextPayload);
        const totalChapters = Math.max(1, metadata?.chapters.length ?? 1);
        const idx =
          metadata?.chapters.findIndex((c) => c.id === nextPayload.chapterId) ?? 0;
        const pct = Math.min(100, Math.round(((Math.max(0, idx) + 1) / totalChapters) * 100));
        onActiveLocationChange({
          chapterId: nextPayload.chapterId,
          chapterTitle: nextPayload.title,
          sectionIdentifier: nextPayload.sectionIdentifier,
          anchorId: opts.anchorId ?? undefined,
          cfiLocator: opts.cfiLocator ?? nextPayload.cfiBase,
        });
        if (!doc.isDirectFile) {
          onRecordHistory(doc, {
            chapterId: nextPayload.chapterId,
            chapterTitle: nextPayload.title,
            sectionIdentifier: nextPayload.sectionIdentifier,
            anchorId: opts.anchorId ?? undefined,
            cfiLocator: opts.cfiLocator ?? nextPayload.cfiBase,
            progressPercent: pct,
          });
        }
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [
      doc,
      isDesktopMode,
      metadata,
      onActiveLocationChange,
      onRecordHistory,
      revokeAllObjectUrls,
    ],
  );

  // Double-sanitized HTML rendered safely
  const sanitizedChapterHtml = useMemo(() => {
    if (!activeChapter) return '';
    return sanitizeChapterHtmlClient(activeChapter.htmlContent);
  }, [activeChapter]);

  // Lazy load EPUB internal images, apply search highlights, & relocate anchor/CFI/excerpt
  useEffect(() => {
    const container = contentRef.current;
    if (!container || !activeChapter) return;

    container.innerHTML = sanitizedChapterHtml;

    let imgObserver: IntersectionObserver | null = null;
    const canLazyLoadImages =
      (isDesktopMode && !doc.isDemo) || Boolean(doc.sourceFile && browserEpubRef.current);

    if (canLazyLoadImages) {
      const imgs = Array.from(container.querySelectorAll<HTMLImageElement>('img[data-epub-src]'));
      if (imgs.length > 0) {
        imgObserver = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              const img = entry.target as HTMLImageElement;
              const memberPath = img.getAttribute('data-epub-src');
              if (!memberPath || img.dataset.loaded === '1') continue;
              img.dataset.loaded = '1';
              imgObserver?.unobserve(img);

              const fetchBlob =
                doc.sourceFile && browserEpubRef.current
                  ? browserEpubRef.current.getResourceBlob(memberPath)
                  : doc.isDirectFile && doc.absolutePath
                    ? libraryBackendService.getDirectEpubResourceBlob(doc.absolutePath, memberPath)
                    : libraryBackendService.getEpubResourceBlob(doc.id, memberPath);

              void fetchBlob
                .then(({ blob }) => {
                  const objUrl = URL.createObjectURL(blob);
                  objectUrlsRef.current.push(objUrl);
                  img.src = objUrl;
                })
                .catch(() => {
                  img.alt = img.alt || 'Gambar EPUB tidak dapat dimuat';
                });
            }
          },
          { rootMargin: '180px' },
        );
        imgs.forEach((img) => imgObserver?.observe(img));
      }
    }

    const firstMark = applyTextHighlightsToDom(container, parsedQuery.allTerms);

    const relocateTimer = window.setTimeout(() => {
      if (pendingAnchorId) {
        const el = container.querySelector<HTMLElement>(`[id="${CSS.escape(pendingAnchorId)}"]`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          el.classList.add('uol-epub-anchor-flash');
          window.setTimeout(() => el.classList.remove('uol-epub-anchor-flash'), 1600);
          return;
        }
      }
      if (pendingCfi) {
        const paraMatch = /\/4\/(\d+)/.exec(pendingCfi);
        if (paraMatch) {
          const pIdx = Math.max(0, Number(paraMatch[1]) - 1);
          const blocks = container.querySelectorAll('p, h1, h2, h3, h4, blockquote, table');
          const targetEl = blocks[pIdx];
          if (targetEl && typeof targetEl.scrollIntoView === 'function') {
            targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
          }
        }
      }
      if (pendingExcerpt) {
        const snippetNeedle = pendingExcerpt.slice(0, 48).toLowerCase();
        const blocks = Array.from(
          container.querySelectorAll<HTMLElement>('p, h1, h2, h3, blockquote'),
        );
        const matchedBlock = blocks.find((b) =>
          (b.textContent ?? '').toLowerCase().includes(snippetNeedle),
        );
        if (matchedBlock) {
          matchedBlock.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return;
        }
      }
      if (firstMark && typeof firstMark.scrollIntoView === 'function') {
        firstMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
        scrollContainerRef.current.scrollLeft = 0;
      }
    }, 60);

    return () => {
      window.clearTimeout(relocateTimer);
      imgObserver?.disconnect();
    };
  }, [
    doc.id,
    doc.isDemo,
    doc.isDirectFile,
    doc.absolutePath,
    doc.sourceFile,
    isDesktopMode,
    activeChapter,
    sanitizedChapterHtml,
    parsedQuery.allTerms,
    pendingAnchorId,
    pendingExcerpt,
    pendingCfi,
  ]);

  // Measure Paginated Columns when readingMode === 'paginated'
  useEffect(() => {
    const scroller = scrollContainerRef.current;
    if (!scroller || readerConfig.readingMode !== 'paginated') {
      setPageCol(1);
      setTotalPageCols(1);
      return;
    }
    const calcCols = () => {
      const w = scroller.clientWidth || 1;
      const total = Math.max(1, Math.ceil(scroller.scrollWidth / w));
      setTotalPageCols(total);
      setPageCol((prev) => Math.min(prev, total));
    };
    const t = window.setTimeout(calcCols, 90);
    window.addEventListener('resize', calcCols);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('resize', calcCols);
    };
  }, [
    sanitizedChapterHtml,
    readerConfig.readingMode,
    readerConfig.fontSize,
    readerConfig.lineHeight,
    readerConfig.readingWidth,
    readerConfig.pageMargin,
    railOpen,
  ]);

  // Track stable reading position on scroll
  useEffect(() => {
    const scroller = scrollContainerRef.current;
    if (!scroller || !activeChapter) return;
    let timer: number | null = null;
    const handleScroll = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const container = contentRef.current;
        if (!container) return;
        const scrollerTop = scroller.getBoundingClientRect().top;
        const blocks = Array.from(
          container.querySelectorAll<HTMLElement>('h1, h2, h3, h4, p, blockquote, [id]'),
        );
        let nearestIdx = 0;
        let nearestEl: HTMLElement | null = null;
        for (let i = 0; i < blocks.length; i += 1) {
          const rect = blocks[i].getBoundingClientRect();
          if (rect.bottom >= scrollerTop + 8) {
            nearestIdx = i;
            nearestEl = blocks[i];
            break;
          }
        }
        const anchorId =
          nearestEl?.id || nearestEl?.closest<HTMLElement>('[id]')?.id || undefined;
        const excerpt = (nearestEl?.textContent ?? '')
          .trim()
          .replace(/\s+/g, ' ')
          .slice(0, 96);
        const cfiLocator = `${activeChapter.cfiBase}/${nearestIdx + 1}`;

        const totalChapters = Math.max(1, metadata?.chapters.length ?? 1);
        const chIdx = Math.max(
          0,
          metadata?.chapters.findIndex((c) => c.id === activeChapter.chapterId) ?? 0,
        );
        const pct = Math.min(100, Math.round(((chIdx + 1) / totalChapters) * 100));

        onActiveLocationChange({
          chapterId: activeChapter.chapterId,
          chapterTitle: activeChapter.title,
          sectionIdentifier: activeChapter.sectionIdentifier,
          anchorId,
          cfiLocator,
          excerpt: excerpt || undefined,
        });
        if (!doc.isDirectFile) {
          onRecordHistory(doc, {
            chapterId: activeChapter.chapterId,
            chapterTitle: activeChapter.title,
            sectionIdentifier: activeChapter.sectionIdentifier,
            anchorId,
            cfiLocator,
            excerpt: excerpt || undefined,
            scrollPosition: scroller.scrollTop,
            progressPercent: pct,
          });
        }
      }, 320);
    };
    scroller.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      scroller.removeEventListener('scroll', handleScroll);
    };
  }, [activeChapter, doc, metadata, onActiveLocationChange, onRecordHistory]);

  // Search within EPUB across chapters
  useEffect(() => {
    const q = inDocQuery.trim();
    if (!q || parsedQuery.allTerms.length === 0) {
      setInDocMatches([]);
      setInDocTotalOcc(0);
      setActiveMatchIdx(0);
      return;
    }

    if (doc.sourceFile && browserEpubRef.current) {
      let cancelled = false;
      const timer = window.setTimeout(() => {
        void browserEpubRef.current
          ?.searchText(q)
          .then((res) => {
            if (cancelled) return;
            setInDocMatches(res.matches);
            setInDocTotalOcc(res.totalOccurrences);
            setActiveMatchIdx(0);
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
      const phrasesLow = parsedQuery.phrases.map((p) => p.toLowerCase());
      const wordsLow = parsedQuery.words.map((w) => w.toLowerCase());
      const allLow = parsedQuery.allTerms.map((t) => t.toLowerCase());
      const hits: EpubInDocMatch[] = [];
      let total = 0;
      for (const ch of doc.epubChapters ?? []) {
        const combined = `${ch.title} ${ch.subchapterTitle ?? ''} ${ch.plainText}`;
        const low = combined.toLowerCase();
        if (
          phrasesLow.every((ph) => low.includes(ph)) &&
          wordsLow.every((w) => low.includes(w))
        ) {
          const count = allLow.reduce(
            (s, t) => s + Math.max(0, low.split(t).length - 1),
            0,
          );
          total += Math.max(1, count);
          hits.push({
            chapterId: ch.id,
            title: ch.title,
            subchapterTitle: ch.subchapterTitle ?? null,
            sectionIdentifier: ch.sectionIdentifier,
            matchCount: Math.max(1, count),
            snippet: ch.plainText.slice(0, 120),
          });
        }
      }
      setInDocMatches(hits);
      setInDocTotalOcc(total);
      setActiveMatchIdx(0);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      const searchPromise =
        doc.isDirectFile && doc.absolutePath
          ? libraryBackendService.searchDirectEpubText(doc.absolutePath, q)
          : libraryBackendService.searchWithinEpub(doc.id, q);

      searchPromise
        .then((res) => {
          if (cancelled) return;
          setInDocMatches(res.matches);
          setInDocTotalOcc(res.totalOccurrences);
          setActiveMatchIdx(0);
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
    doc.epubChapters,
    inDocQuery,
    parsedQuery,
    isDesktopMode,
  ]);

  // Intercept clicks on internal/external links inside rendered EPUB chapter
  const handleChapterClick = (e: MouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement | null)?.closest('a');
    if (!anchor) return;
    e.preventDefault();

    const blockedExternal = anchor.getAttribute('data-external-blocked');
    const hrefAttr = anchor.getAttribute('href') || '';
    if (
      blockedExternal === 'true' ||
      /^https?:\/\//i.test(hrefAttr) ||
      /^javascript:/i.test(hrefAttr)
    ) {
      setExternalNotice(
        'Tautan eksternal atau skrip dinonaktifkan karena pembaca bekerja 100% offline dan aman.',
      );
      window.setTimeout(() => setExternalNotice(null), 3500);
      return;
    }

    const internalTargetSection = anchor.getAttribute('data-epub-href');
    const internalTargetAnchor = anchor.getAttribute('data-epub-anchor');

    if (internalTargetSection) {
      void loadChapter({
        sectionIdentifier: internalTargetSection,
        anchorId: internalTargetAnchor,
      });
      return;
    }

    const hashId =
      internalTargetAnchor || (hrefAttr.startsWith('#') ? hrefAttr.slice(1) : '');
    if (hashId && contentRef.current) {
      const targetEl = contentRef.current.querySelector<HTMLElement>(
        `[id="${CSS.escape(hashId)}"]`,
      );
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        targetEl.classList.add('uol-epub-anchor-flash');
        window.setTimeout(() => targetEl.classList.remove('uol-epub-anchor-flash'), 1600);
      }
    }
  };

  const handlePrintChapter = () => {
    if (!activeChapter || !contentRef.current) return;
    setPrintingChapter(true);
    try {
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      document.body.appendChild(iframe);
      const docWin = iframe.contentWindow;
      const docHtml = docWin?.document;
      if (docWin && docHtml) {
        docHtml.open();
        docHtml.write(
          `<!doctype html><html><head><meta charset="utf-8" /><title>${DOMPurify.sanitize(activeChapter.title)}</title><style>body{font-family:Georgia,serif;margin:24mm;color:#111;line-height:1.65;}h1{font-size:20px;margin-bottom:12px;border-bottom:1px solid #ddd;padding-bottom:6px;}img{max-width:100%;height:auto;}</style></head><body><h1>${DOMPurify.sanitize(activeChapter.title)}</h1>${contentRef.current.innerHTML}</body></html>`,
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
      onFeedback(`Menyiapkan cetak bab "${activeChapter.title}"...`);
    } catch {
      onFeedback('Gagal menyiapkan pratinjau cetak bab EPUB.');
    } finally {
      setPrintingChapter(false);
    }
  };

  const chaptersList = metadata?.chapters ?? [];
  const activeIdx = Math.max(
    0,
    chaptersList.findIndex((c) => c.id === activeChapter?.chapterId),
  );
  const progressPct =
    chaptersList.length > 0
      ? Math.min(100, Math.round(((activeIdx + 1) / chaptersList.length) * 100))
      : 0;

  const readerThemeClass: Record<ReaderTheme, string> = {
    light: 'bg-white text-slate-900 border-slate-300',
    sepia: 'bg-[#f6f1e6] text-[#2c241b] border-[#d9cdb6]',
    dark: 'bg-slate-900 text-slate-100 border-slate-700',
  };

  const widthClass: Record<ReaderWidth, string> = {
    narrow: 'max-w-xl',
    medium: 'max-w-3xl',
    wide: 'max-w-5xl',
  };

  const fontFamilyClass: Record<ReaderFontFamily, string> = {
    serif: 'font-serif-reader',
    sans: '',
    mono: 'font-mono-data',
  };

  const updateSetting = (patch: Partial<ReaderSettingsConfig>) => {
    onSaveReaderSettings(patch, settingsScope);
  };

  const jumpColumn = (delta: number) => {
    const scroller = scrollContainerRef.current;
    if (!scroller) return;
    const nextCol = Math.max(1, Math.min(totalPageCols, pageCol + delta));
    setPageCol(nextCol);
    scroller.scrollTo({
      left: (nextCol - 1) * scroller.clientWidth,
      behavior: 'smooth',
    });
  };

  const jumpEpubMatch = (delta: number) => {
    if (inDocMatches.length === 0) return;
    const nextIdx = (activeMatchIdx + delta + inDocMatches.length) % inDocMatches.length;
    setActiveMatchIdx(nextIdx);
    const m = inDocMatches[nextIdx];
    void loadChapter({ chapterId: m.chapterId, sectionIdentifier: m.sectionIdentifier });
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-[#2b303a] text-slate-100">
      {/* Adobe-style Left Icon Rail */}
      <div className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-slate-700/80 bg-[#20242c] py-2">
        <button
          type="button"
          onClick={() => {
            if (railOpen && railTab === 'toc') {
              setRailOpen(false);
            } else {
              setRailTab('toc');
              setRailOpen(true);
            }
          }}
          title="Daftar Isi & Sampul EPUB"
          className={`flex h-8 w-8 items-center justify-center rounded transition-colors ${
            railOpen && railTab === 'toc'
              ? 'bg-sky-600 text-white'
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
          title="Cari dalam EPUB"
          className={`flex h-8 w-8 items-center justify-center rounded transition-colors ${
            railOpen && railTab === 'search'
              ? 'bg-sky-600 text-white'
              : 'text-slate-400 hover:bg-slate-800 hover:text-white'
          }`}
        >
          <Search className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => {
            if (railOpen && railTab === 'info') {
              setRailOpen(false);
            } else {
              setRailTab('info');
              setRailOpen(true);
            }
          }}
          title="Properti & Path Asli EPUB"
          className={`flex h-8 w-8 items-center justify-center rounded transition-colors ${
            railOpen && railTab === 'info'
              ? 'bg-sky-600 text-white'
              : 'text-slate-400 hover:bg-slate-800 hover:text-white'
          }`}
        >
          <Info className="h-4 w-4" />
        </button>
      </div>

      {/* Collapsible Left Navigation Drawer */}
      {railOpen && (
        <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-700/80 bg-[#252a34] md:flex">
          <div className="flex items-center justify-between border-b border-slate-700/80 px-3 py-2.5 text-xs font-semibold text-slate-200">
            <span>
              {railTab === 'toc'
                ? 'Daftar Isi & Sampul'
                : railTab === 'search'
                  ? 'Cari dalam EPUB'
                  : 'Info & Path Asli'}
            </span>
            <button
              type="button"
              onClick={() => setRailOpen(false)}
              className="rounded px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              Tutup
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3">
            {railTab === 'toc' && (
              <>
                {metadata?.coverDataUrl ? (
                  <div className="mb-3 overflow-hidden rounded border border-slate-700/80 bg-[#20242c] p-2">
                    <img
                      src={metadata.coverDataUrl}
                      alt={`Sampul ${metadata.title}`}
                      className="mx-auto max-h-40 rounded-xs object-contain"
                    />
                    <div className="mt-2 truncate text-center text-[11px] text-slate-300">
                      {metadata.author}
                    </div>
                  </div>
                ) : (
                  <div className="mb-3 flex items-center gap-2 rounded border border-slate-700/80 bg-[#20242c] px-2.5 py-2 text-[11px] text-slate-300">
                    <BookOpen className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                    <span className="truncate">{metadata?.author || doc.author}</span>
                  </div>
                )}

                {metadata && metadata.toc.length > 0 ? (
                  <ul className="space-y-0.5">
                    {metadata.toc.map((entry, idx) => {
                      const isCurrent =
                        entry.sectionIdentifier === activeChapter?.sectionIdentifier &&
                        (!entry.anchorId || entry.anchorId === pendingAnchorId);
                      return (
                        <li key={`${entry.sectionIdentifier}-${entry.anchorId ?? idx}`}>
                          <button
                            type="button"
                            onClick={() =>
                              void loadChapter({
                                chapterId: entry.chapterId ?? undefined,
                                sectionIdentifier: entry.sectionIdentifier,
                                anchorId: entry.anchorId,
                              })
                            }
                            style={{ paddingLeft: `${10 + Math.min(3, entry.depth) * 12}px` }}
                            className={`w-full rounded py-1.5 pr-2 text-left text-xs transition-colors ${
                              isCurrent
                                ? 'bg-sky-600/25 font-medium text-white'
                                : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                            }`}
                          >
                            {entry.label}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <ul className="space-y-0.5">
                    {chaptersList.map((ch) => (
                      <li key={ch.id}>
                        <button
                          type="button"
                          onClick={() =>
                            void loadChapter({
                              chapterId: ch.id,
                              sectionIdentifier: ch.sectionIdentifier,
                            })
                          }
                          className={`w-full rounded px-2.5 py-1.5 text-left text-xs transition-colors ${
                            ch.id === activeChapter?.chapterId
                              ? 'bg-sky-600/25 font-medium text-white'
                              : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                          }`}
                        >
                          <div className="truncate">{ch.title}</div>
                          {ch.subchapterTitle && (
                            <div className="mt-0.5 truncate text-[11px] text-slate-400">
                              {ch.subchapterTitle}
                            </div>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}

            {railTab === 'search' && (
              <div className="space-y-3 text-xs">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={inDocQuery}
                    onChange={(e) => onInDocQueryChange(e.target.value)}
                    placeholder="Cari kata di semua bab..."
                    className="w-full rounded border border-slate-600 bg-slate-900 py-1.5 pr-2.5 pl-8 text-xs text-white placeholder:text-slate-400 focus:border-sky-500 focus:outline-none"
                  />
                </div>
                {!inDocQuery.trim() ? (
                  <p className="text-slate-400">
                    Ketik kata kunci untuk mencari isi seluruh bab buku EPUB ini.
                  </p>
                ) : inDocMatches.length === 0 ? (
                  <p className="text-slate-400">
                    Tidak ada hasil untuk &ldquo;{inDocQuery.trim()}&rdquo;.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-slate-300 tabular-nums">
                      <span>
                        {inDocTotalOcc} kecocokan ({inDocMatches.length} bab)
                      </span>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => jumpEpubMatch(-1)}
                          className="rounded border border-slate-600 px-1.5 py-0.5 hover:bg-slate-800"
                        >
                          Prev
                        </button>
                        <button
                          type="button"
                          onClick={() => jumpEpubMatch(1)}
                          className="rounded border border-slate-600 px-1.5 py-0.5 hover:bg-slate-800"
                        >
                          Next
                        </button>
                      </div>
                    </div>
                    {inDocMatches.map((m, idx) => (
                      <button
                        key={m.chapterId}
                        type="button"
                        onClick={() => {
                          setActiveMatchIdx(idx);
                          void loadChapter({
                            chapterId: m.chapterId,
                            sectionIdentifier: m.sectionIdentifier,
                          });
                        }}
                        className={`w-full rounded border p-2 text-left transition-colors ${
                          idx === activeMatchIdx
                            ? 'border-sky-500 bg-sky-600/20 text-white'
                            : 'border-slate-700/80 bg-slate-900/40 text-slate-300 hover:bg-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="truncate font-semibold">{m.title}</span>
                          <span className="shrink-0 font-mono-data text-slate-400">
                            {m.matchCount}×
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

            {railTab === 'info' && (
              <div className="space-y-2.5 text-xs text-slate-300">
                <div>
                  <div className="text-[11px] text-slate-400">Judul Buku</div>
                  <div className="font-medium text-white">{metadata?.title || doc.title}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Penulis</div>
                  <div>{metadata?.author || doc.author}</div>
                </div>
                <div className="flex justify-between">
                  <div>
                    <div className="text-[11px] text-slate-400">Total Bab</div>
                    <div className="font-mono-data tabular-nums">{chaptersList.length}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] text-slate-400">Ukuran File</div>
                    <div className="font-mono-data tabular-nums">
                      {formatBytes(doc.fileSizeBytes)}
                    </div>
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Path Berkas Asli</div>
                  <div className="mt-0.5 break-all rounded border border-slate-700 bg-slate-900/60 p-2 font-mono-data text-[11px] text-slate-200">
                    {metadata?.absolutePath || doc.absolutePath || doc.relativePath}
                  </div>
                </div>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Main Adobe-style EPUB Reading Column */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Adobe Secondary Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700/80 bg-[#2b303a] px-3 py-1.5 text-xs">
          {/* Left: Chapter Navigation */}
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={activeIdx <= 0}
              onClick={() => {
                const first = chaptersList[0];
                if (first)
                  void loadChapter({
                    chapterId: first.id,
                    sectionIdentifier: first.sectionIdentifier,
                  });
              }}
              title="Bab Pertama"
              className="rounded p-1 text-slate-300 hover:bg-slate-700 hover:text-white disabled:opacity-35"
            >
              <ChevronFirst className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={activeIdx <= 0}
              onClick={() => {
                const prev = chaptersList[activeIdx - 1];
                if (prev)
                  void loadChapter({
                    chapterId: prev.id,
                    sectionIdentifier: prev.sectionIdentifier,
                  });
              }}
              title="Bab Sebelumnya"
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-[#20242c] px-2 py-1 text-[11px] whitespace-nowrap text-slate-200 hover:bg-slate-700 disabled:opacity-35"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Prev Bab</span>
            </button>

            <select
              aria-label="Pilih bab EPUB"
              value={activeChapter?.chapterId ?? ''}
              onChange={(e) => {
                const chosen = chaptersList.find((c) => c.id === e.target.value);
                if (chosen) {
                  void loadChapter({
                    chapterId: chosen.id,
                    sectionIdentifier: chosen.sectionIdentifier,
                  });
                }
              }}
              className="max-w-[220px] rounded border border-slate-700 bg-[#20242c] px-2 py-1 text-[11px] text-slate-100 focus:border-sky-500 focus:outline-none"
            >
              {chaptersList.map((ch, idx) => (
                <option key={ch.id} value={ch.id}>
                  {idx + 1}. {ch.title}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={activeIdx >= chaptersList.length - 1}
              onClick={() => {
                const next = chaptersList[activeIdx + 1];
                if (next)
                  void loadChapter({
                    chapterId: next.id,
                    sectionIdentifier: next.sectionIdentifier,
                  });
              }}
              title="Bab Berikutnya"
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-[#20242c] px-2 py-1 text-[11px] whitespace-nowrap text-slate-200 hover:bg-slate-700 disabled:opacity-35"
            >
              <span className="hidden sm:inline">Next Bab</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={activeIdx >= chaptersList.length - 1}
              onClick={() => {
                const last = chaptersList[chaptersList.length - 1];
                if (last)
                  void loadChapter({
                    chapterId: last.id,
                    sectionIdentifier: last.sectionIdentifier,
                  });
              }}
              title="Bab Terakhir"
              className="rounded p-1 text-slate-300 hover:bg-slate-700 hover:text-white disabled:opacity-35"
            >
              <ChevronLast className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Center: Mode Gulir / Paginated + Font size quick */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex items-center rounded border border-slate-700 bg-[#20242c] p-0.5">
              <button
                type="button"
                onClick={() => updateSetting({ readingMode: 'scroll' as ReaderMode })}
                className={`inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                  readerConfig.readingMode === 'scroll'
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <ScrollText className="h-3 w-3" />
                <span>Gulir</span>
              </button>
              <button
                type="button"
                onClick={() => updateSetting({ readingMode: 'paginated' as ReaderMode })}
                className={`inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                  readerConfig.readingMode === 'paginated'
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Columns2 className="h-3 w-3" />
                <span>Halaman</span>
              </button>
            </div>

            <div className="flex items-center rounded border border-slate-700 bg-[#20242c]">
              <button
                type="button"
                onClick={() => updateSetting({ fontSize: Math.max(12, readerConfig.fontSize - 1) })}
                className="px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                title="Perkecil huruf"
              >
                A-
              </button>
              <span className="border-x border-slate-700 px-2 py-1 font-mono-data text-[11px] tabular-nums text-slate-300">
                {readerConfig.fontSize}px
              </span>
              <button
                type="button"
                onClick={() => updateSetting({ fontSize: Math.min(28, readerConfig.fontSize + 1) })}
                className="px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                title="Perbesar huruf"
              >
                A+
              </button>
            </div>
          </div>

          {/* Right: Typography Popover Toggle, Print, Info */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setTypographyOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                typographyOpen
                  ? 'border-sky-500 bg-sky-600/25 text-white'
                  : 'border-slate-700 bg-[#20242c] text-slate-200 hover:bg-slate-700'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Aa Tampilan</span>
            </button>

            <button
              type="button"
              disabled={printingChapter || !activeChapter}
              onClick={handlePrintChapter}
              title="Cetak Bab Aktif"
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-[#20242c] px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              <Printer className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Cetak</span>
            </button>
          </div>
        </div>

        {/* Collapsible Typography & Layout Control Strip */}
        {typographyOpen && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700 bg-[#20242c] px-4 py-2.5 text-xs text-slate-200">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Tema EPUB"
                value={readerConfig.theme}
                onChange={(e) => updateSetting({ theme: e.target.value as ReaderTheme })}
                className="rounded border border-slate-600 bg-[#2b303a] px-2 py-1 text-xs text-white"
              >
                <option value="light">Kertas Terang</option>
                <option value="sepia">Kertas Sepia</option>
                <option value="dark">Kertas Gelap</option>
              </select>

              <select
                aria-label="Jenis Font EPUB"
                value={readerConfig.fontFamily}
                onChange={(e) => updateSetting({ fontFamily: e.target.value as ReaderFontFamily })}
                className="rounded border border-slate-600 bg-[#2b303a] px-2 py-1 text-xs text-white"
              >
                <option value="serif">Serif (Source Serif)</option>
                <option value="sans">Sans (Jakarta Sans)</option>
                <option value="mono">Mono (JetBrains)</option>
              </select>

              <select
                aria-label="Spasi baris EPUB"
                value={readerConfig.lineHeight}
                onChange={(e) => updateSetting({ lineHeight: Number(e.target.value) })}
                className="rounded border border-slate-600 bg-[#2b303a] px-2 py-1 text-xs text-white"
              >
                <option value={1.4}>Spasi 1.4</option>
                <option value={1.7}>Spasi 1.7</option>
                <option value={2.0}>Spasi 2.0</option>
              </select>

              <select
                aria-label="Margin pembaca EPUB"
                value={readerConfig.pageMargin}
                onChange={(e) => updateSetting({ pageMargin: Number(e.target.value) })}
                className="rounded border border-slate-600 bg-[#2b303a] px-2 py-1 text-xs text-white"
              >
                <option value={24}>Margin Sempit</option>
                <option value={48}>Margin Sedang</option>
                <option value={72}>Margin Lebar</option>
              </select>

              <select
                aria-label="Lebar area baca"
                value={readerConfig.readingWidth}
                onChange={(e) => updateSetting({ readingWidth: e.target.value as ReaderWidth })}
                className="rounded border border-slate-600 bg-[#2b303a] px-2 py-1 text-xs text-white"
              >
                <option value="narrow">Lebar Sempit</option>
                <option value="medium">Lebar Sedang</option>
                <option value="wide">Lebar Luas</option>
              </select>
            </div>

            {!doc.isDirectFile && (
              <div className="flex items-center gap-1.5">
                <div className="flex items-center rounded border border-slate-600 bg-[#2b303a] p-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsScope('global');
                      onSaveReaderSettings({}, 'global');
                    }}
                    className={`rounded-xs px-2 py-0.5 text-[11px] font-medium ${
                      settingsScope === 'global'
                        ? 'bg-sky-600 text-white'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Global
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsScope('document');
                      onSaveReaderSettings({}, 'document');
                    }}
                    className={`rounded-xs px-2 py-0.5 text-[11px] font-medium ${
                      settingsScope === 'document'
                        ? 'bg-sky-600 text-white'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Dokumen Ini
                  </button>
                </div>
                {hasOverride && (
                  <button
                    type="button"
                    onClick={onResetDocumentSettings}
                    className="rounded border border-slate-600 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
                    title="Kembalikan pengaturan buku ini ke standar global"
                  >
                    Reset
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Resume Last EPUB Position Banner */}
        {resumePrompt && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-800/70 bg-sky-950/70 px-4 py-2 text-xs text-sky-100">
            <span>
              Terakhir membaca di{' '}
              <strong>{resumePrompt.lastChapterTitle ?? 'bagian tersimpan'}</strong>
              {resumePrompt.lastAnchorId ? ` (#${resumePrompt.lastAnchorId})` : ''}.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void loadChapter({
                    chapterId: resumePrompt.lastChapterId,
                    sectionIdentifier: resumePrompt.lastSectionIdentifier,
                    anchorId: resumePrompt.lastAnchorId,
                    excerpt: resumePrompt.lastExcerpt,
                    cfiLocator: resumePrompt.lastCfiLocator,
                  });
                  setResumePrompt(null);
                }}
                className="rounded bg-sky-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                Lanjutkan Posisi Terakhir
              </button>
              <button
                type="button"
                onClick={() => setResumePrompt(null)}
                className="rounded border border-sky-700 px-2.5 py-1 text-xs font-medium text-sky-200 hover:bg-sky-900"
              >
                Abaikan
              </button>
            </div>
          </div>
        )}

        {/* Contextual Selection-to-Note Banner */}
        {selectedQuote && onSaveSelectionAsNote && (
          <div className="flex items-center justify-between gap-3 border-b border-amber-700/60 bg-amber-950/70 px-4 py-1.5 text-xs text-amber-100">
            <span className="truncate">Kutipan dipilih: &ldquo;{selectedQuote}&rdquo;</span>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onSaveSelectionAsNote(selectedQuote, activeChapter?.title);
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

        {/* Offline link notice */}
        {externalNotice && (
          <div className="border-b border-amber-700/70 bg-amber-950/70 px-4 py-1.5 text-xs text-amber-100">
            {externalNotice}
          </div>
        )}

        {/* In-EPUB Search Results Bar */}
        {inDocQuery.trim() && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700 bg-[#252a34] px-4 py-1.5 text-xs text-slate-200">
            {inDocMatches.length === 0 ? (
              <span>Tidak ada kecocokan untuk &ldquo;{inDocQuery.trim()}&rdquo; di EPUB ini.</span>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium tabular-nums text-amber-300">
                  {inDocTotalOcc} kecocokan pada {inDocMatches.length} bab:
                </span>
                {inDocMatches.slice(0, 6).map((m, idx) => (
                  <button
                    key={m.chapterId}
                    type="button"
                    onClick={() => {
                      setActiveMatchIdx(idx);
                      void loadChapter({
                        chapterId: m.chapterId,
                        sectionIdentifier: m.sectionIdentifier,
                      });
                    }}
                    className={`rounded-xs px-2 py-0.5 text-[11px] font-medium ${
                      idx === activeMatchIdx
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
                    }`}
                  >
                    {m.title.slice(0, 26)} ({m.matchCount})
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-center gap-1.5">
              {inDocMatches.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => jumpEpubMatch(-1)}
                    className="rounded border border-slate-600 bg-[#20242c] px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                  >
                    Prev Match
                  </button>
                  <button
                    type="button"
                    onClick={() => jumpEpubMatch(1)}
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

        {/* Paginated Column Controls when readingMode === 'paginated' */}
        {readerConfig.readingMode === 'paginated' && activeChapter && !loadError && (
          <div className="flex items-center justify-between border-b border-slate-700/80 bg-[#20242c] px-4 py-1.5 text-[11px] text-slate-300">
            <span className="tabular-nums">
              Mode Halaman (Bab aktif: kolom {pageCol} / {totalPageCols})
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={pageCol <= 1}
                onClick={() => jumpColumn(-1)}
                className="rounded border border-slate-600 px-2 py-0.5 hover:bg-slate-700 disabled:opacity-40"
              >
                Kolom Sebelumnya
              </button>
              <button
                type="button"
                disabled={pageCol >= totalPageCols}
                onClick={() => jumpColumn(1)}
                className="rounded border border-slate-600 px-2 py-0.5 hover:bg-slate-700 disabled:opacity-40"
              >
                Kolom Berikutnya
              </button>
            </div>
          </div>
        )}

        {/* EPUB Reading Desk Viewport */}
        <div
          ref={scrollContainerRef}
          className={`flex-1 bg-[#363c48] p-4 sm:p-6 ${
            readerConfig.readingMode === 'paginated'
              ? 'overflow-x-auto overflow-y-hidden'
              : 'overflow-y-auto'
          }`}
        >
          {loadError ? (
            <div className="mx-auto max-w-xl rounded-lg border border-rose-500/40 bg-[#20242c] p-6 text-xs text-rose-100 shadow-lg">
              <div className="flex items-center gap-2 font-semibold text-rose-300">
                <AlertTriangle className="h-4 w-4" />
                <span>EPUB Tidak Dapat Dibuka</span>
              </div>
              <p className="mt-2 leading-relaxed text-slate-300">{loadError}</p>
              {metadata && !metadata.fileExistsOnDisk && onRelocateDocument && !doc.isDirectFile && (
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
          ) : loading && !activeChapter ? (
            <div className="flex h-64 items-center justify-center text-xs text-slate-300">
              Memuat buku EPUB ({doc.fileName})...
            </div>
          ) : activeChapter ? (
            <article
              className={`mx-auto rounded-xs border shadow-2xl ${
                readerConfig.readingMode === 'paginated' ? 'h-full' : widthClass[readerConfig.readingWidth]
              } ${readerThemeClass[readerConfig.theme]} ${fontFamilyClass[readerConfig.fontFamily]}`}
              style={{
                padding: `${readerConfig.pageMargin}px`,
                fontSize: `${readerConfig.fontSize}px`,
                lineHeight: readerConfig.lineHeight,
                ...(readerConfig.readingMode === 'paginated'
                  ? {
                      columnWidth:
                        readerConfig.readingWidth === 'narrow'
                          ? '440px'
                          : readerConfig.readingWidth === 'wide'
                            ? '680px'
                            : '540px',
                      columnGap: '48px',
                      columnFill: 'auto',
                    }
                  : {}),
              }}
            >
              <div className="mb-4 border-b border-current/15 pb-3">
                <div className="font-mono-data text-xs opacity-65">
                  {activeChapter.sectionIdentifier} · {activeChapter.cfiBase}
                </div>
                <h2 className="mt-1 text-xl font-bold">{activeChapter.title}</h2>
                {activeChapter.subchapterTitle && (
                  <div className="mt-0.5 text-sm font-medium opacity-80">
                    {activeChapter.subchapterTitle}
                  </div>
                )}
              </div>

              <div
                ref={contentRef}
                onClick={handleChapterClick}
                className="uol-epub-content"
              />
            </article>
          ) : (
            <div className="mx-auto max-w-xl rounded-md border border-slate-700 bg-[#20242c] p-6 text-xs text-slate-300">
              {doc.indexingMessage ||
                (isDirectBrowserFile
                  ? 'Memuat struktur bab EPUB dari berkas lokal...'
                  : 'Konten EPUB belum tersedia.')}
            </div>
          )}
        </div>

        {/* Bottom Adobe-style Status Strip */}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-700/80 bg-[#20242c] px-4 py-1.5 text-[11px] text-slate-300">
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 font-semibold text-sky-400">EPUB</span>
            <span className="truncate font-mono-data text-slate-400">
              {metadata?.absolutePath || doc.absolutePath || doc.relativePath}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-3 font-mono-data tabular-nums text-slate-300">
            <span>
              Bab {chaptersList.length > 0 ? activeIdx + 1 : 0}/{chaptersList.length} ({progressPct}
              %)
            </span>
            <span>{readerConfig.fontSize}px</span>
            <span>{readerConfig.readingMode === 'paginated' ? 'Halaman' : 'Gulir'}</span>
          </div>
        </footer>
      </div>
    </div>
  );
}
