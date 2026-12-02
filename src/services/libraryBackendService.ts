import {
  DocumentErrorItem,
  FolderNode,
  IndexingProgressSnapshot,
  IndexingStatus,
  JobStatus,
  LibraryDocument,
  OcrCapabilities,
  OcrLanguage,
  OcrStatus,
  SearchFilters,
  SearchMatchType,
  SearchResultItem,
  ValidationReport,
} from '../types/library';
import { invokeDesktopBackend, isElectronDesktop, selectDesktopFolder } from './desktopBridge';

interface RawRpcEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

interface RawBackendProgress {
  state: IndexingProgressSnapshot['state'];
  phase?: IndexingProgressSnapshot['phase'];
  total_files: number;
  total_pdf: number;
  total_epub: number;
  processed_files: number;
  succeeded: number;
  partial?: number;
  failed: number;
  unindexed: number;
  skipped: number;
  ocr_total_pages?: number;
  ocr_processed_pages?: number;
  ocr_succeeded_pages?: number;
  ocr_failed_pages?: number;
  ocr_pending_documents?: number;
  current_document: string;
  current_page?: number;
  progress_percent: number;
  elapsed_seconds: number;
  duplicate_count: number;
  new_count: number;
  changed_count: number;
  missing_count: number;
  errors: string[];
}

interface RawBackendDocument {
  id: number;
  folder_id: number | null;
  folder_path: string;
  title: string;
  author: string;
  format: 'PDF' | 'EPUB';
  file_name: string;
  relative_path: string;
  file_hash: string;
  file_size: number;
  total_pages: number;
  extracted_pages: number;
  ocr_pages?: number;
  failed_extract_pages?: number;
  failed_ocr_pages?: number;
  pending_pages?: number;
  total_sections: number;
  indexing_status: IndexingStatus;
  job_status?: JobStatus;
  ocr_status?: OcrStatus;
  needs_review?: number;
  last_attempt_at?: string | null;
  is_duplicate?: number;
  duplicate_of_path?: string | null;
  indexing_message: string;
  indexed_at: string | null;
  modified_at: string;
  errors?: DocumentErrorItem[];
  pages?: Array<{
    page_number: number;
    extracted_text: string;
    ocr_text?: string;
    extraction_status: 'TEXT_OK' | 'LOW_TEXT' | 'NO_TEXT' | 'ERROR';
    ocr_status?: 'NONE' | 'PENDING' | 'DONE' | 'FAILED' | 'SKIPPED';
    is_ocr_candidate?: number;
    error_message?: string | null;
  }>;
  chapters?: Array<{
    id: number;
    title: string;
    subchapter_title?: string;
    section_order: number;
    section_identifier: string;
    plain_text: string;
  }>;
}

interface RawBackendSearchResponse {
  total: number;
  items: Array<{
    document_id: number;
    title: string;
    author: string;
    format: 'PDF' | 'EPUB';
    folder_path: string;
    relative_path: string;
    page_number?: number | null;
    chapter_id?: number | null;
    chapter_title?: string | null;
    subchapter_title?: string | null;
    section_identifier?: string | null;
    snippet_text: string;
    rank_score: number;
    match_type?: SearchMatchType;
    is_fallback_match?: boolean;
    fallback_notice?: string | null;
  }>;
}

export interface BackendOcrSettingsPayload {
  enabled: boolean;
  language: OcrLanguage;
  dpi: 200 | 300;
  parallel_workers: number;
  auto_ocr: boolean;
  retry_failed_ocr: boolean;
  max_memory_mb: number;
}

export interface BackendScanDiff {
  root_folder: string;
  total_files: number;
  total_pdf: number;
  total_epub: number;
  new_count: number;
  changed_count: number;
  unchanged_count: number;
  duplicate_count: number;
  missing_count: number;
  skipped_symlinks: number;
}

export interface BackendLibraryStatistics {
  total_documents: number;
  total_pdf: number;
  total_epub: number;
  indexed_documents: number;
  ocr_indexed_documents?: number;
  unindexed_documents: number;
  partial_documents?: number;
  ocr_pending_documents?: number;
  protected_documents?: number;
  error_documents: number;
  needs_review_documents?: number;
  total_ocr_pages?: number;
  pending_ocr_pages?: number;
  missing_documents?: number;
  duplicate_documents: number;
  total_folders: number;
  total_size_bytes: number;
  database_size_bytes: number;
  active_library_root: string;
  folders: Array<{
    id: number;
    parent_id: number | null;
    folder_name: string;
    relative_path: string;
  }>;
}

