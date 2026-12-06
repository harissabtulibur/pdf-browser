import {
  BookmarkItem,
  DatabaseProfileListPayload,
  DesktopRuntimeInfo,
  DocumentErrorItem,
  EpubChapterPayload,
  EpubInDocSearchResult,
  EpubMetadataResponse,
  ExportFormat,
  ExportProgressSnapshot,
  ExportScope,
  ExternalPdfOpenResult,
  FolderNode,
  ImportMode,
  ImportProgressSnapshot,
  ImportValidationResult,
  IndexingProgressSnapshot,
  IndexingStatus,
  JobStatus,
  LibraryDocument,
  NoteItem,
  OcrCapabilities,
  OcrLanguage,
  OcrStatus,
  PdfFileInfo,
  PdfInDocSearchResult,
  PdfPageContent,
  ReaderSettingsConfig,
  ReaderSettingsScopePayload,
  ReadingHistoryItem,
  SearchFilters,
  SearchHistoryItem,
  SearchMatchType,
  SearchResponsePayload,
  SearchResponseStatus,
  ValidationReport,
} from '../types/library';
import {
  createAndSwitchDesktopDatabase,
  deleteDesktopDatabaseProfile,
  ExternalReaderFileDescriptor,
  getDesktopRuntimeInfo,
  invokeDesktopBackend,
  isElectronDesktop,
  listDesktopDatabaseProfiles,
  openDesktopPdfAtPage,
  openDesktopReaderFileDialog,
  openDesktopWithDefaultReader,
  openDesktopWithSystemPicker,
  renameDesktopDatabaseProfile,
  revealDesktopInFolder,
  searchDesktopMultiDatabase,
  selectDesktopDocumentFile,
  selectDesktopExportZipPath,
  selectDesktopFolder,
  selectDesktopImportZipFile,
  switchDesktopDatabaseProfile,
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
    ocr_status?:
      | 'NONE'
      | 'PENDING'
      | 'PROCESSING'
      | 'DONE'
      | 'COMPLETED'
      | 'FAILED'
      | 'CANCELLED'
      | 'SKIPPED';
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
  searched_database_count?: number;
  query_normalized?: string;
  terms?: string[];
  items: Array<{
    document_id: number;
    database_id?: string;
    database_name?: string;
    title: string;
    file_name?: string;
    author: string;
    format: 'PDF' | 'EPUB';
    folder_path: string;
    relative_path: string;
    absolute_path?: string | null;
    file_exists_on_disk?: boolean;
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

  getRuntimeInfo: async (): Promise<DesktopRuntimeInfo | null> => {
    if (!isElectronDesktop()) return null;
    return getDesktopRuntimeInfo();
  },

  listDatabaseProfiles: async (): Promise<DatabaseProfileListPayload | null> => {
    if (!isElectronDesktop()) return null;
    return listDesktopDatabaseProfiles();
  },

  createAndSwitchDatabase: async (name?: string): Promise<DatabaseProfileListPayload> => {
    if (!isElectronDesktop()) {
      throw new Error('Multi-database SQLite hanya tersedia pada aplikasi desktop Electron.');
    }
    const res = await createAndSwitchDesktopDatabase(name);
    if (!res) throw new Error('Bridge multi-database desktop tidak tersedia.');
    return res;
  },

  switchDatabaseProfile: async (profileId: string): Promise<DatabaseProfileListPayload> => {
    if (!isElectronDesktop()) {
      throw new Error('Multi-database SQLite hanya tersedia pada aplikasi desktop Electron.');
    }
    const res = await switchDesktopDatabaseProfile(profileId);
    if (!res) throw new Error('Bridge multi-database desktop tidak tersedia.');
    return res;
  },

  renameDatabaseProfile: async (
    profileId: string,
    name: string,
  ): Promise<DatabaseProfileListPayload> => {
    if (!isElectronDesktop()) {
      throw new Error('Multi-database SQLite hanya tersedia pada aplikasi desktop Electron.');
    }
    const res = await renameDesktopDatabaseProfile(profileId, name);
    if (!res) throw new Error('Bridge multi-database desktop tidak tersedia.');
    return res;
  },

  deleteDatabaseProfile: async (profileId: string): Promise<DatabaseProfileListPayload> => {
    if (!isElectronDesktop()) {
      throw new Error('Multi-database SQLite hanya tersedia pada aplikasi desktop Electron.');
    }
    const res = await deleteDesktopDatabaseProfile(profileId);
    if (!res) throw new Error('Bridge multi-database desktop tidak tersedia.');
    return res;
  },

  selectFolder: async (title?: string): Promise<string | null> => {
    if (!isElectronDesktop()) {
      throw new Error('Dialog folder native hanya tersedia pada aplikasi desktop Electron.');
    }
    return selectDesktopFolder(title);
  },

  selectExportZipPath: async (exportFormat?: ExportFormat): Promise<string | null> => {
    if (!isElectronDesktop()) {
      throw new Error('Dialog simpan paket ekspor hanya tersedia pada aplikasi desktop Electron.');
    }
    return selectDesktopExportZipPath(exportFormat);
  },

  selectImportZipFile: async (): Promise<string | null> => {
    if (!isElectronDesktop()) {
      throw new Error('Dialog pemilih file paket hanya tersedia pada aplikasi desktop Electron.');
    }
    return selectDesktopImportZipFile();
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

  pauseOcr: async (): Promise<IndexingProgressSnapshot> =>
    mapProgress(await callBackend<RawBackendProgress>('pause_ocr')),

  resumeOcr: async (): Promise<IndexingProgressSnapshot> =>
    mapProgress(await callBackend<RawBackendProgress>('resume_ocr')),

  cancelOcr: async (): Promise<IndexingProgressSnapshot> =>
    mapProgress(await callBackend<RawBackendProgress>('cancel_ocr')),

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

  rebuildFtsIndex: (): Promise<{
    rebuilt: boolean;
    content_fts_count: number;
    metadata_fts_count: number;
  }> => callBackend('rebuild_fts_index'),

  startExportAsync: async (options: {
    exportFormat: ExportFormat;
    exportScope?: ExportScope;
    exportTargetDir?: string;
    zipFilePath?: string;
    folderPrefix?: string;
    sourceDocumentsRoot?: string;
  }): Promise<ExportProgressSnapshot> => {
    const raw = await callBackend<{
      state: ExportProgressSnapshot['state'];
      phase: ExportProgressSnapshot['phase'];
      export_format: ExportFormat;
      export_scope?: ExportScope;
      folder_prefix: string;
      total_files: number;
      processed_files: number;
      pdf_count: number;
      epub_count: number;
      total_bytes: number;
      bytes_written: number;
      current_file: string;
      progress_percent: number;
      elapsed_seconds: number;
      export_path: string;
      missing_source_files: string[];
      error: string | null;
    }>('start_export_async', {
      export_format: options.exportFormat,
      export_scope: options.exportScope ?? 'full',
      ...(options.exportTargetDir ? { export_target_dir: options.exportTargetDir } : {}),
      ...(options.zipFilePath ? { zip_file_path: options.zipFilePath } : {}),
      ...(options.folderPrefix ? { folder_prefix: options.folderPrefix } : {}),
      ...(options.sourceDocumentsRoot
        ? { source_documents_root: options.sourceDocumentsRoot }
        : {}),
    });
    return {
      state: raw.state,
      phase: raw.phase,
      exportFormat: raw.export_format,
      exportScope: raw.export_scope ?? 'full',
      folderPrefix: raw.folder_prefix ?? '',
      totalFiles: raw.total_files ?? 0,
      processedFiles: raw.processed_files ?? 0,
      pdfCount: raw.pdf_count ?? 0,
      epubCount: raw.epub_count ?? 0,
      totalBytes: raw.total_bytes ?? 0,
      bytesWritten: raw.bytes_written ?? 0,
      currentFile: raw.current_file ?? '',
      progressPercent: raw.progress_percent ?? 0,
      elapsedSeconds: raw.elapsed_seconds ?? 0,
      exportPath: raw.export_path ?? '',
      missingSourceFiles: raw.missing_source_files ?? [],
      error: raw.error ?? null,
    };
  },

  getExportProgress: async (): Promise<ExportProgressSnapshot> => {
    const raw = await callBackend<{
      state: ExportProgressSnapshot['state'];
      phase: ExportProgressSnapshot['phase'];
      export_format: ExportFormat;
      export_scope?: ExportScope;
      folder_prefix: string;
      total_files: number;
      processed_files: number;
      pdf_count: number;
      epub_count: number;
      total_bytes: number;
      bytes_written: number;
      current_file: string;
      progress_percent: number;
      elapsed_seconds: number;
      export_path: string;
      missing_source_files: string[];
      error: string | null;
    }>('get_export_progress');
    return {
      state: raw.state,
      phase: raw.phase,
      exportFormat: raw.export_format,
      exportScope: raw.export_scope ?? 'full',
      folderPrefix: raw.folder_prefix ?? '',
      totalFiles: raw.total_files ?? 0,
      processedFiles: raw.processed_files ?? 0,
      pdfCount: raw.pdf_count ?? 0,
      epubCount: raw.epub_count ?? 0,
      totalBytes: raw.total_bytes ?? 0,
      bytesWritten: raw.bytes_written ?? 0,
      currentFile: raw.current_file ?? '',
      progressPercent: raw.progress_percent ?? 0,
      elapsedSeconds: raw.elapsed_seconds ?? 0,
      exportPath: raw.export_path ?? '',
      missingSourceFiles: raw.missing_source_files ?? [],
      error: raw.error ?? null,
    };
  },

  cancelExport: async (): Promise<ExportProgressSnapshot> => {
    const raw = await callBackend<{
      state: ExportProgressSnapshot['state'];
      phase: ExportProgressSnapshot['phase'];
      export_format: ExportFormat;
      export_scope?: ExportScope;
      folder_prefix: string;
      total_files: number;
      processed_files: number;
      pdf_count: number;
      epub_count: number;
      total_bytes: number;
      bytes_written: number;
      current_file: string;
      progress_percent: number;
      elapsed_seconds: number;
      export_path: string;
      missing_source_files: string[];
      error: string | null;
    }>('cancel_export');
    return {
      state: raw.state,
      phase: raw.phase,
      exportFormat: raw.export_format,
      exportScope: raw.export_scope ?? 'full',
      folderPrefix: raw.folder_prefix ?? '',
      totalFiles: raw.total_files ?? 0,
      processedFiles: raw.processed_files ?? 0,
      pdfCount: raw.pdf_count ?? 0,
      epubCount: raw.epub_count ?? 0,
      totalBytes: raw.total_bytes ?? 0,
      bytesWritten: raw.bytes_written ?? 0,
      currentFile: raw.current_file ?? '',
      progressPercent: raw.progress_percent ?? 0,
      elapsedSeconds: raw.elapsed_seconds ?? 0,
      exportPath: raw.export_path ?? '',
      missingSourceFiles: raw.missing_source_files ?? [],
      error: raw.error ?? null,
    };
  },

  validateImportPackage: async (
    packagePath: string,
    verifyHashes = true,
  ): Promise<ImportValidationResult> => {
    const raw = await callBackend<{
      is_valid: boolean;
      package_format_version: string | null;
      schema_version: number | null;
      total_manifest_files: number;
      verified_files: number;
      missing_files: string[];
      hash_mismatches: string[];
      errors: string[];
      source_type?: 'folder' | 'zip' | 'uolbackup';
      source_path?: string;
      exported_at?: string | null;
      export_scope?: ExportScope;
      includes_files?: boolean;
      includes_ocr_and_index?: boolean;
      ocr_pages_count?: number;
      text_pages_count?: number;
      pdf_count?: number;
      epub_count?: number;
      corrupt_files?: string[];
      duplicate_count?: number;
      duplicate_files?: string[];
      new_count?: number;
      estimated_size_bytes?: number;
      db_valid?: boolean;
      fts5_compatible?: boolean;
      fts5_needs_rebuild?: boolean;
      warnings?: string[];
      compatibility_notes?: string[];
    }>('validate_import', { package_path: packagePath, verify_hashes: verifyHashes });
    return {
      isValid: Boolean(raw.is_valid),
      sourceType: raw.source_type ?? 'folder',
      sourcePath: raw.source_path ?? packagePath,
      packageFormatVersion: raw.package_format_version,
      schemaVersion: raw.schema_version,
      exportedAt: raw.exported_at ?? null,
      exportScope: raw.export_scope ?? 'full',
      includesFiles: raw.includes_files ?? true,
      includesOcrAndIndex: raw.includes_ocr_and_index ?? true,
      ocrPagesCount: raw.ocr_pages_count ?? 0,
      textPagesCount: raw.text_pages_count ?? 0,
      totalManifestFiles: raw.total_manifest_files ?? 0,
      pdfCount: raw.pdf_count ?? 0,
      epubCount: raw.epub_count ?? 0,
      verifiedFiles: raw.verified_files ?? 0,
      missingFiles: raw.missing_files ?? [],
      hashMismatches: raw.hash_mismatches ?? [],
      corruptFiles: raw.corrupt_files ?? raw.hash_mismatches ?? [],
      duplicateCount: raw.duplicate_count ?? 0,
      duplicateFiles: raw.duplicate_files ?? [],
      newCount: raw.new_count ?? 0,
      estimatedSizeBytes: raw.estimated_size_bytes ?? 0,
      dbValid: Boolean(raw.db_valid),
      fts5Compatible: Boolean(raw.fts5_compatible),
      fts5NeedsRebuild: Boolean(raw.fts5_needs_rebuild),
      errors: raw.errors ?? [],
      warnings: raw.warnings ?? [],
      compatibilityNotes: raw.compatibility_notes ?? [],
    };
  },

  startImportAsync: async (options: {
    packagePath: string;
    mode: ImportMode;
    targetDocumentsDir?: string;
    verifyHashes?: boolean;
  }): Promise<ImportProgressSnapshot> => {
    const raw = await callBackend<{
      state: ImportProgressSnapshot['state'];
      mode: ImportMode;
      total_files: number;
      processed_files: number;
      imported_documents: number;
      skipped_duplicates: number;
      renamed_conflicts: number;
      current_file: string;
      progress_percent: number;
      elapsed_seconds: number;
      target_documents_dir: string;
      backup_db_path: string;
      fts5_rebuilt: boolean;
      error: string | null;
      warnings: string[];
    }>('start_import_async', {
      package_path: options.packagePath,
      mode: options.mode,
      ...(options.targetDocumentsDir ? { target_documents_dir: options.targetDocumentsDir } : {}),
      verify_hashes: options.verifyHashes ?? true,
    });
    return {
      state: raw.state,
      mode: raw.mode,
      totalFiles: raw.total_files ?? 0,
      processedFiles: raw.processed_files ?? 0,
      importedDocuments: raw.imported_documents ?? 0,
      skippedDuplicates: raw.skipped_duplicates ?? 0,
      renamedConflicts: raw.renamed_conflicts ?? 0,
      currentFile: raw.current_file ?? '',
      progressPercent: raw.progress_percent ?? 0,
      elapsedSeconds: raw.elapsed_seconds ?? 0,
      targetDocumentsDir: raw.target_documents_dir ?? '',
      backupDbPath: raw.backup_db_path ?? '',
      fts5Rebuilt: Boolean(raw.fts5_rebuilt),
      error: raw.error ?? null,
      warnings: raw.warnings ?? [],
    };
  },

  getImportProgress: async (): Promise<ImportProgressSnapshot> => {
    const raw = await callBackend<{
      state: ImportProgressSnapshot['state'];
      mode: ImportMode;
      total_files: number;
      processed_files: number;
      imported_documents: number;
      skipped_duplicates: number;
      renamed_conflicts: number;
      current_file: string;
      progress_percent: number;
      elapsed_seconds: number;
      target_documents_dir: string;
      backup_db_path: string;
      fts5_rebuilt: boolean;
      error: string | null;
      warnings: string[];
    }>('get_import_progress');
    return {
      state: raw.state,
      mode: raw.mode,
      totalFiles: raw.total_files ?? 0,
      processedFiles: raw.processed_files ?? 0,
      importedDocuments: raw.imported_documents ?? 0,
      skippedDuplicates: raw.skipped_duplicates ?? 0,
      renamedConflicts: raw.renamed_conflicts ?? 0,
      currentFile: raw.current_file ?? '',
      progressPercent: raw.progress_percent ?? 0,
      elapsedSeconds: raw.elapsed_seconds ?? 0,
      targetDocumentsDir: raw.target_documents_dir ?? '',
      backupDbPath: raw.backup_db_path ?? '',
      fts5Rebuilt: Boolean(raw.fts5_rebuilt),
      error: raw.error ?? null,
      warnings: raw.warnings ?? [],
    };
  },

  cancelImport: async (): Promise<ImportProgressSnapshot> => {
    const raw = await callBackend<{
      state: ImportProgressSnapshot['state'];
      mode: ImportMode;
      total_files: number;
      processed_files: number;
      imported_documents: number;
      skipped_duplicates: number;
      renamed_conflicts: number;
      current_file: string;
      progress_percent: number;
      elapsed_seconds: number;
      target_documents_dir: string;
      backup_db_path: string;
      fts5_rebuilt: boolean;
      error: string | null;
      warnings: string[];
    }>('cancel_import');
    return {
      state: raw.state,
      mode: raw.mode,
      totalFiles: raw.total_files ?? 0,
      processedFiles: raw.processed_files ?? 0,
      importedDocuments: raw.imported_documents ?? 0,
      skippedDuplicates: raw.skipped_duplicates ?? 0,
      renamedConflicts: raw.renamed_conflicts ?? 0,
      currentFile: raw.current_file ?? '',
      progressPercent: raw.progress_percent ?? 0,
      elapsedSeconds: raw.elapsed_seconds ?? 0,
      targetDocumentsDir: raw.target_documents_dir ?? '',
      backupDbPath: raw.backup_db_path ?? '',
      fts5Rebuilt: Boolean(raw.fts5_rebuilt),
      error: raw.error ?? null,
      warnings: raw.warnings ?? [],
    };
  },

  getPdfFileInfo: async (documentId: string): Promise<PdfFileInfo> => {
    const raw = await callBackend<{
      document_id: number;
      title: string;
      relative_path: string;
      absolute_path?: string | null;
      file_size: number;
      total_pages: number;
      extracted_pages: number;
      ocr_pages: number;
      indexing_status: IndexingStatus;
      ocr_status: OcrStatus;
      file_exists_on_disk: boolean;
      has_searchable_text: boolean;
      error: string | null;
    }>('get_pdf_file_info', { document_id: Number(documentId) });
    return {
      documentId: String(raw.document_id),
      title: raw.title,
      relativePath: raw.relative_path,
      absolutePath: raw.absolute_path ?? null,
      fileSize: raw.file_size,
      totalPages: raw.total_pages,
      extractedPages: raw.extracted_pages,
      ocrPages: raw.ocr_pages,
      indexingStatus: raw.indexing_status,
      ocrStatus: raw.ocr_status,
      fileExistsOnDisk: raw.file_exists_on_disk,
      hasSearchableText: raw.has_searchable_text,
      error: raw.error,
    };
  },

  readPdfByteRange: async (
    documentId: string,
    offset: number,
    length: number,
  ): Promise<{ bytesRead: number; fileSize: number; bytes: Uint8Array }> => {
    const raw = await callBackend<{
      bytes_read: number;
      file_size: number;
      data_base64: string;
    }>('read_pdf_byte_range', {
      document_id: Number(documentId),
      offset,
      length,
    });
    const binary = raw.data_base64 ? atob(raw.data_base64) : '';
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return {
      bytesRead: raw.bytes_read,
      fileSize: raw.file_size,
      bytes,
    };
  },

  getPdfPageText: async (documentId: string, pageNumber: number): Promise<PdfPageContent> => {
    const raw = await callBackend<{
      page_number: number;
      extracted_text: string;
      ocr_text?: string;
      extraction_status: 'TEXT_OK' | 'LOW_TEXT' | 'NO_TEXT' | 'ERROR';
      ocr_status?:
        | 'NONE'
        | 'PENDING'
        | 'PROCESSING'
        | 'DONE'
        | 'COMPLETED'
        | 'FAILED'
        | 'CANCELLED'
        | 'SKIPPED';
      error_message?: string | null;
    }>('get_pdf_page_text', {
      document_id: Number(documentId),
      page_number: pageNumber,
    });
    return {
      pageNumber: raw.page_number,
      extractedText: raw.extracted_text ?? '',
      ocrText: raw.ocr_text ?? '',
      extractionStatus: raw.extraction_status,
      ocrStatus: raw.ocr_status ?? 'NONE',
      errorMessage: raw.error_message ?? null,
    };
  },

  searchWithinPdf: async (documentId: string, query: string): Promise<PdfInDocSearchResult> => {
    const raw = await callBackend<{
      document_id: number;
      searchable_available: boolean;
      total_occurrences: number;
      matches: Array<{
        page_number: number;
        match_count: number;
        source_type: 'TEXT' | 'OCR';
        snippet: string;
      }>;
      notice: string | null;
    }>('search_within_pdf', { document_id: Number(documentId), query });
    return {
      documentId: String(raw.document_id),
      searchableAvailable: raw.searchable_available,
      totalOccurrences: raw.total_occurrences,
      matches: (raw.matches ?? []).map((m) => ({
        pageNumber: m.page_number,
        matchCount: m.match_count,
        sourceType: m.source_type,
        snippet: m.snippet,
      })),
      notice: raw.notice,
    };
  },

  getEpubMetadataAndToc: async (documentId: string): Promise<EpubMetadataResponse> => {
    const raw = await callBackend<{
      document_id: number;
      title: string;
      author: string;
      relative_path?: string;
      absolute_path?: string | null;
      file_exists_on_disk: boolean;
      error: string | null;
      cover_data_url: string | null;
      chapters: Array<{
        id: number;
        title: string;
        subchapter_title?: string | null;
        section_order: number;
        section_identifier: string;
        spine_index?: number;
      }>;
      toc: Array<{
        label: string;
        section_identifier: string;
        anchor_id: string | null;
        depth: number;
        chapter_id: number | null;
      }>;
    }>('get_epub_metadata_and_toc', { document_id: Number(documentId) });
    return {
      documentId: String(raw.document_id),
      title: raw.title,
      author: raw.author,
      relativePath: raw.relative_path,
      absolutePath: raw.absolute_path ?? null,
      fileExistsOnDisk: raw.file_exists_on_disk,
      error: raw.error,
      coverDataUrl: raw.cover_data_url,
      chapters: (raw.chapters ?? []).map((ch, i) => ({
        id: String(ch.id),
        title: ch.title,
        subchapterTitle: ch.subchapter_title ?? null,
        sectionOrder: ch.section_order,
        sectionIdentifier: ch.section_identifier,
        spineIndex: ch.spine_index ?? i + 1,
      })),
      toc: (raw.toc ?? []).map((t) => ({
        label: t.label,
        sectionIdentifier: t.section_identifier,
        anchorId: t.anchor_id,
        depth: t.depth ?? 0,
        chapterId: t.chapter_id !== null ? String(t.chapter_id) : null,
      })),
    };
  },

  getEpubChapterContent: async (
    documentId: string,
    options: { chapterId?: string; sectionIdentifier?: string } = {},
  ): Promise<EpubChapterPayload> => {
    const raw = await callBackend<{
      document_id: number;
      chapter_id: number;
      title: string;
      subchapter_title?: string | null;
      section_order: number;
      section_identifier: string;
      spine_index: number;
      cfi_base: string;
      anchors: string[];
      html_content: string;
      plain_text: string;
    }>('get_epub_chapter_content', {
      document_id: Number(documentId),
      ...(options.chapterId ? { chapter_id: Number(options.chapterId) } : {}),
      ...(options.sectionIdentifier ? { section_identifier: options.sectionIdentifier } : {}),
    });
    return {
      documentId: String(raw.document_id),
      chapterId: String(raw.chapter_id),
      title: raw.title,
      subchapterTitle: raw.subchapter_title ?? null,
      sectionOrder: raw.section_order,
      sectionIdentifier: raw.section_identifier,
      spineIndex: raw.spine_index,
      cfiBase: raw.cfi_base,
      anchors: raw.anchors ?? [],
      htmlContent: raw.html_content,
      plainText: raw.plain_text,
    };
  },

  getEpubResourceBlob: async (
    documentId: string,
    resourcePath: string,
  ): Promise<{ mimeType: string; blob: Blob }> => {
    const raw = await callBackend<{
      resource_path: string;
      mime_type: string;
      data_base64: string;
    }>('get_epub_resource', {
      document_id: Number(documentId),
      resource_path: resourcePath,
    });
    const binary = raw.data_base64 ? atob(raw.data_base64) : '';
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return {
      mimeType: raw.mime_type,
      blob: new Blob([bytes], { type: raw.mime_type }),
    };
  },

  searchWithinEpub: async (documentId: string, query: string): Promise<EpubInDocSearchResult> => {
    const raw = await callBackend<{
      document_id: number;
      total_occurrences: number;
      matches: Array<{
        chapter_id: number;
        title: string;
        subchapter_title?: string | null;
        section_identifier: string;
        match_count: number;
        snippet: string;
      }>;
    }>('search_within_epub', { document_id: Number(documentId), query });
    return {
      documentId: String(raw.document_id),
      totalOccurrences: raw.total_occurrences,
      matches: (raw.matches ?? []).map((m) => ({
        chapterId: String(m.chapter_id),
        title: m.title,
        subchapterTitle: m.subchapter_title ?? null,
        sectionIdentifier: m.section_identifier,
        matchCount: m.match_count,
        snippet: m.snippet,
      })),
    };
  },

  listBookmarks: async (documentId?: string): Promise<BookmarkItem[]> => {
    const raw = await callBackend<
      Array<{
        id: number;
        document_id: number;
        document_title: string;
        format: 'PDF' | 'EPUB';
        page_number?: number | null;
        chapter_id?: number | null;
        chapter_title?: string | null;
        section_identifier?: string | null;
        anchor_id?: string | null;
        cfi_locator?: string | null;
        excerpt?: string | null;
        label: string;
        created_at: string;
      }>
    >('list_bookmarks', documentId ? { document_id: Number(documentId) } : {});
    return (raw ?? []).map((r) => ({
      id: String(r.id),
      documentId: String(r.document_id),
      documentTitle: r.document_title,
      format: r.format,
      pageNumber: r.page_number ?? undefined,
      chapterId: r.chapter_id ? String(r.chapter_id) : undefined,
      chapterTitle: r.chapter_title ?? undefined,
      sectionIdentifier: r.section_identifier ?? undefined,
      anchorId: r.anchor_id ?? undefined,
      cfiLocator: r.cfi_locator ?? undefined,
      excerpt: r.excerpt ?? undefined,
      label: r.label,
      createdAt: r.created_at,
    }));
  },

  addBookmark: async (
    bm: Omit<BookmarkItem, 'id' | 'createdAt'>,
  ): Promise<BookmarkItem> => {
    const r = await callBackend<{
      id: number;
      document_id: number;
      document_title: string;
      format: 'PDF' | 'EPUB';
      page_number?: number | null;
      chapter_id?: number | null;
      chapter_title?: string | null;
      section_identifier?: string | null;
      anchor_id?: string | null;
      cfi_locator?: string | null;
      excerpt?: string | null;
      label: string;
      created_at: string;
    }>('add_bookmark', {
      document_id: Number(bm.documentId),
      label: bm.label,
      page_number: bm.pageNumber ?? null,
      chapter_id: bm.chapterId ? Number(bm.chapterId) : null,
      section_identifier: bm.sectionIdentifier ?? null,
      anchor_id: bm.anchorId ?? null,
      cfi_locator: bm.cfiLocator ?? null,
      excerpt: bm.excerpt ?? null,
    });
    return {
      id: String(r.id),
      documentId: String(r.document_id),
      documentTitle: r.document_title,
      format: r.format,
      pageNumber: r.page_number ?? undefined,
      chapterId: r.chapter_id ? String(r.chapter_id) : undefined,
      chapterTitle: r.chapter_title ?? undefined,
      sectionIdentifier: r.section_identifier ?? undefined,
      anchorId: r.anchor_id ?? undefined,
      cfiLocator: r.cfi_locator ?? undefined,
      excerpt: r.excerpt ?? undefined,
      label: r.label,
      createdAt: r.created_at,
    };
  },

  deleteBookmark: (bookmarkId: string): Promise<{ deleted_id: number }> =>
    callBackend('delete_bookmark', { bookmark_id: Number(bookmarkId) }),

  listNotes: async (documentId?: string): Promise<NoteItem[]> => {
    const raw = await callBackend<
      Array<{
        id: number;
        document_id: number;
        document_title: string;
        format: 'PDF' | 'EPUB';
        page_number?: number | null;
        chapter_id?: number | null;
        chapter_title?: string | null;
        section_identifier?: string | null;
        anchor_id?: string | null;
        cfi_locator?: string | null;
        quoted_text: string;
        note_text: string;
        highlight_color?: string | null;
        created_at: string;
        updated_at?: string | null;
      }>
    >('list_notes', documentId ? { document_id: Number(documentId) } : {});
    return (raw ?? []).map((r) => ({
      id: String(r.id),
      documentId: String(r.document_id),
      documentTitle: r.document_title,
      format: r.format,
      pageNumber: r.page_number ?? undefined,
      chapterId: r.chapter_id ? String(r.chapter_id) : undefined,
      chapterTitle: r.chapter_title ?? undefined,
      sectionIdentifier: r.section_identifier ?? undefined,
      anchorId: r.anchor_id ?? undefined,
      cfiLocator: r.cfi_locator ?? undefined,
      quotedText: r.quoted_text ?? '',
      noteText: r.note_text,
      highlightColor: r.highlight_color ?? 'amber',
      createdAt: r.created_at,
      updatedAt: r.updated_at ?? undefined,
    }));
  },

  addNote: async (note: Omit<NoteItem, 'id' | 'createdAt'>): Promise<NoteItem> => {
    const r = await callBackend<{
      id: number;
      document_id: number;
      document_title: string;
      format: 'PDF' | 'EPUB';
      page_number?: number | null;
      chapter_id?: number | null;
      chapter_title?: string | null;
      section_identifier?: string | null;
      anchor_id?: string | null;
      cfi_locator?: string | null;
      quoted_text: string;
      note_text: string;
      highlight_color?: string | null;
      created_at: string;
      updated_at?: string | null;
    }>('add_note', {
      document_id: Number(note.documentId),
      note_text: note.noteText,
      quoted_text: note.quotedText,
      page_number: note.pageNumber ?? null,
      chapter_id: note.chapterId ? Number(note.chapterId) : null,
      section_identifier: note.sectionIdentifier ?? null,
      anchor_id: note.anchorId ?? null,
      cfi_locator: note.cfiLocator ?? null,
      highlight_color: note.highlightColor ?? 'amber',
    });
    return {
      id: String(r.id),
      documentId: String(r.document_id),
      documentTitle: r.document_title,
      format: r.format,
      pageNumber: r.page_number ?? undefined,
      chapterId: r.chapter_id ? String(r.chapter_id) : undefined,
      chapterTitle: r.chapter_title ?? undefined,
      sectionIdentifier: r.section_identifier ?? undefined,
      anchorId: r.anchor_id ?? undefined,
      cfiLocator: r.cfi_locator ?? undefined,
      quotedText: r.quoted_text ?? '',
      noteText: r.note_text,
      highlightColor: r.highlight_color ?? 'amber',
      createdAt: r.created_at,
      updatedAt: r.updated_at ?? undefined,
    };
  },

  updateNote: async (
    noteId: string,
    noteText: string,
    quotedText?: string,
  ): Promise<NoteItem> => {
    const r = await callBackend<{
      id: number;
      document_id: number;
      document_title: string;
      format: 'PDF' | 'EPUB';
      page_number?: number | null;
      chapter_id?: number | null;
      chapter_title?: string | null;
      section_identifier?: string | null;
      anchor_id?: string | null;
      cfi_locator?: string | null;
      quoted_text: string;
      note_text: string;
      highlight_color?: string | null;
      created_at: string;
      updated_at?: string | null;
    }>('update_note', {
      note_id: Number(noteId),
      note_text: noteText,
      ...(quotedText !== undefined ? { quoted_text: quotedText } : {}),
    });
    return {
      id: String(r.id),
      documentId: String(r.document_id),
      documentTitle: r.document_title,
      format: r.format,
      pageNumber: r.page_number ?? undefined,
      chapterId: r.chapter_id ? String(r.chapter_id) : undefined,
      chapterTitle: r.chapter_title ?? undefined,
      sectionIdentifier: r.section_identifier ?? undefined,
      anchorId: r.anchor_id ?? undefined,
      cfiLocator: r.cfi_locator ?? undefined,
      quotedText: r.quoted_text ?? '',
      noteText: r.note_text,
      highlightColor: r.highlight_color ?? 'amber',
      createdAt: r.created_at,
      updatedAt: r.updated_at ?? undefined,
    };
  },

  deleteNote: (noteId: string): Promise<{ deleted_id: number }> =>
    callBackend('delete_note', { note_id: Number(noteId) }),

  getReadingHistory: async (documentId?: string): Promise<ReadingHistoryItem[]> => {
    const raw = await callBackend<
      Array<{
        document_id: number;
        document_title?: string;
        format?: 'PDF' | 'EPUB';
        last_page?: number | null;
        last_chapter_id?: number | null;
        last_chapter_title?: string | null;
        last_section_identifier?: string | null;
        last_anchor_id?: string | null;
        last_cfi_locator?: string | null;
        last_excerpt?: string | null;
        scroll_position?: number;
        progress_percent: number;
        last_opened_at: string;
      }>
    >('get_reading_history', documentId ? { document_id: Number(documentId) } : {});
    return (raw ?? []).map((r) => ({
      documentId: String(r.document_id),
      documentTitle: r.document_title,
      format: r.format,
      lastPage: r.last_page ?? undefined,
      lastChapterId: r.last_chapter_id ? String(r.last_chapter_id) : undefined,
      lastChapterTitle: r.last_chapter_title ?? undefined,
      lastSectionIdentifier: r.last_section_identifier ?? undefined,
      lastAnchorId: r.last_anchor_id ?? undefined,
      lastCfiLocator: r.last_cfi_locator ?? undefined,
      lastExcerpt: r.last_excerpt ?? undefined,
      scrollPosition: r.scroll_position ?? 0,
      progressPercent: Number(r.progress_percent ?? 0),
      lastOpenedAt: r.last_opened_at,
    }));
  },

  upsertReadingHistory: async (payload: {
    documentId: string;
    lastPage?: number;
    lastChapterId?: string;
    lastSectionIdentifier?: string;
    lastAnchorId?: string;
    lastCfiLocator?: string;
    lastChapterTitle?: string;
    lastExcerpt?: string;
    scrollPosition?: number;
    progressPercent?: number;
  }): Promise<ReadingHistoryItem> => {
    const r = await callBackend<{
      document_id: number;
      document_title?: string;
      format?: 'PDF' | 'EPUB';
      last_page?: number | null;
      last_chapter_id?: number | null;
      last_chapter_title?: string | null;
      last_section_identifier?: string | null;
      last_anchor_id?: string | null;
      last_cfi_locator?: string | null;
      last_excerpt?: string | null;
      scroll_position?: number;
      progress_percent: number;
      last_opened_at: string;
    }>('upsert_reading_history', {
      document_id: Number(payload.documentId),
      last_page: payload.lastPage ?? null,
      last_chapter_id: payload.lastChapterId ? Number(payload.lastChapterId) : null,
      last_section_identifier: payload.lastSectionIdentifier ?? null,
      last_anchor_id: payload.lastAnchorId ?? null,
      last_cfi_locator: payload.lastCfiLocator ?? null,
      last_chapter_title: payload.lastChapterTitle ?? null,
      last_excerpt: payload.lastExcerpt ?? null,
      scroll_position: payload.scrollPosition ?? 0,
      progress_percent: payload.progressPercent ?? null,
    });
    return {
      documentId: String(r.document_id),
      documentTitle: r.document_title,
      format: r.format,
      lastPage: r.last_page ?? undefined,
      lastChapterId: r.last_chapter_id ? String(r.last_chapter_id) : undefined,
      lastChapterTitle: r.last_chapter_title ?? undefined,
      lastSectionIdentifier: r.last_section_identifier ?? undefined,
      lastAnchorId: r.last_anchor_id ?? undefined,
      lastCfiLocator: r.last_cfi_locator ?? undefined,
      lastExcerpt: r.last_excerpt ?? undefined,
      scrollPosition: r.scroll_position ?? 0,
      progressPercent: Number(r.progress_percent ?? 0),
      lastOpenedAt: r.last_opened_at,
    };
  },

  getLastOpenedDocument: async (): Promise<ReadingHistoryItem | null> => {
    const r = await callBackend<{
      document_id: number;
      document_title?: string;
      format?: 'PDF' | 'EPUB';
      last_page?: number | null;
      last_chapter_id?: number | null;
      last_chapter_title?: string | null;
      last_section_identifier?: string | null;
      last_anchor_id?: string | null;
      last_cfi_locator?: string | null;
      last_excerpt?: string | null;
      scroll_position?: number;
      progress_percent?: number;
      last_opened_at?: string;
    } | null>('get_last_opened_document');
    if (!r) return null;
    return {
      documentId: String(r.document_id),
      documentTitle: r.document_title,
      format: r.format,
      lastPage: r.last_page ?? undefined,
      lastChapterId: r.last_chapter_id ? String(r.last_chapter_id) : undefined,
      lastChapterTitle: r.last_chapter_title ?? undefined,
      lastSectionIdentifier: r.last_section_identifier ?? undefined,
      lastAnchorId: r.last_anchor_id ?? undefined,
      lastCfiLocator: r.last_cfi_locator ?? undefined,
      lastExcerpt: r.last_excerpt ?? undefined,
      scrollPosition: r.scroll_position ?? 0,
      progressPercent: Number(r.progress_percent ?? 0),
      lastOpenedAt: r.last_opened_at ?? new Date().toISOString(),
    };
  },

  getReaderSettings: async (documentId?: string): Promise<ReaderSettingsScopePayload> => {
    const raw = await callBackend<{
      global: Record<string, unknown>;
      document_override: Record<string, unknown> | null;
      has_override: boolean;
      effective: Record<string, unknown>;
    }>('get_reader_settings', documentId ? { document_id: Number(documentId) } : {});
    const mapCfg = (c: Record<string, unknown>): ReaderSettingsConfig => ({
      theme: (c.theme as ReaderSettingsConfig['theme']) || 'light',
      fontFamily: (c.font_family as ReaderSettingsConfig['fontFamily']) || 'serif',
      fontSize: Number(c.font_size ?? 17),
      lineHeight: Number(c.line_height ?? 1.7),
      pageMargin: Number(c.page_margin ?? 48),
      readingWidth: (c.reading_width as ReaderSettingsConfig['readingWidth']) || 'medium',
      readingMode: (c.reading_mode as ReaderSettingsConfig['readingMode']) || 'scroll',
      pdfZoomMode: (c.pdf_zoom_mode as ReaderSettingsConfig['pdfZoomMode']) || 'width',
      pdfZoomPercent: Number(c.pdf_zoom_percent ?? 100),
      pdfViewMode: (c.pdf_view_mode as ReaderSettingsConfig['pdfViewMode']) || 'single',
    });
    return {
      global: mapCfg(raw.global),
      documentOverride: raw.document_override ? mapCfg(raw.document_override) : null,
      hasOverride: Boolean(raw.has_override),
      effective: mapCfg(raw.effective),
    };
  },

  saveReaderSettings: async (
    config: ReaderSettingsConfig,
    documentId?: string,
  ): Promise<ReaderSettingsScopePayload> => {
    const raw = await callBackend<{
      global: Record<string, unknown>;
      document_override: Record<string, unknown> | null;
      has_override: boolean;
      effective: Record<string, unknown>;
    }>('save_reader_settings', {
      settings: {
        theme: config.theme,
        font_family: config.fontFamily,
        font_size: config.fontSize,
        line_height: config.lineHeight,
        page_margin: config.pageMargin,
        reading_width: config.readingWidth,
        reading_mode: config.readingMode,
        pdf_zoom_mode: config.pdfZoomMode,
        pdf_zoom_percent: config.pdfZoomPercent,
        pdf_view_mode: config.pdfViewMode,
      },
      ...(documentId ? { document_id: Number(documentId) } : {}),
    });
    const mapCfg = (c: Record<string, unknown>): ReaderSettingsConfig => ({
      theme: (c.theme as ReaderSettingsConfig['theme']) || 'light',
      fontFamily: (c.font_family as ReaderSettingsConfig['fontFamily']) || 'serif',
      fontSize: Number(c.font_size ?? 17),
      lineHeight: Number(c.line_height ?? 1.7),
      pageMargin: Number(c.page_margin ?? 48),
      readingWidth: (c.reading_width as ReaderSettingsConfig['readingWidth']) || 'medium',
      readingMode: (c.reading_mode as ReaderSettingsConfig['readingMode']) || 'scroll',
      pdfZoomMode: (c.pdf_zoom_mode as ReaderSettingsConfig['pdfZoomMode']) || 'width',
      pdfZoomPercent: Number(c.pdf_zoom_percent ?? 100),
      pdfViewMode: (c.pdf_view_mode as ReaderSettingsConfig['pdfViewMode']) || 'single',
    });
    return {
      global: mapCfg(raw.global),
      documentOverride: raw.document_override ? mapCfg(raw.document_override) : null,
      hasOverride: Boolean(raw.has_override),
      effective: mapCfg(raw.effective),
    };
  },

  resetDocumentReaderSettings: async (documentId: string): Promise<ReaderSettingsScopePayload> => {
    const raw = await callBackend<{
      global: Record<string, unknown>;
      document_override: Record<string, unknown> | null;
      has_override: boolean;
      effective: Record<string, unknown>;
    }>('reset_document_reader_settings', { document_id: Number(documentId) });
    const mapCfg = (c: Record<string, unknown>): ReaderSettingsConfig => ({
      theme: (c.theme as ReaderSettingsConfig['theme']) || 'light',
      fontFamily: (c.font_family as ReaderSettingsConfig['fontFamily']) || 'serif',
      fontSize: Number(c.font_size ?? 17),
      lineHeight: Number(c.line_height ?? 1.7),
      pageMargin: Number(c.page_margin ?? 48),
      readingWidth: (c.reading_width as ReaderSettingsConfig['readingWidth']) || 'medium',
      readingMode: (c.reading_mode as ReaderSettingsConfig['readingMode']) || 'scroll',
      pdfZoomMode: (c.pdf_zoom_mode as ReaderSettingsConfig['pdfZoomMode']) || 'width',
      pdfZoomPercent: Number(c.pdf_zoom_percent ?? 100),
      pdfViewMode: (c.pdf_view_mode as ReaderSettingsConfig['pdfViewMode']) || 'single',
    });
    return {
      global: mapCfg(raw.global),
      documentOverride: raw.document_override ? mapCfg(raw.document_override) : null,
      hasOverride: Boolean(raw.has_override),
      effective: mapCfg(raw.effective),
    };
  },

  search: async (
    filters: SearchFilters,
    limit = 20,
    offset = 0,
  ): Promise<SearchResponsePayload> => {
    const queryParams = {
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
    };

    let raw: RawBackendSearchResponse;
    if (filters.searchAllDatabases) {
      if (!isElectronDesktop()) {
        throw new Error(
          'Pencarian multi-database lokal memerlukan aplikasi desktop Electron.',
        );
      }
      const multiEnvelope =
        await searchDesktopMultiDatabase<RawRpcEnvelope<RawBackendSearchResponse>>(queryParams);
      if (multiEnvelope) {
        if (!multiEnvelope.ok) {
          throw new Error(multiEnvelope.error || 'Pencarian multi-database gagal.');
        }
        raw = multiEnvelope.data as RawBackendSearchResponse;
      } else {
        raw = await callBackend<RawBackendSearchResponse>('search_multi_db', queryParams);
      }
    } else {
      raw = await callBackend<RawBackendSearchResponse>('search', queryParams);
    }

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
      searchedDatabaseCount: raw.searched_database_count ?? 1,
      queryNormalized: raw.query_normalized ?? filters.query.trim(),
      terms: raw.terms ?? [],
      items: raw.items.map((item, idx) => ({
        id: `${item.database_id ?? 'active'}-${item.document_id}-${item.page_number ?? item.chapter_id ?? 'meta'}-${offset + idx}`,
        documentId: String(item.document_id),
        databaseId: item.database_id,
        databaseName: item.database_name,
        title: item.title,
        fileName: item.file_name ?? (item.relative_path.split('/').pop() || item.relative_path),
        author: item.author || 'Tidak Diketahui',
        format: item.format,
        folderPath: item.folder_path,
        relativePath: item.relative_path,
        absolutePath: item.absolute_path ?? null,
        fileExistsOnDisk: item.file_exists_on_disk,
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

  // ---------------- Direct Real-Path Reader & System Open Actions ----------------

  openReaderFileDialog: async (): Promise<ExternalReaderFileDescriptor | null> => {
    if (!isElectronDesktop()) {
      throw new Error('Dialog buka file path asli hanya tersedia pada aplikasi desktop Electron.');
    }
    return openDesktopReaderFileDialog();
  },

  resolveDocumentRealPath: async (
    documentId: string,
  ): Promise<{
    documentId: string;
    absolutePath: string | null;
    relativePath: string;
    fileExistsOnDisk: boolean;
    error: string | null;
  }> => {
    const raw = await callBackend<{
      document_id: number;
      absolute_path: string | null;
      relative_path: string;
      file_exists_on_disk: boolean;
      error: string | null;
    }>('resolve_document_real_path', { document_id: Number(documentId) });
    return {
      documentId: String(raw.document_id),
      absolutePath: raw.absolute_path ?? null,
      relativePath: raw.relative_path,
      fileExistsOnDisk: raw.file_exists_on_disk,
      error: raw.error,
    };
  },

  openWithDefaultReader: async (params: {
    documentId?: string;
    filePath?: string;
  }): Promise<{ ok: boolean; filePath: string } | null> => {
    if (!isElectronDesktop()) return null;
    return openDesktopWithDefaultReader({
      ...(params.documentId && !params.filePath ? { documentId: Number(params.documentId) } : {}),
      ...(params.filePath ? { filePath: params.filePath } : {}),
    });
  },

  openPdfAtPage: async (params: {
    documentId?: string;
    filePath?: string;
    pageNumber?: number;
  }): Promise<ExternalPdfOpenResult | null> => {
    if (!isElectronDesktop()) return null;
    const targetPage = Math.max(1, Number(params.pageNumber || 1));
    const res = await openDesktopPdfAtPage({
      ...(params.documentId && !params.filePath ? { documentId: Number(params.documentId) } : {}),
      ...(params.filePath ? { filePath: params.filePath } : {}),
      pageNumber: targetPage,
    });
    if (!res) return null;
    return {
      ok: Boolean(res.ok),
      launched: Boolean(res.launched),
      pageNavigationSupported: Boolean(res.pageNavigationSupported),
      noExternalViewer: Boolean(res.noExternalViewer),
      viewerName: res.viewerName || 'Pembaca PDF OS',
      targetPage: res.targetPage || targetPage,
      filePath: res.filePath || params.filePath || '',
      message:
        res.message ||
        (res.launched
          ? `Membuka PDF asli pada Halaman ${res.targetPage || targetPage}.`
          : 'Gagal membuka aplikasi pembaca PDF eksternal.'),
    };
  },

  openWithSystemPicker: async (params: {
    documentId?: string;
    filePath?: string;
  }): Promise<{ ok: boolean; filePath: string } | null> => {
    if (!isElectronDesktop()) return null;
    return openDesktopWithSystemPicker({
      ...(params.documentId && !params.filePath ? { documentId: Number(params.documentId) } : {}),
      ...(params.filePath ? { filePath: params.filePath } : {}),
    });
  },

  revealInFolder: async (params: {
    documentId?: string;
    filePath?: string;
  }): Promise<{ ok: boolean; filePath: string } | null> => {
    if (!isElectronDesktop()) return null;
    return revealDesktopInFolder({
      ...(params.documentId && !params.filePath ? { documentId: Number(params.documentId) } : {}),
      ...(params.filePath ? { filePath: params.filePath } : {}),
    });
  },

  getDirectPdfFileInfo: async (filePath: string): Promise<PdfFileInfo> => {
    const raw = await callBackend<{
      file_path: string;
      file_name: string;
      title: string;
      author: string;
      file_size: number;
      total_pages: number;
      file_exists_on_disk: boolean;
      error: string | null;
    }>('get_direct_pdf_file_info', { file_path: filePath });
    return {
      documentId: `direct:${raw.file_path}`,
      title: raw.title,
      relativePath: raw.file_name,
      absolutePath: raw.file_path,
      fileSize: raw.file_size,
      totalPages: raw.total_pages,
      extractedPages: raw.total_pages,
      ocrPages: 0,
      indexingStatus: 'TEXT_AVAILABLE',
      ocrStatus: 'NOT_NEEDED',
      fileExistsOnDisk: raw.file_exists_on_disk,
      hasSearchableText: true,
      error: raw.error,
    };
  },

  readDirectPdfByteRange: async (
    filePath: string,
    offset: number,
    length: number,
  ): Promise<{ bytesRead: number; fileSize: number; bytes: Uint8Array }> => {
    const raw = await callBackend<{
      bytes_read: number;
      file_size: number;
      data_base64: string;
    }>('read_direct_pdf_byte_range', { file_path: filePath, offset, length });
    const binary = raw.data_base64 ? atob(raw.data_base64) : '';
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return {
      bytesRead: raw.bytes_read,
      fileSize: raw.file_size,
      bytes,
    };
  },

  searchDirectPdfText: async (filePath: string, query: string): Promise<PdfInDocSearchResult> => {
    const raw = await callBackend<{
      file_path: string;
      searchable_available: boolean;
      total_occurrences: number;
      matches: Array<{
        page_number: number;
        match_count: number;
        source_type: 'TEXT' | 'OCR';
        snippet: string;
      }>;
      notice: string | null;
    }>('search_direct_pdf_text', { file_path: filePath, query });
    return {
      documentId: `direct:${raw.file_path}`,
      searchableAvailable: raw.searchable_available,
      totalOccurrences: raw.total_occurrences,
      matches: (raw.matches ?? []).map((m) => ({
        pageNumber: m.page_number,
        matchCount: m.match_count,
        sourceType: m.source_type,
        snippet: m.snippet,
      })),
      notice: raw.notice,
    };
  },

  getDirectEpubMetadataAndToc: async (filePath: string): Promise<EpubMetadataResponse> => {
    const raw = await callBackend<{
      file_path: string;
      file_name: string;
      title: string;
      author: string;
      file_exists_on_disk: boolean;
      error: string | null;
      cover_data_url: string | null;
      chapters: Array<{
        id: number;
        title: string;
        subchapter_title?: string | null;
        section_order: number;
        section_identifier: string;
        spine_index?: number;
      }>;
      toc: Array<{
        label: string;
        section_identifier: string;
        anchor_id: string | null;
        depth: number;
        chapter_id: number | null;
      }>;
    }>('get_direct_epub_metadata_and_toc', { file_path: filePath });
    return {
      documentId: `direct:${raw.file_path}`,
      title: raw.title,
      author: raw.author,
      relativePath: raw.file_name,
      absolutePath: raw.file_path,
      fileExistsOnDisk: raw.file_exists_on_disk,
      error: raw.error,
      coverDataUrl: raw.cover_data_url,
      chapters: (raw.chapters ?? []).map((ch, i) => ({
        id: String(ch.id),
        title: ch.title,
        subchapterTitle: ch.subchapter_title ?? null,
        sectionOrder: ch.section_order,
        sectionIdentifier: ch.section_identifier,
        spineIndex: ch.spine_index ?? i + 1,
      })),
      toc: (raw.toc ?? []).map((t) => ({
        label: t.label,
        sectionIdentifier: t.section_identifier,
        anchorId: t.anchor_id,
        depth: t.depth ?? 0,
        chapterId: t.chapter_id !== null ? String(t.chapter_id) : null,
      })),
    };
  },

  getDirectEpubChapterContent: async (
    filePath: string,
    options: { chapterId?: string; sectionIdentifier?: string } = {},
  ): Promise<EpubChapterPayload> => {
    const raw = await callBackend<{
      file_path: string;
      chapter_id: number;
      title: string;
      subchapter_title?: string | null;
      section_order: number;
      section_identifier: string;
      spine_index: number;
      cfi_base: string;
      anchors: string[];
      html_content: string;
      plain_text: string;
    }>('get_direct_epub_chapter_content', {
      file_path: filePath,
      ...(options.chapterId ? { chapter_id: Number(options.chapterId) } : {}),
      ...(options.sectionIdentifier ? { section_identifier: options.sectionIdentifier } : {}),
    });
    return {
      documentId: `direct:${raw.file_path}`,
      chapterId: String(raw.chapter_id),
      title: raw.title,
      subchapterTitle: raw.subchapter_title ?? null,
      sectionOrder: raw.section_order,
      sectionIdentifier: raw.section_identifier,
      spineIndex: raw.spine_index,
      cfiBase: raw.cfi_base,
      anchors: raw.anchors ?? [],
      htmlContent: raw.html_content,
      plainText: raw.plain_text,
    };
  },

  getDirectEpubResourceBlob: async (
    filePath: string,
    resourcePath: string,
  ): Promise<{ mimeType: string; blob: Blob }> => {
    const raw = await callBackend<{
      resource_path: string;
      mime_type: string;
      data_base64: string;
    }>('get_direct_epub_resource', { file_path: filePath, resource_path: resourcePath });
    const binary = raw.data_base64 ? atob(raw.data_base64) : '';
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return {
      mimeType: raw.mime_type,
      blob: new Blob([bytes], { type: raw.mime_type }),
    };
  },

  searchDirectEpubText: async (filePath: string, query: string): Promise<EpubInDocSearchResult> => {
    const raw = await callBackend<{
      file_path: string;
      total_occurrences: number;
      matches: Array<{
        chapter_id: number;
        title: string;
        subchapter_title?: string | null;
        section_identifier: string;
        match_count: number;
        snippet: string;
      }>;
    }>('search_direct_epub_text', { file_path: filePath, query });
    return {
      documentId: `direct:${raw.file_path}`,
      totalOccurrences: raw.total_occurrences,
      matches: (raw.matches ?? []).map((m) => ({
        chapterId: String(m.chapter_id),
        title: m.title,
        subchapterTitle: m.subchapter_title ?? null,
        sectionIdentifier: m.section_identifier,
        matchCount: m.match_count,
        snippet: m.snippet,
      })),
    };
  },
};
