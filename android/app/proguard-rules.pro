# ProGuard / R8 rules for Universal Offline Library (Android)
-keep class com.googlecode.tesseract.android.** { *; }
-dontwarn com.googlecode.tesseract.android.**
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
