# Android Companion Architecture — UNIVERSAL OFFLINE LIBRARY

Dokumentasi ini menjadi kontrak arsitektur untuk pengembangan aplikasi Android tahap berikutnya (Phase 7) menggunakan Kotlin dan Android Studio tanpa bergantung pada server cloud.

## 1. Spesifikasi Target

- **OS Minimum**: Android 10 (API 29) ke atas.
- **Target Perangkat**: RAM 4 GB – 6 GB, penyimpanan internal, microSD, dan USB OTG.
- **Bahasa**: Kotlin + Jetpack Compose / Material 3.

## 2. Kontrak Database & Manifest Bersama (`library.db` + `manifest.json`)

Aplikasi Android membaca paket hasil ekspor Windows (`UniversalOfflineLibrary_Export/` atau `.zip`) secara langsung:

- Memeriksa `library_info.json` (`package_format_version`, `schema_version`, `db_sha256`, `compatibility`) dan `manifest.json` sebelum mengaktifkan paket.
- Semua jalur berkas pada `documents.relative_path` dan `manifest.json` menggunakan **relative path POSIX** (`Folder/Subfolder/Dokumen.pdf`) tanpa ketergantungan pada absolute path Windows (`C:\...`).
- Mengikuti skema yang didefinisikan pada `database/schema.sql` dan migrasi `database/migrations/`.
- Versi skema diverifikasi melalui tabel `schema_version` sebelum perpustakaan diaktifkan.
- Pencarian teks penuh dijalankan langsung terhadap `content_chunks_fts` (SQLite FTS5 dengan tokenizer `unicode61 remove_diacritics 2`). Jika versi SQLite perangkat Android memerlukan rebuild indeks, Android dapat menjalankan `INSERT INTO content_chunks_fts(content_chunks_fts) VALUES('rebuild');` dan `INSERT INTO documents_metadata_fts(documents_metadata_fts) VALUES('rebuild');` tanpa menghapus metadata dokumen, bookmark, catatan, maupun riwayat baca.
- Catatan (`notes`), penanda (`bookmarks`), riwayat baca (`reading_history`), dan pengaturan baca (`reader_settings`) memiliki struktur kolom yang identik agar transfer dan sinkronisasi tetap kompatibel.

## 3. Akses Penyimpanan Eksternal (SAF / USB / MTP)

- Pengguna dapat menyalin `UniversalOfflineLibrary_Export/` atau `.zip` lewat kabel USB (MTP), flashdisk USB OTG, microSD, maupun SSD eksternal tanpa driver tambahan.
- Menggunakan **Storage Access Framework (SAF)** (`ACTION_OPEN_DOCUMENT_TREE`) untuk memilih folder `UniversalOfflineLibrary_Export/` pada penyimpanan internal, microSD, maupun USB OTG.
- Menyimpan URI persisten melalui `takePersistableUriPermission`.
- Menyalin `library.db` ke direktori privat aplikasi untuk performa transaksi WAL SQLite, sambil tetap membaca berkas PDF/EPUB asli secara *lazy* melalui `DocumentFile` / `ParcelFileDescriptor`.

## 4. Reader & Optimasi Memori (RAM 4 GB)

- **PDF**: Menggunakan `PdfRenderer` bawaan Android atau PDFium untuk merender satu halaman aktif pada satu waktu (tidak memuat seluruh dokumen ke memori).
- **EPUB**: Menggunakan `WebView` lokal dengan skema pembacaan HTML offline, blokir permintaan jaringan (`shouldInterceptRequest`), serta injeksi CSS untuk tema terang/gelap dan ukuran huruf.
