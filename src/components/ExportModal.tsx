import { Download, FolderArchive, X } from 'lucide-react';
import { LibraryDocument } from '../types/library';

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  documents: LibraryDocument[];
  onExported: (message: string) => void;
}

export function ExportModal({ open, onClose, documents, onExported }: ExportModalProps) {
  if (!open) return null;

  const handleDownloadManifestPreview = () => {
    const payload = {
      library_info: {
        app_name: 'UNIVERSAL OFFLINE LIBRARY',
        package_format_version: '1.0.0',
        schema_version: 1,
        exported_at: new Date().toISOString(),
        document_count: documents.length,
        mode: 'DEMO_MANIFEST_PREVIEW',
      },
      manifest: {
        files: documents.map((d) => ({
          document_id: d.id,
          title: d.title,
          format: d.format,
          relative_path: d.relativePath,
          file_hash: d.fileHash,
          file_size: d.fileSizeBytes,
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
        className="w-full max-w-xl rounded-lg border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <FolderArchive className="h-5 w-5 text-slate-700 dark:text-slate-300" />
            <div>
              <h2
                id="export-modal-title"
                className="text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                Export Library (Windows → Android)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Paket portabel dengan library.db, struktur folder asli, dan verifikasi hash SHA-256
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            aria-label="Tutup dialog export"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 rounded-md border border-slate-200 bg-slate-50 p-4 font-mono-data text-xs leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
          <div>UniversalOfflineLibrary_Export/</div>
          <div>├── library.db (SQLite + FTS5 + catatan &amp; bookmark)</div>
          <div>├── library_info.json (versi skema: 1 · versi paket: 1.0.0)</div>
          <div>├── documents/ (struktur folder asli PDF &amp; EPUB)</div>
          <div>├── images/</div>
          <div>├── thumbnails/</div>
          <div>└── manifest.json ({documents.length} berkas tercatat)</div>
        </div>

        <p className="mt-4 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
          Pada aplikasi desktop Windows (<code className="font-mono-data">backend/exporter.py</code>
          ), proses ini menyalin berkas PDF/EPUB asli dan <code className="font-mono-data">library.db</code> ke folder tujuan. Di pratinjau browser saat ini, Anda dapat mengunduh berkas pratinjau struktur <code className="font-mono-data">manifest.json</code>.
        </p>

        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={handleDownloadManifestPreview}
            className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Unduh Manifest Pratinjau (JSON)</span>
          </button>
        </div>
      </div>
    </div>
  );
}
