import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  FileArchive,
  FolderArchive,
  FolderOpen,
  Smartphone,
  Square,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatBytes } from '../services/formatters';
import {
  ExportFormat,
  ExportProgressSnapshot,
  ExportScope,
  FolderNode,
  LibraryDocument,
} from '../types/library';

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  documents: LibraryDocument[];
  folders: FolderNode[];
  isDesktopMode: boolean;
  activeLibraryRoot: string;
  databaseSizeBytes?: number;
  onSelectExportDestination: (format: ExportFormat) => Promise<string | null>;
  onStartDesktopExport: (options: {
    exportFormat: ExportFormat;
    exportScope: ExportScope;
    destinationPath: string;
    folderPrefix?: string;
  }) => Promise<ExportProgressSnapshot>;
  onPollExportProgress: () => Promise<ExportProgressSnapshot>;
  onCancelExport: () => Promise<ExportProgressSnapshot>;
  onExported: (message: string) => void;
}

const SCOPE_OPTIONS: Array<{
  id: ExportScope;
  title: string;
  desc: string;
}> = [
  {
    id: 'full',
    title: '3. Paket Lengkap (DB + OCR + File PDF/EPUB)',
    desc: 'Database, indeks pencarian, OCR, bookmark, catatan, riwayat, dan semua file asli sesuai struktur folder.',
  },
  {
    id: 'db_ocr_index',
    title: '2. Database + Indeks + Hasil OCR (Tanpa File)',
    desc: 'Semua teks ekstrak, hasil OCR, indeks FTS5, bookmark, dan catatan tanpa file PDF/EPUB (untuk relink folder di Android).',
  },
  {
    id: 'db_only',
    title: '1. Database & Metadata Saja (Sangat Ringan)',
    desc: 'Hanya struktur folder, daftar dokumen, bookmark, catatan, dan riwayat tanpa teks/OCR dan tanpa file PDF/EPUB.',
  },
];

