import { contextBridge, ipcRenderer } from 'electron';

const invoke = (action: string, params: Record<string, unknown> = {}) =>
  ipcRenderer.invoke('backend:invoke', { action, ...params });

contextBridge.exposeInMainWorld('uolDesktop', {
  isDesktop: true,
  selectFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:selectFolder'),
  selectDocumentFile: (): Promise<string | null> =>
    ipcRenderer.invoke('dialog:selectDocumentFile'),
  invokeBackend: (payload: Record<string, unknown>): Promise<unknown> =>
    ipcRenderer.invoke('backend:invoke', payload),
  scanFolder: (folderPath: string) => invoke('scan_folder', { folder_path: folderPath }),
  getDocuments: (filters: Record<string, unknown> = {}) => invoke('get_documents', filters),
  getDocumentDetails: (documentId: number) =>
    invoke('get_document_details', { document_id: documentId }),
  startIndexing: (folderPath?: string) =>
    invoke('start_indexing', folderPath ? { folder_path: folderPath } : {}),
  pauseIndexing: () => invoke('pause_indexing'),
  resumeIndexing: () => invoke('resume_indexing'),
  cancelIndexing: () => invoke('cancel_indexing'),
  retryFailed: (folderPath?: string) =>
    invoke('retry_failed', folderPath ? { folder_path: folderPath } : {}),
  getIndexingProgress: () => invoke('get_indexing_progress'),
  getUnindexedDocuments: () => invoke('get_unindexed_documents'),
  getLibraryStatistics: () => invoke('get_library_statistics'),
  getOcrCapabilities: () => invoke('get_ocr_capabilities'),
  getOcrSettings: () => invoke('get_ocr_settings'),
  updateOcrSettings: (settings: Record<string, unknown>) =>
    invoke('update_ocr_settings', { settings }),
  startOcr: (documentId?: number) =>
    invoke('start_ocr', documentId !== undefined ? { document_id: documentId } : {}),
  pauseOcr: () => invoke('pause_ocr'),
  resumeOcr: () => invoke('resume_ocr'),
  retryOcr: (documentId?: number) =>
    invoke('retry_ocr', documentId !== undefined ? { document_id: documentId } : {}),
  reindexDocument: (documentId: number) => invoke('reindex_document', { document_id: documentId }),
  getDocumentErrors: (documentId: number) =>
    invoke('get_document_errors', { document_id: documentId }),
  markNeedsReview: (documentId: number, needsReview: boolean) =>
    invoke('mark_needs_review', { document_id: documentId, needs_review: needsReview }),
  getValidationReport: () => invoke('get_validation_report'),
  exportUnindexedCsv: () => invoke('export_unindexed_csv'),
  search: (queryPayload: Record<string, unknown>) => invoke('search', queryPayload),
  getSearchFacets: () => invoke('get_search_facets'),
  getSearchHistory: (limit = 15) => invoke('get_search_history', { limit }),
  recordSearchHistory: (query: string, resultCount: number) =>
    invoke('record_search_history', { query, result_count: resultCount }),
  deleteSearchHistoryItem: (historyId: number) =>
    invoke('delete_search_history_item', { history_id: historyId }),
  clearSearchHistory: () => invoke('clear_search_history'),
  relocateDocument: (documentId: number, newFilePath: string) =>
    invoke('relocate_document', { document_id: documentId, new_file_path: newFilePath }),
  resetDatabase: () => invoke('reset_database'),
  optimizeDatabase: () => invoke('optimize_database'),
});
