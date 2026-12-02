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

## 2. Tesseract OCR Offline Terbundel (`resources/ocr/`)

Aplikasi menjalankan OCR **100% secara lokal dan offline** menggunakan Tesseract OCR yang dibundel di dalam installer aplikasi (tanpa bergantung pada `PATH` sistem maupun instalasi Tesseract global):

- Struktur direktori bundel:
  - `resources/ocr/tesseract.exe`
  - `resources/ocr/dll/*.dll` (dependensi runtime Tesseract & Leptonica)
  - `resources/ocr/tessdata/ind.traineddata` (`tessdata_fast` 4.1.0)
  - `resources/ocr/tessdata/eng.traineddata` (`tessdata_fast` 4.1.0)
  - `resources/ocr/tessdata/osd.traineddata` (`tessdata_fast` 4.1.0)
- Backend mengatur `TESSDATA_PREFIX`, parameter `--tessdata-dir`, serta menambahkan `resources/ocr/dll` ke `PATH` subproses secara otomatis (aman untuk folder instalasi berspasi).
- Untuk pengembangan lokal di Windows, jalankan sekali dari root repositori:
  ```powershell
  pwsh -NoProfile -ExecutionPolicy Bypass -File installer/prepare_ocr_bundle.ps1
  ```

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
