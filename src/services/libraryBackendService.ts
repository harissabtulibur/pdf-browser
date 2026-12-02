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
  SearchHistoryItem,
  SearchMatchType,
  SearchResponsePayload,
  SearchResponseStatus,
  ValidationReport,
} from '../types/library';
import {
  invokeDesktopBackend,
  isElectronDesktop,
  selectDesktopDocumentFile,
  selectDesktopFolder,
} from './desktopBridge';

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
  is_missing?: number;
  file_exists_on_disk?: boolean;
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
  status?: SearchResponseStatus;
  db_ready?: boolean;
  too_short?: boolean;
  total: number;
  limit?: number;
  offset?: number;
  has_more?: boolean;
  library_total_documents?: number;
  library_indexed_documents?: number;
  content_match_count?: number;
  ocr_match_count?: number;
  metadata_match_count?: number;
  has_metadata_fallback?: boolean;
  query_normalized?: string;
  terms?: string[];
  items: Array<{
    document_id: number;
    title: string;
    file_name?: string;
    author: string;
    format: 'PDF' | 'EPUB';
    folder_path: string;
    relative_path: string;
    indexing_status?: IndexingStatus;
    is_missing?: boolean;
    page_number?: number | null;
    chapter_id?: number | null;
    chapter_title?: string | null;
    subchapter_title?: string | null;
    section_identifier?: string | null;
    start_offset?: number;
    end_offset?: number;
    snippet_text: string;
    rank_score: number;
    match_type?: SearchMatchType;
    is_fallback_match?: boolean;
    fallback_notice?: string | null;
    matched_fields?: string[];
    matched_terms?: string[];
    total_doc_matches?: number;
  }>;
}

interface RawSearchHistoryRow {
  id: number;
  query_text: string;
  result_count: number;
  search_count: number;
  last_searched_at: string;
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
    fileExistsOnDisk:
      raw.file_exists_on_disk !== undefined ? raw.file_exists_on_disk : !raw.is_missing,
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

  selectDocumentFile: async (): Promise<string | null> => {
    if (!isElectronDesktop()) {
      throw new Error('Dialog pemilih berkas native hanya tersedia pada aplikasi desktop Electron.');
    }
    return selectDesktopDocumentFile();
  },

  relocateDocument: (
    documentId: string,
    newFilePath: string,
  ): Promise<{ document_id: number; relative_path: string }> =>
    callBackend('relocate_document', {
      document_id: Number(documentId),
      new_file_path: newFilePath,
    }),

  getSearchFacets: async (): Promise<{ authors: string[]; folders: FolderNode[] }> => {
    const raw = await callBackend<{
      authors: string[];
      folders: Array<{
        id: number;
        parent_id: number | null;
        folder_name: string;
        relative_path: string;
      }>;
    }>('get_search_facets');
    return {
      authors: raw.authors ?? [],
      folders: (raw.folders ?? []).map((f) => ({
        id: String(f.id),
        parentId: f.parent_id ? String(f.parent_id) : null,
        name: f.folder_name,
        relativePath: f.relative_path,
      })),
    };
  },

  getSearchHistory: async (limit = 15): Promise<SearchHistoryItem[]> => {
    const rows = await callBackend<RawSearchHistoryRow[]>('get_search_history', { limit });
    return (rows ?? []).map((r) => ({
      id: String(r.id),
      queryText: r.query_text,
      resultCount: r.result_count,
      searchCount: r.search_count,
      lastSearchedAt: r.last_searched_at,
    }));
  },

  recordSearchHistory: async (
    query: string,
    resultCount: number,
  ): Promise<SearchHistoryItem | null> => {
    const row = await callBackend<RawSearchHistoryRow | null>('record_search_history', {
      query,
      result_count: resultCount,
    });
    if (!row) return null;
    return {
      id: String(row.id),
      queryText: row.query_text,
      resultCount: row.result_count,
      searchCount: row.search_count,
      lastSearchedAt: row.last_searched_at,
    };
  },

  deleteSearchHistoryItem: (historyId: string): Promise<{ deleted_id: number }> =>
    callBackend('delete_search_history_item', { history_id: Number(historyId) }),

  clearSearchHistory: (): Promise<{ cleared: boolean }> => callBackend('clear_search_history'),

  resetDatabase: (): Promise<{ reset: boolean; schema_version: number }> =>
    callBackend('reset_database'),

  optimizeDatabase: (): Promise<{ optimized: boolean }> => callBackend('optimize_database'),

  search: async (
    filters: SearchFilters,
    limit = 20,
    offset = 0,
  ): Promise<SearchResponsePayload> => {
    const raw = await callBackend<RawBackendSearchResponse>('search', {
      query: filters.query,
      format: filters.format === 'ALL' ? null : filters.format,
      status: filters.status === 'ALL' ? null : filters.status,
      index_filter: filters.indexFilter === 'all' ? null : filters.indexFilter,
      folder: filters.folderPath || null,
      author: filters.author || null,
      include_missing: Boolean(filters.includeMissing),
      sort_by: filters.sortBy,
      limit,
      offset,
    });
    return {
      status: raw.status ?? (raw.total > 0 ? 'ok' : 'no_results'),
      dbReady: raw.db_ready ?? true,
      tooShort: Boolean(raw.too_short),
      total: raw.total,
      limit: raw.limit ?? limit,
      offset: raw.offset ?? offset,
      hasMore: Boolean(raw.has_more),
      libraryTotalDocuments: raw.library_total_documents ?? 0,
      libraryIndexedDocuments: raw.library_indexed_documents ?? 0,
      contentMatchCount: raw.content_match_count ?? 0,
      ocrMatchCount: raw.ocr_match_count ?? 0,
      metadataMatchCount: raw.metadata_match_count ?? 0,
      hasMetadataFallback: Boolean(raw.has_metadata_fallback),
      queryNormalized: raw.query_normalized ?? filters.query.trim(),
      terms: raw.terms ?? [],
      items: raw.items.map((item, idx) => ({
        id: `${item.document_id}-${item.page_number ?? item.chapter_id ?? 'meta'}-${offset + idx}`,
        documentId: String(item.document_id),
        title: item.title,
        fileName: item.file_name ?? (item.relative_path.split('/').pop() || item.relative_path),
        author: item.author || 'Tidak Diketahui',
        format: item.format,
        folderPath: item.folder_path,
        relativePath: item.relative_path,
        indexingStatus: item.indexing_status ?? 'COMPLETED',
        isMissing: Boolean(item.is_missing),
        pageNumber: item.page_number ?? undefined,
        chapterId: item.chapter_id ? String(item.chapter_id) : undefined,
        chapterTitle: item.chapter_title ?? undefined,
        subchapterTitle: item.subchapter_title ?? undefined,
        sectionIdentifier: item.section_identifier ?? undefined,
        startOffset: item.start_offset,
        endOffset: item.end_offset,
        snippet: item.snippet_text,
        score: item.rank_score,
        matchType: item.match_type ?? 'CONTENT',
        isFallbackMatch: Boolean(item.is_fallback_match),
        fallbackNotice: item.fallback_notice ?? null,
        matchedFields: item.matched_fields,
        matchedTerms: item.matched_terms,
        totalDocMatches: item.total_doc_matches,
      })),
    };
  },
};
