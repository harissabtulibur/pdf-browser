import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Database,
  FileUp,
  FolderPlus,
  MoreHorizontal,
  PackageCheck,
  PackageOpen,
  Pause,
  Play,
  Plus,
  RotateCw,
  ScanText,
  Search,
  Square,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { formatBytes, formatDateTimeId, isDocumentIndexed } from '../services/formatters';
import { BackendLibraryStatistics } from '../services/libraryBackendService';
import {
  ActivityEvent,
  DatabaseProfileInfo,
  DesktopRuntimeInfo,
  FolderNode,
  IndexingProgressSnapshot,
  LibraryDocument,
  NavSection,
  OcrCapabilities,
  ReaderTarget,
  ReadingHistoryItem,
  ValidationReport,
} from '../types/library';

interface DashboardPageProps {
  isDesktopMode: boolean;
  runtimeInfo?: DesktopRuntimeInfo | null;
  databaseProfiles?: DatabaseProfileInfo[];
  activeDatabaseId?: string;
  onSwitchDatabase?: (profileId: string) => Promise<{ ok: boolean; message: string }>;
  onCreateDatabaseAndScanFolder?: (customName?: string) => Promise<{ ok: boolean; message: string }>;
  desktopStats: BackendLibraryStatistics | null;
  ocrCapabilities: OcrCapabilities;
  validationReport: ValidationReport;
  backendError: string | null;
  onDismissBackendError: () => void;
  onRetryBackend?: () => void;
  documents: LibraryDocument[];
  folders: FolderNode[];
  activities: ActivityEvent[];
  indexingProgress: IndexingProgressSnapshot;
  onStartIndexing: () => void;
  onPauseIndexing: () => void;
  onResumeIndexing: () => void;
  onCancelIndexing: () => void;
  onRetryFailed: () => void;
  onStartOcr: () => void;
  onSelectDesktopFolder: () => void;
  onNavigate: (nav: NavSection) => void;
  onOpenExportModal: () => void;
  onFilesSelected: (files: FileList) => void;
  onOpenDirectFile?: (files?: FileList) => void;
  onResetDatabase: () => Promise<{ ok: boolean; message: string }>;
  lastOpenedDocument?: ReadingHistoryItem | null;
  onOpenReader?: (target: ReaderTarget) => void;
}

