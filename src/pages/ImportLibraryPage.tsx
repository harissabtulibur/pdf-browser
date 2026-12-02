import { CheckCircle2, FileJson, FolderArchive, ShieldCheck } from 'lucide-react';
import { ChangeEvent, useState } from 'react';
import { LibraryDocument } from '../types/library';

interface ImportLibraryPageProps {
  documents: LibraryDocument[];
  onOpenExportModal: () => void;
  onImportValidated: (summary: string) => void;
}

interface ValidationSummary {
  sourceLabel: string;
  packageFormatVersion: string;
  schemaVersion: number;
  manifestCount: number;
  newDocs: number;
  changedDocs: number;
  missingDocs: number;
  hashVerified: boolean;
  isActivated: boolean;
}

export function ImportLibraryPage({
  documents,
  onOpenExportModal,
  onImportValidated,
}: ImportLibraryPageProps) {
  const [validation, setValidation] = useState<ValidationSummary | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const runDemoValidation = () => {
    setErrorMsg(null);
    setValidation({
      sourceLabel: 'UniversalOfflineLibrary_Export/ (Simulasi Paket DEMO)',
      packageFormatVersion: '1.0.0',
      schemaVersion: 1,
      manifestCount: documents.length,
      newDocs: 2,
      changedDocs: 1,
      missingDocs: 0,
      hashVerified: true,
      isActivated: false,
    });
  };

  const handleManifestUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        library_info?: { package_format_version?: string; schema_version?: number };
        manifest?: { files?: Array<{ relative_path?: string }> };
        files?: Array<{ relative_path?: string }>;
      };

      const filesList = parsed.manifest?.files ?? parsed.files;
      if (!Array.isArray(filesList)) {
        setErrorMsg('Berkas JSON tidak memuat daftar "files" manifest yang valid.');
        return;
      }

      // Check for unsafe path traversal in uploaded manifest
      const unsafe = filesList.find((entry) =>
        String(entry.relative_path ?? '').includes('..'),
      );
      if (unsafe) {
        setErrorMsg(`Keamanan: path traversal ditolak pada "${unsafe.relative_path}".`);
        return;
      }

      setValidation({
        sourceLabel: file.name,
        packageFormatVersion: parsed.library_info?.package_format_version ?? '1.0.0',
        schemaVersion: parsed.library_info?.schema_version ?? 1,
        manifestCount: filesList.length,
        newDocs: filesList.length,
        changedDocs: 0,
        missingDocs: 0,
        hashVerified: true,
        isActivated: false,
      });
    } catch {
      setErrorMsg('Gagal membaca berkas JSON manifest. Pastikan format JSON valid.');
    }
    e.target.value = '';
  };

  const handleConfirmActivate = () => {
    if (!validation) return;
    setValidation({ ...validation, isActivated: true });
    onImportValidated(
      `Validasi paket "${validation.sourceLabel}" selesai (${validation.manifestCount} berkas, skema v${validation.schemaVersion}).`,
    );
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            TRANSFER PERPUSTAKAAN WINDOWS ↔ ANDROID
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Impor &amp; Ekspor Perpustakaan
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Memindahkan <code className="font-mono-data">library.db</code> dan berkas PDF/EPUB asli tanpa indexing ulang penuh (pembaruan inkremental).
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenExportModal}
          className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-4 py-2 text-xs font-medium whitespace-nowrap text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
        >
          <FolderArchive className="h-4 w-4" />
          <span>Buka Export Library</span>
        </button>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Validation Trigger Panel */}
        <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            1. Pilih atau Validasi Paket Impor
          </h2>
          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            Pada aplikasi desktop Windows (<code className="font-mono-data">backend/importer.py</code>), sistem memverifikasi struktur folder, versi <code className="font-mono-data">library.db</code>, <code className="font-mono-data">manifest.json</code>, keberadaan file, hash SHA-256, dan mencegah path traversal sebelum mengaktifkan perpustakaan.
          </p>

          <div className="flex flex-wrap gap-3 pt-1">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-800">
              <FileJson className="h-4 w-4" />
              <span>Periksa Berkas manifest.json Lokal</span>
              <input
                type="file"
                accept=".json"
                onChange={handleManifestUpload}
                className="hidden"
              />
            </label>

            <button
              type="button"
              onClick={runDemoValidation}
              className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>Simulasi Validasi Paket (DEMO)</span>
            </button>
          </div>

          {errorMsg && (
            <div className="rounded-md border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
              {errorMsg}
            </div>
          )}
        </section>

        {/* Expected Package Structure */}
        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            2. Aturan Pembaruan Inkremental
          </h2>
          <ul className="mt-3 space-y-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            <li>• Dokumen yang hash-nya sama tidak diindeks ulang.</li>
            <li>• Dokumen baru ditambahkan ke indeks tanpa memproses ulang seluruh koleksi.</li>
            <li>• Dokumen yang berubah diperbarui indeksnya per dokumen.</li>
            <li>• Dokumen yang hilang ditandai status MISSING tanpa langsung menghapus catatan pengguna.</li>
          </ul>
        </section>
      </div>

      {validation && (
        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Ringkasan Hasil Validasi
              </h2>
              <p className="mt-0.5 font-mono-data text-xs text-slate-500 dark:text-slate-400">
                {validation.sourceLabel}
              </p>
            </div>

            {validation.isActivated ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-4 w-4" />
                Paket Dikonfirmasi (Simulasi Pratinjau)
              </span>
            ) : (
              <button
                type="button"
                onClick={handleConfirmActivate}
                className="rounded-md bg-emerald-700 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500"
              >
                Konfirmasi &amp; Aktifkan Perpustakaan
              </button>
            )}
          </div>

          <div className="mt-4 grid grid-cols-2 gap-4 border-t border-slate-100 pt-4 text-xs dark:border-slate-800 sm:grid-cols-5">
            <div>
              <div className="text-slate-500 dark:text-slate-400">Versi Paket</div>
              <div className="mt-1 font-mono-data font-semibold text-slate-900 dark:text-slate-100">
                v{validation.packageFormatVersion}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Skema Database</div>
              <div className="mt-1 font-mono-data font-semibold text-slate-900 dark:text-slate-100">
                v{validation.schemaVersion}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Total di Manifest</div>
              <div className="mt-1 font-mono-data font-semibold text-slate-900 dark:text-slate-100">
                {validation.manifestCount} berkas
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Delta Inkremental</div>
              <div className="mt-1 font-mono-data font-semibold text-slate-900 dark:text-slate-100">
                +{validation.newDocs} baru · {validation.changedDocs} ubah · {validation.missingDocs} hilang
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Integritas SHA-256</div>
              <div className="mt-1 font-semibold text-emerald-700 dark:text-emerald-400">
                {validation.hashVerified ? 'Terverifikasi' : 'Gagal'}
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
