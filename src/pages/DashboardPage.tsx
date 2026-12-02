import {
  AlertTriangle,
  FolderPlus,
  PackageCheck,
  PackageOpen,
  Pause,
  Play,
  RotateCw,
  Search,
  Square,
} from 'lucide-react';
import { useRef } from 'react';
import { formatBytes, formatDateTimeId } from '../services/formatters';
import { BackendLibraryStatistics } from '../services/libraryBackendService';
import {
  ActivityEvent,
  FolderNode,
  IndexingProgressSnapshot,
  LibraryDocument,
  NavSection,
} from '../types/library';

interface DashboardPageProps {
  isDesktopMode: boolean;
  desktopStats: BackendLibraryStatistics | null;
  backendError: string | null;
  onDismissBackendError: () => void;
  documents: LibraryDocument[];
  folders: FolderNode[];
  activities: ActivityEvent[];
  indexingProgress: IndexingProgressSnapshot;
  onStartIndexing: () => void;
  onPauseIndexing: () => void;
  onResumeIndexing: () => void;
  onCancelIndexing: () => void;
  onRetryFailed: () => void;
  onSelectDesktopFolder: () => void;
  onNavigate: (nav: NavSection) => void;
  onOpenExportModal: () => void;
  onFilesSelected: (files: FileList) => void;
}

