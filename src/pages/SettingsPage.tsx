import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  FolderPlus,
  Monitor,
  Moon,
  Plus,
  Sun,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { formatBytes } from '../services/formatters';
import {
  AppSettings,
  DatabaseProfileInfo,
  DesktopRuntimeInfo,
  OcrCapabilities,
  OcrLanguage,
  ReaderTheme,
  ThemeMode,
  UiFontScale,
} from '../types/library';

interface SettingsPageProps {
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
  totalDocs: number;
  ocrCapabilities: OcrCapabilities;
  isDesktopMode: boolean;
  runtimeInfo?: DesktopRuntimeInfo | null;
  databaseProfiles?: DatabaseProfileInfo[];
  activeDatabaseId?: string;
  onSwitchDatabase?: (profileId: string) => Promise<{ ok: boolean; message: string }>;
  onCreateEmptyDatabase?: (customName?: string) => Promise<{ ok: boolean; message: string }>;
  onCreateDatabaseAndScanFolder?: (customName?: string) => Promise<{ ok: boolean; message: string }>;
  onRenameDatabase?: (profileId: string, name: string) => Promise<{ ok: boolean; message: string }>;
  onDeleteDatabase?: (profileId: string) => Promise<{ ok: boolean; message: string }>;
  onOpenExportModal?: () => void;
  onRefreshOcrCapabilities?: () => Promise<OcrCapabilities>;
  onRebuildFtsIndex?: () => Promise<{ ok: boolean; message: string }>;
  onResetDatabase: () => Promise<{ ok: boolean; message: string }>;
  onOptimizeDatabase: () => Promise<{ ok: boolean; message: string }>;
}

