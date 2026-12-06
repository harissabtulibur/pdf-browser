import {
  AlertTriangle,
  CheckCircle2,
  FileArchive,
  FileJson,
  FolderArchive,
  FolderOpen,
  HardDrive,
  ShieldCheck,
  Square,
} from 'lucide-react';
import { ChangeEvent, useEffect, useState } from 'react';
import { formatBytes } from '../services/formatters';
import {
  ImportMode,
  ImportProgressSnapshot,
  ImportValidationResult,
  LibraryDocument,
} from '../types/library';

interface ImportLibraryPageProps {
  documents: LibraryDocument[];
  isDesktopMode: boolean;
  activeLibraryRoot: string;
  onOpenExportModal: () => void;
  onSelectImportSource: (sourceType: 'folder' | 'zip') => Promise<string | null>;
  onSelectImportTargetFolder: () => Promise<string | null>;
  onValidateDesktopImport: (packagePath: string) => Promise<ImportValidationResult>;
  onStartDesktopImport: (options: {
    packagePath: string;
    mode: ImportMode;
    targetDocumentsDir?: string;
  }) => Promise<ImportProgressSnapshot>;
  onPollImportProgress: () => Promise<ImportProgressSnapshot>;
  onCancelDesktopImport: () => Promise<ImportProgressSnapshot>;
  onRefreshLibrary: () => Promise<void>;
  onCreateEmptyDatabase?: (customName?: string) => Promise<{ ok: boolean; message: string }>;
  onImportValidated: (summary: string) => void;
}

