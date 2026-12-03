import {
  AlertTriangle,
  BookmarkCheck,
  Check,
  Copy,
  Download,
  FileSearch,
  Pause,
  Play,
  RefreshCw,
  ScanText,
  Square,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { StatusText } from '../components/StatusText';
import { formatDateTimeId, isDocumentIndexed } from '../services/formatters';
import {
  DocumentErrorItem,
  FolderNode,
  IndexingProgressSnapshot,
  LibraryDocument,
  OcrCapabilities,
  ReaderTarget,
} from '../types/library';

interface UnindexedPageProps {
  documents: LibraryDocument[];
  folders: FolderNode[];
  ocrCapabilities: OcrCapabilities;
  indexingProgress?: IndexingProgressSnapshot;
  onOpenReader: (target: ReaderTarget) => void;
  onRetryIndex: (docId: string) => void;
  onStartOcr?: () => void;
  onPauseOcr?: () => void;
  onResumeOcr?: () => void;
  onCancelOcr?: () => void;
  onRetryOcr: (docId?: string) => void;
  onToggleNeedsReview: (docId: string) => void;
  onGetDocumentErrors: (docId: string) => Promise<DocumentErrorItem[]>;
  onExportCsv: (docs: LibraryDocument[]) => Promise<void>;
}

type CategoryFilter =
  | 'ALL'
  | 'OCR_QUEUE'
  | 'PARTIAL'
  | 'FAILED'
  | 'PROTECTED'
  | 'MISSING'
  | 'OCR_FAILED'
  | 'NEEDS_REVIEW';

export function UnindexedPage({
  documents,
  folders,
  ocrCapabilities,
  indexingProgress,
  onOpenReader,
  onRetryIndex,
  onStartOcr,
  onPauseOcr,
  onResumeOcr,
  onCancelOcr,
  onRetryOcr,
  onToggleNeedsReview,
  onGetDocumentErrors,
  onExportCsv,
}: UnindexedPageProps) {
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('ALL');
  const [formatFilter, setFormatFilter] = useState<'ALL' | 'PDF' | 'EPUB'>('ALL');
  const [folderFilter, setFolderFilter] = useState('');
  const [queryFilter, setQueryFilter] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const [errorModalDoc, setErrorModalDoc] = useState<LibraryDocument | null>(null);
  const [errorModalItems, setErrorModalItems] = useState<DocumentErrorItem[]>([]);
  const [loadingErrors, setLoadingErrors] = useState(false);

  const unindexedBase = useMemo(
    () => documents.filter((d) => !isDocumentIndexed(d.indexingStatus)),
    [documents],
  );

  const filteredDocs = useMemo(() => {
    const q = queryFilter.trim().toLowerCase();
    return unindexedBase.filter((d) => {
      if (formatFilter !== 'ALL' && d.format !== formatFilter) return false;
      if (folderFilter && !d.folderPath.toLowerCase().startsWith(folderFilter.toLowerCase())) {
        return false;
      }
      if (
        q &&
        !d.fileName.toLowerCase().includes(q) &&
        !d.title.toLowerCase().includes(q) &&
        !d.relativePath.toLowerCase().includes(q) &&
        !d.indexingMessage.toLowerCase().includes(q)
      ) {
        return false;
      }

      switch (categoryFilter) {
        case 'OCR_QUEUE':
          return (
            d.indexingStatus === 'OCR_PENDING' ||
            d.indexingStatus === 'OCR_PROCESSING' ||
            d.indexingStatus === 'LIKELY_SCANNED'
          );
        case 'PARTIAL':
          return d.indexingStatus === 'PARTIAL' || d.indexingStatus === 'MIXED_CONTENT';
        case 'FAILED':
          return d.indexingStatus === 'FAILED' || d.indexingStatus === 'ERROR';
        case 'PROTECTED':
          return d.indexingStatus === 'PROTECTED' || d.indexingStatus === 'DRM_PROTECTED';
        case 'MISSING':
          return d.indexingStatus === 'MISSING';
        case 'OCR_FAILED':
          return (
            (d.failedOcrPages ?? 0) > 0 ||
            d.ocrStatus === 'FAILED' ||
            d.ocrStatus === 'TESSERACT_MISSING'
          );
        case 'NEEDS_REVIEW':
          return Boolean(d.needsReview);
        case 'ALL':
        default:
          return true;
      }
    });
  }, [unindexedBase, categoryFilter, formatFilter, folderFilter, queryFilter]);

  const handleCopyPath = async (doc: LibraryDocument) => {
    try {
      await navigator.clipboard.writeText(doc.relativePath);
      setCopiedId(doc.id);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setActionNotice(`Lokasi file: ${doc.relativePath}`);
    }
  };

  const handleOpenErrorDetail = async (doc: LibraryDocument) => {
    setErrorModalDoc(doc);
    setLoadingErrors(true);
    const items = await onGetDocumentErrors(doc.id);
    setErrorModalItems(items);
    setLoadingErrors(false);
  };

  const filterTabs: Array<{ id: CategoryFilter; label: string; count: number }> = [
    { id: 'ALL', label: 'Semua Belum Penuh', count: unindexedBase.length },
    {
      id: 'OCR_QUEUE',
      label: 'Scan / Menunggu OCR',
      count: unindexedBase.filter((d) =>
        ['OCR_PENDING', 'OCR_PROCESSING', 'LIKELY_SCANNED'].includes(d.indexingStatus),
      ).length,
    },
    {
      id: 'PARTIAL',
      label: 'Sebagian (PARTIAL)',
      count: unindexedBase.filter((d) =>
        ['PARTIAL', 'MIXED_CONTENT'].includes(d.indexingStatus),
      ).length,
    },
    {
      id: 'FAILED',
      label: 'Gagal Total (FAILED)',
      count: unindexedBase.filter((d) => ['FAILED', 'ERROR'].includes(d.indexingStatus)).length,
    },
    {
      id: 'PROTECTED',
      label: 'Terproteksi / DRM',
      count: unindexedBase.filter((d) =>
        ['PROTECTED', 'DRM_PROTECTED'].includes(d.indexingStatus),
      ).length,
    },
    {
      id: 'MISSING',
      label: 'File Hilang',
      count: unindexedBase.filter((d) => d.indexingStatus === 'MISSING').length,
    },
    {
      id: 'OCR_FAILED',
      label: 'OCR Gagal / Kurang Paket',
      count: unindexedBase.filter(
        (d) =>
          (d.failedOcrPages ?? 0) > 0 ||
          d.ocrStatus === 'FAILED' ||
          d.ocrStatus === 'TESSERACT_MISSING',
      ).length,
    },
    {
      id: 'NEEDS_REVIEW',
      label: 'Perlu Diperiksa',
      count: unindexedBase.filter((d) => Boolean(d.needsReview)).length,
    },
  ];

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800 md:flex-row md:items-end">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            DIAGNOSTIK INDEXING, OCR LOKAL &amp; PENCADANGAN METADATA
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Daftar Dokumen Belum Terindeks ({unindexedBase.length})
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Dokumen yang menunggu OCR, terindeks sebagian, terproteksi, atau gagal diekstrak tetap tersimpan aman dan tetap dapat dicari melalui judul atau metadata.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void onRetryOcr();
              setActionNotice('Antrean OCR ulang dijalankan.');
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <ScanText className="h-3.5 w-3.5" />
            <span>Coba OCR Ulang Semua</span>
          </button>
          <button
            type="button"
            disabled={filteredDocs.length === 0}
            onClick={() => {
              void onExportCsv(filteredDocs);
            }}
            className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Ekspor Kegagalan ke CSV</span>
          </button>
        </div>
      </div>

      {indexingProgress && (onStartOcr || onPauseOcr || onResumeOcr || onCancelOcr) && (
        <div className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4 text-xs dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              Kontrol Antrean &amp; Checkpoint OCR per Halaman
            </div>
            <p className="text-slate-600 dark:text-slate-400">
              {indexingProgress.state === 'running' && indexingProgress.phase === 'ocr'
                ? `Sedang memproses OCR: ${indexingProgress.currentDocument || 'antrean'} (Hal ${
                    indexingProgress.currentPage || 1
                  }) · ${indexingProgress.ocrProcessedPages ?? 0}/${
                    indexingProgress.ocrTotalPages ?? 0
                  } halaman`
                : indexingProgress.state === 'paused' && indexingProgress.phase === 'ocr'
                  ? `OCR dijeda pada ${indexingProgress.ocrProcessedPages ?? 0}/${
                      indexingProgress.ocrTotalPages ?? 0
                    } halaman. Hasil halaman yang sudah selesai tetap tersimpan aman.`
                  : indexingProgress.state === 'cancelled'
                    ? 'Antrean OCR dibatalkan. Halaman OCR sebelumnya, bookmark, catatan, dan riwayat tetap aman.'
                    : 'Setiap halaman OCR dan entri FTS5 disimpan per halaman di library.db sehingga dapat dijeda, dibatalkan, dan dilanjutkan tanpa mengulang halaman yang sudah selesai.'}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {onStartOcr && indexingProgress.state !== 'running' && (
              <button
                type="button"
                onClick={() => {
                  onStartOcr();
                  setActionNotice('Antrean OCR dimulai dari halaman yang belum selesai.');
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Play className="h-3.5 w-3.5" />
                <span>Mulai OCR</span>
              </button>
            )}
            {onPauseOcr &&
              indexingProgress.state === 'running' &&
              indexingProgress.phase === 'ocr' && (
                <button
                  type="button"
                  onClick={onPauseOcr}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Pause className="h-3.5 w-3.5" />
                  <span>Pause OCR</span>
                </button>
              )}
            {onResumeOcr &&
              (indexingProgress.state === 'paused' || indexingProgress.state === 'cancelled') && (
                <button
                  type="button"
                  onClick={() => {
                    onResumeOcr();
                    setActionNotice('Melanjutkan OCR dari halaman yang tersisa.');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border border-sky-300 bg-sky-50 px-3 py-1.5 font-medium text-sky-900 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>Lanjutkan OCR</span>
                </button>
              )}
            {onCancelOcr &&
              (indexingProgress.state === 'running' || indexingProgress.state === 'paused') &&
              indexingProgress.phase === 'ocr' && (
                <button
                  type="button"
                  onClick={() => {
                    onCancelOcr();
                    setActionNotice('Proses OCR dibatalkan. Checkpoint halaman tetap tersimpan.');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border border-rose-200 bg-white px-3 py-1.5 font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:bg-slate-950 dark:text-rose-300 dark:hover:bg-rose-950/40"
                >
                  <Square className="h-3 w-3" />
                  <span>Batalkan OCR</span>
                </button>
              )}
          </div>
        </div>
      )}

      {!ocrCapabilities.ready && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-200">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="space-y-1.5">
              <div className="font-semibold">Status OCR Offline (Tesseract Lokal)</div>
              <p className="leading-relaxed">{ocrCapabilities.notice}</p>
              {ocrCapabilities.install_instructions.length > 0 && (
                <ul className="space-y-0.5 text-[11px] opacity-90">
                  {ocrCapabilities.install_instructions.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {actionNotice && (
        <div className="flex items-center justify-between rounded-md border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
          <span>{actionNotice}</span>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="font-medium underline underline-offset-4"
          >
            Tutup
          </button>
        </div>
      )}

      {/* 9-Category Diagnostic Filters */}
      <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap gap-1.5">
          {filterTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategoryFilter(tab.id)}
              className={`rounded-md border px-2.5 py-1.5 text-xs font-medium tabular-nums transition-colors ${
                categoryFilter === tab.id
                  ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-950'
                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              {tab.label} ({tab.count})
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 border-t border-slate-100 pt-3 dark:border-slate-800">
          <input
            type="search"
            value={queryFilter}
            onChange={(e) => setQueryFilter(e.target.value)}
            placeholder="Cari nama file, folder, atau pesan error..."
            className="w-64 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
          <select
            aria-label="Filter format dokumen belum terindeks"
            value={formatFilter}
            onChange={(e) => setFormatFilter(e.target.value as 'ALL' | 'PDF' | 'EPUB')}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="ALL">Format: PDF &amp; EPUB</option>
            <option value="PDF">Hanya PDF</option>
            <option value="EPUB">Hanya EPUB</option>
          </select>
          <select
            aria-label="Filter folder dokumen belum terindeks"
            value={folderFilter}
            onChange={(e) => setFolderFilter(e.target.value)}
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
      </div>

      {filteredDocs.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
          {unindexedBase.length === 0
            ? 'Seluruh dokumen di perpustakaan telah berhasil diindeks.'
            : 'Tidak ada dokumen bermasalah yang cocok dengan filter aktif.'}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                <th className="px-4 py-3 font-medium">Nama File &amp; Lokasi</th>
                <th className="px-4 py-3 font-medium">Format</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 text-right font-medium">Halaman (Tot / Teks / OCR / Gagal)</th>
                <th className="px-4 py-3 font-medium">Alasan / Percobaan Terakhir</th>
                <th className="px-4 py-3 text-right font-medium">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredDocs.map((doc) => {
                const failedPages =
                  (doc.failedExtractPages ?? 0) + (doc.failedOcrPages ?? 0);
                const ocrPages = doc.ocrPages ?? 0;

                return (
                  <tr
                    key={doc.id}
                    className="align-top transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                  >
                    <td className="max-w-xs px-4 py-3">
                      <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                        <span className="truncate">{doc.fileName}</span>
                        {doc.needsReview && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                            <BookmarkCheck className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Ditandai</span>
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 truncate font-mono-data text-[11px] text-slate-500 dark:text-slate-400">
                        {doc.relativePath}
                      </div>
                    </td>

                    <td className="px-4 py-3 font-medium text-slate-700 dark:text-slate-300">
                      {doc.format}
                    </td>

                    <td className="px-4 py-3">
                      <StatusText status={doc.indexingStatus} />
                      {doc.ocrStatus && doc.ocrStatus !== 'NOT_NEEDED' && (
                        <div className="mt-1 font-mono-data text-[11px] text-slate-500 dark:text-slate-400">
                          OCR: {doc.ocrStatus}
                        </div>
                      )}
                    </td>

                    <td className="px-4 py-3 text-right font-mono-data tabular-nums text-slate-700 dark:text-slate-300">
                      {doc.format === 'PDF' ? (
                        <span>
                          {doc.totalPages} / {doc.extractedPages} / {ocrPages} /{' '}
                          <span
                            className={
                              failedPages > 0 ? 'font-semibold text-rose-600 dark:text-rose-400' : ''
                            }
                          >
                            {failedPages}
                          </span>
                        </span>
                      ) : (
                        <span>{doc.totalSections} bagian</span>
                      )}
                    </td>

                    <td className="max-w-sm px-4 py-3">
                      <p className="line-clamp-2 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                        {doc.indexingMessage}
                      </p>
                      <div className="mt-1 font-mono-data text-[11px] text-slate-400 dark:text-slate-500">
                        Terakhir: {formatDateTimeId(doc.lastAttemptAt ?? doc.indexedAt)}
                      </div>
                    </td>

                    <td className="px-4 py-3 text-right">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onOpenReader({
                              documentId: doc.id,
                              pageNumber: doc.format === 'PDF' ? 1 : undefined,
                              chapterId: doc.epubChapters?.[0]?.id,
                            })
                          }
                          className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          Buka
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onRetryIndex(doc.id);
                            setActionNotice(`Menjadwalkan indexing ulang untuk ${doc.fileName}.`);
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          <RefreshCw className="h-3 w-3" />
                          <span>Indeks Ulang</span>
                        </button>
                        {doc.format === 'PDF' && (
                          <button
                            type="button"
                            onClick={() => {
                              onRetryOcr(doc.id);
                              setActionNotice(`Menjadwalkan OCR ulang untuk ${doc.fileName}.`);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                          >
                            <ScanText className="h-3 w-3" />
                            <span>OCR Ulang</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleOpenErrorDetail(doc)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          <FileSearch className="h-3 w-3" />
                          <span>Detail Error</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopyPath(doc)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                          title="Salin lokasi file"
                        >
                          {copiedId === doc.id ? (
                            <Check className="h-3 w-3 text-emerald-600" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          <span>{copiedId === doc.id ? 'Disalin' : 'Salin Lokasi'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleNeedsReview(doc.id)}
                          className={`rounded-md border px-2.5 py-1 text-[11px] font-medium ${
                            doc.needsReview
                              ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'
                          }`}
                        >
                          {doc.needsReview ? 'Hapus Tanda' : 'Tandai Periksa'}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Detail Error Modal */}
      {errorModalDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Detail Error: ${errorModalDoc.fileName}`}
            className="w-full max-w-2xl rounded-lg border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Detail Diagnostik Error — {errorModalDoc.fileName}
                </h2>
                <p className="mt-0.5 font-mono-data text-[11px] text-slate-500 dark:text-slate-400">
                  {errorModalDoc.relativePath}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setErrorModalDoc(null)}
                className="rounded-md p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Tutup modal detail error"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[60vh] space-y-3 overflow-y-auto p-5 text-xs">
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                <div className="font-semibold text-slate-800 dark:text-slate-200">
                  Ringkasan Status
                </div>
                <p className="mt-1 text-slate-600 dark:text-slate-400">
                  {errorModalDoc.indexingMessage}
                </p>
              </div>

              {loadingErrors ? (
                <p className="text-slate-500 dark:text-slate-400">Memuat catatan error...</p>
              ) : errorModalItems.length === 0 ? (
                <p className="text-slate-500 dark:text-slate-400">
                  Tidak ada log error tambahan di tabel indexing_errors.
                </p>
              ) : (
                <ul className="divide-y divide-slate-200 rounded-md border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                  {errorModalItems.map((err) => (
                    <li key={err.id} className="p-3">
                      <div className="flex items-center justify-between font-mono-data text-[11px]">
                        <span className="font-semibold text-rose-700 dark:text-rose-400">
                          {err.error_type}
                          {err.page_number ? ` · Halaman ${err.page_number}` : ''}
                        </span>
                        <span className="text-slate-400">{formatDateTimeId(err.created_at)}</span>
                      </div>
                      <p className="mt-1 text-slate-700 dark:text-slate-300">
                        {err.error_message}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
