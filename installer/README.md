# Panduan Build Installer Windows (`.exe`)

Installer Windows dibuat menggunakan **PyInstaller** (untuk mengemas backend Python + PyMuPDF + EbookLib) dan **electron-builder** dengan target **NSIS** untuk menghasilkan `UniversalOfflineLibrary-Setup.exe`.

## Prasyarat Lokal (Windows 10 / 11)

1. Node.js 20+ dan npm.
2. Python 3.11 atau 3.12 (64-bit).
3. Dependensi Python dari `backend/requirements.txt`.

## Langkah Build Manual

```bash
# 1. Build frontend React + Vite dari root repositori dengan base path relatif untuk Electron
npm install --legacy-peer-deps
npx --no-install vite build --base=./

# Salin hasil build frontend ke desktop/renderer/dist
node -e "const fs=require('fs'); fs.mkdirSync('desktop/renderer/dist',{recursive:true}); fs.cpSync('dist','desktop/renderer/dist',{recursive:true,force:true});"

# 2. Kemas backend Python menjadi executable tunggal
cd backend
pip install -r requirements.txt
pyinstaller --onefile --noconsole --paths . --add-data "../database;database" --name uol-backend main.py
cd ..

# 3. Kompilasi Electron dan buat installer NSIS
cd desktop
npm install
npm run compile:electron
npm run package:win
```

Output installer akan berada di `installer/dist/UniversalOfflineLibrary-Setup.exe`.
Workflow otomatis juga telah disiapkan pada `.github/workflows/build-windows.yml`.
