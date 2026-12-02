import { BookOpen, ChevronLeft, ChevronRight, FileText, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { HighlightText } from '../components/HighlightText';
import { runDemoSearch } from '../services/searchService';
import {
  FolderNode,
  IndexingStatus,
  LibraryDocument,
  ReaderTarget,
  SearchFilters,
} from '../types/library';

interface SearchPageProps {
  documents: LibraryDocument[];
  folders: FolderNode[];
  initialQuery: string;
  onQueryChange: (q: string) => void;
  onOpenReader: (target: ReaderTarget) => void;
}

const PAGE_SIZE = 6;

const SUGGESTIONS = [
  '"komunikasi organisasi"',
  'komunikasi',
  'jaringan',
  'nusantara',
  'linux',
];

export function SearchPage({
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

  const filters: SearchFilters = {
    query: initialQuery,
    format,
    status,
    folderPath,
    sortBy,
  };

  const results = useMemo(() => runDemoSearch(documents, filters), [documents, filters]);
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
          MESIN PENCARI OFFLINE (DATA DEMO · SIMULASI FTS5)
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Cari Isi Dokumen PDF &amp; EPUB
        </h1>

        {/* Prominent Large Search Input */}
        <div className="relative mt-4">
          <Search
            className="pointer-events-none absolute top-1/2 left-4 h-5 w-5 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={initialQuery}
            onChange={(e) => handleQueryUpdate(e.target.value)}
            placeholder='Masukkan kata atau frasa, misalnya: "komunikasi organisasi" atau jaringan'
            autoFocus
            className="w-full rounded-lg border border-slate-300 bg-white py-3.5 pr-4 pl-12 text-base text-slate-900 shadow-xs placeholder:text-slate-400 focus:border-slate-900 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-slate-300"
          />
        </div>

        {/* Example Quick Query Links */}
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
            <option value="TEXT_AVAILABLE">TEXT AVAILABLE</option>
            <option value="MIXED_CONTENT">MIXED CONTENT</option>
            <option value="LIKELY_SCANNED">LIKELY SCANNED</option>
            <option value="PROTECTED">PROTECTED</option>
            <option value="ERROR">ERROR</option>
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
            Pencarian mencakup judul, penulis, nama folder, halaman PDF, serta isi bab dan subbab EPUB.
          </p>
        </div>
      ) : results.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            Tidak ditemukan kecocokan untuk &ldquo;{initialQuery}&rdquo;.
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Coba ubah kata kunci atau periksa halaman Belum Terindeks untuk dokumen pindai/terproteksi.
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
            {pagedResults.map((item) => (
              <article key={item.id} className="p-5 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      {item.format === 'PDF' ? (
                        <FileText className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                      ) : (
                        <BookOpen className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                      )}
                      <span className="font-semibold text-slate-700 dark:text-slate-300">
                        {item.format}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate font-mono-data">{item.folderPath}</span>
                      {item.pageNumber && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-slate-700 tabular-nums dark:text-slate-300">
                            Halaman {item.pageNumber}
                          </span>
                        </>
                      )}
                      {item.chapterTitle && (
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
                      {item.title}
                    </h2>
                    <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {item.author} · <span className="font-mono-data">{item.relativePath}</span>
                    </div>

                    <p className="mt-3 font-serif-reader text-sm leading-relaxed text-slate-700 dark:text-slate-300">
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
                    {item.format === 'PDF' ? 'BUKA HALAMAN' : 'BUKA BAGIAN'}
                  </button>
                </div>
              </article>
            ))}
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
