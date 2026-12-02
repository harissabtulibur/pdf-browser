import {
  FolderNode,
  IndexingProgressSnapshot,
  IndexingStatus,
  JobStatus,
  LibraryDocument,
} from '../types/library';
import { invokeDesktopBackend, isElectronDesktop, selectDesktopFolder } from './desktopBridge';

interface RawRpcEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

interface RawBackendProgress {
  state: IndexingProgressSnapshot['state'];
  total_files: number;
  total_pdf: number;
  total_epub: number;
  processed_files: number;
  succeeded: number;
  failed: number;
  unindexed: number;
  skipped: number;
  current_document: string;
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
  total_sections: number;
  indexing_status: IndexingStatus;
  job_status?: JobStatus;
  is_duplicate?: number;
  duplicate_of_path?: string | null;
  indexing_message: string;
  indexed_at: string | null;
  modified_at: string;
  pages?: Array<{
    page_number: number;
    extracted_text: string;
    extraction_status: 'TEXT_OK' | 'LOW_TEXT' | 'NO_TEXT' | 'ERROR';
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
  unindexed_documents: number;
  error_documents: number;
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
    totalFiles: raw.total_files,
    totalPdf: raw.total_pdf,
    totalEpub: raw.total_epub,
    processedFiles: raw.processed_files,
    succeeded: raw.succeeded,
    failed: raw.failed,
    unindexed: raw.unindexed,
    skipped: raw.skipped,
    currentDocument: raw.current_document,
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
    totalSections: raw.total_sections,
    indexingStatus: raw.indexing_status,
    jobStatus: raw.job_status,
    isDuplicate: Boolean(raw.is_duplicate),
    duplicateOfPath: raw.duplicate_of_path ?? null,
    indexingMessage: raw.indexing_message ?? '',
    indexedAt: raw.indexed_at,
    modifiedAt: raw.modified_at,
    isDemo: false,
    pdfPages: raw.pages?.map((p) => ({
      pageNumber: p.page_number,
      extractedText: p.extracted_text,
      extractionStatus: p.extraction_status,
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
};
