import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Clock,
  Database,
  ExternalLink,
  FileText,
  FolderOpen,
  FolderSearch,
  RotateCcw,
  ScanText,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HighlightText } from '../components/HighlightText';
import { StatusText } from '../components/StatusText';
import { getMatchTypeMeta, isDocumentIndexed } from '../services/formatters';
import { libraryBackendService } from '../services/libraryBackendService';
import { runDemoSearchPayload } from '../services/searchService';
import {
  DatabaseProfileInfo,
  ExternalPdfOpenResult,
  FolderNode,
  IndexingProgressSnapshot,
  IndexingStatus,
  LibraryDocument,
  NavSection,
  ReaderTarget,
  SearchFilters,
  SearchHistoryItem,
  SearchIndexFilter,
  SearchResponsePayload,
  SearchSortBy,
} from '../types/library';

interface SearchPageProps {
  isDesktopMode: boolean;
  databaseProfiles?: DatabaseProfileInfo[];
  activeDatabaseId?: string;
  documents: LibraryDocument[];
  folders: FolderNode[];
  authors: string[];
  indexingProgress: IndexingProgressSnapshot;
  initialQuery: string;
  searchHistory: SearchHistoryItem[];
  onQueryChange: (q: string) => void;
  onRecordSearchHistory: (query: string, resultCount: number) => void;
  onDeleteSearchHistory: (id: string) => void;
  onClearSearchHistory: () => void;
  onOpenReader: (target: ReaderTarget) => void;
  onOpenPdfAtPage?: (target: {
    documentId: string;
    databaseId?: string;
    pageNumber?: number;
    absolutePath?: string | null;
    fileExistsOnDisk?: boolean;
  }) => Promise<ExternalPdfOpenResult>;
  onOpenWithDefaultReader?: (doc: LibraryDocument, databaseId?: string) => Promise<{ ok: boolean; message: string }>;
  onOpenWithSystemPicker?: (doc: LibraryDocument, databaseId?: string) => Promise<{ ok: boolean; message: string }>;
  onRevealInFolder?: (doc: LibraryDocument, databaseId?: string) => Promise<{ ok: boolean; message: string }>;
  onRelocateDocument: (docId: string, databaseId?: string) => Promise<{ ok: boolean; message: string }>;
  onNavigate?: (nav: NavSection) => void;
}

const SUGGESTIONS = [
  '"komunikasi organisasi"',
  '"prasasti kedukan bukit"',
  'jaringan TCP',
  '"Arsip Kolonial"',
  'sosiologi',
  'Sejarah',
];