export function DashboardPage({
  isDesktopMode,
  desktopStats,
  backendError,
  onDismissBackendError,
  documents,
  folders,
  activities,
  indexingProgress,
  onStartIndexing,
  onPauseIndexing,
  onResumeIndexing,
  onCancelIndexing,
  onRetryFailed,
  onSelectDesktopFolder,
  onNavigate,
  onOpenExportModal,
  onFilesSelected,
}: DashboardPageProps) {
  const folderInputRef = useRef<HTMLInputElement>(null);

  const totalDocs = isDesktopMode && desktopStats ? desktopStats.total_documents : documents.length;
  const totalPdf =
    isDesktopMode && desktopStats
      ? desktopStats.total_pdf
      : documents.filter((d) => d.format === 'PDF').length;
  const totalEpub =
    isDesktopMode && desktopStats
      ? desktopStats.total_epub
      : documents.filter((d) => d.format === 'EPUB').length;
  const indexedDocs =
    isDesktopMode && desktopStats
      ? desktopStats.indexed_documents
      : documents.filter((d) => d.indexingStatus === 'TEXT_AVAILABLE').length;
  const errorDocs =
    isDesktopMode && desktopStats
      ? desktopStats.error_documents
      : documents.filter((d) => d.indexingStatus === 'ERROR').length;
  const unindexedDocs =
    isDesktopMode && desktopStats
      ? desktopStats.unindexed_documents
      : documents.filter(
          (d) => d.indexingStatus !== 'TEXT_AVAILABLE' && d.indexingStatus !== 'ERROR',
        ).length;
  const totalFolders = isDesktopMode && desktopStats ? desktopStats.total_folders : folders.length;
  const totalBytes =
    isDesktopMode && desktopStats
      ? desktopStats.total_size_bytes
      : documents.reduce((acc, d) => acc + d.fileSizeBytes, 0);
  const dbBytes =
    isDesktopMode && desktopStats
      ? desktopStats.database_size_bytes
      : 4_420_000 + indexedDocs * 185_000;

  const progressPct = indexingProgress.progressPercent;
  const indexedPct = totalDocs > 0 ? Math.round((indexedDocs / totalDocs) * 100) : 0;
  const unindexedPct = totalDocs > 0 ? Math.round((unindexedDocs / totalDocs) * 100) : 0;
  const errorPct = totalDocs > 0 ? Math.max(0, 100 - indexedPct - unindexedPct) : 0;

  const isRunning = indexingProgress.state === 'running';
  const isPaused = indexingProgress.state === 'paused';

  const metrics = [
    { label: 'Total Dokumen', value: totalDocs.toLocaleString('id-ID'), sub: 'PDF & EPUB' },
    { label: 'Dokumen PDF', value: totalPdf.toLocaleString('id-ID'), sub: 'PyMuPDF engine' },
    { label: 'Dokumen EPUB', value: totalEpub.toLocaleString('id-ID'), sub: 'EbookLib engine' },
    { label: 'Sudah Terindeks', value: indexedDocs.toLocaleString('id-ID'), sub: `${indexedPct}% siap dicari` },
    { label: 'Belum Terindeks', value: unindexedDocs.toLocaleString('id-ID'), sub: 'Scan / Terproteksi / Pending' },
    { label: 'Dokumen Error', value: errorDocs.toLocaleString('id-ID'), sub: 'Gagal dibaca' },
    { label: 'Total Folder', value: totalFolders.toLocaleString('id-ID'), sub: 'Struktur bertingkat' },
    { label: 'Ukuran Koleksi', value: formatBytes(totalBytes), sub: `library.db ${formatBytes(dbBytes)}` },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        accept=".pdf,.epub"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onFilesSelected(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {backendError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
            <div>
              <div className="font-semibold">Kesalahan Koneksi Backend Lokal</div>
              <p className="mt-0.5 leading-relaxed">{backendError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onDismissBackendError}
            className="shrink-0 font-medium underline underline-offset-4"
          >
            Tutup
          </button>
        </div>
      )}

      {/* Header & Primary Action Row */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 dark:border-slate-800 md:flex-row md:items-end">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {isDesktopMode
              ? 'DESKTOP MODE · BACKEND PYTHON + SQLITE FTS5 AKTIF'
              : 'DATA DEMO · Pratinjau Browser (Jalankan via Electron untuk indexing file lokal)'}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Ringkasan Perpustakaan Digital
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Seluruh indeks teks disimpan lokal di <code className="font-mono-data">library.db</code> (SQLite FTS5) tanpa koneksi internet atau layanan AI.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (isDesktopMode) {
                onSelectDesktopFolder();
              } else {
                folderInputRef.current?.click();
              }
            }}
            className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            <span>Tambahkan Folder</span>
          </button>
          <button
            type="button"
            onClick={onStartIndexing}
            disabled={isRunning}
            className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <RotateCw className="h-3.5 w-3.5" />
            <span>{isDesktopMode ? 'Mulai Indexing' : 'Mulai Indexing (DEMO)'}</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('pencarian')}
            className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium whitespace-nowrap text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
          >
            <Search className="h-3.5 w-3.5" />
            <span>Cari Dokumen</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('impor')}
            className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <PackageOpen className="h-3.5 w-3.5" />
            <span>Import Library</span>
          </button>
          <button
            type="button"
            onClick={onOpenExportModal}
            className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <PackageCheck className="h-3.5 w-3.5" />
            <span>Export Library</span>
          </button>
        </div>
      </div>

      {/* 8-Metric Clean Structural Grid */}
      <section aria-label="Statistik koleksi">
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-slate-200 bg-slate-200 dark:border-slate-800 dark:bg-slate-800 sm:grid-cols-4">
          {metrics.map((metric) => (
            <div key={metric.label} className="bg-white p-4 dark:bg-slate-900">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {metric.label}
              </div>
              <div className="mt-1.5 text-2xl font-semibold tracking-tight text-slate-900 tabular-nums dark:text-slate-100">
                {metric.value}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{metric.sub}</div>
            </div>
          ))}
        </div>
      </section>

      {/* Progress Indexing & Format Distribution */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {isDesktopMode ? 'Progress Indexing Backend' : 'Progress Indexing Koleksi (Simulasi DEMO)'}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Pemrosesan bertahap hemat RAM per dokumen dengan dukungan pause, resume, dan batal.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {isRunning && (
                <button
                  type="button"
                  onClick={onPauseIndexing}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Pause className="h-3.5 w-3.5" />
                  <span>Pause</span>
                </button>
              )}
              {isPaused && (
                <button
                  type="button"
                  onClick={onResumeIndexing}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>Lanjutkan Indexing</span>
                </button>
              )}
              {(isRunning || isPaused) && (
                <button
                  type="button"
                  onClick={onCancelIndexing}
                  className="inline-flex items-center gap-1.5 rounded-md border border-rose-200 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-300 dark:hover:bg-rose-950/40"
                >
                  <Square className="h-3 w-3" />
                  <span>Batal</span>
                </button>
              )}
              {!isRunning && !isPaused && (
                <button
                  type="button"
                  onClick={onStartIndexing}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>{isDesktopMode ? 'Jalankan Indexing' : 'Jalankan Ulang (DEMO)'}</span>
                </button>
              )}
              {indexingProgress.failed > 0 && !isRunning && (
                <button
                  type="button"
                  onClick={onRetryFailed}
                  className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300 dark:hover:bg-amber-950/30"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                  <span>Coba Ulang Gagal ({indexingProgress.failed})</span>
                </button>
              )}
            </div>
          </div>

          <div className="mt-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
              <span className="truncate">
                {isRunning
                  ? `Memproses: ${indexingProgress.currentDocument || 'Memindai...'}`
                  : isPaused
                    ? `Dijeda pada ${indexingProgress.processedFiles}/${indexingProgress.totalFiles} dokumen`
                    : indexingProgress.state === 'cancelled'
                      ? 'Indexing dibatalkan oleh pengguna'
                      : 'Pemeriksaan koleksi selesai'}
              </span>
              <span className="font-mono-data font-medium text-slate-900 dark:text-slate-100">
                {indexingProgress.processedFiles} / {indexingProgress.totalFiles} ({progressPct}%) ·{' '}
                {indexingProgress.elapsedSeconds.toFixed(1)}s
              </span>
            </div>
            <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
              <div
                className="h-full bg-slate-900 transition-all duration-200 dark:bg-slate-100"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            <div className="mt-3 grid grid-cols-3 gap-3 text-xs text-slate-600 dark:text-slate-400 sm:grid-cols-6">
              <div>
                <div>Ditemukan</div>
                <div className="font-mono-data font-semibold text-slate-900 dark:text-slate-100">
                  {indexingProgress.totalFiles}
                </div>
              </div>
              <div>
                <div>PDF / EPUB</div>
                <div className="font-mono-data font-semibold text-slate-900 dark:text-slate-100">
                  {indexingProgress.totalPdf} / {indexingProgress.totalEpub}
                </div>
              </div>
              <div>
                <div>Berhasil</div>
                <div className="font-mono-data font-semibold text-emerald-700 dark:text-emerald-400">
                  {indexingProgress.succeeded}
                </div>
              </div>
              <div>
                <div>Gagal</div>
                <div className="font-mono-data font-semibold text-rose-700 dark:text-rose-400">
                  {indexingProgress.failed}
                </div>
              </div>
              <div>
                <div>Belum Terindeks</div>
                <div className="font-mono-data font-semibold text-amber-700 dark:text-amber-400">
                  {indexingProgress.unindexed}
                </div>
              </div>
              <div>
                <div>Dilewati</div>
                <div className="font-mono-data font-semibold text-slate-900 dark:text-slate-100">
                  {indexingProgress.skipped}
                </div>
              </div>
            </div>
          </div>

          <div className="mt-5 border-t border-slate-100 pt-4 dark:border-slate-800">
            <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Distribusi Status Dokumen
            </div>
            <div className="mt-2.5 flex h-3 w-full overflow-hidden rounded-sm bg-slate-100 dark:bg-slate-800">
              <div
                style={{ width: `${indexedPct}%` }}
                className="bg-emerald-600 dark:bg-emerald-500"
                title={`Terindeks: ${indexedDocs}`}
              />
              <div
                style={{ width: `${unindexedPct}%` }}
                className="bg-amber-500"
                title={`Belum terindeks: ${unindexedDocs}`}
              />
              <div
                style={{ width: `${errorPct}%` }}
                className="bg-rose-600"
                title={`Error: ${errorDocs}`}
              />
            </div>
            <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1.5 text-xs text-slate-600 dark:text-slate-400">
              <span className="inline-flex items-center gap-2 tabular-nums">
                <span className="h-2.5 w-2.5 rounded-xs bg-emerald-600 dark:bg-emerald-500" />
                Terindeks Penuh ({indexedDocs})
              </span>
              <span className="inline-flex items-center gap-2 tabular-nums">
                <span className="h-2.5 w-2.5 rounded-xs bg-amber-500" />
                Belum Terindeks / Terproteksi ({unindexedDocs})
              </span>
              <span className="inline-flex items-center gap-2 tabular-nums">
                <span className="h-2.5 w-2.5 rounded-xs bg-rose-600" />
                Error ({errorDocs})
              </span>
            </div>
          </div>
        </section>

        {/* Recent Activities */}
        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Aktivitas Terakhir
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('riwayat')}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
            >
              Lihat riwayat baca
            </button>
          </div>
          {activities.length === 0 ? (
            <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
              Belum ada aktivitas tercatat pada sesi ini.
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
              {activities.slice(0, 5).map((act) => (
                <li key={act.id} className="py-2.5 first:pt-0 last:pb-0">
                  <div className="text-xs leading-relaxed text-slate-800 dark:text-slate-200">
                    {act.description}
                  </div>
                  <div className="mt-0.5 font-mono-data text-[11px] text-slate-400 dark:text-slate-500">
                    {formatDateTimeId(act.timestamp)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
