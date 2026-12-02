# Panduan Build Installer Windows (`.exe`)

Installer Windows dibuat menggunakan **PyInstaller** (backend Python + SQLite FTS5 + PyMuPDF + EbookLib + BeautifulSoup4 + Pillow + pytesseract), **bundel Tesseract OCR terintegrasi** (`tesseract.exe`, DLL dependensi, serta model bahasa `tessdata_fast` `ind.traineddata`, `eng.traineddata`, `osd.traineddata`), dan **electron-builder** target **NSIS** untuk menghasilkan satu installer mandiri `UniversalOfflineLibrary-Setup.exe`.

Pengguna akhir **tidak perlu** memasang Python, Tesseract OCR, atau language pack secara terpisah.

## Prasyarat Lokal (Windows 10 / 11 x64)

1. Node.js 20+ atau 22 LTS dan npm.
2. Python 3.11 atau 3.12 (64-bit).
3. 7-Zip (`7z.exe`) untuk mengekstrak biner & DLL Tesseract pada langkah persiapan bundel OCR.
4. Dependensi Python dari `backend/requirements.txt`.

## Langkah Build Manual

```powershell
# 1. Build frontend React + Vite dari root repositori dengan base path relatif untuk Electron
npm install --legacy-peer-deps
npm run lint
npm run build:renderer

# Salin hasil build frontend ke desktop/renderer/dist
node -e "const fs=require('fs'); fs.mkdirSync('desktop/renderer/dist',{recursive:true}); fs.cpSync('dist','desktop/renderer/dist',{recursive:true,force:true});"

# 2. Siapkan bundel Tesseract OCR offline ke resources/ocr/
pwsh -NoProfile -ExecutionPolicy Bypass -File installer/prepare_ocr_bundle.ps1

# 3. Uji & kemas backend Python menjadi executable tunggal (uol-backend.exe)
cd backend
pip install -r requirements.txt
pytest ../tests -v
pyinstaller --onefile --noconsole --paths . --add-data "../database;database" --hidden-import=sqlite3 --hidden-import=fitz --hidden-import=pytesseract --hidden-import=PIL --hidden-import=ebooklib --hidden-import=bs4 --hidden-import=lxml --hidden-import=exporter --hidden-import=importer --hidden-import=reader_service --hidden-import=ocr_engine --hidden-import=library_manager --hidden-import=scanner --hidden-import=search --hidden-import=indexer --hidden-import=pdf_parser --hidden-import=epub_parser --name uol-backend main.py
cd ..

# 4. Kompilasi Electron dan buat installer NSIS (termasuk shortcut Desktop & Start Menu)
cd desktop
npm install
npm run compile:electron
npm run package:win
```

Output installer berada di `installer/dist/UniversalOfflineLibrary-Setup.exe`.

## Struktur Komponen Terbundel Setelah Instalasi

```text
<Folder Instalasi>/
  Universal Offline Library.exe
  resources/
    app.asar
    backend/
      uol-backend.exe
    database/
      schema.sql
      migrations/
    ocr/
      tesseract.exe
      dll/
        *.dll
      tessdata/
        ind.traineddata
        eng.traineddata
        osd.traineddata
```

Komponen OCR ditempatkan melalui `extraResources` **di luar `app.asar`** agar `tesseract.exe` dan DLL dependensinya dapat dieksekusi langsung oleh backend Python tanpa bergantung pada `PATH` sistem maupun instalasi Tesseract global, termasuk pada folder instalasi yang mengandung spasi (`C:\Program Files\Universal Offline Library\...`).

## Lokasi Penyimpanan Data Pengguna (`library.db`)

- File `library.db` disimpan pada folder **userData Electron** (`%APPDATA%\Universal Offline Library\library.db`), dengan konfigurasi `deleteAppDataOnUninstall: false` pada `desktop/electron-builder.yml` agar database, dokumen, bookmark, catatan, dan riwayat tetap aman saat update atau uninstall.
- Build otomatis tersedia melalui `.github/workflows/build-windows.yml` (`push` ke `main` maupun tombol **Run workflow / workflow_dispatch**).