export function SearchPage({
  isDesktopMode,
  databaseProfiles = [],
  activeDatabaseId = 'default',
  documents,
  folders,
  authors,
  indexingProgress,
  initialQuery,
  searchHistory,
  onQueryChange,
  onRecordSearchHistory,
  onDeleteSearchHistory,
  onClearSearchHistory,
  onOpenReader,
  onOpenPdfAtPage,
  onOpenWithDefaultReader,
  onOpenWithSystemPicker,
  onRevealInFolder,
  onRelocateDocument,
  onNavigate,
}: SearchPageProps) {
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery);
  const [format, setFormat] = useState<'ALL' | 'PDF' | 'EPUB'>('ALL');
  const [indexFilter, setIndexFilter] = useState<SearchIndexFilter>('all');
  const [status, setStatus] = useState<'ALL' | IndexingStatus>('ALL');
  const [folderPath, setFolderPath] = useState('');
  const [author, setAuthor] = useState('');
  const [includeMissing, setIncludeMissing] = useState(false);
  const [searchAllDatabases, setSearchAllDatabases] = useState(true);
  const [sortBy, setSortBy] = useState<SearchSortBy>('relevance');
  const [pageSize, setPageSize] = useState<number>(20);
  const [page, setPage] = useState(1);

  const [desktopResponse, setDesktopResponse] = useState<SearchResponsePayload | null>(null);
  const [desktopLoading, setDesktopLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [openingExternalId, setOpeningExternalId] = useState<string | null>(null);
  const [externalPdfNotice, setExternalPdfNotice] = useState<{
    documentId: string;
    databaseId?: string;
    title: string;
    result: ExternalPdfOpenResult;
  } | null>(null);

  const requestSeqRef = useRef(0);
  const hasMultipleDatabases = isDesktopMode && databaseProfiles.length > 1;
  const effectiveMultiDb = hasMultipleDatabases && searchAllDatabases;

  // Debounce query changes (280 ms) to prevent heavy repeated queries per keystroke
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(initialQuery);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [initialQuery]);

  const filters: SearchFilters = useMemo(
    () => ({
      query: debouncedQuery,
      format,
      status,
      indexFilter,
      folderPath,
      author,
      includeMissing,
      searchAllDatabases: effectiveMultiDb,
      sortBy,
    }),
    [
      debouncedQuery,
      format,
      status,
      indexFilter,
      folderPath,
      author,
      includeMissing,
      effectiveMultiDb,
      sortBy,
    ],
  );

  const hasActiveFilters =
    format !== 'ALL' ||
    indexFilter !== 'all' ||
    status !== 'ALL' ||
    folderPath !== '' ||
    author !== '' ||
    includeMissing;

  const resetFilters = () => {
    setFormat('ALL');
    setIndexFilter('all');
    setStatus('ALL');
    setFolderPath('');
    setAuthor('');
    setIncludeMissing(false);
    setPage(1);
  };

  // Run SQLite FTS5 search in Desktop Mode with stale-request cancellation
  useEffect(() => {
    if (!isDesktopMode) return;
    const seq = ++requestSeqRef.current;
    const offset = (page - 1) * pageSize;

    setDesktopLoading(true);
    setSearchError(null);
    libraryBackendService
      .search(filters, pageSize, offset)
      .then((res) => {
        if (seq !== requestSeqRef.current) return;
        setDesktopResponse(res);
      })
      .catch((err) => {
        if (seq !== requestSeqRef.current) return;
        setSearchError(err instanceof Error ? err.message : 'Terjadi kesalahan saat mencari.');
        setDesktopResponse(null);
      })
      .finally(() => {
        if (seq === requestSeqRef.current) {
          setDesktopLoading(false);
        }
      });
  }, [isDesktopMode, filters, page, pageSize]);

  // Run client-side search in Browser Preview mode (only when Electron is absent)
  const demoResponse = useMemo(() => {
    if (isDesktopMode) return null;
    return runDemoSearchPayload(documents, filters, pageSize, (page - 1) * pageSize);
  }, [isDesktopMode, documents, filters, pageSize, page]);

  const activeResponse = isDesktopMode ? desktopResponse : demoResponse;
  const results = activeResponse?.items ?? [];

  const totalMatches = activeResponse?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalMatches / pageSize));
  const currentPage = Math.min(page, totalPages);

  // Automatically record search query into local search history after user settles on a query
  useEffect(() => {
    if (!activeResponse || activeResponse.status === 'empty_query' || activeResponse.tooShort) {
      return;
    }
    const q = activeResponse.queryNormalized;
    if (!q) return;
    const timer = window.setTimeout(() => {
      onRecordSearchHistory(q, activeResponse.total);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [activeResponse, onRecordSearchHistory]);

  const applyImmediateQuery = useCallback(
    (nextQuery: string) => {
      onQueryChange(nextQuery);
      setDebouncedQuery(nextQuery);
      setPage(1);
    },
    [onQueryChange],
  );

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    applyImmediateQuery(initialQuery);
    if (activeResponse && activeResponse.queryNormalized) {
      onRecordSearchHistory(activeResponse.queryNormalized, activeResponse.total);
    }
  };

  const handleQueryInputChange = (val: string) => {
    onQueryChange(val);
    setPage(1);
  };

  const isIndexingActive =
    indexingProgress.state === 'running' || indexingProgress.state === 'paused';

  const handleRelocate = async (docId: string, databaseId?: string) => {
    const res = await onRelocateDocument(docId, databaseId);
    setActionFeedback(res.message);
    window.setTimeout(() => setActionFeedback(null), 4000);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      {/* Search Hero & Input */}
      <div className="border-b border-slate-200 pb-5 dark:border-slate-800">
        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
          {isDesktopMode
            ? 'MESIN PENCARI SQLITE FTS5 · ISI PDF, HASIL OCR OFFLINE, BAB EPUB & FALLBACK METADATA'
            : 'MESIN PENCARI OFFLINE (DATA DEMO · SIMULASI FTS5 + OCR + FALLBACK METADATA)'}
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Cari Isi Dokumen PDF &amp; EPUB
        </h1>

        <form onSubmit={handleFormSubmit} className="relative mt-4 flex gap-2">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-4 h-5 w-5 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              inputMode="search"
              value={initialQuery}
              onChange={(e) => handleQueryInputChange(e.target.value)}
              placeholder="Cari di sini"
              className="w-full rounded-lg border border-slate-300 bg-white py-3.5 pr-4 pl-12 text-base text-slate-900 shadow-xs placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:placeholder:text-transparent dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-slate-300"
            />
          </div>
          <button
            type="submit"
            className="shrink-0 rounded-lg bg-slate-900 px-5 py-3 text-sm font-semibold whitespace-nowrap text-white transition-colors hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
          >
            Cari
          </button>
        </form>

        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-500 dark:text-slate-400">
          <span>Contoh kueri:</span>
          {SUGGESTIONS.map((term) => (
            <button
              key={term}
              type="button"
              onClick={() => applyImmediateQuery(term)}
              className="font-mono-data underline decoration-slate-300 underline-offset-4 hover:text-slate-900 dark:decoration-slate-700 dark:hover:text-slate-100"
            >
              {term}
            </button>
          ))}
        </div>
      </div>

      {/* Live Indexing Banner when indexing/OCR runs concurrently */}
      {isIndexingActive && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-xs text-sky-900 dark:border-sky-900/70 dark:bg-sky-950/30 dark:text-sky-200">
          <span>
            Proses indexing &amp; OCR offline sedang berjalan ({indexingProgress.progressPercent}%).
            Pencarian tetap aktif dan tidak mengganggu proses indexing.
          </span>
          <span className="font-mono-data tabular-nums">
            {indexingProgress.processedFiles}/{indexingProgress.totalFiles} berkas
          </span>
        </div>
      )}

      {actionFeedback && (
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs font-medium text-slate-800 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
          {actionFeedback}
        </div>
      )}

      {externalPdfNotice && (
        <div
          role="status"
          className="flex flex-col justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100 sm:flex-row sm:items-center"
        >
          <div className="space-y-1">
            <div className="font-semibold">
              Buka PDF Asli — {externalPdfNotice.title} (Target: Halaman {externalPdfNotice.result.targetPage})
            </div>
            <p className="leading-relaxed">{externalPdfNotice.result.message}</p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
                onClick={() => {
                onOpenReader({
                  documentId: externalPdfNotice.documentId,
                  databaseId: externalPdfNotice.databaseId,
                  pageNumber: externalPdfNotice.result.targetPage,
                  highlightQuery: initialQuery,
                  skipResumePrompt: true,
                });
                setExternalPdfNotice(null);
              }}
              className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
            >
              Buka Halaman {externalPdfNotice.result.targetPage} di Aplikasi Internal
            </button>
            <button
              type="button"
              onClick={() => setExternalPdfNotice(null)}
              className="rounded-md border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200"
            >
              Tutup
            </button>
          </div>
        </div>
      )}

      {/* Combined Filters & Sort Toolbar */}
      <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
        {hasMultipleDatabases && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
            <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <Database className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
              <span className="font-medium">Cakupan Database Pencarian:</span>
            </div>
            <div className="flex items-center rounded-md bg-slate-100 p-0.5 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => {
                  setSearchAllDatabases(true);
                  setPage(1);
                }}
                className={`rounded-sm px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  searchAllDatabases
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                Semua Database ({databaseProfiles.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setSearchAllDatabases(false);
                  setPage(1);
                }}
                className={`rounded-sm px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  !searchAllDatabases
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                Database Aktif Saja
              </button>
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Format Segmented Control */}
            <div className="flex items-center rounded-md bg-slate-100 p-0.5 dark:bg-slate-800">
              {(['ALL', 'PDF', 'EPUB'] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => {
                    setFormat(fmt);
                    setPage(1);
                  }}
                  className={`rounded-sm px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                    format === fmt
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                  }`}
                >
                  {fmt === 'ALL' ? 'Semua Format' : fmt}
                </button>
              ))}
            </div>

            {/* Index Category Filter */}
            <select
              aria-label="Filter cakupan indeks"
              value={indexFilter}
              onChange={(e) => {
                setIndexFilter(e.target.value as SearchIndexFilter);
                setPage(1);
              }}
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <option value="all">Semua Dokumen</option>
              <option value="indexed">Sudah Terindeks</option>
              <option value="unindexed">Belum Terindeks</option>
              <option value="ocr">Dokumen dengan OCR</option>
              <option value="failed">Gagal / Terproteksi / Hilang</option>
            </select>

            {/* Folder Filter */}
            <select
              aria-label="Filter folder"
              value={folderPath}
              onChange={(e) => {
                setFolderPath(e.target.value);
                setPage(1);
              }}
              className="max-w-[200px] rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <option value="">Semua Folder</option>
              {folders.map((f) => (
                <option key={f.id} value={f.relativePath}>
                  {f.relativePath}
                </option>
              ))}
            </select>

            {/* Author Filter */}
            <select
              aria-label="Filter penulis"
              value={author}
              onChange={(e) => {
                setAuthor(e.target.value);
                setPage(1);
              }}
              className="max-w-[180px] rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <option value="">Semua Penulis</option>
              {authors.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>

            {/* Exact Status Filter */}
            <select
              aria-label="Filter status spesifik"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as 'ALL' | IndexingStatus);
                setPage(1);
              }}
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <option value="ALL">Status: Semua</option>
              <option value="COMPLETED">COMPLETED</option>
              <option value="TEXT_AVAILABLE">TEXT AVAILABLE</option>
              <option value="PARTIAL">PARTIAL</option>
              <option value="OCR_PENDING">OCR PENDING</option>
              <option value="PROTECTED">PROTECTED</option>
              <option value="DRM_PROTECTED">DRM PROTECTED</option>
              <option value="FAILED">FAILED</option>
              <option value="MISSING">MISSING</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={includeMissing}
                onChange={(e) => {
                  setIncludeMissing(e.target.checked);
                  setPage(1);
                }}
                className="rounded border-slate-300 dark:border-slate-700"
              />
              <span>Sertakan MISSING</span>
            </label>

            <div className="flex items-center gap-1.5">
              <span className="text-slate-500 dark:text-slate-400">Urutkan:</span>
              <select
                aria-label="Urutkan hasil"
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as SearchSortBy);
                  setPage(1);
                }}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              >
                <option value="relevance">Relevansi</option>
                <option value="title_asc">Judul A–Z</option>
                <option value="title_desc">Judul Z–A</option>
                <option value="recent">Terbaru Ditambahkan</option>
                <option value="format">Format (PDF / EPUB)</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-slate-500 dark:text-slate-400">Per halaman:</span>
              <select
                aria-label="Jumlah hasil per halaman"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs tabular-nums text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              >
                <option value={10}>10</option>
                <option value={20}>20</option>
                <option value={50}>50</option>
              </select>
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reset Filter</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Local Search History Bar */}
      {searchHistory.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 font-medium text-slate-600 dark:text-slate-300">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Riwayat Pencarian:</span>
            </span>
            {searchHistory.slice(0, 8).map((item) => (
              <span
                key={item.id}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
              >
                <button
                  type="button"
                  onClick={() => applyImmediateQuery(item.queryText)}
                  className="font-medium text-slate-700 hover:text-slate-950 dark:text-slate-200 dark:hover:text-white"
                >
                  {item.queryText}
                </button>
                <span className="text-[11px] text-slate-400 tabular-nums">
                  ({item.resultCount})
                </span>
                <button
                  type="button"
                  onClick={() => onDeleteSearchHistory(item.id)}
                  aria-label={`Hapus riwayat ${item.queryText}`}
                  className="ml-0.5 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
          <button
            type="button"
            onClick={onClearSearchHistory}
            className="inline-flex items-center gap-1 text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Hapus Semua</span>
          </button>
        </div>
      )}

      {/* States & Search Results */}
      {searchError ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-8 text-center dark:border-rose-900/70 dark:bg-rose-950/30">
          <p className="text-sm font-semibold text-rose-900 dark:text-rose-200">
            Terjadi kesalahan saat melakukan pencarian
          </p>
          <p className="mt-1 text-xs text-rose-700 dark:text-rose-300">{searchError}</p>
        </div>
      ) : activeResponse?.status === 'db_not_ready' ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-8 text-center dark:border-amber-900/70 dark:bg-amber-950/30">
          <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
            Database pencarian belum siap
          </p>
          <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">
            Tabel indeks SQLite FTS5 belum selesai diinisialisasi. Buka Dashboard untuk memindai folder perpustakaan.
          </p>
        </div>
      ) : activeResponse?.status === 'empty_library' || (!isDesktopMode && documents.length === 0) ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Belum ada dokumen dalam library
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Tambahkan folder berisi dokumen PDF atau EPUB dari Dashboard agar konten dan metadata dapat dicari secara offline.
          </p>
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="mt-4 rounded-md bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950"
            >
              Ke Dashboard Perpustakaan
            </button>
          )}
        </div>
      ) : !initialQuery.trim() ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            Ketik kata kunci, kombinasi kata, atau frasa dalam tanda kutip untuk mencari isi dokumen.
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Lapisan 1 mencari teks PDF, hasil OCR offline, dan bab/subbab EPUB. Lapisan 2 menjamin dokumen yang gagal OCR tetap ditemukan lewat judul, nama file, penulis, atau folder.
          </p>
        </div>
      ) : activeResponse?.tooShort ? (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            Pencarian terlalu pendek
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Masukkan minimal 2 karakter huruf atau angka agar pencarian SQLite FTS5 akurat.
          </p>
        </div>
      ) : desktopLoading && results.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          Mencari pada indeks lokal SQLite FTS5...
        </div>
      ) : results.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            Tidak ditemukan kecocokan untuk &ldquo;{initialQuery}&rdquo;.
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {hasActiveFilters
              ? 'Coba hapus sebagian filter aktif atau periksa halaman Belum Terindeks untuk menjalankan OCR lokal.'
              : 'Pastikan ejaan kata kunci benar atau periksa halaman Belum Terindeks untuk dokumen yang belum memiliki teks/OCR.'}
          </p>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="mt-4 inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Hapus Semua Filter</span>
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {/* Summary Counter Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <div className="flex flex-wrap items-center gap-2 tabular-nums">
              <span>
                Menampilkan{' '}
                <strong className="text-slate-900 dark:text-slate-100">
                  {(currentPage - 1) * pageSize + 1}–
                  {Math.min(currentPage * pageSize, totalMatches)}
                </strong>{' '}
                dari{' '}
                <strong className="text-slate-900 dark:text-slate-100">{totalMatches}</strong>{' '}
                kecocokan
              </span>
              {activeResponse && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Konten: {activeResponse.contentMatchCount} · OCR:{' '}
                    {activeResponse.ocrMatchCount} · Metadata Fallback:{' '}
                    {activeResponse.metadataMatchCount}
                    {(activeResponse.searchedDatabaseCount ?? 1) > 1
                      ? ` · ${activeResponse.searchedDatabaseCount} database`
                      : ''}
                  </span>
                </>
              )}
            </div>
            <span className="tabular-nums">
              Halaman {currentPage} dari {totalPages}
            </span>
          </div>

          <div className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            {results.map((item) => {
              const matchMeta = getMatchTypeMeta(item.matchType);
              const matchColor =
                matchMeta.tone === 'success'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : matchMeta.tone === 'info'
                    ? 'text-sky-700 dark:text-sky-400'
                    : matchMeta.tone === 'warning'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-slate-600 dark:text-slate-400';

              const showDocStatus =
                !isDocumentIndexed(item.indexingStatus) ||
                item.isMissing ||
                item.indexingStatus === 'MISSING';

              return (
                <article
                  key={item.id}
                  className="p-5 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                >
                  <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
                    <div className="min-w-0 flex-1">
                      {/* Zero-pill quiet metadata line */}
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        {item.format === 'PDF' ? (
                          <FileText className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                        ) : (
                          <BookOpen className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                        )}
                        <span className="font-semibold text-slate-700 dark:text-slate-300">
                          {item.format}
                        </span>
                        {item.databaseName && effectiveMultiDb && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-300">
                              <Database className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span>{item.databaseName}</span>
                              {item.databaseId === activeDatabaseId ? ' (Aktif)' : ''}
                            </span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className={`inline-flex items-center gap-1 font-semibold ${matchColor}`}>
                          {item.matchType === 'OCR' ? (
                            <ScanText className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : item.matchType === 'TITLE' || item.matchType === 'METADATA' ? (
                            <Tag className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>{matchMeta.label}</span>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="truncate font-mono-data">
                          {item.folderPath || 'Akar Perpustakaan'}
                        </span>
                        {item.pageNumber && !item.isFallbackMatch && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-slate-700 tabular-nums dark:text-slate-300">
                              Halaman {item.pageNumber}
                            </span>
                          </>
                        )}
                        {item.chapterTitle && !item.isFallbackMatch && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate font-medium text-slate-700 dark:text-slate-300">
                              {item.chapterTitle}
                              {item.subchapterTitle ? ` / ${item.subchapterTitle}` : ''}
                            </span>
                          </>
                        )}
                        {(item.totalDocMatches ?? 1) > 1 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              {item.totalDocMatches} kecocokan di dokumen
                            </span>
                          </>
                        )}
                        {showDocStatus && (
                          <>
                            <span aria-hidden="true">·</span>
                            <StatusText status={item.indexingStatus} compact />
                          </>
                        )}
                      </div>

                      <h2 className="mt-1.5 text-base font-semibold text-slate-900 dark:text-slate-100">
                        <HighlightText text={item.title} query={initialQuery} />
                      </h2>

                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                        <span>
                          Penulis: <HighlightText text={item.author} query={initialQuery} />
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          File:{' '}
                          <span className="font-mono-data">
                            <HighlightText text={item.fileName} query={initialQuery} />
                          </span>
                        </span>
                        {item.relativePath !== item.fileName && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate font-mono-data">
                              <HighlightText text={item.relativePath} query={initialQuery} />
                            </span>
                          </>
                        )}
                      </div>

                      {item.isMissing && (
                        <div className="mt-2.5 flex items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-200">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            Status <strong>MISSING</strong>: File sumber tidak ditemukan di disk. Perbarui lokasi berkas untuk membuka dokumen asli.
                          </span>
                        </div>
                      )}

                      {item.isFallbackMatch && item.fallbackNotice && (
                        <div className="mt-2.5 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-200">
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>{item.fallbackNotice}</span>
                        </div>
                      )}

                      {item.isFallbackMatch ? (
                        <div className="mt-2.5 text-xs text-slate-600 dark:text-slate-300">
                          <span className="font-medium">Metadata cocok:</span>{' '}
                          <span>{(item.matchedFields ?? ['Metadata']).join(', ')}</span>
                          <span aria-hidden="true"> · </span>
                          <HighlightText text={item.snippet} query={initialQuery} />
                        </div>
                      ) : (
                        <p className="mt-2.5 font-serif-reader text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                          <HighlightText text={item.snippet} query={initialQuery} />
                        </p>
                      )}

                      {item.matchedTerms && item.matchedTerms.length > 0 && (
                        <div className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
                          Kata kunci ditemukan:{' '}
                          <span className="font-mono-data font-medium text-slate-700 dark:text-slate-300">
                            {item.matchedTerms.join(', ')}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-col gap-2 sm:items-end">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenReader({
                            documentId: item.documentId,
                            databaseId: item.databaseId,
                            pageNumber: item.isFallbackMatch
                              ? item.format === 'PDF'
                                ? 1
                                : undefined
                              : item.pageNumber,
                            chapterId: item.isFallbackMatch ? undefined : item.chapterId,
                            sectionIdentifier: item.isFallbackMatch
                              ? undefined
                              : item.sectionIdentifier,
                            highlightQuery: initialQuery,
                            skipResumePrompt: true,
                          })
                        }
                        className="shrink-0 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold tracking-wide whitespace-nowrap text-slate-900 hover:bg-slate-900 hover:text-white dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-100 dark:hover:text-slate-950"
                      >
                        {item.format === 'PDF'
                          ? 'Buka di Aplikasi Internal'
                          : item.isFallbackMatch
                            ? 'BUKA DOKUMEN'
                            : 'BUKA BAGIAN'}
                      </button>

                      {item.format === 'PDF' && onOpenPdfAtPage && (
                        <button
                          type="button"
                          disabled={
                            Boolean(item.isMissing) ||
                            item.fileExistsOnDisk === false ||
                            openingExternalId === item.id
                          }
                          onClick={() => {
                            const targetPdfPage = Math.max(
                              1,
                              item.isFallbackMatch ? 1 : item.pageNumber ?? 1,
                            );
                            setOpeningExternalId(item.id);
                            void onOpenPdfAtPage({
                              documentId: item.documentId,
                              databaseId: item.databaseId,
                              pageNumber: targetPdfPage,
                              absolutePath: item.absolutePath,
                              fileExistsOnDisk: item.fileExistsOnDisk,
                            })
                              .then((res) => {
                                setActionFeedback(res.message);
                                if (!res.ok || !res.pageNavigationSupported) {
                                  setExternalPdfNotice({
                                    documentId: item.documentId,
                                    databaseId: item.databaseId,
                                    title: item.title,
                                    result: res,
                                  });
                                } else {
                                  setExternalPdfNotice(null);
                                }
                              })
                              .finally(() => {
                                setOpeningExternalId((curr) => (curr === item.id ? null : curr));
                              });
                          }}
                          title={`Buka file PDF asli langsung menuju Halaman ${
                            item.isFallbackMatch ? 1 : item.pageNumber ?? 1
                          } di pembaca PDF eksternal tanpa mengubah file`}
                          className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-3.5 py-1.5 text-xs font-medium whitespace-nowrap text-slate-800 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                        >
                          <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            {openingExternalId === item.id ? 'Membuka...' : 'Buka PDF Asli'}
                          </span>
                        </button>
                      )}

                      {!item.isMissing && (onOpenWithSystemPicker || onOpenWithDefaultReader || onRevealInFolder) && (
                        <div className="flex items-center gap-1.5">
                          {onOpenWithSystemPicker && (
                            <button
                              type="button"
                              onClick={() => {
                                const matchedDoc: LibraryDocument = documents.find(
                                  (d) =>
                                    d.id === item.documentId &&
                                    (!item.databaseId || item.databaseId === activeDatabaseId),
                                ) ?? {
                                  id: item.documentId,
                                  folderId: '',
                                  folderPath: item.folderPath,
                                  title: item.title,
                                  author: item.author,
                                  format: item.format,
                                  fileName: item.fileName,
                                  relativePath: item.relativePath,
                                  fileHash: '',
                                  fileSizeBytes: 0,
                                  totalPages: 0,
                                  extractedPages: 0,
                                  totalSections: 0,
                                  indexingStatus: item.indexingStatus,
                                  indexingMessage: '',
                                  indexedAt: null,
                                  modifiedAt: '',
                                  isDemo: false,
                                  absolutePath: item.absolutePath,
                                };
                                void onOpenWithSystemPicker(matchedDoc, item.databaseId);
                              }}
                              title="Pilih Aplikasi Pembaca (Open With... path file asli)"
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800"
                            >
                              <ExternalLink className="h-3 w-3" />
                              <span>Open With</span>
                            </button>
                          )}
                          {onRevealInFolder && (
                            <button
                              type="button"
                              onClick={() => {
                                const matchedDoc: LibraryDocument = documents.find(
                                  (d) =>
                                    d.id === item.documentId &&
                                    (!item.databaseId || item.databaseId === activeDatabaseId),
                                ) ?? {
                                  id: item.documentId,
                                  folderId: '',
                                  folderPath: item.folderPath,
                                  title: item.title,
                                  author: item.author,
                                  format: item.format,
                                  fileName: item.fileName,
                                  relativePath: item.relativePath,
                                  fileHash: '',
                                  fileSizeBytes: 0,
                                  totalPages: 0,
                                  extractedPages: 0,
                                  totalSections: 0,
                                  indexingStatus: item.indexingStatus,
                                  indexingMessage: '',
                                  indexedAt: null,
                                  modifiedAt: '',
                                  isDemo: false,
                                  absolutePath: item.absolutePath,
                                };
                                void onRevealInFolder(matchedDoc, item.databaseId);
                              }}
                              title="Tampilkan lokasi asli file di Explorer"
                              aria-label={`Tampilkan ${item.fileName} di Explorer`}
                              className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      )}

                      {item.isMissing && (
                        <button
                          type="button"
                          onClick={() => {
                            void handleRelocate(item.documentId, item.databaseId);
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium whitespace-nowrap text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:bg-slate-950 dark:text-rose-300 dark:hover:bg-rose-950/40"
                        >
                          <FolderSearch className="h-3.5 w-3.5" />
                          <span>Perbaiki Lokasi File</span>
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <button
                type="button"
                disabled={currentPage <= 1 || desktopLoading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>Sebelumnya</span>
              </button>
              <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
                Halaman {currentPage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={currentPage >= totalPages || desktopLoading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300"
              >
                <span>Muat Hasil Berikutnya</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