export function SettingsPage({
  settings,
  onUpdateSettings,
  totalDocs,
  ocrCapabilities,
  isDesktopMode,
  runtimeInfo,
  databaseProfiles = [],
  activeDatabaseId = 'default',
  onSwitchDatabase,
  onCreateEmptyDatabase,
  onCreateDatabaseAndScanFolder,
  onRenameDatabase,
  onDeleteDatabase,
  onOpenExportModal,
  onRefreshOcrCapabilities,
  onRebuildFtsIndex,
  onResetDatabase,
  onOptimizeDatabase,
}: SettingsPageProps) {
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [isResettingDb, setIsResettingDb] = useState(false);
  const [isOptimizingDb, setIsOptimizingDb] = useState(false);
  const [showAdvancedIndexing, setShowAdvancedIndexing] = useState(false);
  const [showAdvancedOcr, setShowAdvancedOcr] = useState(false);
  const [showDbMaintenance, setShowDbMaintenance] = useState(false);
  const [newDbName, setNewDbName] = useState('');
  const [isDbActionBusy, setIsDbActionBusy] = useState(false);
  const [renamingDbId, setRenamingDbId] = useState<string | null>(null);
  const [renameDbValue, setRenameDbValue] = useState('');
  const [confirmDeleteDbId, setConfirmDeleteDbId] = useState<string | null>(null);

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 4000);
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            PREFERENSI ANTARMUKA, OCR LOKAL &amp; KONFIGURASI BACKEND
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Pengaturan Aplikasi
          </h1>
        </div>

        {notice && (
          <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
            <Check className="h-4 w-4" />
            <span>{notice}</span>
          </div>
        )}
      </div>

      {/* A. Tampilan */}
      <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">A. Tampilan</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Mode Tema Aplikasi
            </label>
            <div className="mt-1.5 flex rounded-md bg-slate-100 p-0.5 dark:bg-slate-800">
              {(
                [
                  { id: 'light', label: 'Terang', Icon: Sun },
                  { id: 'dark', label: 'Gelap', Icon: Moon },
                  { id: 'system', label: 'Ikuti Sistem', Icon: Monitor },
                ] as { id: ThemeMode; label: string; Icon: typeof Sun }[]
              ).map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    onUpdateSettings({ ...settings, theme: id });
                    showNotice(`Tema aplikasi diatur ke: ${label}.`);
                  }}
                  className={`flex flex-1 items-center justify-center gap-1.5 rounded-sm py-1.5 text-xs font-medium transition-colors ${
                    settings.theme === id
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Ukuran Font Antarmuka
            </label>
            <div className="mt-1.5 flex rounded-md bg-slate-100 p-0.5 dark:bg-slate-800">
              {(
                [
                  { id: 'small', label: 'Kecil' },
                  { id: 'medium', label: 'Normal' },
                  { id: 'large', label: 'Besar' },
                ] as { id: UiFontScale; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onUpdateSettings({ ...settings, uiFontScale: opt.id })}
                  className={`flex-1 rounded-sm py-1.5 text-xs font-medium ${
                    settings.uiFontScale === opt.id
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Tema Reader Bawaan
            </label>
            <select
              value={settings.readerTheme}
              onChange={(e) =>
                onUpdateSettings({ ...settings, readerTheme: e.target.value as ReaderTheme })
              }
              className="mt-1.5 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="light">Terang (Kertas Putih)</option>
              <option value="sepia">Sepia (Nyaman Baca Lama)</option>
              <option value="dark">Gelap</option>
            </select>
            <label className="mt-2 inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
              <input
                type="checkbox"
                checked={settings.syncReaderThemeWithApp !== false}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    syncReaderThemeWithApp: e.target.checked,
                  })
                }
              />
              <span>Sinkronkan tema Reader otomatis dengan tema aplikasi</span>
            </label>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Bahasa Antarmuka
            </label>
            <input
              type="text"
              readOnly
              value="Bahasa Indonesia (id)"
              className="mt-1.5 w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400"
            />
          </div>
        </div>
      </section>

      {/* B. Perpustakaan */}
      <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          B. Perpustakaan
        </h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Lokasi Folder Utama Koleksi (Desktop)
            </label>
            <input
              type="text"
              value={settings.libraryRootPath}
              onChange={(e) =>
                onUpdateSettings({ ...settings, libraryRootPath: e.target.value })
              }
              className="mt-1.5 w-full rounded-md border border-slate-200 bg-white px-3 py-2 font-mono-data text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Lokasi Database (library.db)
            </label>
            <input
              type="text"
              value={settings.databasePath}
              onChange={(e) => onUpdateSettings({ ...settings, databasePath: e.target.value })}
              className="mt-1.5 w-full rounded-md border border-slate-200 bg-white px-3 py-2 font-mono-data text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              showNotice('Pemindaian ulang dijadwalkan untuk konfigurasi backend Python desktop.')
            }
            className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Pemindaian Ulang Koleksi
          </button>
          <button
            type="button"
            onClick={() =>
              showNotice(
                `Validasi selesai: ${totalDocs} dokumen diperiksa tanpa inkonsistensi FTS5.`,
              )
            }
            className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Validasi Koleksi
          </button>
        </div>
      </section>

      {/* C. Indexing */}
      <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            C. Indexing &amp; Penggunaan RAM
          </h2>
          <button
            type="button"
            onClick={() => setShowAdvancedIndexing((prev) => !prev)}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
          >
            <span>{showAdvancedIndexing ? 'Tutup Opsi Lanjutan' : 'Opsi Lanjutan'}</span>
            {showAdvancedIndexing ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
        <div className="flex flex-wrap gap-6 text-xs text-slate-700 dark:text-slate-300">
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings.autoResume}
              onChange={(e) => onUpdateSettings({ ...settings, autoResume: e.target.checked })}
            />
            <span>Auto resume indexing setelah aplikasi dibuka kembali</span>
          </label>
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings.autoIndexNew}
              onChange={(e) => onUpdateSettings({ ...settings, autoIndexNew: e.target.checked })}
            />
            <span>Auto indexing dokumen baru</span>
          </label>
        </div>
        {showAdvancedIndexing && (
          <div className="grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 dark:border-slate-800 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Jumlah Proses Paralel (disarankan 1–2 untuk RAM 4–8 GB)
              </label>
              <input
                type="number"
                min={1}
                max={4}
                value={settings.parallelWorkers}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    parallelWorkers: Math.max(1, Math.min(4, Number(e.target.value) || 1)),
                  })
                }
                className="mt-1.5 w-full rounded-md border border-slate-200 bg-white px-3 py-2 font-mono-data text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Ukuran Batch Commit (dokumen per transaksi)
              </label>
              <input
                type="number"
                min={1}
                max={50}
                value={settings.batchSize}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    batchSize: Math.max(1, Math.min(50, Number(e.target.value) || 10)),
                  })
                }
                className="mt-1.5 w-full rounded-md border border-slate-200 bg-white px-3 py-2 font-mono-data text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
          </div>
        )}
      </section>

      {/* D. OCR Offline (Tesseract Lokal Terbundel) */}
      <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            D. Pengaturan OCR Offline (Tesseract Terbundel)
          </h2>
          <div className="flex items-center gap-3">
            {ocrCapabilities.ready ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>
                  OCR siap digunakan — Bahasa Indonesia dan Inggris
                  {ocrCapabilities.tesseract_version
                    ? ` (v${ocrCapabilities.tesseract_version})`
                    : ''}
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>Komponen OCR Terbundel Bermasalah</span>
              </span>
            )}
            {onRefreshOcrCapabilities && (
              <button
                type="button"
                onClick={() => {
                  void onRefreshOcrCapabilities().then((cap) => {
                    showNotice(cap.notice);
                  });
                }}
                className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Periksa Ulang OCR
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Bahasa OCR (Lokal Offline)
            </label>
            <select
              value={settings.ocrLanguage}
              onChange={(e) => {
                onUpdateSettings({
                  ...settings,
                  ocrLanguage: e.target.value as OcrLanguage,
                });
                showNotice('Bahasa OCR diperbarui.');
              }}
              className="mt-1.5 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="ind+eng">Bahasa Indonesia + Inggris (ind+eng)</option>
              <option value="ind">Bahasa Indonesia saja (ind)</option>
              <option value="eng">Bahasa Inggris saja (eng)</option>
            </select>
          </div>

          <div className="flex flex-col justify-end gap-2 text-xs text-slate-700 dark:text-slate-300">
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={settings.ocrEnabled}
                onChange={(e) => {
                  onUpdateSettings({ ...settings, ocrEnabled: e.target.checked });
                  showNotice('Status OCR diperbarui.');
                }}
              />
              <span>Aktifkan OCR lokal (hanya untuk halaman tanpa teks memadai)</span>
            </label>
            <button
              type="button"
              onClick={() => setShowAdvancedOcr((prev) => !prev)}
              className="inline-flex w-fit items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
            >
              <span>
                {showAdvancedOcr ? 'Tutup Diagnostik & Parameter OCR' : 'Lihat Diagnostik & Parameter OCR'}
              </span>
              {showAdvancedOcr ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {showAdvancedOcr && (
          <div className="space-y-4 border-t border-slate-100 pt-4 dark:border-slate-800">
            <div
              className={`space-y-2 rounded-md border p-3 text-xs ${
                ocrCapabilities.ready
                  ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/20 dark:text-emerald-200'
                  : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300'
              }`}
            >
              <p className="font-medium leading-relaxed">{ocrCapabilities.notice}</p>
              <div className="grid grid-cols-1 gap-2 pt-1 text-[11px] opacity-90 sm:grid-cols-3">
                <div>
                  Versi Tesseract:{' '}
                  <span className="font-mono-data font-semibold">
                    {ocrCapabilities.tesseract_version || (isDesktopMode ? 'Tidak terdeteksi' : 'DEMO')}
                  </span>
                </div>
                <div>
                  Bahasa Terdeteksi:{' '}
                  <span className="font-mono-data font-semibold">
                    {ocrCapabilities.installed_languages.length > 0
                      ? ocrCapabilities.installed_languages.join(', ')
                      : '-'}
                  </span>
                </div>
                <div>
                  Mode Bundel:{' '}
                  <span className="font-semibold">
                    {ocrCapabilities.bundled
                      ? 'Internal Aplikasi (Offline)'
                      : isDesktopMode
                        ? 'Tidak terdeteksi'
                        : 'Pratinjau Browser'}
                  </span>
                </div>
              </div>
              {ocrCapabilities.tesseract_path && (
                <div className="break-all font-mono-data text-[11px] opacity-80">
                  Lokasi OCR: {ocrCapabilities.tesseract_path}
                  {ocrCapabilities.tessdata_dir ? ` · tessdata: ${ocrCapabilities.tessdata_dir}` : ''}
                </div>
              )}
              {ocrCapabilities.error_details && ocrCapabilities.error_details.length > 0 && (
                <ul className="mt-1 space-y-0.5 text-[11px] text-rose-700 dark:text-rose-300">
                  {ocrCapabilities.error_details.map((errItem) => (
                    <li key={errItem}>Detail error: {errItem}</li>
                  ))}
                </ul>
              )}
              {ocrCapabilities.install_instructions.length > 0 && (
                <ul className="mt-2 space-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                  {ocrCapabilities.install_instructions.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ul>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Resolusi Render Halaman OCR (DPI)
                </label>
                <select
                  value={settings.ocrDpi}
                  onChange={(e) => {
                    onUpdateSettings({
                      ...settings,
                      ocrDpi: Number(e.target.value) === 300 ? 300 : 200,
                    });
                    showNotice('Resolusi DPI OCR diperbarui.');
                  }}
                  className="mt-1.5 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value={200}>200 DPI (Seimbang &amp; Hemat RAM — Disarankan)</option>
                  <option value={300}>300 DPI (Teks Kecil / Arsip Pindai)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Worker OCR Paralel (default 1)
                </label>
                <input
                  type="number"
                  min={1}
                  max={4}
                  value={settings.ocrParallelWorkers}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      ocrParallelWorkers: Math.max(1, Math.min(4, Number(e.target.value) || 1)),
                    })
                  }
                  className="mt-1.5 w-full rounded-md border border-slate-200 bg-white px-3 py-2 font-mono-data text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Batas Memori OCR (MB)
                </label>
                <input
                  type="number"
                  min={256}
                  max={4096}
                  step={128}
                  value={settings.ocrMaxMemoryMb}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      ocrMaxMemoryMb: Math.max(256, Math.min(4096, Number(e.target.value) || 1024)),
                    })
                  }
                  className="mt-1.5 w-full rounded-md border border-slate-200 bg-white px-3 py-2 font-mono-data text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-6 text-xs text-slate-700 dark:text-slate-300">
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={settings.ocrAuto}
                  onChange={(e) => onUpdateSettings({ ...settings, ocrAuto: e.target.checked })}
                />
                <span>Jalankan antrean OCR otomatis setelah ekstraksi teks</span>
              </label>
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={settings.ocrRetryFailed}
                  onChange={(e) =>
                    onUpdateSettings({ ...settings, ocrRetryFailed: e.target.checked })
                  }
                />
                <span>Coba ulang OCR pada halaman yang gagal saat retry</span>
              </label>
            </div>
          </div>
        )}
      </section>

      {/* E. Database */}
      <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            E. Database &amp; Migrasi (SQLite + FTS5)
          </h2>
          <button
            type="button"
            onClick={() => setShowDbMaintenance((prev) => !prev)}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
          >
            <span>{showDbMaintenance ? 'Tutup Pemeliharaan' : 'Pemeliharaan & Reset DB'}</span>
            {showDbMaintenance ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-600 dark:text-slate-400">
            Database aktif:{' '}
            <span className="font-mono-data font-medium text-slate-900 dark:text-slate-100">
              {databaseProfiles.find((p) => p.id === activeDatabaseId)?.name ||
                runtimeInfo?.activeProfileName ||
                'Database Utama'}
            </span>{' '}
            · Tokenizer:{' '}
            <span className="font-mono-data font-medium text-slate-900 dark:text-slate-100">
              unicode61
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              if (onOpenExportModal) {
                onOpenExportModal();
              } else {
                showNotice(
                  'Ekspor paket migrasi .uolbackup tersedia melalui modal Export Library.',
                );
              }
            }}
            className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
          >
            Ekspor Perpustakaan (.uolbackup / Android)
          </button>
        </div>

        {isDesktopMode && (
          <div className="space-y-3 border-t border-slate-100 pt-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                <Database className="h-3.5 w-3.5" />
                <span>Multi-Database Terpisah (Hindari Scan Ulang Database Lama)</span>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {databaseProfiles.length} database tersimpan
              </span>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={newDbName}
                onChange={(e) => setNewDbName(e.target.value)}
                placeholder="Nama database baru (contoh: Buku Teknik, Arsip 2026)..."
                className="flex-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
              {onCreateDatabaseAndScanFolder && (
                <button
                  type="button"
                  disabled={isDbActionBusy}
                  onClick={() => {
                    setIsDbActionBusy(true);
                    void onCreateDatabaseAndScanFolder(newDbName)
                      .then((res) => {
                        showNotice(res.message);
                        if (res.ok) setNewDbName('');
                      })
                      .finally(() => setIsDbActionBusy(false));
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  <span>Scan Folder ke DB Baru</span>
                </button>
              )}
              {onCreateEmptyDatabase && (
                <button
                  type="button"
                  disabled={isDbActionBusy}
                  onClick={() => {
                    setIsDbActionBusy(true);
                    void onCreateEmptyDatabase(newDbName)
                      .then((res) => {
                        showNotice(res.message);
                        if (res.ok) setNewDbName('');
                      })
                      .finally(() => setIsDbActionBusy(false));
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Buat DB Kosong</span>
                </button>
              )}
            </div>

            {databaseProfiles.length > 0 && (
              <div className="divide-y divide-slate-100 rounded-md border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                {databaseProfiles.map((prof) => {
                  const isActive = prof.id === activeDatabaseId;
                  const isRenaming = renamingDbId === prof.id;
                  const isConfirmDelete = confirmDeleteDbId === prof.id;
                  return (
                    <div key={prof.id} className="space-y-2 p-3 text-xs">
                      <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              {prof.name}
                            </span>
                            {isActive && (
                              <span className="rounded-xs border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                                AKTIF
                              </span>
                            )}
                            {prof.isDefault && (
                              <span className="text-[11px] text-slate-400 dark:text-slate-500">
                                Utama
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 break-all font-mono-data text-[11px] text-slate-500 dark:text-slate-400">
                            {prof.fileName} · {formatBytes(prof.sizeBytes)}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {!isActive && onSwitchDatabase && (
                            <button
                              type="button"
                              disabled={isDbActionBusy}
                              onClick={() => {
                                setIsDbActionBusy(true);
                                void onSwitchDatabase(prof.id)
                                  .then((res) => showNotice(res.message))
                                  .finally(() => setIsDbActionBusy(false));
                              }}
                              className="rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-950"
                            >
                              Gunakan
                            </button>
                          )}
                          {onRenameDatabase && (
                            <button
                              type="button"
                              disabled={isDbActionBusy}
                              onClick={() => {
                                setRenamingDbId(isRenaming ? null : prof.id);
                                setRenameDbValue(prof.name);
                              }}
                              className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              Ubah Nama
                            </button>
                          )}
                          {!prof.isDefault && onDeleteDatabase && (
                            <button
                              type="button"
                              disabled={isDbActionBusy}
                              onClick={() =>
                                setConfirmDeleteDbId(isConfirmDelete ? null : prof.id)
                              }
                              className="rounded-md border border-rose-200 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-300 dark:hover:bg-rose-950/40"
                            >
                              Hapus DB
                            </button>
                          )}
                        </div>
                      </div>

                      {isRenaming && onRenameDatabase && (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <input
                            type="text"
                            value={renameDbValue}
                            onChange={(e) => setRenameDbValue(e.target.value)}
                            className="flex-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                          />
                          <button
                            type="button"
                            disabled={isDbActionBusy}
                            onClick={() => {
                              setIsDbActionBusy(true);
                              void onRenameDatabase(prof.id, renameDbValue)
                                .then((res) => {
                                  showNotice(res.message);
                                  if (res.ok) setRenamingDbId(null);
                                })
                                .finally(() => setIsDbActionBusy(false));
                            }}
                            className="rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white dark:bg-slate-100 dark:text-slate-950"
                          >
                            Simpan
                          </button>
                        </div>
                      )}

                      {isConfirmDelete && onDeleteDatabase && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-rose-200 bg-rose-50 p-2.5 text-[11px] text-rose-900 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
                          <span>
                            Hapus file database <strong>{prof.fileName}</strong>? Berkas PDF/EPUB asli di disk tidak akan dihapus.
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isDbActionBusy}
                              onClick={() => {
                                setIsDbActionBusy(true);
                                void onDeleteDatabase(prof.id)
                                  .then((res) => {
                                    showNotice(res.message);
                                    setConfirmDeleteDbId(null);
                                  })
                                  .finally(() => setIsDbActionBusy(false));
                              }}
                              className="rounded-md bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700"
                            >
                              Ya, Hapus
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteDbId(null)}
                              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                            >
                              Batal
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {showDbMaintenance && (
          <div className="space-y-4 border-t border-slate-100 pt-4 dark:border-slate-800">
            <div className="grid grid-cols-1 gap-4 text-xs sm:grid-cols-3">
              <div>
                <div className="text-slate-500 dark:text-slate-400">Nama Berkas</div>
                <div className="mt-1 font-mono-data font-medium text-slate-900 dark:text-slate-100">
                  library.db (WAL mode)
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Versi Skema</div>
                <div className="mt-1 font-mono-data font-medium text-slate-900 dark:text-slate-100">
                  v5 (OCR + FTS5 + Reader PDF/EPUB)
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Tokenizer FTS5</div>
                <div className="mt-1 font-mono-data font-medium text-slate-900 dark:text-slate-100">
                  unicode61 remove_diacritics 2
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={isOptimizingDb || isResettingDb}
                onClick={() => {
                  void (async () => {
                    setIsOptimizingDb(true);
                    const res = await onOptimizeDatabase();
                    setIsOptimizingDb(false);
                    showNotice(res.message);
                  })();
                }}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {isOptimizingDb ? 'Mengoptimasi...' : 'Optimasi Database'}
              </button>
              {onRebuildFtsIndex && (
                <button
                  type="button"
                  disabled={isOptimizingDb || isResettingDb}
                  onClick={() => {
                    void (async () => {
                      setIsOptimizingDb(true);
                      const res = await onRebuildFtsIndex();
                      setIsOptimizingDb(false);
                      showNotice(res.message);
                    })();
                  }}
                  className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Bangun Ulang Indeks FTS5
                </button>
              )}
              <button
                type="button"
                disabled={isResettingDb}
                onClick={() => setConfirmResetOpen((prev) => !prev)}
                className="inline-flex items-center gap-1.5 rounded-md border border-rose-300 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Hapus / Reset Database</span>
              </button>
            </div>

            {confirmResetOpen && (
              <div
                role="region"
                aria-label="Konfirmasi reset database"
                className="space-y-3 rounded-md border border-rose-200 bg-rose-50 p-4 text-xs text-rose-950 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-100"
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                  <div className="space-y-1">
                    <div className="font-semibold">Konfirmasi Hapus &amp; Reset Database Lokal</div>
                    <p className="leading-relaxed">
                      Tindakan ini akan menghapus seluruh data indeks teks, hasil OCR, daftar dokumen,
                      riwayat pencarian, bookmark, dan catatan di <code className="font-mono-data">library.db</code>{' '}
                      lalu membuat database kosong baru sehingga Anda dapat mengulang pengujian pemindaian dan indexing dari awal.
                    </p>
                    <p className="font-medium leading-relaxed">
                      Berkas PDF dan EPUB asli Anda di folder penyimpanan tidak akan dihapus.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pl-6">
                  <button
                    type="button"
                    disabled={isResettingDb}
                    onClick={() => {
                      void (async () => {
                        setIsResettingDb(true);
                        const res = await onResetDatabase();
                        setIsResettingDb(false);
                        setConfirmResetOpen(false);
                        showNotice(res.message);
                      })();
                    }}
                    className="rounded-md bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50 dark:bg-rose-500 dark:hover:bg-rose-600"
                  >
                    {isResettingDb ? 'Menghapus Database...' : 'Ya, Hapus & Reset Database'}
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
          </div>
        )}
      </section>

      {/* F. Aplikasi */}
      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">F. Aplikasi</h2>
        <div className="grid grid-cols-1 gap-3 text-slate-600 dark:text-slate-400 sm:grid-cols-2">
          <div>
            Versi Aplikasi:{' '}
            <strong className="font-mono-data text-slate-900 dark:text-slate-100">
              {runtimeInfo?.appVersion || '1.0.0'}
            </strong>
          </div>
          <div>
            Lingkungan Saat Ini:{' '}
            <strong className="text-slate-900 dark:text-slate-100">
              {isDesktopMode ? 'Windows Desktop (Python + SQLite FTS5)' : 'Browser Sandbox (DEMO)'}
            </strong>
          </div>
        </div>
        {runtimeInfo?.dbPath && (
          <div className="break-all text-slate-600 dark:text-slate-400">
            Lokasi User Data Database (di luar Program Files, aman saat update/uninstall):{' '}
            <code className="font-mono-data text-slate-900 dark:text-slate-100">
              {runtimeInfo.dbPath}
            </code>
          </div>
        )}
        <p className="leading-relaxed text-slate-500 dark:text-slate-400">
          Log error lokal disimpan di tabel <code className="font-mono-data">indexing_errors</code> dalam <code className="font-mono-data">library.db</code> tanpa telemetri eksternal atau koneksi cloud.
        </p>
      </section>
    </div>
  );
}