export function ImportLibraryPage({
  documents,
  isDesktopMode,
  activeLibraryRoot,
  onOpenExportModal,
  onSelectImportSource,
  onSelectImportTargetFolder,
  onValidateDesktopImport,
  onStartDesktopImport,
  onPollImportProgress,
  onCancelDesktopImport,
  onRefreshLibrary,
  onCreateEmptyDatabase,
  onImportValidated,
}: ImportLibraryPageProps) {
  const [selectedPackagePath, setSelectedPackagePath] = useState<string>('');
  const [validation, setValidation] = useState<ImportValidationResult | null>(null);
  const [isValidating, setIsValidating] = useState(false);
  const [importMode, setImportMode] = useState<ImportMode>('new_library');
  const [saveAsSeparateDb, setSaveAsSeparateDb] = useState(false);
  const [separateDbName, setSeparateDbName] = useState('');
  const [targetDocumentsDir, setTargetDocumentsDir] = useState<string>(activeLibraryRoot || '');
  const [importProgress, setImportProgress] = useState<ImportProgressSnapshot | null>(null);
  const [demoActivated, setDemoActivated] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (activeLibraryRoot && !targetDocumentsDir) {
      setTargetDocumentsDir(activeLibraryRoot);
    }
  }, [activeLibraryRoot, targetDocumentsDir]);

  useEffect(() => {
    if (!isDesktopMode) return;
    if (
      !importProgress ||
      !['validating', 'staging', 'verifying_db', 'applying'].includes(importProgress.state)
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void onPollImportProgress()
        .then((snap) => {
          setImportProgress(snap);
          if (snap.state === 'completed') {
            void onRefreshLibrary().then(() => {
              onImportValidated(
                `Impor (${snap.mode === 'new_library' ? 'Perpustakaan Baru' : 'Gabung'}) selesai: ${snap.importedDocuments} dokumen diimpor, ${snap.skippedDuplicates} duplikat dilewati.`,
              );
            });
          } else if (snap.state === 'error' && snap.error) {
            setErrorMsg(snap.error);
          }
        })
        .catch((err) => {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        });
    }, 350);
    return () => window.clearInterval(timer);
  }, [isDesktopMode, importProgress, onPollImportProgress, onRefreshLibrary, onImportValidated]);

  const handleDesktopSelectAndValidate = async (sourceType: 'folder' | 'zip') => {
    setErrorMsg(null);
    setImportProgress(null);
    setDemoActivated(false);
    try {
      const picked = await onSelectImportSource(sourceType);
      if (!picked) return;
      setSelectedPackagePath(picked);
      setIsValidating(true);
      const report = await onValidateDesktopImport(picked);
      setValidation(report);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsValidating(false);
    }
  };

  const handleChooseTargetDir = async () => {
    setErrorMsg(null);
    try {
      const chosen = await onSelectImportTargetFolder();
      if (chosen) {
        setTargetDocumentsDir(chosen);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExecuteImport = async () => {
    if (!validation || !selectedPackagePath) return;
    setErrorMsg(null);
    if (!validation.isValid) {
      setErrorMsg(
        'Paket impor tidak valid atau ada berkas hilang/rusak. Periksa laporan validasi sebelum melanjutkan.',
      );
      return;
    }

    let destination = targetDocumentsDir;
    if (importMode === 'new_library' && !destination) {
      const picked = await onSelectImportTargetFolder();
      if (!picked) return;
      destination = picked;
      setTargetDocumentsDir(picked);
    } else if (importMode === 'merge' && !destination && !activeLibraryRoot) {
      const picked = await onSelectImportTargetFolder();
      if (!picked) return;
      destination = picked;
      setTargetDocumentsDir(picked);
    }

    try {
      if (saveAsSeparateDb && importMode === 'new_library' && onCreateEmptyDatabase) {
        const dbCreateRes = await onCreateEmptyDatabase(separateDbName);
        if (!dbCreateRes.ok) {
          setErrorMsg(dbCreateRes.message);
          return;
        }
      }
      const snap = await onStartDesktopImport({
        packagePath: selectedPackagePath,
        mode: importMode,
        targetDocumentsDir: destination || activeLibraryRoot,
      });
      setImportProgress(snap);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCancelStaging = () => {
    setValidation(null);
    setSelectedPackagePath('');
    setImportProgress(null);
    setDemoActivated(false);
    setErrorMsg(null);
  };

  const runDemoValidation = () => {
    setErrorMsg(null);
    setDemoActivated(false);
    const pdfCount = documents.filter((d) => d.format === 'PDF').length;
    const epubCount = documents.filter((d) => d.format === 'EPUB').length;
    const totalBytes = documents.reduce((acc, d) => acc + d.fileSizeBytes, 0);
    setValidation({
      isValid: true,
      sourceType: 'folder',
      sourcePath: 'UniversalOfflineLibrary_Export/ (Simulasi Paket DEMO)',
      packageFormatVersion: '1.0.0',
      schemaVersion: 5,
      exportedAt: new Date().toISOString(),
      totalManifestFiles: documents.length,
      pdfCount,
      epubCount,
      verifiedFiles: documents.length,
      missingFiles: [],
      hashMismatches: [],
      corruptFiles: [],
      duplicateCount: 0,
      duplicateFiles: [],
      newCount: documents.length,
      estimatedSizeBytes: totalBytes,
      dbValid: true,
      fts5Compatible: true,
      fts5NeedsRebuild: false,
      errors: [],
      warnings: [],
      compatibilityNotes: ['Skema v5 + SQLite FTS5 kompatibel penuh untuk Windows & Android.'],
    });
  };

  const handleManifestUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    setDemoActivated(false);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        library_info?: {
          package_format_version?: string;
          schema_version?: number;
          exported_at?: string;
        };
        manifest?: { files?: Array<{ relative_path?: string; format?: string; file_size?: number }> };
        files?: Array<{ relative_path?: string; format?: string; file_size?: number }>;
      };

      const filesList = parsed.manifest?.files ?? parsed.files;
      if (!Array.isArray(filesList)) {
        setErrorMsg('Berkas JSON tidak memuat daftar "files" manifest yang valid.');
        return;
      }

      const unsafe = filesList.find((entry) =>
        String(entry.relative_path ?? '').includes('..'),
      );
      if (unsafe) {
        setErrorMsg(`Keamanan: path traversal ditolak pada "${unsafe.relative_path}".`);
        return;
      }

      const pdfCount = filesList.filter(
        (f) => String(f.format ?? '').toUpperCase() === 'PDF' || String(f.relative_path ?? '').toLowerCase().endsWith('.pdf'),
      ).length;
      const epubCount = filesList.filter(
        (f) => String(f.format ?? '').toUpperCase() === 'EPUB' || String(f.relative_path ?? '').toLowerCase().endsWith('.epub'),
      ).length;
      const estSize = filesList.reduce((acc, f) => acc + Number(f.file_size ?? 0), 0);

      setValidation({
        isValid: true,
        sourceType: 'folder',
        sourcePath: file.name,
        packageFormatVersion: parsed.library_info?.package_format_version ?? '1.0.0',
        schemaVersion: parsed.library_info?.schema_version ?? 5,
        exportedAt: parsed.library_info?.exported_at ?? null,
        totalManifestFiles: filesList.length,
        pdfCount,
        epubCount,
        verifiedFiles: filesList.length,
        missingFiles: [],
        hashMismatches: [],
        corruptFiles: [],
        duplicateCount: 0,
        duplicateFiles: [],
        newCount: filesList.length,
        estimatedSizeBytes: estSize,
        dbValid: true,
        fts5Compatible: true,
        fts5NeedsRebuild: false,
        errors: [],
        warnings: [],
        compatibilityNotes: ['Pratinjau JSON manifest terverifikasi tanpa path traversal.'],
      });
    } catch {
      setErrorMsg('Gagal membaca berkas JSON manifest. Pastikan format JSON valid.');
    }
    e.target.value = '';
  };

  const isImporting =
    importProgress !== null &&
    ['validating', 'staging', 'verifying_db', 'applying'].includes(importProgress.state);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            TRANSFER PERPUSTAKAAN OFFLINE (WINDOWS ↔ WINDOWS / ANDROID)
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Impor &amp; Ekspor Perpustakaan
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Validasi paket sebelum impor ke staging aman: memindahkan{' '}
            <code className="font-mono-data">library.db</code>, indeks FTS5, bookmark, catatan,
            riwayat baca, dan file PDF/EPUB asli.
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
        {/* Source Picker */}
        <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            1. Pilih Paket Ekspor (.uolbackup, ZIP, atau Folder)
          </h2>
          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            {isDesktopMode
              ? 'Pilih berkas .uolbackup, arsip .zip, atau folder UniversalOfflineLibrary_Export dari perangkat lain. Sistem akan memvalidasi database, struktur folder, hash SHA-256, dan duplikat sebelum mengubah database aktif.'
              : 'Di mode pratinjau browser, Anda dapat memeriksa berkas manifest.json atau mencoba simulasi validasi. Impor penuh berjalan pada aplikasi desktop Windows atau Android.'}
          </p>

          {isDesktopMode ? (
            <div className="flex flex-wrap gap-3 pt-1">
              <button
                type="button"
                disabled={isValidating || isImporting}
                onClick={() => void handleDesktopSelectAndValidate('folder')}
                className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
              >
                <FolderOpen className="h-4 w-4" />
                <span>{isValidating ? 'Memvalidasi...' : 'Pilih Folder Export'}</span>
              </button>

              <button
                type="button"
                disabled={isValidating || isImporting}
                onClick={() => void handleDesktopSelectAndValidate('zip')}
                className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-800"
              >
                <FileArchive className="h-4 w-4" />
                <span>Pilih File .uolbackup / .zip</span>
              </button>
            </div>
          ) : (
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
          )}

          {selectedPackagePath && (
            <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 font-mono-data text-[11px] break-all text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
              Sumber dipilih: {selectedPackagePath}
            </div>
          )}

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-md border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </section>

        {/* Safe Staging & USB Guide */}
        <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-slate-700 dark:text-slate-300" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              2. Strategi Impor Aman &amp; Transfer USB
            </h2>
          </div>
          <ul className="space-y-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            <li>• Paket divalidasi dan diekstrak ke folder sementara (<em>staging</em>) terlebih dahulu.</li>
            <li>• Integritas SQLite, skema, file dokumen, dan hash SHA-256 diperiksa sebelum aktivasi.</li>
            <li>• Database aktif dicadangkan (<code className="font-mono-data">.bak</code>) dan tidak rusak bila impor gagal/dibatalkan.</li>
            <li>• Dokumen lama di disk tidak pernah dihapus otomatis.</li>
            <li>• Kompatibel dengan transfer lewat Flashdisk USB, SSD Eksternal, dan Kabel USB (MTP).</li>
          </ul>
        </section>
      </div>

      {/* Validation Summary & Execution Options */}
      {validation && (
        <section className="space-y-5 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-col justify-between gap-4 border-b border-slate-100 pb-4 dark:border-slate-800 sm:flex-row sm:items-center">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Ringkasan Hasil Validasi Paket
                </h2>
                <span
                  className={`rounded-sm px-2 py-0.5 text-[11px] font-semibold ${
                    validation.isValid
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                      : 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                  }`}
                >
                  {validation.isValid ? 'VALID & SIAP DIIMPOR' : 'PAKET TIDAK VALID'}
                </span>
              </div>
              <p className="mt-1 font-mono-data text-xs break-all text-slate-500 dark:text-slate-400">
                {validation.sourcePath} ({validation.sourceType.toUpperCase()})
              </p>
            </div>

            <button
              type="button"
              disabled={isImporting}
              onClick={handleCancelStaging}
              className="self-start rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Batalkan &amp; Reset Pilihan
            </button>
          </div>

          {/* 8 Validation Summary Metrics */}
          <div className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
            <div className="rounded-md border border-slate-100 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950">
              <div className="text-slate-500 dark:text-slate-400">Jumlah Dokumen</div>
              <div className="mt-1 font-mono-data text-base font-semibold text-slate-900 dark:text-slate-100">
                {validation.totalManifestFiles} dokumen
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                {validation.pdfCount} PDF · {validation.epubCount} EPUB
              </div>
            </div>

            <div className="rounded-md border border-slate-100 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950">
              <div className="text-slate-500 dark:text-slate-400">File Hilang / Rusak</div>
              <div
                className={`mt-1 font-mono-data text-base font-semibold ${
                  validation.missingFiles.length + validation.corruptFiles.length > 0
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                {validation.missingFiles.length} hilang · {validation.corruptFiles.length} rusak
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                {validation.includesFiles === false
                  ? `Paket tanpa file fisik (${validation.ocrPagesCount ?? 0} hal OCR)`
                  : `${validation.verifiedFiles} berkas lolos hash SHA-256`}
              </div>
            </div>

            <div className="rounded-md border border-slate-100 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950">
              <div className="text-slate-500 dark:text-slate-400">Dokumen Duplikat</div>
              <div className="mt-1 font-mono-data text-base font-semibold text-slate-900 dark:text-slate-100">
                {validation.duplicateCount} duplikat
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                {validation.newCount} dokumen baru
              </div>
            </div>

            <div className="rounded-md border border-slate-100 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950">
              <div className="text-slate-500 dark:text-slate-400">Cakupan &amp; Skema</div>
              <div className="mt-1 font-mono-data text-base font-semibold text-slate-900 dark:text-slate-100">
                {formatBytes(validation.estimatedSizeBytes)}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                {validation.exportScope === 'db_only'
                  ? 'DB Saja'
                  : validation.exportScope === 'db_ocr_index'
                    ? 'DB + OCR + Indeks'
                    : 'Paket Lengkap'}{' '}
                · Skema v{validation.schemaVersion ?? '-'}
              </div>
            </div>
          </div>

          {/* Errors / Warnings / Compatibility Notes */}
          {(validation.errors.length > 0 ||
            validation.missingFiles.length > 0 ||
            validation.corruptFiles.length > 0) && (
            <div className="space-y-1.5 rounded-md border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-900 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
              <div className="font-semibold">Masalah Terdeteksi Saat Validasi:</div>
              <ul className="list-disc space-y-1 pl-4">
                {validation.errors.map((e, i) => (
                  <li key={`err-${i}`}>{e}</li>
                ))}
                {validation.missingFiles.slice(0, 5).map((m, i) => (
                  <li key={`miss-${i}`}>File tidak ditemukan dalam paket: {m}</li>
                ))}
                {validation.corruptFiles.slice(0, 5).map((c, i) => (
                  <li key={`corrupt-${i}`}>Hash SHA-256 tidak cocok (berubah/rusak): {c}</li>
                ))}
              </ul>
            </div>
          )}

          {validation.warnings.length > 0 && (
            <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              {validation.warnings.map((w, idx) => (
                <div key={idx}>• {w}</div>
              ))}
            </div>
          )}

          {validation.compatibilityNotes.length > 0 && (
            <div className="space-y-1 text-xs text-slate-600 dark:text-slate-400">
              {validation.compatibilityNotes.map((note, idx) => (
                <div key={idx}>• {note}</div>
              ))}
            </div>
          )}

          {/* Import Mode Selector & Action */}
          {validation.isValid && (
            <div className="space-y-4 border-t border-slate-100 pt-4 dark:border-slate-800">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={() => setImportMode('new_library')}
                  className={`rounded-md border p-3.5 text-left text-xs ${
                    importMode === 'new_library'
                      ? 'border-slate-900 bg-slate-50 dark:border-slate-100 dark:bg-slate-800/60'
                      : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-950'
                  }`}
                >
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    Import sebagai Perpustakaan Baru
                  </div>
                  <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-400">
                    Menyalin file paket ke folder tujuan baru &amp; mengaktifkan database paket
                    (database lama dibackup <code className="font-mono-data">.bak</code> dan file lama
                    di disk tidak dihapus).
                  </p>
                </button>

                <button
                  type="button"
                  disabled={isImporting}
                  onClick={() => {
                    setImportMode('merge');
                    setSaveAsSeparateDb(false);
                  }}
                  className={`rounded-md border p-3.5 text-left text-xs ${
                    importMode === 'merge'
                      ? 'border-slate-900 bg-slate-50 dark:border-slate-100 dark:bg-slate-800/60'
                      : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-950'
                  }`}
                >
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    Gabungkan (Merge) ke Perpustakaan Aktif
                  </div>
                  <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-400">
                    Menambahkan dokumen, indeks FTS5, bookmark, catatan, dan riwayat baru ke
                    perpustakaan aktif sambil melewati file duplikat yang hash-nya sama.
                  </p>
                </button>
              </div>

              {isDesktopMode && importMode === 'new_library' && onCreateEmptyDatabase && (
                <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-950">
                  <label className="inline-flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={saveAsSeparateDb}
                      disabled={isImporting}
                      onChange={(e) => setSaveAsSeparateDb(e.target.checked)}
                    />
                    <span>
                      Simpan sebagai Database Baru (Terpisah) — database lama tidak ditimpa/diubah
                    </span>
                  </label>
                  {saveAsSeparateDb && (
                    <input
                      type="text"
                      value={separateDbName}
                      disabled={isImporting}
                      onChange={(e) => setSeparateDbName(e.target.value)}
                      placeholder="Nama database baru (opsional, contoh: Koleksi Cadangan 2)"
                      className="w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  )}
                </div>
              )}

              {isDesktopMode && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    {importMode === 'new_library'
                      ? 'Folder Tujuan Penyimpanan Dokumen Baru'
                      : 'Folder Koleksi Aktif Tujuan Merge'}
                  </label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      readOnly
                      value={targetDocumentsDir}
                      placeholder="Pilih folder lokal untuk menyimpan file PDF/EPUB hasil impor..."
                      className="flex-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 font-mono-data text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    />
                    <button
                      type="button"
                      disabled={isImporting}
                      onClick={() => void handleChooseTargetDir()}
                      className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium whitespace-nowrap text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
                    >
                      Pilih Folder Tujuan...
                    </button>
                  </div>
                </div>
              )}

              {importProgress && importProgress.state !== 'idle' && (
                <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-800 dark:text-slate-200">
                      {importProgress.state === 'completed'
                        ? 'Impor Perpustakaan Berhasil Diaktifkan'
                        : importProgress.state === 'cancelled'
                          ? 'Impor Dibatalkan (Perpustakaan Aktif Aman)'
                          : importProgress.state === 'error'
                            ? 'Impor Gagal (Perpustakaan Aktif Dikembalikan Aman)'
                            : `Tahap ${importProgress.state}: ${importProgress.currentFile || 'Memproses staging...'}`}
                    </span>
                    <span className="font-mono-data font-semibold text-slate-900 dark:text-slate-100">
                      {importProgress.processedFiles}/{importProgress.totalFiles} ({importProgress.progressPercent}%)
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                    <div
                      className={`h-full transition-all duration-200 ${
                        importProgress.state === 'completed'
                          ? 'bg-emerald-600'
                          : importProgress.state === 'error'
                            ? 'bg-rose-600'
                            : 'bg-slate-900 dark:bg-slate-100'
                      }`}
                      style={{ width: `${importProgress.progressPercent}%` }}
                    />
                  </div>
                  {importProgress.state === 'completed' && (
                    <div className="space-y-1 pt-1 text-emerald-700 dark:text-emerald-400">
                      <div className="flex items-center gap-1.5 font-semibold">
                        <CheckCircle2 className="h-4 w-4" />
                        <span>
                          {importProgress.importedDocuments} dokumen diimpor ·{' '}
                          {importProgress.skippedDuplicates} duplikat dilewati ·{' '}
                          {importProgress.renamedConflicts} konflik nama diganti aman
                        </span>
                      </div>
                      {importProgress.fts5Rebuilt && (
                        <div>• Indeks pencarian SQLite FTS5 dibangun ulang secara aman.</div>
                      )}
                      {importProgress.backupDbPath && (
                        <div className="break-all text-[11px] text-slate-500 dark:text-slate-400">
                          Backup DB sebelumnya: <code className="font-mono-data">{importProgress.backupDbPath}</code>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-3">
                {isImporting ? (
                  <button
                    type="button"
                    onClick={() => void onCancelDesktopImport()}
                    className="inline-flex items-center gap-2 rounded-md border border-rose-300 bg-rose-50 px-4 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                  >
                    <Square className="h-3.5 w-3.5" />
                    <span>Batalkan Impor</span>
                  </button>
                ) : isDesktopMode ? (
                  <button
                    type="button"
                    onClick={() => void handleExecuteImport()}
                    className="rounded-md bg-emerald-700 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500"
                  >
                    {importMode === 'new_library'
                      ? 'Jalankan Import sebagai Perpustakaan Baru'
                      : 'Jalankan Merge ke Perpustakaan Aktif'}
                  </button>
                ) : demoActivated ? (
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" />
                    Paket Dikonfirmasi (Simulasi Pratinjau DEMO)
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setDemoActivated(true);
                      onImportValidated(
                        `Simulasi impor "${validation.sourcePath}" (${validation.totalManifestFiles} berkas, skema v${validation.schemaVersion}).`,
                      );
                    }}
                    className="rounded-md bg-emerald-700 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500"
                  >
                    Konfirmasi &amp; Simulasikan Aktivasi (DEMO)
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