export function ExportModal({
  open,
  onClose,
  documents,
  folders,
  isDesktopMode,
  activeLibraryRoot,
  databaseSizeBytes = 0,
  onSelectExportDestination,
  onStartDesktopExport,
  onPollExportProgress,
  onCancelExport,
  onExported,
}: ExportModalProps) {
  const [exportFormat, setExportFormat] = useState<ExportFormat>('uolbackup');
  const [exportScope, setExportScope] = useState<ExportScope>('full');
  const [folderPrefix, setFolderPrefix] = useState<string>('');
  const [destinationPath, setDestinationPath] = useState<string>('');
  const [progress, setProgress] = useState<ExportProgressSnapshot | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !isDesktopMode || progress?.state !== 'running') return;
    const timer = window.setInterval(() => {
      void onPollExportProgress()
        .then((snap) => {
          setProgress(snap);
          if (snap.state === 'completed') {
            onExported(
              `Ekspor ${snap.exportFormat.toUpperCase()} (${snap.exportScope ?? exportScope}) selesai (${snap.processedFiles} dokumen) ke ${snap.exportPath}`,
            );
          } else if (snap.state === 'error' && snap.error) {
            setErrorMsg(snap.error);
          }
        })
        .catch((err) => {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        });
    }, 350);
    return () => window.clearInterval(timer);
  }, [open, isDesktopMode, progress?.state, onPollExportProgress, onExported, exportScope]);

  if (!open) return null;

  const isRunning = progress?.state === 'running';

  const scopedDocs = folderPrefix
    ? documents.filter(
        (d) =>
          d.folderPath === folderPrefix ||
          d.folderPath.startsWith(`${folderPrefix}/`) ||
          d.relativePath.startsWith(`${folderPrefix}/`),
      )
    : documents;

  const pdfCount = scopedDocs.filter((d) => d.format === 'PDF').length;
  const epubCount = scopedDocs.filter((d) => d.format === 'EPUB').length;
  const includesFiles = exportScope === 'full';
  const catalogBytes = scopedDocs.reduce((acc, d) => acc + d.fileSizeBytes, 0);
  const dbBytes = Math.max(0, databaseSizeBytes);
  const totalBytes = includesFiles ? catalogBytes : dbBytes;

  const handleChooseDestination = async () => {
    setErrorMsg(null);
    try {
      const picked = await onSelectExportDestination(exportFormat);
      if (picked) {
        setDestinationPath(picked);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStartExport = async () => {
    setErrorMsg(null);
    if (includesFiles && !activeLibraryRoot) {
      setErrorMsg(
        'Folder perpustakaan aktif belum disetel. Pindai folder koleksi terlebih dahulu atau pilih cakupan Database/OCR saja.',
      );
      return;
    }
    let target = destinationPath;
    if (!target) {
      const picked = await onSelectExportDestination(exportFormat);
      if (!picked) return;
      target = picked;
      setDestinationPath(picked);
    }
    try {
      const snap = await onStartDesktopExport({
        exportFormat,
        exportScope,
        destinationPath: target,
        folderPrefix: folderPrefix || undefined,
      });
      setProgress(snap);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDownloadManifestPreview = () => {
    const payload = {
      uolbackup_header: {
        magic: 'UOLBACKUP',
        format_version: '2.0.0',
        export_format: exportFormat,
        export_scope: exportScope,
        includes_files: includesFiles,
        includes_ocr_and_index: exportScope !== 'db_only',
      },
      library_info: {
        app_name: 'UNIVERSAL OFFLINE LIBRARY',
        package_format_version: '2.0.0',
        schema_version: 6,
        exported_at: new Date().toISOString(),
        export_format: exportFormat,
        export_scope: exportScope,
        folder_prefix: folderPrefix,
        document_count: scopedDocs.length,
        pdf_count: pdfCount,
        epub_count: epubCount,
        mode: 'DEMO_MANIFEST_PREVIEW',
      },
      manifest: {
        files: scopedDocs.map((d) => ({
          document_id: d.id,
          title: d.title,
          author: d.author,
          format: d.format,
          relative_path: d.relativePath,
          file_hash: d.fileHash,
          file_size: d.fileSizeBytes,
          indexing_status: d.indexingStatus,
          included_in_package: includesFiles,
        })),
      },
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'UniversalOfflineLibrary_Backup_ManifestPreview.json';
    link.click();
    URL.revokeObjectURL(url);
    onExported('Mengunduh pratinjau manifest paket .uolbackup (DEMO).');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <FolderArchive className="h-5 w-5 text-slate-700 dark:text-slate-300" />
            <div>
              <h2
                id="export-modal-title"
                className="text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                Ekspor Perpustakaan (Windows → Android / PC)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Ekspor <code className="font-mono-data">library.db</code>, hasil OCR, indeks FTS5,
                bookmark, catatan, riwayat, dan file PDF/EPUB tanpa mengubah koleksi asli.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isRunning}
            onClick={onClose}
            className="rounded-md p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-800"
            aria-label="Tutup dialog export"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scope Selection (3 Modes) */}
        <div className="mt-5 space-y-2">
          <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
            <Database className="h-3.5 w-3.5" />
            <span>Isi Paket Ekspor</span>
          </label>
          <div className="grid grid-cols-1 gap-2">
            {SCOPE_OPTIONS.map((opt) => {
              const disabledForDirectDb = exportFormat === 'sqlite_db' && opt.id === 'full';
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={isRunning || disabledForDirectDb}
                  onClick={() => setExportScope(opt.id)}
                  className={`rounded-md border px-3.5 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                    exportScope === opt.id
                      ? 'border-slate-900 bg-slate-50 dark:border-slate-100 dark:bg-slate-800/70'
                      : 'border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:hover:bg-slate-900'
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {opt.title}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    {disabledForDirectDb
                      ? 'Tidak tersedia untuk format .db langsung (salin file PDF/EPUB secara terpisah ke folder Android untuk pemuatan instan).'
                      : opt.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Format & Folder Selection */}
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Format Paket Ekspor
            </label>
            <div className="mt-1.5 grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={isRunning}
                onClick={() => {
                  setExportFormat('sqlite_db');
                  if (exportScope === 'full') {
                    setExportScope('db_ocr_index');
                  }
                  setDestinationPath('');
                }}
                className={`flex items-center justify-center gap-1.5 rounded-md border px-2 py-2 text-[11px] font-medium ${
                  exportFormat === 'sqlite_db'
                    ? 'border-emerald-700 bg-emerald-700 text-white dark:border-emerald-500 dark:bg-emerald-500 dark:text-slate-950'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                }`}
              >
                <Database className="h-3.5 w-3.5 shrink-0" />
                <span>DB Langsung (.db)</span>
              </button>
              <button
                type="button"
                disabled={isRunning}
                onClick={() => {
                  setExportFormat('uolbackup');
                  setDestinationPath('');
                }}
                className={`flex items-center justify-center gap-1.5 rounded-md border px-2 py-2 text-[11px] font-medium ${
                  exportFormat === 'uolbackup'
                    ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-950'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5 shrink-0" />
                <span>.uolbackup</span>
              </button>
              <button
                type="button"
                disabled={isRunning}
                onClick={() => {
                  setExportFormat('folder');
                  setDestinationPath('');
                }}
                className={`flex items-center justify-center gap-1.5 rounded-md border px-2 py-2 text-[11px] font-medium ${
                  exportFormat === 'folder'
                    ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-950'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                }`}
              >
                <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                <span>Folder</span>
              </button>
              <button
                type="button"
                disabled={isRunning}
                onClick={() => {
                  setExportFormat('zip');
                  setDestinationPath('');
                }}
                className={`flex items-center justify-center gap-1.5 rounded-md border px-2 py-2 text-[11px] font-medium ${
                  exportFormat === 'zip'
                    ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-950'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                }`}
              >
                <FileArchive className="h-3.5 w-3.5 shrink-0" />
                <span>ZIP</span>
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Cakupan Folder
            </label>
            <select
              disabled={isRunning}
              value={folderPrefix}
              onChange={(e) => setFolderPrefix(e.target.value)}
              className="mt-1.5 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="">Seluruh Perpustakaan ({documents.length} dokumen)</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.relativePath}>
                  Folder: {folder.relativePath}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Summary Box */}
        <div className="mt-4 grid grid-cols-2 gap-3 rounded-md border border-slate-200 bg-slate-50 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950 sm:grid-cols-4">
          <div>
            <div className="text-slate-500 dark:text-slate-400">Total Dokumen</div>
            <div className="mt-0.5 font-mono-data font-semibold text-slate-900 dark:text-slate-100">
              {scopedDocs.length} berkas
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">PDF / EPUB</div>
            <div className="mt-0.5 font-mono-data font-semibold text-slate-900 dark:text-slate-100">
              {pdfCount} PDF · {epubCount} EPUB
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">
              {includesFiles ? 'Ukuran File Dokumen' : 'Perkiraan Ukuran DB'}
            </div>
            <div className="mt-0.5 font-mono-data font-semibold text-slate-900 dark:text-slate-100">
              {includesFiles
                ? formatBytes(totalBytes)
                : dbBytes > 0
                  ? exportScope === 'db_only'
                    ? `Ringan (< ${formatBytes(dbBytes)})`
                    : `~${formatBytes(dbBytes)}`
                  : 'Database + Indeks'}
            </div>
            {!includesFiles && catalogBytes > 0 && (
              <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                Referensi {formatBytes(catalogBytes)}
              </div>
            )}
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Verifikasi / Kecepatan</div>
            <div className="mt-0.5 font-medium text-emerald-700 dark:text-emerald-400">
              {exportFormat === 'sqlite_db' ? 'Siap Pakai Instan (.db)' : 'Header + SHA-256'}
            </div>
          </div>
        </div>

        {/* Package Structure Preview */}
        <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-3.5 font-mono-data text-xs leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
          {exportFormat === 'sqlite_db' ? (
            <>
              <div>UniversalOfflineLibrary_Android.db</div>
              <div>
                └── SQLite siap-baca langsung di Android (
                {exportScope === 'db_only'
                  ? 'metadata, folder, bookmark, catatan, riwayat — tanpa teks/OCR'
                  : 'semua dokumen, FTS5 siap pakai, hasil OCR halaman, bookmark, catatan, riwayat'}
                )
              </div>
              <div>└── Tanpa kompresi ZIP &amp; tanpa ekstraksi — tinggal salin dan muat instan!</div>
            </>
          ) : (
            <>
              <div>
                {exportFormat === 'uolbackup'
                  ? 'UniversalOfflineLibrary_Backup.uolbackup'
                  : exportFormat === 'zip'
                    ? 'UniversalOfflineLibrary_Export.zip'
                    : 'UniversalOfflineLibrary_Export/'}
              </div>
              <div>├── uolbackup_header.json (magic UOLBACKUP · format v2.0.0 · cakupan {exportScope})</div>
              <div>
                ├── library.db (
                {exportScope === 'db_only'
                  ? 'SQLite + metadata, folder, bookmark, catatan, riwayat — tanpa teks/OCR'
                  : 'SQLite + FTS5 + hasil OCR halaman + bookmark, catatan, riwayat'}
                )
              </div>
              <div>├── library_info.json (versi skema v6 · statistik OCR · kompatibilitas Android)</div>
              <div>├── manifest.json ({scopedDocs.length} dokumen · relative path · SHA-256)</div>
              <div>
                └── documents/{' '}
                {includesFiles
                  ? '(file PDF/EPUB asli dengan struktur folder bertingkat)'
                  : '(kosong — berkas fisik ditautkan ulang di Android / PC tujuan)'}
              </div>
            </>
          )}
        </div>

        {isDesktopMode && (
          <div className="mt-4 space-y-2">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              {exportFormat === 'sqlite_db'
                ? 'Lokasi Simpan File Database (.db)'
                : exportFormat === 'uolbackup'
                  ? 'Lokasi Simpan File .uolbackup'
                  : exportFormat === 'zip'
                    ? 'Lokasi Simpan File ZIP'
                    : 'Folder Tujuan Ekspor'}
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                readOnly
                value={destinationPath}
                placeholder={
                  exportFormat === 'sqlite_db'
                    ? 'Pilih lokasi file UniversalOfflineLibrary_Android.db...'
                    : exportFormat === 'uolbackup'
                      ? 'Pilih lokasi file UniversalOfflineLibrary_Backup.uolbackup...'
                      : exportFormat === 'zip'
                        ? 'Pilih lokasi file UniversalOfflineLibrary_Export.zip...'
                        : 'Pilih folder tujuan (Flashdisk / SSD / Folder Lokal)...'
                }
                className="flex-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 font-mono-data text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              />
              <button
                type="button"
                disabled={isRunning}
                onClick={() => void handleChooseDestination()}
                className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium whitespace-nowrap text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
              >
                Pilih Lokasi...
              </button>
            </div>
          </div>
        )}

        {progress && progress.state !== 'idle' && (
          <div className="mt-4 space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950">
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate font-medium text-slate-800 dark:text-slate-200">
                {progress.state === 'running'
                  ? `Mengekspor (${progress.phase}): ${progress.currentFile || 'Menyiapkan database...'}`
                  : progress.state === 'completed'
                    ? 'Ekspor Perpustakaan Selesai'
                    : progress.state === 'cancelled'
                      ? 'Ekspor Dibatalkan'
                      : 'Ekspor Gagal'}
              </span>
              <span className="shrink-0 font-mono-data font-semibold text-slate-900 dark:text-slate-100">
                {progress.processedFiles}/{progress.totalFiles} ({progress.progressPercent}%)
              </span>
            </div>
            {progress.totalBytes > 0 && (
              <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                <span className="font-mono-data">
                  {formatBytes(progress.bytesWritten)} / {formatBytes(progress.totalBytes)}
                </span>
                <span className="font-mono-data">{Math.round(progress.elapsedSeconds)} dtk</span>
              </div>
            )}
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
              <div
                className={`h-full transition-all duration-200 ${
                  progress.state === 'completed'
                    ? 'bg-emerald-600'
                    : progress.state === 'error'
                      ? 'bg-rose-600'
                      : 'bg-slate-900 dark:bg-slate-100'
                }`}
                style={{ width: `${progress.progressPercent}%` }}
              />
            </div>
            {progress.state === 'completed' && progress.exportPath && (
              <div className="flex items-start gap-2 pt-1 text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0 break-all">
                  Paket tersimpan di: <code className="font-mono-data">{progress.exportPath}</code>
                </div>
              </div>
            )}
          </div>
        )}

        {errorMsg && (
          <div className="mt-4 flex items-start gap-2 rounded-md border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="mt-4 rounded-md border border-slate-200 bg-slate-50/70 p-3 text-[11px] leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
          {exportFormat === 'sqlite_db' ? (
            <>
              <strong>Cara Tercepat ke Android (Tanpa Impor Berjam-jam):</strong> Salin berkas{' '}
              <code className="font-mono-data">.db</code> ini (beserta folder file PDF/EPUB asli jika
              belum ada di HP) ke penyimpanan Android, lalu buka menu{' '}
              <strong>Impor / Muat DB Langsung (.db)</strong> dan pilih file ini. Database langsung
              aktif &amp; bisa dicari dalam hitungan detik!
            </>
          ) : (
            <>
              <strong>Cara Pindahkan ke Android:</strong> Salin berkas{' '}
              <code className="font-mono-data">.uolbackup</code> ke penyimpanan HP Android lewat
              kabel USB, SD card, atau transfer lokal, lalu buka menu{' '}
              <strong>Impor Perpustakaan dari Windows</strong> di aplikasi Android tanpa perlu
              mengindeks atau menjalankan OCR ulang.
            </>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-end gap-3">
          {isRunning ? (
            <button
              type="button"
              onClick={() => void onCancelExport()}
              className="inline-flex items-center gap-2 rounded-md border border-rose-300 bg-rose-50 px-4 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
            >
              <Square className="h-3.5 w-3.5" />
              <span>Batalkan Ekspor</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Tutup
            </button>
          )}

          {isDesktopMode ? (
            <button
              type="button"
              disabled={isRunning || scopedDocs.length === 0}
              onClick={() => void handleStartExport()}
              className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
            >
              <Download className="h-3.5 w-3.5" />
              <span>
                {isRunning
                  ? 'Sedang Mengekspor...'
                  : exportFormat === 'sqlite_db'
                    ? 'Ekspor DB (.db) Instan'
                    : exportFormat === 'uolbackup'
                      ? 'Ekspor .uolbackup'
                      : exportFormat === 'zip'
                        ? 'Ekspor ZIP'
                        : 'Ekspor Folder'}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleDownloadManifestPreview}
              className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Unduh Manifest Pratinjau (DEMO JSON)</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
