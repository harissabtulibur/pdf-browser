import {
  AlertCircle,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  FileText,
  FolderOpen,
  ScanText,
  Search,
  Tag,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { HighlightText } from '../components/HighlightText';
import { getMatchTypeMeta } from '../services/formatters';
import { libraryBackendService } from '../services/libraryBackendService';
import { runDemoSearch } from '../services/searchService';
import {
  FolderNode,
  IndexingStatus,
  LibraryDocument,
  ReaderTarget,
  SearchFilters,
  SearchResultItem,
} from '../types/library';

interface SearchPageProps {
  isDesktopMode: boolean;
  documents: LibraryDocument[];
  folders: FolderNode[];
  initialQuery: string;
  onQueryChange: (q: string) => void;
  onOpenReader: (target: ReaderTarget) => void;
}

const PAGE_SIZE = 6;

const SUGGESTIONS = [
  '"komunikasi organisasi"',
  '"prasasti kedukan bukit"',
  '"Arsip Kolonial"',
  'komunikasi',
  'jaringan',
  'Sejarah',
];

export function SearchPage({
  isDesktopMode,
  documents,
  folders,
  initialQuery,
  onQueryChange,
  onOpenReader,
}: SearchPageProps) {
  const [format, setFormat] = useState<'ALL' | 'PDF' | 'EPUB'>('ALL');
  const [status, setStatus] = useState<'ALL' | IndexingStatus>('ALL');
  const [folderPath, setFolderPath] = useState('');
  const [sortBy, setSortBy] = useState<'relevance' | 'name' | 'date'>('relevance');
  const [page, setPage] = useState(1);
  const [desktopResults, setDesktopResults] = useState<SearchResultItem[]>([]);
  const [desktopLoading, setDesktopLoading] = useState(false);

  const filters: SearchFilters = useMemo(
    () => ({
      query: initialQuery,
      format,
      status,
      folderPath,
      sortBy,
    }),
    [initialQuery, format, status, folderPath, sortBy],
  );

  useEffect(() => {
    if (!isDesktopMode) return;
    if (!filters.query.trim()) {
      setDesktopResults([]);
      return;
    }
    let cancelled = false;
    setDesktopLoading(true);
    libraryBackendService
      .search(filters, 200, 0)
      .then((res) => {
        if (!cancelled) {
          setDesktopResults(res.items);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDesktopResults([]);
        }
      })
      .finally(() => {
        if (!cancelled) setDesktopLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isDesktopMode, filters]);

  const demoResults = useMemo(
    () => (isDesktopMode ? [] : runDemoSearch(documents, filters)),
    [isDesktopMode, documents, filters],
  );

  const results = isDesktopMode ? desktopResults : demoResults;
  const totalPages = Math.max(1, Math.ceil(results.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagedResults = results.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const handleQueryUpdate = (val: string) => {
    onQueryChange(val);
    setPage(1);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="border-b border-slate-200 pb-5 dark:border-slate-800">
        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
          {isDesktopMode
            ? 'MESIN PENCARI SQLITE FTS5 · ISI DOKUMEN, HASIL OCR & METADATA FALLBACK'
            : 'MESIN PENCARI OFFLINE (DATA DEMO · SIMULASI FTS5 + OCR + METADATA FALLBACK)'}
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Cari Isi Dokumen PDF &amp; EPUB
        </h1>

        <div className="relative mt-4">
          <Search
            className="pointer-events-none absolute top-1/2 left-4 h-5 w-5 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={initialQuery}
            onChange={(e) => handleQueryUpdate(e.target.value)}
            placeholder='Masukkan kata, frasa ("..."), atau judul dokumen gagal OCR...'
            autoFocus
            className="w-full rounded-lg border border-slate-300 bg-white py-3.5 pr-4 pl-12 text-base text-slate-900 shadow-xs placeholder:text-slate-400 focus:border-slate-900 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-slate-300"
          />
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span>Contoh kueri:</span>
          {SUGGESTIONS.map((term) => (
            <button
              key={term}
              type="button"
              onClick={() => handleQueryUpdate(term)}
              className="font-mono-data underline decoration-slate-300 underline-offset-4 hover:text-slate-900 dark:decoration-slate-700 dark:hover:text-slate-100"
            >
              {term}
            </button>
          ))}
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center rounded-md bg-slate-100 p-0.5 dark:bg-slate-800">
            {(['ALL', 'PDF', 'EPUB'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => {
                  setFormat(fmt);
                  setPage(1);
                }}
                className={`rounded-sm px-3 py-1.5 text-xs font-medium transition-colors ${
                  format === fmt
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                {fmt === 'ALL' ? 'Semua Format' : fmt}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter status indexing"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as 'ALL' | IndexingStatus);
              setPage(1);
            }}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="ALL">Semua Status</option>
            <option value="COMPLETED">COMPLETED</option>
            <option value="TEXT_AVAILABLE">TEXT AVAILABLE</option>
            <option value="PARTIAL">PARTIAL</option>
            <option value="OCR_PENDING">OCR PENDING</option>
            <option value="PROTECTED">PROTECTED</option>
            <option value="DRM_PROTECTED">DRM PROTECTED</option>
            <option value="FAILED">FAILED</option>
          </select>

          <select
            aria-label="Filter folder"
            value={folderPath}
            onChange={(e) => {
              setFolderPath(e.target.value);
              setPage(1);
            }}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="">Semua Folder</option>
            {folders.map((f) => (
              <option key={f.id} value={f.relativePath}>
                {f.relativePath}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="text-slate-500 dark:text-slate-400">Urutkan:</span>
          <select
            aria-label="Urutkan hasil"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'relevance' | 'name' | 'date')}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="relevance">Relevansi</option>
            <option value="name">Nama Dokumen</option>
            <option value="date">Tanggal Diubah</option>
          </select>
        </div>
      </div>

      {/* Results Output */}
      {!initialQuery.trim() ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            Ketik kata kunci atau frasa dalam tanda kutip untuk mencari isi dokumen.
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Lapisan 1 mencari teks PDF, hasil OCR offline, dan bab EPUB. Lapisan 2 menjamin dokumen yang gagal OCR tetap ditemukan lewat judul, nama file, penulis, atau folder.
          </p>
        </div>
      ) : desktopLoading ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          Mencari pada indeks lokal SQLite FTS5...
        </div>
      ) : results.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            Tidak ditemukan kecocokan untuk &ldquo;{initialQuery}&rdquo;.
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Coba ubah kata kunci atau periksa halaman Belum Terindeks untuk menjalankan OCR lokal.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="tabular-nums">
              Ditemukan <strong className="text-slate-900 dark:text-slate-100">{results.length}</strong> kecocokan
            </span>
            <span className="tabular-nums">
              Halaman {currentPage} dari {totalPages}
            </span>
          </div>

          <div className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            {pagedResults.map((item) => {
              const matchMeta = getMatchTypeMeta(item.matchType);
              const matchColor =
                matchMeta.tone === 'success'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : matchMeta.tone === 'info'
                    ? 'text-sky-700 dark:text-sky-400'
                    : matchMeta.tone === 'warning'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-slate-600 dark:text-slate-400';

              return (
                <article
                  key={item.id}
                  className="p-5 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                >
                  <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        {item.format === 'PDF' ? (
                          <FileText className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                        ) : (
                          <BookOpen className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                        )}
                        <span className="font-semibold text-slate-700 dark:text-slate-300">
                          {item.format}
                        </span>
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
                        <span className="truncate font-mono-data">{item.folderPath}</span>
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
                      </div>

                      <h2 className="mt-1.5 text-base font-semibold text-slate-900 dark:text-slate-100">
                        <HighlightText text={item.title} query={initialQuery} />
                      </h2>
                      <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        <HighlightText text={item.author} query={initialQuery} /> ·{' '}
                        <span className="font-mono-data">
                          <HighlightText text={item.relativePath} query={initialQuery} />
                        </span>
                      </div>

                      {item.isFallbackMatch && item.fallbackNotice && (
                        <div className="mt-2.5 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-200">
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>{item.fallbackNotice}</span>
                        </div>
                      )}

                      <p className="mt-2.5 font-serif-reader text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                        <HighlightText text={item.snippet} query={initialQuery} />
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        onOpenReader({
                          documentId: item.documentId,
                          pageNumber: item.pageNumber,
                          chapterId: item.chapterId,
                          highlightQuery: initialQuery,
                        })
                      }
                      className="shrink-0 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold tracking-wide whitespace-nowrap text-slate-900 hover:bg-slate-900 hover:text-white dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-100 dark:hover:text-slate-950"
                    >
                      {item.isFallbackMatch
                        ? 'BUKA DOKUMEN'
                        : item.format === 'PDF'
                          ? 'BUKA HALAMAN'
                          : 'BUKA BAGIAN'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                disabled={currentPage <= 1}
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
                disabled={currentPage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300"
              >
                <span>Berikutnya</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
