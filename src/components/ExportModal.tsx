import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileArchive,
  FolderArchive,
  FolderOpen,
  Square,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatBytes } from '../services/formatters';
import {
  ExportFormat,
  ExportProgressSnapshot,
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
  onSelectExportDestination: (format: ExportFormat) => Promise<string | null>;
  onStartDesktopExport: (options: {
    exportFormat: ExportFormat;
    destinationPath: string;
    folderPrefix?: string;
  }) => Promise<ExportProgressSnapshot>;
  onPollExportProgress: () => Promise<ExportProgressSnapshot>;
  onCancelExport: () => Promise<ExportProgressSnapshot>;
  onExported: (message: string) => void;
}

export function ExportModal({
  open,
  onClose,
  documents,
  folders,
  isDesktopMode,
  activeLibraryRoot,
  onSelectExportDestination,
  onStartDesktopExport,
  onPollExportProgress,
  onCancelExport,
  onExported,
}: ExportModalProps) {
  const [exportFormat, setExportFormat] = useState<ExportFormat>('folder');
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
              `Ekspor ${snap.exportFormat.toUpperCase()} selesai (${snap.processedFiles} dokumen) ke ${snap.exportPath}`,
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
  }, [open, isDesktopMode, progress?.state, onPollExportProgress, onExported]);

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
  const totalBytes = scopedDocs.reduce((acc, d) => acc + d.fileSizeBytes, 0);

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
    if (!activeLibraryRoot) {
      setErrorMsg('Folder perpustakaan aktif belum disetel. Pindai folder koleksi terlebih dahulu.');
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
      library_info: {
        app_name: 'UNIVERSAL OFFLINE LIBRARY',
        package_format_version: '1.0.0',
        schema_version: 5,
        exported_at: new Date().toISOString(),
        export_format: exportFormat,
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
        })),
      },
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'UniversalOfflineLibrary_Export_ManifestPreview.json';
    link.click();
    URL.revokeObjectURL(url);
    onExported('Mengunduh pratinjau manifest paket UniversalOfflineLibrary_Export (DEMO).');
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
                Export Library (Windows ↔ Windows / Android)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Paket portabel lengkap dengan <code className="font-mono-data">library.db</code>,
                indeks FTS5, bookmark, catatan, riwayat, dan file PDF/EPUB asli.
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

        {/* Format & Scope Selection */}
        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Format Paket Export
            </label>
            <div className="mt-1.5 grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={isRunning}
                onClick={() => {
                  setExportFormat('folder');
                  setDestinationPath('');
                }}
                className={`flex items-center justify-center gap-2 rounded-md border px-3 py-2 text-xs font-medium ${
                  exportFormat === 'folder'
                    ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-950'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                }`}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>Folder Export</span>
              </button>
              <button
                type="button"
                disabled={isRunning}
                onClick={() => {
                  setExportFormat('zip');
                  setDestinationPath('');
                }}
                className={`flex items-center justify-center gap-2 rounded-md border px-3 py-2 text-xs font-medium ${
                  exportFormat === 'zip'
                    ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-950'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                }`}
              >
                <FileArchive className="h-3.5 w-3.5" />
                <span>File ZIP</span>
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Cakupan Dokumen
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
            <div className="text-slate-500 dark:text-slate-400">Perkiraan Ukuran</div>
            <div className="mt-0.5 font-mono-data font-semibold text-slate-900 dark:text-slate-100">
              {formatBytes(totalBytes)}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Portabilitas</div>
            <div className="mt-0.5 font-medium text-emerald-700 dark:text-emerald-400">
              Relative Path + SHA-256
            </div>
          </div>
        </div>

        {/* Package Structure Preview */}
        <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-3.5 font-mono-data text-xs leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
          <div>
            {exportFormat === 'zip'
              ? 'UniversalOfflineLibrary_Export.zip'
              : 'UniversalOfflineLibrary_Export/'}
          </div>
          <div>├── library.db (SQLite + FTS5 + bookmark, catatan, riwayat, pengaturan)</div>
          <div>├── library_info.json (versi skema v5 · versi paket 1.0.0 · kompatibilitas)</div>
          <div>├── manifest.json ({scopedDocs.length} berkas + hash SHA-256)</div>
          <div>├── documents/ (struktur folder bertingkat asli tanpa absolute path Windows)</div>
          <div>├── images/</div>
          <div>└── thumbnails/</div>
        </div>

        {isDesktopMode && (
          <div className="mt-4 space-y-2">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              {exportFormat === 'zip' ? 'Lokasi Simpan File ZIP' : 'Folder Tujuan Ekspor'}
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                readOnly
                value={destinationPath}
                placeholder={
                  exportFormat === 'zip'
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
              <span className="font-medium text-slate-800 dark:text-slate-200">
                {progress.state === 'running'
                  ? `Mengekspor (${progress.phase}): ${progress.currentFile || 'Menyiapkan database...'}`
                  : progress.state === 'completed'
                    ? 'Ekspor Perpustakaan Selesai'
                    : progress.state === 'cancelled'
                      ? 'Ekspor Dibatalkan'
                      : 'Ekspor Gagal'}
              </span>
              <span className="font-mono-data font-semibold text-slate-900 dark:text-slate-100">
                {progress.processedFiles}/{progress.totalFiles} ({progress.progressPercent}%)
              </span>
            </div>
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
          <strong>Cara Transfer via USB / SSD Eksternal / HP Android (MTP):</strong> Salin folder{' '}
          <code className="font-mono-data">UniversalOfflineLibrary_Export</code> atau berkas{' '}
          <code className="font-mono-data">.zip</code> hasil ekspor ke flashdisk, SSD eksternal,
          atau penyimpanan ponsel Android lewat kabel USB tanpa driver tambahan.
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
                  : exportFormat === 'zip'
                    ? 'Mulai Export ZIP'
                    : 'Mulai Export Folder'}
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
