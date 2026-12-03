import {
  BookOpen,
  ExternalLink,
  FileText,
  FolderOpen,
  LayoutGrid,
  List,
  MoreHorizontal,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { StatusText } from '../components/StatusText';
import { formatBytes, formatDateId } from '../services/formatters';
import { DocumentFormat, LibraryDocument, ReaderTarget } from '../types/library';

interface DocumentsPageProps {
  title: string;
  subtitle: string;
  documents: LibraryDocument[];
  forcedFormat?: DocumentFormat;
  isDesktopMode?: boolean;
  onOpenReader: (target: ReaderTarget) => void;
  onOpenWithDefaultReader?: (doc: LibraryDocument) => Promise<{ ok: boolean; message: string }>;
  onOpenWithSystemPicker?: (doc: LibraryDocument) => Promise<{ ok: boolean; message: string }>;
  onRevealInFolder?: (doc: LibraryDocument) => Promise<{ ok: boolean; message: string }>;
}

export function DocumentsPage({
  title,
  subtitle,
  documents,
  forcedFormat,
  isDesktopMode = false,
  onOpenReader,
  onOpenWithDefaultReader,
  onOpenWithSystemPicker,
  onRevealInFolder,
}: DocumentsPageProps) {
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [filterText, setFilterText] = useState('');
  const [sortBy, setSortBy] = useState<'title' | 'date' | 'size'>('title');
  const [openMenuDocId, setOpenMenuDocId] = useState<string | null>(null);

  useEffect(() => {
    if (!openMenuDocId) return;
    const handleClick = () => setOpenMenuDocId(null);
    window.addEventListener('click', handleClick);
    return () => window.removeEventListener('click', handleClick);
  }, [openMenuDocId]);

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return documents
      .filter((doc) => {
        if (forcedFormat && doc.format !== forcedFormat) return false;
        if (!q) return true;
        return (
          doc.title.toLowerCase().includes(q) ||
          doc.author.toLowerCase().includes(q) ||
          doc.relativePath.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (sortBy === 'date') return b.modifiedAt.localeCompare(a.modifiedAt);
        if (sortBy === 'size') return b.fileSizeBytes - a.fileSizeBytes;
        return a.title.localeCompare(b.title, 'id');
      });
  }, [documents, forcedFormat, filterText, sortBy]);

  const hasSecondaryActions = Boolean(
    onOpenWithDefaultReader || onOpenWithSystemPicker || onRevealInFolder,
  );

  const renderDocActionMenu = (doc: LibraryDocument) => {
    if (!hasSecondaryActions) return null;
    const isOpen = openMenuDocId === doc.id;
    return (
      <div
        className="relative"
        onClick={(e) => {
          e.stopPropagation();
        }}
      >
        <button
          type="button"
          onClick={() => setOpenMenuDocId(isOpen ? null : doc.id)}
          title="Menu aksi lainnya"
          aria-label={`Aksi lainnya untuk ${doc.title}`}
          aria-expanded={isOpen}
          className="rounded-md border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
        {isOpen && (
          <div className="absolute right-0 z-20 mt-1 w-52 rounded-lg border border-slate-200 bg-white p-1 text-left shadow-lg dark:border-slate-700 dark:bg-slate-900">
            {onOpenWithDefaultReader && (
              <button
                type="button"
                onClick={() => {
                  setOpenMenuDocId(null);
                  void onOpenWithDefaultReader(doc);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <ExternalLink className="h-3 w-3 shrink-0" />
                <span>Buka dengan Reader OS</span>
              </button>
            )}
            {onOpenWithSystemPicker && (
              <button
                type="button"
                onClick={() => {
                  setOpenMenuDocId(null);
                  void onOpenWithSystemPicker(doc);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <ExternalLink className="h-3 w-3 shrink-0" />
                <span>Open With... (Pilih App)</span>
              </button>
            )}
            {onRevealInFolder && (
              <button
                type="button"
                onClick={() => {
                  setOpenMenuDocId(null);
                  void onRevealInFolder(doc);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <FolderOpen className="h-3 w-3 shrink-0" />
                <span>Tampilkan di Explorer</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {isDesktopMode ? 'KOLEKSI LOKAL' : 'DATA DEMO'} · {filtered.length} dokumen ditampilkan
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {title}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Saring judul atau folder..."
            className="w-56 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
          <select
            aria-label="Urutkan dokumen"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'title' | 'date' | 'size')}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <option value="title">Urut: Judul (A–Z)</option>
            <option value="date">Urut: Terbaru</option>
            <option value="size">Urut: Ukuran File</option>
          </select>

          <div className="flex items-center rounded-md bg-slate-100 p-0.5 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`rounded-sm p-1.5 ${
                viewMode === 'list'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-500 hover:text-slate-900 dark:text-slate-400'
              }`}
              title="Tampilan Daftar"
              aria-label="Tampilan Daftar"
            >
              <List className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`rounded-sm p-1.5 ${
                viewMode === 'grid'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-500 hover:text-slate-900 dark:text-slate-400'
              }`}
              title="Tampilan Grid"
              aria-label="Tampilan Grid"
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          Tidak ada dokumen yang sesuai dengan penyaringan saat ini.
        </div>
      ) : viewMode === 'list' ? (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                <th className="px-4 py-3 font-medium">Judul &amp; Penulis</th>
                <th className="px-4 py-3 font-medium">Format</th>
                <th className="px-4 py-3 font-medium">Folder</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 text-right font-medium">Cakupan</th>
                <th className="px-4 py-3 text-right font-medium">Ukuran</th>
                <th className="px-4 py-3 text-right font-medium">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filtered.map((doc) => (
                <tr
                  key={doc.id}
                  className="transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                >
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {doc.title}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      {doc.author} · Diubah {formatDateId(doc.modifiedAt)}
                    </div>
                  </td>
                  <td className="px-4 py-3 font-medium text-slate-700 dark:text-slate-300">
                    <span className="inline-flex items-center gap-1.5">
                      {doc.format === 'PDF' ? (
                        <FileText className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
                      ) : (
                        <BookOpen className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                      )}
                      {doc.format}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono-data text-[11px] text-slate-600 dark:text-slate-400">
                    {doc.folderPath}
                  </td>
                  <td className="px-4 py-3">
                    <StatusText status={doc.indexingStatus} compact />
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-slate-600 dark:text-slate-300">
                    {doc.format === 'PDF'
                      ? `${doc.extractedPages + (doc.ocrPages ?? 0)}/${doc.totalPages} hal${
                          (doc.ocrPages ?? 0) > 0 ? ` (${doc.ocrPages} OCR)` : ''
                        }`
                      : `${doc.totalSections} bab`}
                  </td>
                  <td className="px-4 py-3 text-right font-mono-data text-slate-600 dark:text-slate-400">
                    {formatBytes(doc.fileSizeBytes)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenReader({
                            documentId: doc.id,
                            pageNumber: doc.format === 'PDF' ? 1 : undefined,
                            chapterId: doc.epubChapters?.[0]?.id,
                          })
                        }
                        className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-900 hover:text-white dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-100 dark:hover:text-slate-950"
                      >
                        Buka
                      </button>
                      {renderDocActionMenu(doc)}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((doc) => (
            <article
              key={doc.id}
              className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
            >
              <div>
                <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    {doc.format} · {formatBytes(doc.fileSizeBytes)}
                  </span>
                  <StatusText status={doc.indexingStatus} compact />
                </div>
                <h2 className="mt-2.5 text-base font-semibold text-slate-900 dark:text-slate-100">
                  {doc.title}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{doc.author}</p>
                <p className="mt-2 truncate font-mono-data text-[11px] text-slate-500 dark:text-slate-400">
                  {doc.relativePath}
                </p>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
                  {doc.format === 'PDF'
                    ? `${doc.totalPages} halaman`
                    : `${doc.totalSections} bagian`}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onOpenReader({
                        documentId: doc.id,
                        pageNumber: doc.format === 'PDF' ? 1 : undefined,
                        chapterId: doc.epubChapters?.[0]?.id,
                      })
                    }
                    className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
                  >
                    Baca Dokumen
                  </button>
                  {renderDocActionMenu(doc)}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
