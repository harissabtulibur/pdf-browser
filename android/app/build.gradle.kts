plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.uol.library"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.uol.library"
        minSdk = 29
        targetSdk = 35
        versionCode = 7
        versionName = "1.7.0"
    }

    val keystorePath = System.getenv("ANDROID_KEYSTORE_PATH")?.trim().orEmpty()
    val keystorePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD").orEmpty()
    val keyAliasName = System.getenv("ANDROID_KEY_ALIAS")?.trim().orEmpty()
    val keyPasswordValue = System.getenv("ANDROID_KEY_PASSWORD").orEmpty()
    val hasReleaseSigning = keystorePath.isNotEmpty() &&
        file(keystorePath).exists() &&
        keystorePassword.isNotEmpty() &&
        keyAliasName.isNotEmpty() &&
        keyPasswordValue.isNotEmpty()

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = keystorePassword
                keyAlias = keyAliasName
                keyPassword = keyPasswordValue
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
    }

    androidResources {
        // Keep traineddata uncompressed inside APK assets so first-run extraction is instant and offline.
        noCompress += listOf("traineddata")
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.10.01")
    implementation(composeBom)

    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.documentfile:documentfile:1.0.1")

    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")

    // Android-native Tesseract OCR JNI binding (independent from Windows resources/ocr/tesseract.exe)
    implementation("cz.adaptech.tesseract4android:tesseract4android:4.7.0")

    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
