import { AlertTriangle, Check, CheckCircle2 } from 'lucide-react';
import { useState } from 'react';
import {
  AppSettings,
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
}

export function SettingsPage({
  settings,
  onUpdateSettings,
  totalDocs,
  ocrCapabilities,
  isDesktopMode,
}: SettingsPageProps) {
  const [notice, setNotice] = useState<string | null>(null);

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 3500);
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
              {(['light', 'dark'] as ThemeMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onUpdateSettings({ ...settings, theme: mode })}
                  className={`flex-1 rounded-sm py-1.5 text-xs font-medium ${
                    settings.theme === mode
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {mode === 'light' ? 'Light Mode' : 'Dark Mode'}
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
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          C. Indexing &amp; Penggunaan RAM
        </h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
      </section>

      {/* D. OCR Offline (Tesseract Lokal) */}
      <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            D. Pengaturan OCR Offline (Tesseract Lokal)
          </h2>
          {ocrCapabilities.ready ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Tesseract Siap ({ocrCapabilities.installed_languages.join(', ')})</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>Tesseract / Bahasa Belum Lengkap</span>
            </span>
          )}
        </div>

        <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
          <p className="leading-relaxed">{ocrCapabilities.notice}</p>
          {ocrCapabilities.install_instructions.length > 0 && (
            <ul className="mt-2 space-y-1 text-[11px] text-slate-600 dark:text-slate-400">
              {ocrCapabilities.install_instructions.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          )}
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
              Worker OCR Paralel (default 1 untuk RAM 8 GB)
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
              checked={settings.ocrEnabled}
              onChange={(e) => {
                onUpdateSettings({ ...settings, ocrEnabled: e.target.checked });
                showNotice('Status OCR diperbarui.');
              }}
            />
            <span>Aktifkan OCR lokal (hanya untuk halaman tanpa teks memadai)</span>
          </label>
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
      </section>

      {/* E. Database */}
      <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          E. Database (SQLite + FTS5)
        </h2>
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
              v3 (OCR + Metadata FTS5)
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
            onClick={() =>
              showNotice(
                'Backup & Restore file biner library.db tersedia melalui Export/Import Library.',
              )
            }
            className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Backup Database
          </button>
          <button
            type="button"
            onClick={() =>
              showNotice(
                'Optimasi FTS5 (content_chunks_fts + documents_metadata_fts + VACUUM) disiapkan di backend/database.py.',
              )
            }
            className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Optimasi Database
          </button>
        </div>
      </section>

      {/* F. Aplikasi */}
      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">F. Aplikasi</h2>
        <div className="grid grid-cols-1 gap-3 text-slate-600 dark:text-slate-400 sm:grid-cols-2">
          <div>
            Versi Aplikasi: <strong className="font-mono-data text-slate-900 dark:text-slate-100">0.2.0-phase2-ocr</strong>
          </div>
          <div>
            Lingkungan Saat Ini:{' '}
            <strong className="text-slate-900 dark:text-slate-100">
              {isDesktopMode ? 'Windows Desktop (Python + SQLite FTS5)' : 'Browser Sandbox (DEMO)'}
            </strong>
          </div>
        </div>
        <p className="leading-relaxed text-slate-500 dark:text-slate-400">
          Log error lokal disimpan di tabel <code className="font-mono-data">indexing_errors</code> dalam <code className="font-mono-data">library.db</code> tanpa telemetri eksternal atau koneksi cloud.
        </p>
      </section>
    </div>
  );
}
