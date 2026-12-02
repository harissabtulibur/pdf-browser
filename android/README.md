# Android Companion Architecture — UNIVERSAL OFFLINE LIBRARY

Dokumentasi ini menjadi kontrak arsitektur untuk pengembangan aplikasi Android tahap berikutnya (Phase 7) menggunakan Kotlin dan Android Studio tanpa bergantung pada server cloud.

## 1. Spesifikasi Target

- **OS Minimum**: Android 10 (API 29) ke atas.
- **Target Perangkat**: RAM 4 GB – 6 GB, penyimpanan internal, microSD, dan USB OTG.
- **Bahasa**: Kotlin + Jetpack Compose / Material 3.

## 2. Kontrak Database Bersama (`library.db`)

Aplikasi Android membaca file `library.db` hasil ekspor Windows (`UniversalOfflineLibrary_Export/library.db`) secara langsung:

- Mengikuti skema yang didefinisikan pada `database/schema.sql`.
- Versi skema diverifikasi melalui tabel `schema_version` sebelum perpustakaan diaktifkan.
- Pencarian teks penuh dijalankan langsung terhadap `content_chunks_fts` (SQLite FTS5 dengan tokenizer `unicode61 remove_diacritics 2`).
- Catatan (`notes`), penanda (`bookmarks`), dan riwayat baca (`reading_history`) memiliki struktur kolom yang identik agar sinkronisasi dua arah di masa depan tetap kompatibel.

## 3. Akses Penyimpanan Eksternal (SAF)

- Menggunakan **Storage Access Framework (SAF)** (`ACTION_OPEN_DOCUMENT_TREE`) untuk memilih folder `UniversalOfflineLibrary_Export/` pada penyimpanan internal, microSD, maupun USB OTG.
- Menyimpan URI persisten melalui `takePersistableUriPermission`.
- Menyalin `library.db` ke direktori privat aplikasi untuk performa transaksi WAL SQLite, sambil tetap membaca berkas PDF/EPUB asli secara *lazy* melalui `DocumentFile` / `ParcelFileDescriptor`.

## 4. Reader & Optimasi Memori (RAM 4 GB)

- **PDF**: Menggunakan `PdfRenderer` bawaan Android atau PDFium untuk merender satu halaman aktif pada satu waktu (tidak memuat seluruh dokumen ke memori).
- **EPUB**: Menggunakan `WebView` lokal dengan skema pembacaan HTML offline, blokir permintaan jaringan (`shouldInterceptRequest`), serta injeksi CSS untuk tema terang/gelap dan ukuran huruf.
