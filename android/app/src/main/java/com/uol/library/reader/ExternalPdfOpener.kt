package com.uol.library.reader

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.File

data class AndroidExternalPdfOpenResult(
    val launched: Boolean,
    val pageNavigationSupported: Boolean,
    val noExternalViewer: Boolean,
    val targetPage: Int,
    val message: String,
)

/**
 * Opens the original physical PDF file in an installed Android PDF reader without modifying,
 * copying, reordering, or renumbering pages. Sends standard page hint fragments/extras where
 * supported and falls back honestly to the internal Android PdfRenderer reader if unavailable.
 */
object ExternalPdfOpener {

    fun openPdfAtPage(
        context: Context,
        fileOrUri: String,
        pageNumber: Int,
    ): AndroidExternalPdfOpenResult {
        val safePage = pageNumber.coerceAtLeast(1)

        val contentUri: Uri = try {
            if (fileOrUri.startsWith("content://")) {
                Uri.parse(fileOrUri)
            } else {
                val file = File(fileOrUri)
                if (!file.exists()) {
                    return AndroidExternalPdfOpenResult(
                        launched = false,
                        pageNavigationSupported = false,
                        noExternalViewer = true,
                        targetPage = safePage,
                        message = "File PDF asli tidak ditemukan di perangkat ($fileOrUri).",
                    )
                }
                FileProvider.getUriForFile(
                    context,
                    "${context.packageName}.fileprovider",
                    file,
                )
            }
        } catch (ex: Exception) {
            return AndroidExternalPdfOpenResult(
                launched = false,
                pageNavigationSupported = false,
                noExternalViewer = true,
                targetPage = safePage,
                message = "Gagal menyiapkan URI berkas PDF asli: ${ex.message}",
            )
        }

        // Preserve read-only access without mutating source PDF. Include both fragment #page=N and common extras.
        val uriWithPageFragment = Uri.parse("${contentUri}#page=$safePage")
        val viewIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uriWithPageFragment, "application/pdf")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            putExtra("page", safePage)
            putExtra("page_number", safePage)
            putExtra("com.adobe.reader.page", safePage)
        }

        val resolvedHandlers = context.packageManager.queryIntentActivities(viewIntent, 0)
        if (resolvedHandlers.isEmpty()) {
            // Retry without fragment in case a viewer registers strictly on bare content:// scheme
            val bareIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(contentUri, "application/pdf")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                putExtra("page", safePage)
                putExtra("page_number", safePage)
            }
            val bareHandlers = context.packageManager.queryIntentActivities(bareIntent, 0)
            if (bareHandlers.isEmpty()) {
                return AndroidExternalPdfOpenResult(
                    launched = false,
                    pageNavigationSupported = false,
                    noExternalViewer = true,
                    targetPage = safePage,
                    message = "Tidak ada aplikasi pembaca PDF eksternal terpasang di perangkat Android. Gunakan \"Buka di Aplikasi Internal\" untuk langsung menuju Halaman $safePage.",
                )
            }
            return tryLaunchIntent(context, bareIntent, safePage, fragmentPassed = false)
        }

        return tryLaunchIntent(context, viewIntent, safePage, fragmentPassed = true)
    }

    private fun tryLaunchIntent(
        context: Context,
        intent: Intent,
        targetPage: Int,
        fragmentPassed: Boolean,
    ): AndroidExternalPdfOpenResult {
        return try {
            val chooser = Intent.createChooser(intent, "Buka PDF asli (Halaman $targetPage)").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            context.startActivity(chooser)
            AndroidExternalPdfOpenResult(
                launched = true,
                // Android third-party PDF viewers vary on #page= / extra handling; report honestly.
                pageNavigationSupported = false,
                noExternalViewer = false,
                targetPage = targetPage,
                message = if (fragmentPassed) {
                    "Membuka PDF asli di aplikasi eksternal dengan petunjuk Halaman $targetPage. Jika aplikasi pembaca tidak mendukung lompat halaman otomatis, gunakan \"Buka di Aplikasi Internal\" untuk langsung ke Halaman $targetPage."
                } else {
                    "Membuka PDF asli di aplikasi eksternal. Aplikasi PDF Android yang dipilih tidak menjamin navigasi langsung ke Halaman $targetPage."
                },
            )
        } catch (_: ActivityNotFoundException) {
            AndroidExternalPdfOpenResult(
                launched = false,
                pageNavigationSupported = false,
                noExternalViewer = true,
                targetPage = targetPage,
                message = "Tidak ditemukan aplikasi pembaca PDF eksternal. Buka Halaman $targetPage melalui pembaca internal.",
            )
        } catch (ex: Exception) {
            AndroidExternalPdfOpenResult(
                launched = false,
                pageNavigationSupported = false,
                noExternalViewer = true,
                targetPage = targetPage,
                message = "Gagal meluncurkan pembaca PDF eksternal: ${ex.message}",
            )
        }
    }
}