function mapProgress(raw: RawBackendProgress): IndexingProgressSnapshot {
  return {
    state: raw.state,
    phase: raw.phase,
    totalFiles: raw.total_files,
    totalPdf: raw.total_pdf,
    totalEpub: raw.total_epub,
    processedFiles: raw.processed_files,
    succeeded: raw.succeeded,
    partial: raw.partial ?? 0,
    failed: raw.failed,
    unindexed: raw.unindexed,
    skipped: raw.skipped,
    ocrTotalPages: raw.ocr_total_pages ?? 0,
    ocrProcessedPages: raw.ocr_processed_pages ?? 0,
    ocrSucceededPages: raw.ocr_succeeded_pages ?? 0,
    ocrFailedPages: raw.ocr_failed_pages ?? 0,
    ocrPendingDocuments: raw.ocr_pending_documents ?? 0,
    currentDocument: raw.current_document,
    currentPage: raw.current_page ?? 0,
    progressPercent: raw.progress_percent,
    elapsedSeconds: raw.elapsed_seconds,
    duplicateCount: raw.duplicate_count,
    newCount: raw.new_count,
    changedCount: raw.changed_count,
    missingCount: raw.missing_count,
    errors: raw.errors ?? [],
  };
}

function mapDocument(raw: RawBackendDocument): LibraryDocument {
  return {
    id: String(raw.id),
    folderId: raw.folder_id ? String(raw.folder_id) : '',
    folderPath: raw.folder_path ?? '',
    title: raw.title,
    author: raw.author || 'Tidak Diketahui',
    format: raw.format,
    fileName: raw.file_name,
    relativePath: raw.relative_path,
    fileHash: raw.file_hash,
    fileSizeBytes: raw.file_size,
    totalPages: raw.total_pages,
    extractedPages: raw.extracted_pages,
    ocrPages: raw.ocr_pages ?? 0,
    failedExtractPages: raw.failed_extract_pages ?? 0,
    failedOcrPages: raw.failed_ocr_pages ?? 0,
    pendingPages: raw.pending_pages ?? 0,
    totalSections: raw.total_sections,
    indexingStatus: raw.indexing_status,
    jobStatus: raw.job_status,
    ocrStatus: raw.ocr_status,
    needsReview: Boolean(raw.needs_review),
    lastAttemptAt: raw.last_attempt_at ?? null,
    isDuplicate: Boolean(raw.is_duplicate),
    duplicateOfPath: raw.duplicate_of_path ?? null,
    indexingMessage: raw.indexing_message ?? '',
    indexedAt: raw.indexed_at,
    modifiedAt: raw.modified_at,
    isDemo: false,
    errorDetails: raw.errors,
    pdfPages: raw.pages?.map((p) => ({
      pageNumber: p.page_number,
      extractedText: p.extracted_text,
      ocrText: p.ocr_text ?? '',
      extractionStatus: p.extraction_status,
      ocrStatus: p.ocr_status,
      isOcrCandidate: Boolean(p.is_ocr_candidate),
      errorMessage: p.error_message,
    })),
    epubChapters: raw.chapters?.map((c) => ({
      id: String(c.id),
      title: c.title,
      subchapterTitle: c.subchapter_title,
      order: c.section_order,
      sectionIdentifier: c.section_identifier,
      htmlContent: `<p>${c.plain_text}</p>`,
      plainText: c.plain_text,
    })),
  };
}

async function callBackend<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
  if (!isElectronDesktop()) {
    throw new Error(
      'Backend Python lokal tidak terhubung pada pratinjau browser. Jalankan aplikasi melalui Electron desktop.',
    );
  }
  const response = await invokeDesktopBackend<RawRpcEnvelope<T>>({ action, ...params });
  if (!response) {
    throw new Error('Tidak ada respons dari proses backend Python.');
  }
  if (!response.ok) {
    throw new Error(response.error || `Operasi backend "${action}" gagal.`);
  }
  return response.data as T;
}

