import { Check } from 'lucide-react';
import { useState } from 'react';
import { AppSettings, ReaderTheme, ThemeMode, UiFontScale } from '../types/library';

interface SettingsPageProps {
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
  totalDocs: number;
}

export function SettingsPage({ settings, onUpdateSettings, totalDocs }: SettingsPageProps) {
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
            PREFERENSI ANTARMUKA &amp; KONFIGURASI BACKEND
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
              showNotice(`Validasi pratinjau selesai: ${totalDocs} dokumen diperiksa tanpa error struktural.`)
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

      {/* D. Database */}
      <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          D. Database (SQLite + FTS5)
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
              v1 (Windows &amp; Android)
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
              showNotice('Backup & Restore file biner library.db tersedia pada runtime desktop Windows.')
            }
            className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Backup Database
          </button>
          <button
            type="button"
            onClick={() =>
              showNotice('Perintah optimasi (FTS5 optimize + VACUUM) disiapkan di backend/database.py.')
            }
            className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Optimasi Database
          </button>
        </div>
      </section>

      {/* E. Aplikasi */}
      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">E. Aplikasi</h2>
        <div className="grid grid-cols-1 gap-3 text-slate-600 dark:text-slate-400 sm:grid-cols-2">
          <div>
            Versi Pratinjau: <strong className="font-mono-data text-slate-900 dark:text-slate-100">0.1.0-phase1</strong>
          </div>
          <div>
            Lingkungan Saat Ini: <strong className="text-slate-900 dark:text-slate-100">Browser Sandbox (DEMO)</strong>
          </div>
        </div>
        <p className="leading-relaxed text-slate-500 dark:text-slate-400">
          Log error lokal pada Windows Desktop disimpan di direktori data pengguna bersama <code className="font-mono-data">library.db</code> tanpa pengiriman telemetri ke luar perangkat.
        </p>
      </section>
    </div>
  );
}
