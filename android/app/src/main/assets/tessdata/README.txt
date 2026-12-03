Android Offline OCR Tessdata Bundle Directory
============================================

Place tessdata_fast language models here before building the Android APK/AAB:
- ind.traineddata (Indonesian)
- eng.traineddata (English)

Android uses Tesseract4Android (JNI native .so libs inside APK) + assets/tessdata/*.traineddata,
completely separated from the Windows bundle (resources/ocr/tesseract.exe + Windows DLLs).
