# UNIVERSAL OFFLINE LIBRARY

**Universal Offline Library** adalah aplikasi perpustakaan digital pribadi offline yang berfungsi sebagai mesin pencari isi dokumen untuk koleksi ribuan berkas **PDF** dan **EPUB** tanpa koneksi internet, tanpa layanan cloud, dan tanpa API AI eksternal.

---

## Status Tahap Pengembangan (Saat Ini: Phase 2 — Backend Windows & Mesin Indexing)

- **Sudah Tersedia & Berjalan di Pratinjau Web**:
  - Antarmuka lengkap berbahasa Indonesia dengan **Light Mode** dan **Dark Mode**.
  - Navigasi 13 menu lengkap (`Dashboard`, `Pencarian`, `Semua Dokumen`, `Folder`, `EPUB`, `PDF`, `Belum Terindeks`, `Riwayat Membaca`, `Bookmark`, `Catatan`, `Impor Perpustakaan`, `Pengaturan`, `Tentang Aplikasi`).
  - Mesin pencarian sisi klien interaktif atas **DATA DEMO** (pencarian kata, frasa `"..."`, filter format/status/folder, pengurutan relevansi/nama/tanggal, pagination, highlight teks).
  - Pratinjau **PDF Reader** & **EPUB Reader**, penyimpanan bookmark, catatan pribadi, riwayat membaca, serta kontrol simulasi **Start / Pause / Resume / Cancel / Retry**.
- **Backend Windows & Integrasi Electron (Phase 2 — Siap Dijalankan Lokal)**:
  - Skema `database/schema.sql` dan migrasi `001`–`002` pada `library.db` dengan **SQLite FTS5** dan sinkronisasi trigger otomatis.
  - Modul Python (`backend/`): `scanner.py` (rekursif, SHA-256, duplikat, file baru/berubah/hilang, anti-symlink escape), `pdf_parser.py` (PyMuPDF per halaman, `TEXT_AVAILABLE`/`LIKELY_SCANNED`/`MIXED_CONTENT`/`PROTECTED`/`ERROR`), `epub_parser.py` (EbookLib + BeautifulSoup4 + fallback stdlib ZIP/OPF), `indexer.py` (antrean `QUEUED`/`PROCESSING`/`COMPLETED`/`PARTIAL`/`FAILED`/`SKIPPED`, pause/resume/cancel/retry, offset chunk tepat), `library_manager.py`, dan `main.py` (JSON-RPC stdio).
  - Jembatan aman Electron IPC (`desktop/electron/main.ts`, `preload.ts`, `ipc/bridge.ts`) dengan `contextIsolation: true`, `sandbox: true`, validasi argumen IPC, serta pembatasan akses direktori hasil dialog pengguna.
  - Layanan frontend `src/services/libraryBackendService.ts` untuk menghubungkan seluruh kontrol React ke backend Python ketika dijalankan di Electron Desktop.
  - Lihat `backend/README.md` untuk panduan instalasi dependensi Python dan menjalankan pengujian lokal.

> **Catatan Penyesuaian Struktur Proyek**:
> Pada lingkungan pratinjau Vite (termasuk Google AI Studio Build), titik masuk HTML dan kode sumber frontend berada di root (`/index.html` dan `/src/`). Untuk menjaga agar pratinjau dapat langsung dikompilasi tanpa duplikasi kode, frontend React utama ditempatkan di `/src/` dan disalin ke `desktop/renderer/dist/` saat proses build installer Windows.

---

## Struktur Direktori

```text
UniversalOfflineLibrary/
├── src/                        # Frontend React + TypeScript + Vite (aktif di pratinjau & build renderer)
│   ├── components/             # Komponen UI modular & reusable
│   ├── pages/                  # Halaman-halaman navigasi utama
│   ├── reader/                 # PDF Reader & EPUB Reader interaktif
│   ├── hooks/                  # Hooks untuk pencarian, tema, dan state lokal
│   ├── services/               # Layanan pencarian demo, bridge IPC desktop, validasi paket
│   ├── data/                   # Koleksi DATA DEMO untuk pratinjau browser
│   └── types/                  # Definisi tipe TypeScript
├── desktop/                    # Kerangka Electron & konfigurasi NSIS electron-builder
├── backend/                    # Mesin Python (PyMuPDF, EbookLib, SQLite FTS5, PyInstaller)
├── database/                   # Skema SQLite FTS5 & migrasi berbasis versi
├── android/                    # Dokumentasi & kontrak kompatibilitas Android Kotlin
├── installer/                  # Panduan build installer Windows (.exe)
├── tests/                      # Unit test Python (pytest)
└── .github/workflows/          # CI/CD GitHub Actions untuk Windows Setup .exe
```

---

## Menjalankan Frontend Secara Lokal

```bash
npm install
npm run dev
```

Aplikasi akan berjalan di `http://localhost:3000`.

## Menjalankan Pengujian Backend Python

```bash
cd backend
pip install -r requirements.txt
pytest ../tests
```

## Membangun Installer Windows (`.exe`)

Lihat panduan lengkap pada `installer/README.md`.
Workflow `.github/workflows/build-windows.yml` akan menghasilkan artefak bernama `UniversalOfflineLibrary-Setup.exe` ketika dijalankan pada runner `windows-latest` di GitHub Actions.
