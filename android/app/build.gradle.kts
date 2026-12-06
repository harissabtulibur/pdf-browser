import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

fun runGitCommand(vararg args: String): String {
    return try {
        val process = ProcessBuilder(listOf("git") + args.toList())
            .directory(rootProject.projectDir.parentFile)
            .redirectErrorStream(true)
            .start()
        val output = process.inputStream.bufferedReader().readText().trim()
        if (process.waitFor() == 0) output else ""
    } catch (_: Exception) {
        ""
    }
}

fun escapeBuildConfig(raw: String): String {
    return raw.replace("\\", "\\\\").replace("\"", "\\\"")
}

val gitCommitCount = runGitCommand("rev-list", "--count", "HEAD").toIntOrNull() ?: 0
val gitShortSha = runGitCommand("rev-parse", "--short=7", "HEAD").ifEmpty { "local" }

val resolvedVersionCode: Int =
    System.getenv("ANDROID_VERSION_CODE")?.trim()?.toIntOrNull()
        ?: (project.findProperty("androidVersionCode") as? String)?.trim()?.toIntOrNull()
        ?: if (gitCommitCount > 0) 100 + gitCommitCount else 108

val resolvedVersionName: String =
    System.getenv("ANDROID_VERSION_NAME")?.trim()?.takeIf { it.isNotEmpty() }
        ?: (project.findProperty("androidVersionName") as? String)?.trim()?.takeIf { it.isNotEmpty() }
        ?: if (gitCommitCount > 0) "1.8.$gitCommitCount-$gitShortSha" else "1.8.0"

val resolvedGitRevision: String =
    System.getenv("ANDROID_GIT_REVISION")?.trim()?.takeIf { it.isNotEmpty() }
        ?: gitShortSha

val resolvedBuildTimestamp: String =
    System.getenv("ANDROID_BUILD_TIMESTAMP")?.trim()?.takeIf { it.isNotEmpty() }
        ?: DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm 'UTC'")
            .withZone(ZoneOffset.UTC)
            .format(Instant.now())

android {
    namespace = "com.uol.library"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.uol.library"
        minSdk = 29
        targetSdk = 35
        versionCode = resolvedVersionCode
        versionName = resolvedVersionName

        buildConfigField("String", "APP_AUTHOR", "\"harissabtulibur\"")
        buildConfigField("String", "APP_AUTHOR_EMAIL", "\"harissabtulibur@gmail.com\"")
        buildConfigField("String", "GIT_REVISION", "\"${escapeBuildConfig(resolvedGitRevision)}\"")
        buildConfigField("String", "BUILD_TIMESTAMP_UTC", "\"${escapeBuildConfig(resolvedBuildTimestamp)}\"")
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
        buildConfig = true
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
