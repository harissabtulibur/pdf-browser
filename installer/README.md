# Panduan Build Installer Windows (`.exe`)

Installer Windows dibuat menggunakan **PyInstaller** (untuk mengemas backend Python + SQLite FTS5 + PyMuPDF + EbookLib + BeautifulSoup4 + Pillow + pytesseract) dan **electron-builder** dengan target **NSIS** untuk menghasilkan `UniversalOfflineLibrary-Setup.exe`.

## Prasyarat Lokal (Windows 10 / 11 x64)

1. Node.js 20+ atau 22 LTS dan npm.
2. Python 3.11 atau 3.12 (64-bit).
3. Dependensi Python dari `backend/requirements.txt`.
4. (Opsional untuk OCR halaman scan) Installer offline **Tesseract OCR for Windows (UB-Mannheim Tesseract 5.x)** dengan bahasa `Indonesian (ind)` dan `English (eng)`. Lihat `backend/README.md`.

## Langkah Build Manual

```powershell
# 1. Build frontend React + Vite dari root repositori dengan base path relatif untuk Electron
npm install --legacy-peer-deps
npm run lint
npm run build:renderer

# Salin hasil build frontend ke desktop/renderer/dist
node -e "const fs=require('fs'); fs.mkdirSync('desktop/renderer/dist',{recursive:true}); fs.cpSync('dist','desktop/renderer/dist',{recursive:true,force:true});"

# 2. Uji & kemas backend Python menjadi executable tunggal (uol-backend.exe)
cd backend
pip install -r requirements.txt
pytest ../tests -v
pyinstaller --onefile --noconsole --paths . --add-data "../database;database" --hidden-import=sqlite3 --hidden-import=fitz --hidden-import=pytesseract --hidden-import=PIL --hidden-import=ebooklib --hidden-import=bs4 --hidden-import=lxml --hidden-import=exporter --hidden-import=importer --hidden-import=reader_service --name uol-backend main.py
cd ..

# 3. Kompilasi Electron dan buat installer NSIS (termasuk shortcut Desktop & Start Menu)
cd desktop
npm install
npm run compile:electron
npm run package:win
```

Output installer berada di `installer/dist/UniversalOfflineLibrary-Setup.exe`.

## Lokasi Penyimpanan Data Pengguna (`library.db`)

- Aplikasi terpasang di folder program pilihan pengguna (atau `%LOCALAPPDATA%\Programs\Universal Offline Library`), namun **tidak pernah menyimpan database di `Program Files`**.
- File `library.db` disimpan pada folder **userData Electron** (`%APPDATA%\Universal Offline Library\library.db`), dengan konfigurasi `deleteAppDataOnUninstall: false` pada `desktop/electron-builder.yml` agar database, dokumen, bookmark, catatan, dan riwayat tetap aman saat update atau uninstall.
- Build otomatis tersedia melalui `.github/workflows/build-windows.yml` (`push` ke `main` maupun tombol **Run workflow / workflow_dispatch**).