export const libraryBackendService = {
  isAvailable: isElectronDesktop,

  selectFolder: async (): Promise<string | null> => {
    if (!isElectronDesktop()) {
      throw new Error('Dialog folder native hanya tersedia pada aplikasi desktop Electron.');
    }
    return selectDesktopFolder();
  },

  scanFolder: (folderPath: string): Promise<BackendScanDiff> =>
    callBackend<BackendScanDiff>('scan_folder', { folder_path: folderPath }),

  getDocuments: async (filters: Record<string, unknown> = {}): Promise<LibraryDocument[]> => {
    const raw = await callBackend<RawBackendDocument[]>('get_documents', filters);
    return raw.map(mapDocument);
  },

  getDocumentDetails: async (documentId: string): Promise<LibraryDocument> => {
    const raw = await callBackend<RawBackendDocument>('get_document_details', {
      document_id: Number(documentId),
    });
    return mapDocument(raw);
  },

  startIndexing: async (folderPath?: string): Promise<IndexingProgressSnapshot> => {
    const raw = await callBackend<RawBackendProgress>(
      'start_indexing',
      folderPath ? { folder_path: folderPath } : {},
    );
    return mapProgress(raw);
  },

  pauseIndexing: async (): Promise<IndexingProgressSnapshot> =>
    mapProgress(await callBackend<RawBackendProgress>('pause_indexing')),

  resumeIndexing: async (): Promise<IndexingProgressSnapshot> =>
    mapProgress(await callBackend<RawBackendProgress>('resume_indexing')),

  cancelIndexing: async (): Promise<IndexingProgressSnapshot> =>
    mapProgress(await callBackend<RawBackendProgress>('cancel_indexing')),

  retryFailed: async (folderPath?: string): Promise<IndexingProgressSnapshot> => {
    const raw = await callBackend<RawBackendProgress>(
      'retry_failed',
      folderPath ? { folder_path: folderPath } : {},
    );
    return mapProgress(raw);
  },

  getIndexingProgress: async (): Promise<IndexingProgressSnapshot> =>
    mapProgress(await callBackend<RawBackendProgress>('get_indexing_progress')),

  getUnindexedDocuments: async (): Promise<LibraryDocument[]> => {
    const raw = await callBackend<RawBackendDocument[]>('get_unindexed_documents');
    return raw.map(mapDocument);
  },

  getLibraryStatistics: async (): Promise<{
    stats: BackendLibraryStatistics;
    folders: FolderNode[];
  }> => {
    const stats = await callBackend<BackendLibraryStatistics>('get_library_statistics');
    const folders: FolderNode[] = (stats.folders ?? []).map((f) => ({
      id: String(f.id),
      parentId: f.parent_id ? String(f.parent_id) : null,
      name: f.folder_name,
      relativePath: f.relative_path,
    }));
    return { stats, folders };
  },

  getOcrCapabilities: (): Promise<OcrCapabilities> =>
    callBackend<OcrCapabilities>('get_ocr_capabilities'),

  getOcrSettings: (): Promise<BackendOcrSettingsPayload> =>
    callBackend<BackendOcrSettingsPayload>('get_ocr_settings'),

  updateOcrSettings: (
    settings: Partial<BackendOcrSettingsPayload>,
  ): Promise<BackendOcrSettingsPayload> =>
    callBackend<BackendOcrSettingsPayload>('update_ocr_settings', { settings }),

  startOcr: async (documentId?: string): Promise<IndexingProgressSnapshot> =>
    mapProgress(
      await callBackend<RawBackendProgress>(
        'start_ocr',
        documentId ? { document_id: Number(documentId) } : {},
      ),
    ),

  retryOcr: async (documentId?: string): Promise<IndexingProgressSnapshot> =>
    mapProgress(
      await callBackend<RawBackendProgress>(
        'retry_ocr',
        documentId ? { document_id: Number(documentId) } : {},
      ),
    ),

  reindexDocument: (documentId: string): Promise<{ document_id: number; relative_path: string }> =>
    callBackend('reindex_document', { document_id: Number(documentId) }),

  getDocumentErrors: (documentId: string): Promise<DocumentErrorItem[]> =>
    callBackend<DocumentErrorItem[]>('get_document_errors', { document_id: Number(documentId) }),

  markNeedsReview: (
    documentId: string,
    needsReview: boolean,
  ): Promise<{ document_id: number; needs_review: boolean }> =>
    callBackend('mark_needs_review', {
      document_id: Number(documentId),
      needs_review: needsReview,
    }),

  getValidationReport: (): Promise<ValidationReport> =>
    callBackend<ValidationReport>('get_validation_report'),

  exportUnindexedCsv: async (): Promise<string> => {
    const res = await callBackend<{ csv: string }>('export_unindexed_csv');
    return res.csv;
  },

  search: async (
    filters: SearchFilters,
    limit = 100,
    offset = 0,
  ): Promise<{ total: number; items: SearchResultItem[] }> => {
    const raw = await callBackend<RawBackendSearchResponse>('search', {
      query: filters.query,
      format: filters.format === 'ALL' ? null : filters.format,
      status: filters.status === 'ALL' ? null : filters.status,
      folder: filters.folderPath || null,
      sort_by: filters.sortBy,
      limit,
      offset,
    });
    return {
      total: raw.total,
      items: raw.items.map((item, idx) => ({
        id: `${item.document_id}-${item.page_number ?? item.chapter_id ?? 'meta'}-${idx}`,
        documentId: String(item.document_id),
        title: item.title,
        author: item.author || 'Tidak Diketahui',
        format: item.format,
        folderPath: item.folder_path,
        relativePath: item.relative_path,
        pageNumber: item.page_number ?? undefined,
        chapterId: item.chapter_id ? String(item.chapter_id) : undefined,
        chapterTitle: item.chapter_title ?? undefined,
        subchapterTitle: item.subchapter_title ?? undefined,
        sectionIdentifier: item.section_identifier ?? undefined,
        snippet: item.snippet_text,
        score: item.rank_score,
        matchType: item.match_type ?? 'CONTENT',
        isFallbackMatch: Boolean(item.is_fallback_match),
        fallbackNotice: item.fallback_notice ?? null,
      })),
    };
  },
};
