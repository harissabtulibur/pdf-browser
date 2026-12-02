import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { StatusText } from '../components/StatusText';
import { LibraryDocument, ReaderTarget } from '../types/library';

interface UnindexedPageProps {
  documents: LibraryDocument[];
  onOpenReader: (target: ReaderTarget) => void;
  onRetryIndex: (docId: string) => void;
}

export function UnindexedPage({
  documents,
  onOpenReader,
  onRetryIndex,
}: UnindexedPageProps) {
  const [retriedId, setRetriedId] = useState<string | null>(null);
  const problematicDocs = documents.filter((d) => d.indexingStatus !== 'TEXT_AVAILABLE');

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="border-b border-slate-200 pb-4 dark:border-slate-800">
        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
          DIAGNOSTIK INDEXING · TANPA OCR OTOMATIS PADA VERSI AWAL
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Dokumen Belum Terindeks ({problematicDocs.length})
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Dokumen hasil pindai (scan), konten campuran, PDF terproteksi kata sandi, EPUB ber-DRM, atau berkas rusak tetap tersimpan di perpustakaan dan masih dapat dibuka langsung.
        </p>
      </div>

      {problematicDocs.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
          Seluruh dokumen di perpustakaan telah berhasil diindeks.
        </div>
      ) : (
        <div className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
          {problematicDocs.map((doc) => {
            const failedPages = Math.max(0, doc.totalPages - doc.extractedPages);
            return (
              <div
                key={doc.id}
                className="flex flex-col justify-between gap-4 p-5 lg:flex-row lg:items-center"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-3">
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      {doc.fileName}
                    </h2>
                    <StatusText status={doc.indexingStatus} />
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono-data">{doc.folderPath}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {doc.format === 'PDF'
                        ? `Total ${doc.totalPages} halaman (${doc.extractedPages} terbaca, ${failedPages} tanpa teks)`
                        : 'EPUB'}
                    </span>
                  </div>

                  <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                    <strong className="font-medium">Alasan:</strong> {doc.indexingMessage}
                  </p>

                  {retriedId === doc.id && (
                    <p className="text-xs text-amber-700 dark:text-amber-400">
                      Permintaan pemeriksaan ulang dicatat. Ekstraksi ulang file lokal penuh berjalan melalui backend Python desktop.
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onOpenReader({
                        documentId: doc.id,
                        pageNumber: doc.format === 'PDF' ? 1 : undefined,
                        chapterId: doc.epubChapters?.[0]?.id,
                      })
                    }
                    className="rounded-md border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    Buka Dokumen
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onRetryIndex(doc.id);
                      setRetriedId(doc.id);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Coba Indeks Ulang</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
