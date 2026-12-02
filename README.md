# UNIVERSAL OFFLINE LIBRARY

**Universal Offline Library** adalah aplikasi perpustakaan digital pribadi offline yang berfungsi sebagai mesin pencari isi dokumen untuk koleksi ribuan berkas **PDF** dan **EPUB** tanpa koneksi internet, tanpa layanan cloud, dan tanpa API AI eksternal.

---

## Status Tahap Pengembangan (Phase 2 + Addendum — Full OCR, Fallback Search & Diagnostik)

- **Sudah Tersedia & Berjalan di Pratinjau Web**:
  - Antarmuka lengkap berbahasa Indonesia dengan **Light Mode** dan **Dark Mode**.
  - Navigasi 13 menu lengkap (`Dashboard`, `Pencarian`, `Semua Dokumen`, `Folder`, `EPUB`, `PDF`, `Belum Terindeks`, `Riwayat Membaca`, `Bookmark`, `Catatan`, `Impor Perpustakaan`, `Pengaturan`, `Tentang Aplikasi`).
  - Mesin pencarian dua lapisan atas **DATA DEMO** (`Content Match`, `OCR Match`, serta fallback `Title Match` / `Metadata Match` untuk dokumen gagal OCR/belum terindeks).
  - Halaman **Daftar Dokumen Belum Terindeks** lengkap dengan 9 filter diagnostik, detail log error, salin lokasi file, tandai pemeriksaan, coba OCR/indeks ulang, dan ekspor ke CSV.
  - Pengaturan **OCR Offline (Tesseract Lokal)** untuk bahasa `ind`/`eng`/`ind+eng`, DPI `200`/`300`, jumlah worker paralel, dan batas memori.
- **Backend Windows & Integrasi Electron (Phase 2 + Addendum — Siap Dijalankan Lokal)**:
  - Skema `database/schema.sql` dan migrasi `001`–`003` pada `library.db` dengan **SQLite FTS5** ganda (`content_chunks_fts` + `documents_metadata_fts`), tabel `ocr_jobs`, dan tabel `indexing_errors`.
  - Modul Python (`backend/`): `scanner.py`, `pdf_parser.py` (klasifikasi kandidat OCR per halaman), `ocr_engine.py` (Tesseract OCR lokal + deteksi paket `ind`/`eng`), `epub_parser.py`, `indexer.py` (2 antrean terpisah: ekstraksi teks lalu OCR hemat RAM), `library_manager.py` (laporan validasi 10 metrik + ekspor CSV), `search.py` (pencarian 2 lapisan), dan `main.py` (JSON-RPC stdio).
  - Jembatan aman Electron IPC (`desktop/electron/main.ts`, `preload.ts`, `ipc/bridge.ts`) dengan `contextIsolation: true`, `sandbox: true`, validasi argumen IPC, serta pembatasan akses direktori hasil dialog pengguna.
  - Lihat `backend/README.md` untuk panduan instalasi Python serta pemasangan **Tesseract OCR offline (`ind` + `eng`)** di Windows.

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
