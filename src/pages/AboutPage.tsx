export function AboutPage() {
  const phases = [
    { phase: 'Phase 1', title: 'Project Foundation & Antarmuka Utama', status: 'Tersedia' },
    { phase: 'Phase 2', title: 'Backend Windows (Electron + Python + PyMuPDF + EbookLib + OCR Lokal)', status: 'Tersedia' },
    { phase: 'Phase 3', title: 'Search Engine Dua Lapisan (SQLite FTS5 Penuh pada library.db)', status: 'Tersedia' },
    { phase: 'Phase 4', title: 'PDF & EPUB Reader Lanjutan + Bookmark, Catatan & Riwayat', status: 'Tersedia' },
    { phase: 'Phase 5', title: 'Library Export & Import (Folder/ZIP, SHA-256, Staging Aman & Merge)', status: 'Tersedia' },
    { phase: 'Phase 6', title: 'Windows Installer (PyInstaller + electron-builder NSIS + GitHub Actions)', status: 'Konfigurasi & Workflow Siap' },
    { phase: 'Phase 7', title: 'Android Companion App (Kotlin + SAF + PDFium + WebView)', status: 'Tahap Berikutnya (Kontrak Siap)' },
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="border-b border-slate-200 pb-4 dark:border-slate-800">
        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
          ARSITEKTUR &amp; PRINSIP PRIVASI
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            UNIVERSAL OFFLINE LIBRARY
          </h1>
          <span className="rounded bg-slate-100 px-2 py-0.5 font-mono-data text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
            v1.8.0
          </span>
        </div>
        <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
          Perpustakaan digital pribadi dan mesin pencari isi dokumen offline untuk ribuan berkas PDF dan EPUB. Dirancang ringan untuk laptop Windows (RAM 8 GB) dan ponsel Android (RAM 4 GB) dengan satu format database <code className="font-mono-data">library.db</code> yang dapat dipindahkan antarperangkat.
        </p>
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
          Author / Pengembang: <span className="font-semibold text-slate-800 dark:text-slate-200">harissabtulibur</span> (harissabtulibur@gmail.com)
        </p>
      </div>

      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Jaminan Keamanan &amp; Privasi Offline
        </h2>
        <ul className="mt-3 space-y-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
          <li>• Tidak mengunggah dokumen ke internet maupun penyimpanan cloud.</li>
          <li>• Tidak menggunakan API AI eksternal untuk membaca atau mencari isi dokumen.</li>
          <li>• Tidak mengubah nama file asli atau struktur folder koleksi pengguna.</li>
          <li>• Validasi path dan verifikasi hash SHA-256 mencegah path traversal saat impor paket.</li>
        </ul>
      </section>

      <section className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Tahap Pengembangan Proyek
          </h2>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {phases.map((p) => (
            <div
              key={p.phase}
              className="flex flex-col justify-between gap-2 px-5 py-3 text-xs sm:flex-row sm:items-center"
            >
              <div>
                <span className="font-mono-data font-semibold text-slate-900 dark:text-slate-100">
                  {p.phase}
                </span>
                <span className="mx-2 text-slate-300 dark:text-slate-700">·</span>
                <span className="text-slate-700 dark:text-slate-300">{p.title}</span>
              </div>
              <span className="font-medium text-slate-500 dark:text-slate-400">{p.status}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
