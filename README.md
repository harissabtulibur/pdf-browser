# UNIVERSAL OFFLINE LIBRARY

**Universal Offline Library** adalah aplikasi perpustakaan digital pribadi offline untuk menyimpan, mengelola, membaca, mengindeks, dan mencari isi ribuan berkas **PDF** dan **EPUB** tanpa koneksi internet, tanpa layanan cloud, dan tanpa API AI eksternal.

---

## Ringkasan Fitur (Phase 1 – Phase 6)

- **Manajemen Koleksi & Pemindaian Cerdas**: Mendukung ribuan PDF & EPUB dalam struktur folder bertingkat dengan deteksi incremental (baru, berubah, duplikat SHA-256, hilang) dan perlindungan symlink/path traversal.
- **Ekstraksi Teks & OCR Lokal Hemat RAM**:
  - Ekstraksi teks PDF per halaman via **PyMuPDF** + ekstraksi bab/subbab EPUB via **EbookLib** & **BeautifulSoup4**.
  - **Tesseract OCR offline terbundel langsung di installer** (`tesseract.exe` + DLL + `tessdata_fast` `ind`, `eng`, `osd`) tanpa perlu instalasi Tesseract terpisah, lengkap dengan antrean bertahap, pause/resume/cancel, dan diagnostik error detail.
- **Mesin Pencari Dua Lapisan (SQLite FTS5)**:
  - Layer A (`content_chunks_fts`): pencarian isi halaman PDF, hasil OCR, dan bab EPUB lengkap dengan cuplikan (*snippet*) serta peringkat relevansi.
  - Layer B (`documents_metadata_fts`): fallback judul, pengarang, dan path folder untuk dokumen yang belum/gagal terindeks.
- **PDF & EPUB Reader Offline**:
  - **PDF Reader** berbasis *byte-range streaming* (hanya memuat potongan halaman aktif) lengkap dengan pencarian dalam dokumen, zoom, dan teks/OCR halaman.
  - **EPUB Reader** terisolasi & tersanitasi (DOMPurify, bebas skrip/jaringan eksternal) dengan TOC, penyesuaian font/tema/margin global & per-dokumen, bookmark, catatan kutipan, dan riwayat baca terakhir.
- **Export & Import Library (Phase 5)**:
  - Ekspor seluruh koleksi atau folder tertentu ke **Folder** (`UniversalOfflineLibrary_Export/`) maupun **File ZIP** secara *streaming* (hemat RAM) beserta `library.db`, indeks FTS5, bookmark, catatan, riwayat, pengaturan, dan file PDF/EPUB asli.
  - Verifikasi integritas `manifest.json`, SHA-256, database SQLite, serta deteksi duplikat dan path traversal sebelum impor.
  - Strategi **staging folder** aman + backup `.bak` otomatis dengan pilihan **Import sebagai Perpustakaan Baru**, **Gabungkan (Merge)**, atau **Batalkan**.
  - Kompatibel dengan transfer lewat flashdisk USB, SSD eksternal, maupun kabel USB (MTP) ke komputer Windows lain dan tahap **Android Companion (Phase 7)** mendatang.
- **Windows Installer & GitHub Actions CI (Phase 6)**:
  - Konfigurasi **PyInstaller** (`uol-backend.exe`) + **Electron** + **electron-builder (NSIS x64)** menghasilkan `UniversalOfflineLibrary-Setup.exe`.
  - Keamanan Electron ketat: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, pembatasan navigasi eksternal, dan allowlist dialog path IPC.
  - Database `library.db` disimpan di direktori `userData` AppData pengguna (bukan di `Program Files`) agar tetap aman saat update maupun uninstall.

---

## Struktur Direktori

```text
UniversalOfflineLibrary/
├── src/                        # Frontend React + TypeScript + Vite
├── desktop/                    # Electron shell, preload & electron-builder NSIS
├── backend/                    # Mesin Python (PyMuPDF, EbookLib, SQLite FTS5, Exporter/Importer)
├── database/                   # Skema SQLite FTS5 & migrasi berbasis versi (v1–v5)
├── android/                    # Kontrak arsitektur Android Companion (Phase 7)
├── installer/                  # Panduan build installer Windows (.exe)
├── tests/                      # Pengujian unit Python (Phase 1–5)
└── .github/workflows/          # CI/CD GitHub Actions untuk Windows Setup .exe
```

---

## Menjalankan Secara Lokal

### Frontend Preview
```bash
npm install
npm run dev
```
Aplikasi berjalan di `http://localhost:3000`.

### Pengujian Unit Backend Python (Phase 1–5)
```bash
python -m unittest discover -s tests -p "test_*.py" -v
```
Atau dengan `pytest`:
```bash
cd backend
pip install -r requirements.txt
pytest ../tests -v
```

### Build Installer Windows (`.exe`)
Lihat panduan lengkap di [`installer/README.md`](installer/README.md) dan [`backend/README.md`](backend/README.md).
Workflow `.github/workflows/build-windows.yml` akan menyiapkan bundel OCR, menguji backend + OCR, dan menghasilkan artefak `UniversalOfflineLibrary-Setup.exe` pada runner `windows-latest`.
