# Instalasi & Pengujian Backend Python — UNIVERSAL OFFLINE LIBRARY

Backend berjalan sepenuhnya secara lokal (offline) dan berkomunikasi dengan Electron melalui JSON-RPC over stdin/stdout tanpa membuka port jaringan.

## 1. Instalasi Dependensi (Windows / VS Code)

Disarankan menggunakan virtual environment (`.venv`) di dalam folder `backend/`:

```powershell
cd backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
```

Dependensi yang dipasang:
- `PyMuPDF` (`fitz`) — ekstraksi teks PDF halaman demi halaman.
- `EbookLib` & `beautifulsoup4` (`lxml`) — ekstraksi metadata, TOC, bab, dan teks EPUB.
- `PyInstaller` — mengemas backend menjadi `uol-backend.exe`.
- `pytest` — menjalankan rangkaian pengujian otomatis.

## 2. Menjalankan Backend Secara Manual (Mode CLI / JSON-RPC)

```powershell
python backend\main.py --db library.db
```

Contoh perintah JSON pada stdin:

```json
{"action": "ping", "requestId": 1}
{"action": "scan_folder", "folder_path": "D:\\MyLibrary", "requestId": 2}
{"action": "start_indexing", "folder_path": "D:\\MyLibrary", "requestId": 3}
{"action": "get_indexing_progress", "requestId": 4}
```

## 3. Menjalankan Pengujian Otomatis

```powershell
python -m unittest discover -s tests -p "test_*.py" -v
```

Atau dengan `pytest`:

```powershell
pytest tests -v
```
