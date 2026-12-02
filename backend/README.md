# Instalasi & Pengujian Backend Python — UNIVERSAL OFFLINE LIBRARY

Backend berjalan sepenuhnya secara lokal (offline) dan berkomunikasi dengan Electron melalui JSON-RPC over stdin/stdout tanpa membuka port jaringan atau menggunakan layanan cloud.

## 1. Instalasi Dependensi Python (Windows / VS Code)

Disarankan menggunakan virtual environment (`.venv`) di dalam folder `backend/`:

```powershell
cd backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
```

Dependensi yang dipasang:
- `PyMuPDF` (`fitz`) — ekstraksi teks PDF halaman demi halaman serta rendering gambar halaman untuk OCR.
- `EbookLib` & `beautifulsoup4` (`lxml`) — ekstraksi metadata, TOC, bab, dan teks EPUB.
- `Pillow` & `pytesseract` — pemrosesan citra halaman dan integrasi Tesseract OCR lokal.
- `PyInstaller` — mengemas backend menjadi `uol-backend.exe`.
- `pytest` — menjalankan rangkaian pengujian otomatis.

## 2. Instalasi Tesseract OCR Offline (Windows — Bahasa Indonesia & Inggris)

Aplikasi menjalankan OCR **100% secara lokal** di komputer pengguna:
1. Unduh installer **Tesseract OCR for Windows (UB-Mannheim Tesseract 5.x)** saat terhubung internet.
2. Saat menjalankan installer secara offline/lokal, buka bagian **Additional language data (download / select)** lalu pastikan dua bahasa berikut dicentang:
   - `Indonesian (ind)`
   - `English (eng)`
3. Lokasi bawaan Windows yang dideteksi otomatis oleh backend:
   - `C:\Program Files\Tesseract-OCR\tesseract.exe`
   - `C:\Program Files (x86)\Tesseract-OCR\tesseract.exe`
   - `%LOCALAPPDATA%\Programs\Tesseract-OCR\tesseract.exe`
   - Atau direktori `tesseract` di `PATH` sistem.
4. Verifikasi ketersediaan paket bahasa dari PowerShell:
   ```powershell
   tesseract --list-langs
   ```
   Pastikan `ind` dan `eng` muncul dalam daftar. Jika belum ada, salin berkas `ind.traineddata` dan `eng.traineddata` ke folder `tessdata\` Tesseract.

## 3. Menjalankan Backend Secara Manual (Mode CLI / JSON-RPC)

```powershell
python backend\main.py --db library.db
```

Contoh perintah JSON pada stdin:

```json
{"action": "ping", "requestId": 1}
{"action": "get_ocr_capabilities", "requestId": 2}
{"action": "scan_folder", "folder_path": "D:\\MyLibrary", "requestId": 3}
{"action": "start_indexing", "folder_path": "D:\\MyLibrary", "requestId": 4}
{"action": "get_validation_report", "requestId": 5}
```

## 4. Menjalankan Pengujian Otomatis

```powershell
python -m unittest discover -s tests -p "test_*.py" -v
```

Atau dengan `pytest`:

```powershell
pytest tests -v
```
