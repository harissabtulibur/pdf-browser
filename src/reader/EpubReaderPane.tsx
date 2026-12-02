import DOMPurify from 'dompurify';
import {
  AlertTriangle,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  FolderSearch,
  ListTree,
  RotateCcw,
} from 'lucide-react';
import { MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
}: EpubReaderPaneProps) {
  const [metadata, setMetadata] = useState<EpubMetadataResponse | null>(null);
  const [activeChapter, setActiveChapter] = useState<EpubChapterPayload | null>(null);
  const [pendingAnchorId, setPendingAnchorId] = useState<string | null>(target.anchorId ?? null);
  const [pendingExcerpt, setPendingExcerpt] = useState<string | null>(target.excerpt ?? null);
  const [pendingCfi, setPendingCfi] = useState<string | null>(target.cfiLocator ?? null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tocOpen, setTocOpen] = useState(true);
  const [settingsScope, setSettingsScope] = useState<'global' | 'document'>(
    hasOverride ? 'document' : 'global',
  );
  const [resumePrompt, setResumePrompt] = useState<ReadingHistoryItem | null>(null);
  const [externalNotice, setExternalNotice] = useState<string | null>(null);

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

  const parsedQuery = useMemo(() => parseSearchTerms(inDocQuery), [inDocQuery]);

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

  // Load EPUB metadata + cover + TOC + initial chapter (never loading all chapters into DOM)
  useEffect(() => {
    revokeAllObjectUrls();
    setLoadError(null);

    const hasResume =
      historyItem &&
      (historyItem.lastChapterId || historyItem.lastSectionIdentifier || historyItem.lastExcerpt) &&
      !target.skipResumePrompt &&
      !target.chapterId &&
      !target.sectionIdentifier &&
      !target.highlightQuery;
    setResumePrompt(hasResume ? historyItem! : null);

    if (!isDesktopMode || doc.isDemo) {
      const demoChapters = doc.epubChapters ?? [];
      const demoMeta: EpubMetadataResponse = {
        documentId: doc.id,
        title: doc.title,
        author: doc.author,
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
        onRecordHistory(doc, {
          chapterId: chPayload.chapterId,
          chapterTitle: chPayload.title,
          sectionIdentifier: chPayload.sectionIdentifier,
          anchorId: target.anchorId,
          cfiLocator: target.cfiLocator ?? chPayload.cfiBase,
        });
      }
      return;
    }

    let cancelled = false;
    setLoading(true);
    libraryBackendService
      .getEpubMetadataAndToc(doc.id)
      .then(async (meta) => {
        if (cancelled) return;
        setMetadata(meta);
        if (!meta.fileExistsOnDisk || meta.error) {
          setLoadError(meta.error || 'Berkas EPUB tidak tersedia di disk.');
          setLoading(false);
          return;
        }
        const initialChapterId = target.chapterId ?? meta.chapters[0]?.id;
        const payload = await libraryBackendService.getEpubChapterContent(doc.id, {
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
        onRecordHistory(doc, {
          chapterId: payload.chapterId,
          chapterTitle: payload.title,
          sectionIdentifier: payload.sectionIdentifier,
          anchorId: target.anchorId,
          cfiLocator: target.cfiLocator ?? payload.cfiBase,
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id, isDesktopMode, target.chapterId, target.sectionIdentifier]);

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
        onRecordHistory(doc, {
          chapterId: nextPayload.chapterId,
          chapterTitle: nextPayload.title,
          sectionIdentifier: nextPayload.sectionIdentifier,
          anchorId: opts.anchorId ?? undefined,
          cfiLocator: opts.cfiLocator ?? nextPayload.cfiBase,
        });
        return;
      }

      setLoading(true);
      try {
        const nextPayload = await libraryBackendService.getEpubChapterContent(doc.id, {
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
        onRecordHistory(doc, {
          chapterId: nextPayload.chapterId,
          chapterTitle: nextPayload.title,
          sectionIdentifier: nextPayload.sectionIdentifier,
          anchorId: opts.anchorId ?? undefined,
          cfiLocator: opts.cfiLocator ?? nextPayload.cfiBase,
          progressPercent: pct,
        });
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

  // Lazy load EPUB internal images via IPC + ObjectURL cleanup, apply search highlights, & relocate anchor/CFI/excerpt
  useEffect(() => {
    const container = contentRef.current;
    if (!container || !activeChapter) return;

    container.innerHTML = sanitizedChapterHtml;

    // 1. Lazy-load embedded EPUB images inside ZIP via IntersectionObserver
    let imgObserver: IntersectionObserver | null = null;
    if (isDesktopMode && !doc.isDemo) {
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
              void libraryBackendService
                .getEpubResourceBlob(doc.id, memberPath)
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

    // 2. Apply safe text-node search highlights (and clear cleanly when query cleared)
    const firstMark = applyTextHighlightsToDom(container, parsedQuery.allTerms);

    // 3. Relocate position accurately: anchorId -> CFI paragraph offset -> excerpt match -> firstMark -> top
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
        const blocks = Array.from(container.querySelectorAll<HTMLElement>('p, h1, h2, h3, blockquote'));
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
    tocOpen,
  ]);

  // Track stable reading position (nearest paragraph/anchor/CFI/excerpt) on scroll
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
      libraryBackendService
        .searchWithinEpub(doc.id, q)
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
  }, [doc.id, doc.isDemo, doc.epubChapters, inDocQuery, parsedQuery, isDesktopMode]);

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

  const chaptersList = metadata?.chapters ?? [];
  const activeIdx = Math.max(
    0,
    chaptersList.findIndex((c) => c.id === activeChapter?.chapterId),
  );

  const readerThemeClass: Record<ReaderTheme, string> = {
    light: 'bg-white text-slate-900 border-slate-200',
    sepia: 'bg-[#f6f1e6] text-[#2c241b] border-[#e2d8c5]',
    dark: 'bg-slate-900 text-slate-100 border-slate-800',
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
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* TOC & Cover Sidebar */}
      {tocOpen && (
        <aside className="hidden w-72 shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 md:flex">
          <div className="border-b border-slate-200 px-4 py-3 text-xs font-semibold text-slate-700 dark:border-slate-800 dark:text-slate-300">
            Daftar Isi &amp; Sampul EPUB
          </div>

          <div className="flex-1 overflow-y-auto p-3">
            {metadata?.coverDataUrl ? (
              <div className="mb-4 overflow-hidden rounded-md border border-slate-200 bg-slate-50 p-2 dark:border-slate-800 dark:bg-slate-950">
                <img
                  src={metadata.coverDataUrl}
                  alt={`Sampul ${metadata.title}`}
                  className="mx-auto max-h-44 rounded-xs object-contain"
                />
                <div className="mt-2 text-center text-[11px] text-slate-500 dark:text-slate-400">
                  {metadata.author}
                </div>
              </div>
            ) : (
              <div className="mb-3 flex items-center gap-2 rounded-md border border-slate-100 bg-slate-50 px-3 py-2 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                <BookOpen className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{doc.author}</span>
              </div>
            )}

            {metadata && metadata.toc.length > 0 ? (
              <ul className="space-y-1">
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
                        style={{ paddingLeft: `${12 + Math.min(3, entry.depth) * 12}px` }}
                        className={`w-full rounded-md py-1.5 pr-3 text-left text-xs transition-colors ${
                          isCurrent
                            ? 'bg-slate-900 font-medium text-white dark:bg-slate-100 dark:text-slate-950'
                            : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                        }`}
                      >
                        {entry.label}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <ul className="space-y-1">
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
                      className={`w-full rounded-md px-3 py-2 text-left text-xs transition-colors ${
                        ch.id === activeChapter?.chapterId
                          ? 'bg-slate-900 font-medium text-white dark:bg-slate-100 dark:text-slate-950'
                          : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      <div>{ch.title}</div>
                      {ch.subchapterTitle && (
                        <div className="mt-0.5 text-[11px] opacity-75">{ch.subchapterTitle}</div>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      )}

      {/* Main EPUB Reading Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* EPUB Controls & Typography Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/60">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setTocOpen((o) => !o)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <ListTree className="h-3.5 w-3.5" />
              <span>Daftar Isi</span>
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
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 whitespace-nowrap text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>Prev Bab</span>
            </button>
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
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 whitespace-nowrap text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <span>Next Bab</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <select
              aria-label="Tema EPUB"
              value={readerConfig.theme}
              onChange={(e) => updateSetting({ theme: e.target.value as ReaderTheme })}
              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="light">Terang</option>
              <option value="sepia">Sepia</option>
              <option value="dark">Gelap</option>
            </select>

            <select
              aria-label="Jenis Font EPUB"
              value={readerConfig.fontFamily}
              onChange={(e) => updateSetting({ fontFamily: e.target.value as ReaderFontFamily })}
              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="serif">Serif (Source Serif)</option>
              <option value="sans">Sans (Jakarta Sans)</option>
              <option value="mono">Mono (JetBrains)</option>
            </select>

            <button
              type="button"
              onClick={() =>
                updateSetting({ fontSize: Math.max(12, readerConfig.fontSize - 1) })
              }
              className="rounded-md border border-slate-200 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
            >
              A-
            </button>
            <span className="font-mono-data tabular-nums">{readerConfig.fontSize}px</span>
            <button
              type="button"
              onClick={() =>
                updateSetting({ fontSize: Math.min(28, readerConfig.fontSize + 1) })
              }
              className="rounded-md border border-slate-200 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
            >
              A+
            </button>

            <select
              aria-label="Spasi baris EPUB"
              value={readerConfig.lineHeight}
              onChange={(e) => updateSetting({ lineHeight: Number(e.target.value) })}
              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value={1.4}>Spasi 1.4</option>
              <option value={1.7}>Spasi 1.7</option>
              <option value={2.0}>Spasi 2.0</option>
            </select>

            <select
              aria-label="Margin pembaca EPUB"
              value={readerConfig.pageMargin}
              onChange={(e) => updateSetting({ pageMargin: Number(e.target.value) })}
              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value={24}>Margin Sempit</option>
              <option value={48}>Margin Sedang</option>
              <option value={72}>Margin Lebar</option>
            </select>

            <select
              aria-label="Lebar area baca"
              value={readerConfig.readingWidth}
              onChange={(e) => updateSetting({ readingWidth: e.target.value as ReaderWidth })}
              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="narrow">Lebar Sempit</option>
              <option value="medium">Lebar Sedang</option>
              <option value="wide">Lebar Luas</option>
            </select>

            <select
              aria-label="Mode baca EPUB"
              value={readerConfig.readingMode}
              onChange={(e) => updateSetting({ readingMode: e.target.value as ReaderMode })}
              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="scroll">Mode Gulir</option>
              <option value="paginated">Mode Paginated</option>
            </select>

            {/* Settings Persistence Scope */}
            <div className="flex items-center rounded-md border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-950">
              <button
                type="button"
                onClick={() => {
                  setSettingsScope('global');
                  onSaveReaderSettings({}, 'global');
                }}
                className={`rounded-xs px-2 py-0.5 text-[11px] font-medium ${
                  settingsScope === 'global'
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-950'
                    : 'text-slate-600 dark:text-slate-400'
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
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-950'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Dokumen Ini
              </button>
            </div>
            {hasOverride && (
              <button
                type="button"
                onClick={onResetDocumentSettings}
                className="rounded-md border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300"
                title="Kembalikan pengaturan buku ini ke standar global"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Resume Last EPUB Position Prompt */}
        {resumePrompt && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-900 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-200">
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
                className="rounded-md bg-sky-700 px-3 py-1 text-xs font-semibold text-white hover:bg-sky-800 dark:bg-sky-500 dark:text-slate-950"
              >
                Lanjutkan Posisi Terakhir
              </button>
              <button
                type="button"
                onClick={() => setResumePrompt(null)}
                className="rounded-md border border-sky-300 px-2.5 py-1 text-xs font-medium dark:border-sky-800"
              >
                Abaikan
              </button>
            </div>
          </div>
        )}

        {/* Offline link notice */}
        {externalNotice && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
            {externalNotice}
          </div>
        )}

        {/* In-EPUB Search Results Bar */}
        {inDocQuery.trim() && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-amber-50/70 px-4 py-2 text-xs text-slate-800 dark:border-slate-800 dark:bg-amber-950/25 dark:text-amber-100">
            {inDocMatches.length === 0 ? (
              <span>Tidak ada kecocokan untuk &ldquo;{inDocQuery.trim()}&rdquo; di EPUB ini.</span>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium tabular-nums">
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
                    className={`rounded-sm px-2 py-0.5 text-[11px] font-medium ${
                      idx === activeMatchIdx
                        ? 'bg-slate-900 text-white dark:bg-amber-400 dark:text-slate-950'
                        : 'bg-amber-100 text-amber-950 hover:bg-amber-200 dark:bg-amber-900/50 dark:text-amber-200'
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
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    Prev Match
                  </button>
                  <button
                    type="button"
                    onClick={() => jumpEpubMatch(1)}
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

        {/* Paginated Column Controls when readingMode === 'paginated' */}
        {readerConfig.readingMode === 'paginated' && activeChapter && !loadError && (
          <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-1.5 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
            <span className="tabular-nums">
              Mode Paginated (Bab aktif: kolom {pageCol} / {totalPageCols})
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={pageCol <= 1}
                onClick={() => jumpColumn(-1)}
                className="rounded border border-slate-200 px-2 py-0.5 disabled:opacity-40 dark:border-slate-700"
              >
                Kolom Sebelumnya
              </button>
              <button
                type="button"
                disabled={pageCol >= totalPageCols}
                onClick={() => jumpColumn(1)}
                className="rounded border border-slate-200 px-2 py-0.5 disabled:opacity-40 dark:border-slate-700"
              >
                Kolom Berikutnya
              </button>
            </div>
          </div>
        )}

        {/* EPUB Chapter Body */}
        <div
          ref={scrollContainerRef}
          className={`flex-1 p-4 sm:p-6 ${
            readerConfig.readingMode === 'paginated'
              ? 'overflow-x-auto overflow-y-hidden'
              : 'overflow-y-auto'
          }`}
        >
          {loadError ? (
            <div className="mx-auto max-w-xl rounded-lg border border-rose-200 bg-white p-6 text-xs text-rose-900 dark:border-rose-900/70 dark:bg-slate-900 dark:text-rose-200">
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="h-4 w-4 text-rose-600" />
                <span>EPUB Tidak Dapat Dibuka</span>
              </div>
              <p className="mt-2 leading-relaxed">{loadError}</p>
              {metadata && !metadata.fileExistsOnDisk && onRelocateDocument && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await onRelocateDocument(doc.id);
                    onFeedback(res.message);
                  }}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-md border border-rose-300 px-3 py-1.5 font-semibold hover:bg-rose-50 dark:border-rose-800"
                >
                  <FolderSearch className="h-3.5 w-3.5" />
                  <span>Perbaiki Lokasi File</span>
                </button>
              )}
            </div>
          ) : loading && !activeChapter ? (
            <div className="flex h-64 items-center justify-center text-xs text-slate-500 dark:text-slate-400">
              Memuat bab EPUB...
            </div>
          ) : activeChapter ? (
            <article
              className={`mx-auto rounded-md border shadow-xs ${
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
            <div className="mx-auto max-w-xl rounded-md border border-slate-200 bg-white p-6 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
              {doc.indexingMessage}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
