Direktori ini menyimpan komponen OCR offline terbundel untuk Universal Offline Library (di luar ASAR):

resources/ocr/
  tesseract.exe
  dll/
    *.dll
  tessdata/
    ind.traineddata   (tessdata_fast 4.1.0)
    eng.traineddata   (tessdata_fast 4.1.0)
    osd.traineddata   (tessdata_fast 4.1.0)

Jalankan skrip `installer/prepare_ocr_bundle.ps1` di Windows sebelum menjalankan `electron-builder` agar seluruh berkas biner dan model bahasa siap dibundel ke dalam `UniversalOfflineLibrary-Setup.exe`.