export function DashboardPage({
  isDesktopMode,
  runtimeInfo,
  databaseProfiles = [],
  activeDatabaseId = 'default',
  onSwitchDatabase,
  onCreateDatabaseAndScanFolder,
  desktopStats,
  ocrCapabilities,
  validationReport,
  backendError,
  onDismissBackendError,
  onRetryBackend,
  documents,
  folders,
  activities,
  indexingProgress,
  onStartIndexing,
  onPauseIndexing,
  onResumeIndexing,
  onCancelIndexing,
  onRetryFailed,
  onStartOcr,
  onSelectDesktopFolder,
  onNavigate,
  onOpenExportModal,
  onFilesSelected,
  onOpenDirectFile,
  onResetDatabase,
  lastOpenedDocument,
  onOpenReader,
}: DashboardPageProps) {
  const folderInputRef = useRef<HTMLInputElement>(null);
  const directFileInputRef = useRef<HTMLInputElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [isResettingDb, setIsResettingDb] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [showNewDbScanForm, setShowNewDbScanForm] = useState(false);
  const [newDbNameInput, setNewDbNameInput] = useState('');
  const [isSwitchingDb, setIsSwitchingDb] = useState(false);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handleOutside = (ev: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(ev.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, [moreMenuOpen]);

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
      : documents.filter((d) => isDocumentIndexed(d.indexingStatus)).length;
  const errorDocs =
    isDesktopMode && desktopStats
      ? desktopStats.error_documents
      : documents.filter(
          (d) => d.indexingStatus === 'FAILED' || d.indexingStatus === 'ERROR',
        ).length;
  const unindexedDocs =
    isDesktopMode && desktopStats
      ? desktopStats.unindexed_documents
      : documents.filter(
          (d) =>
            !isDocumentIndexed(d.indexingStatus) &&
            d.indexingStatus !== 'FAILED' &&
            d.indexingStatus !== 'ERROR',
        ).length;
  const totalFolders = isDesktopMode && desktopStats ? desktopStats.total_folders : folders.length;
  const totalBytes =
    isDesktopMode && desktopStats
      ? desktopStats.total_size_bytes
      : documents.reduce((acc, d) => acc + d.fileSizeBytes, 0);
  const missingDocs =
    isDesktopMode && desktopStats
      ? (desktopStats.missing_documents ?? validationReport.missing_documents)
      : validationReport.missing_documents;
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
  const activeProfile =
    databaseProfiles.find((p) => p.id === activeDatabaseId) ?? databaseProfiles[0] ?? null;
  const activeDbLabel = activeProfile?.name || runtimeInfo?.activeProfileName || 'Database Utama';
  const activeDbFileName =
    activeProfile?.fileName ||
    (runtimeInfo?.dbPath ? runtimeInfo.dbPath.split(/[\\/]/).pop() : '') ||
    'library.db';

  const metrics = [
    { label: 'Total Dokumen', value: totalDocs.toLocaleString('id-ID'), sub: 'PDF & EPUB' },
    { label: 'Dokumen PDF', value: totalPdf.toLocaleString('id-ID'), sub: 'PyMuPDF + OCR lokal' },
    { label: 'Dokumen EPUB', value: totalEpub.toLocaleString('id-ID'), sub: 'EbookLib engine' },
    { label: 'Terindeks Penuh', value: indexedDocs.toLocaleString('id-ID'), sub: `${indexedPct}% siap dicari` },
    { label: 'Menunggu OCR / Sebagian', value: unindexedDocs.toLocaleString('id-ID'), sub: 'Scan / Partial / Terproteksi' },
    { label: 'Dokumen Gagal', value: errorDocs.toLocaleString('id-ID'), sub: 'Gagal dibaca / rusak' },
    { label: 'Total Folder', value: totalFolders.toLocaleString('id-ID'), sub: 'Struktur bertingkat' },
    { label: 'Ukuran Koleksi', value: formatBytes(totalBytes), sub: `${activeDbFileName} ${formatBytes(dbBytes)}` },
  ];

  const reportItems = [
    { label: '1. Total Dokumen Ditemukan', value: validationReport.total_documents },
    { label: '2. Terindeks Penuh (COMPLETED)', value: validationReport.indexed_fully },
    {
      label: '3. Terindeks via OCR (Dokumen / Halaman)',
      value: `${validationReport.indexed_via_ocr_docs} / ${validationReport.indexed_via_ocr_pages} hal`,
    },
    { label: '4. Terindeks Sebagian (PARTIAL)', value: validationReport.partial_documents },
    { label: '5. Menunggu OCR (OCR_PENDING)', value: validationReport.ocr_pending_documents },
    { label: '6. Gagal Indeks (FAILED)', value: validationReport.failed_documents },
    { label: '7. Terproteksi / DRM (PROTECTED)', value: validationReport.protected_documents },
    { label: '8. Dilewati (SKIPPED)', value: validationReport.skipped_documents },
    { label: '9. File Hilang (MISSING)', value: validationReport.missing_documents },
    {
      label: '10. Belum Bisa Dicari Isinya (Metadata Fallback)',
      value: validationReport.unsearchable_content_documents,
    },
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
      <input
        ref={directFileInputRef}
        type="file"
        accept=".pdf,.epub"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0 && onOpenDirectFile) {
            onOpenDirectFile(e.target.files);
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
          <div className="flex shrink-0 items-center gap-3">
            {onRetryBackend && (
              <button
                type="button"
                onClick={onRetryBackend}
                className="rounded-md border border-rose-300 bg-white px-2.5 py-1 font-medium text-rose-900 hover:bg-rose-100 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-200"
              >
                Muat Ulang DB
              </button>
            )}
            <button
              type="button"
              onClick={onDismissBackendError}
              className="font-medium underline underline-offset-4"
            >
              Tutup
            </button>
          </div>
        </div>
      )}

      {isDesktopMode && missingDocs > 0 && (
        <div className="rounded-lg border border-sky-200 bg-sky-50 p-4 text-xs text-sky-950 dark:border-sky-900/70 dark:bg-sky-950/30 dark:text-sky-100">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="space-y-1">
              <div className="font-semibold">
                Database Terdeteksi: {missingDocs.toLocaleString('id-ID')} dokumen berstatus file fisik hilang / belum ditautkan
              </div>
              <p className="leading-relaxed">
                Indeks teks, hasil OCR, bookmark, dan catatan di <code className="font-mono-data">library.db</code> tetap aman
                {totalDocs === 0 ? ' (metrik dokumen aktif di atas 0 karena folder sumber asli belum ditemukan/ditautkan)' : ''}.
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onNavigate('semua-dokumen')}
                className="rounded-md border border-sky-300 bg-white px-3 py-1.5 font-medium text-sky-900 hover:bg-sky-100 dark:border-sky-800 dark:bg-slate-900 dark:text-sky-200"
              >
                Lihat Semua Dokumen
              </button>
              <button
                type="button"
                onClick={onSelectDesktopFolder}
                className="rounded-md bg-sky-900 px-3 py-1.5 font-medium text-white hover:bg-sky-800 dark:bg-sky-200 dark:text-slate-950"
              >
                Tautkan Folder Koleksi
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Header & Primary Action Row */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 dark:border-slate-800 md:flex-row md:items-end">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {isDesktopMode
              ? 'DESKTOP MODE · BACKEND PYTHON + TESSERACT OCR LOKAL + SQLITE FTS5'
              : 'DATA DEMO · Pratinjau Browser (Jalankan via Electron untuk indexing & OCR file lokal)'}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Ringkasan Perpustakaan Digital
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Seluruh indeks teks, hasil OCR offline, dan metadata disimpan lokal di{' '}
            <code className="font-mono-data">library.db</code> tanpa koneksi internet atau layanan cloud.
          </p>
          {isDesktopMode && runtimeInfo?.dbPath && (
            <p className="mt-1 break-all font-mono-data text-[11px] text-slate-500 dark:text-slate-400">
              DB aktif: {runtimeInfo.dbPath}
            </p>
          )}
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

          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setMoreMenuOpen((prev) => !prev)}
              aria-expanded={moreMenuOpen}
              aria-haspopup="menu"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
              <span>Menu Lainnya</span>
              <ChevronDown className="h-3 w-3 opacity-70" />
            </button>

            {moreMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 z-20 mt-1.5 w-60 rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-900"
              >
                {onOpenDirectFile && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      if (isDesktopMode) {
                        onOpenDirectFile();
                      } else {
                        directFileInputRef.current?.click();
                      }
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <FileUp className="h-3.5 w-3.5 shrink-0" />
                    <span>Buka File di Reader...</span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenExportModal();
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <PackageCheck className="h-3.5 w-3.5 shrink-0" />
                  <span>Ekspor Perpustakaan (.uolbackup)</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onNavigate('impor');
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <PackageOpen className="h-3.5 w-3.5 shrink-0" />
                  <span>Impor Perpustakaan</span>
                </button>
                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                <button
                  type="button"
                  role="menuitem"
                  disabled={isResettingDb}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setConfirmResetOpen((prev) => !prev);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:text-rose-300 dark:hover:bg-rose-950/40"
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  <span>Reset Database</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {confirmResetOpen && (
        <div
          role="region"
          aria-label="Konfirmasi reset database"
          className="flex flex-col justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 p-4 text-xs text-rose-950 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-100 sm:flex-row sm:items-center"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
            <div>
              <div className="font-semibold">Hapus &amp; Reset Database Lokal (library.db)?</div>
              <p className="mt-0.5 leading-relaxed">
                Seluruh daftar dokumen, indeks FTS5, hasil OCR, riwayat, bookmark, dan catatan di database akan dikosongkan untuk uji coba ulang.{' '}
                <strong>Berkas PDF/EPUB asli di disk tidak akan dihapus.</strong>
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={isResettingDb}
              onClick={() => {
                void (async () => {
                  setIsResettingDb(true);
                  await onResetDatabase();
                  setIsResettingDb(false);
                  setConfirmResetOpen(false);
                })();
              }}
              className="rounded-md bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50 dark:bg-rose-500 dark:hover:bg-rose-600"
            >
              {isResettingDb ? 'Menghapus...' : 'Ya, Reset Database'}
            </button>
            <button
              type="button"
              disabled={isResettingDb}
              onClick={() => setConfirmResetOpen(false)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Batal
            </button>
          </div>
        </div>
      )}

      {isDesktopMode && (
        <section
          aria-label="Pengalih database lokal"
          className="space-y-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex min-w-0 items-center gap-2.5">
              <Database className="h-4 w-4 shrink-0 text-slate-600 dark:text-slate-300" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    Database Aktif: {activeDbLabel}
                  </span>
                  <span className="font-mono-data text-[11px] text-slate-500 dark:text-slate-400">
                    ({activeDbFileName}
                    {databaseProfiles.length > 1 ? ` · ${databaseProfiles.length} DB tersimpan` : ''})
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  Pisahkan koleksi folder baru ke database baru agar database lama tidak perlu diperiksa ulang.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {databaseProfiles.length > 0 && onSwitchDatabase && (
                <select
                  aria-label="Pilih database aktif"
                  value={activeDatabaseId}
                  disabled={isSwitchingDb || isRunning || isPaused}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    if (!nextId || nextId === activeDatabaseId) return;
                    setIsSwitchingDb(true);
                    void onSwitchDatabase(nextId).finally(() => setIsSwitchingDb(false));
                  }}
                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  {databaseProfiles.map((prof) => (
                    <option key={prof.id} value={prof.id}>
                      {prof.name} ({prof.fileName})
                    </option>
                  ))}
                </select>
              )}

              {onCreateDatabaseAndScanFolder && (
                <button
                  type="button"
                  disabled={isSwitchingDb || isRunning || isPaused}
                  onClick={() => setShowNewDbScanForm((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-slate-800 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Scan Folder ke DB Baru</span>
                </button>
              )}
            </div>
          </div>

          {showNewDbScanForm && onCreateDatabaseAndScanFolder && (
            <div className="flex flex-col gap-2 border-t border-slate-100 pt-3 dark:border-slate-800 sm:flex-row sm:items-center">
              <input
                type="text"
                value={newDbNameInput}
                onChange={(e) => setNewDbNameInput(e.target.value)}
                placeholder="Nama database baru (opsional, contoh: Koleksi Jurnal)"
                className="flex-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isSwitchingDb || isRunning || isPaused}
                  onClick={() => {
                    setIsSwitchingDb(true);
                    void onCreateDatabaseAndScanFolder(newDbNameInput)
                      .then((res) => {
                        if (res.ok) {
                          setNewDbNameInput('');
                          setShowNewDbScanForm(false);
                        }
                      })
                      .finally(() => setIsSwitchingDb(false));
                  }}
                  className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
                >
                  {isSwitchingDb ? 'Menyiapkan DB...' : 'Pilih Folder & Mulai Scan'}
                </button>
                <button
                  type="button"
                  disabled={isSwitchingDb}
                  onClick={() => {
                    setShowNewDbScanForm(false);
                    setNewDbNameInput('');
                  }}
                  className="rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Batal
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {lastOpenedDocument && onOpenReader && (
        <div className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center">
          <div className="min-w-0">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              LANJUTKAN MEMBACA DOKUMEN TERAKHIR · {lastOpenedDocument.format ?? 'DOKUMEN'} · PROGRES{' '}
              {Math.round(lastOpenedDocument.progressPercent)}%
            </div>
            <div className="mt-0.5 truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
              {lastOpenedDocument.documentTitle}{' '}
              <span className="font-normal text-slate-500 dark:text-slate-400">
                {lastOpenedDocument.lastPage
                  ? `— Halaman ${lastOpenedDocument.lastPage}`
                  : lastOpenedDocument.lastChapterTitle
                    ? `— ${lastOpenedDocument.lastChapterTitle}`
                    : ''}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() =>
              onOpenReader({
                documentId: lastOpenedDocument.documentId,
                pageNumber: lastOpenedDocument.lastPage,
                chapterId: lastOpenedDocument.lastChapterId,
                sectionIdentifier: lastOpenedDocument.lastSectionIdentifier,
                anchorId: lastOpenedDocument.lastAnchorId,
                cfiLocator: lastOpenedDocument.lastCfiLocator,
                excerpt: lastOpenedDocument.lastExcerpt,
                skipResumePrompt: true,
              })
            }
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-semibold whitespace-nowrap text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
          >
            <Play className="h-3.5 w-3.5" />
            <span>Buka Terakhir Dibaca</span>
          </button>
        </div>
      )}

      {/* Local Tesseract Capabilities Notice */}
      {!ocrCapabilities.ready && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-200">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
            <div className="flex items-start gap-2.5">
              <ScanText className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="space-y-1">
                <div className="font-semibold">Pemberitahuan OCR Lokal (Tesseract Offline)</div>
                <p className="leading-relaxed">{ocrCapabilities.notice}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('pengaturan')}
              className="shrink-0 rounded-md border border-amber-300 bg-white px-3 py-1.5 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200"
            >
              Lihat Status OCR
            </button>
          </div>
        </div>
      )}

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

      {/* Progress Indexing & OCR + Recent Activities */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {isDesktopMode
                  ? 'Progress Antrean Ekstraksi & OCR Lokal'
                  : 'Progress Indexing & OCR (Simulasi DEMO)'}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Antrean 1 mengekstrak teks PDF/EPUB; Antrean 2 menjalankan Tesseract OCR hanya pada halaman pindai.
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
                  <span>Lanjutkan</span>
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
              {validationReport.pending_ocr_jobs > 0 && !isRunning && (
                <button
                  type="button"
                  onClick={onStartOcr}
                  className="inline-flex items-center gap-1.5 rounded-md border border-sky-300 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-50 dark:border-sky-800 dark:text-sky-300 dark:hover:bg-sky-950/30"
                >
                  <ScanText className="h-3.5 w-3.5" />
                  <span>Jalankan OCR ({validationReport.pending_ocr_jobs} hal)</span>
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
                  ? indexingProgress.phase === 'ocr'
                    ? `OCR Halaman ${indexingProgress.currentPage || 1}: ${indexingProgress.currentDocument}`
                    : `Mengekstrak: ${indexingProgress.currentDocument || 'Memindai...'}`
                  : isPaused
                    ? `Dijeda pada ${indexingProgress.processedFiles}/${indexingProgress.totalFiles} dokumen`
                    : indexingProgress.state === 'cancelled'
                      ? 'Indexing dibatalkan oleh pengguna'
                      : 'Pemeriksaan ekstraksi & OCR selesai'}
              </span>
              <span className="font-mono-data font-medium text-slate-900 dark:text-slate-100">
                {indexingProgress.phase === 'ocr' && (indexingProgress.ocrTotalPages ?? 0) > 0
                  ? `OCR ${indexingProgress.ocrProcessedPages ?? 0}/${indexingProgress.ocrTotalPages} hal`
                  : `${indexingProgress.processedFiles} / ${indexingProgress.totalFiles} dok`}{' '}
                ({progressPct}%) · {indexingProgress.elapsedSeconds.toFixed(1)}s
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
                <div>Berhasil</div>
                <div className="font-mono-data font-semibold text-emerald-700 dark:text-emerald-400">
                  {indexingProgress.succeeded}
                </div>
              </div>
              <div>
                <div>Sebagian</div>
                <div className="font-mono-data font-semibold text-amber-700 dark:text-amber-400">
                  {indexingProgress.partial ?? 0}
                </div>
              </div>
              <div>
                <div>Hal OCR OK</div>
                <div className="font-mono-data font-semibold text-sky-700 dark:text-sky-400">
                  {indexingProgress.ocrSucceededPages ?? 0}
                </div>
              </div>
              <div>
                <div>Gagal</div>
                <div className="font-mono-data font-semibold text-rose-700 dark:text-rose-400">
                  {indexingProgress.failed}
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
                title={`Terindeks penuh: ${indexedDocs}`}
              />
              <div
                style={{ width: `${unindexedPct}%` }}
                className="bg-amber-500"
                title={`Menunggu OCR / Sebagian / Terproteksi: ${unindexedDocs}`}
              />
              <div
                style={{ width: `${errorPct}%` }}
                className="bg-rose-600"
                title={`Gagal: ${errorDocs}`}
              />
            </div>
            <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1.5 text-xs text-slate-600 dark:text-slate-400">
              <span className="inline-flex items-center gap-2 tabular-nums">
                <span className="h-2.5 w-2.5 rounded-xs bg-emerald-600 dark:bg-emerald-500" />
                Terindeks Penuh ({indexedDocs})
              </span>
              <span className="inline-flex items-center gap-2 tabular-nums">
                <span className="h-2.5 w-2.5 rounded-xs bg-amber-500" />
                OCR Pending / Sebagian / Terproteksi ({unindexedDocs})
              </span>
              <span className="inline-flex items-center gap-2 tabular-nums">
                <span className="h-2.5 w-2.5 rounded-xs bg-rose-600" />
                Gagal ({errorDocs})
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

      {/* Post-Indexing Validation & 10-Metric Final Report */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Validasi &amp; Laporan Akhir Indexing
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Rekonsiliasi hasil ekstraksi teks, OCR lokal, dokumen bermasalah, dan sinkronisasi tabel FTS5.
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span
              className={`inline-flex items-center gap-1.5 font-medium ${
                validationReport.fts_in_sync
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-amber-700 dark:text-amber-400'
              }`}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>
                {validationReport.fts_in_sync
                  ? `FTS5 Sinkron (${validationReport.content_fts_count} chunk · ${validationReport.metadata_fts_count} metadata)`
                  : 'FTS5 perlu sinkronisasi'}
              </span>
            </span>
            <button
              type="button"
              onClick={() => onNavigate('belum-terindeks')}
              className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Buka Daftar Belum Terindeks
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 text-xs sm:grid-cols-5">
          {reportItems.map((item) => (
            <div
              key={item.label}
              className="rounded-md border border-slate-100 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60"
            >
              <div className="text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                {item.label}
              </div>
              <div className="mt-1 font-mono-data text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {item.value}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
