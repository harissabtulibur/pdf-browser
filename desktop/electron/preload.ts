import { contextBridge, ipcRenderer } from 'electron';

const invoke = (action: string, params: Record<string, unknown> = {}) =>
  ipcRenderer.invoke('backend:invoke', { action, ...params });

contextBridge.exposeInMainWorld('uolDesktop', {
  isDesktop: true,
  getRuntimeInfo: (): Promise<{
    appVersion: string;
    userDataPath: string;
    dbPath: string;
    activeProfileId?: string;
    activeProfileName?: string;
  }> => ipcRenderer.invoke('app:getRuntimeInfo'),
  listDatabaseProfiles: () => ipcRenderer.invoke('db:listProfiles'),
  createAndSwitchDatabase: (name?: string) => ipcRenderer.invoke('db:createAndSwitch', name),
  switchDatabaseProfile: (profileId: string) => ipcRenderer.invoke('db:switchProfile', profileId),
  renameDatabaseProfile: (profileId: string, name: string) =>
    ipcRenderer.invoke('db:renameProfile', { profileId, name }),
  deleteDatabaseProfile: (profileId: string) => ipcRenderer.invoke('db:deleteProfile', profileId),
  selectFolder: (title?: string): Promise<string | null> =>
    ipcRenderer.invoke('dialog:selectFolder', title),
  selectDocumentFile: (): Promise<string | null> =>
    ipcRenderer.invoke('dialog:selectDocumentFile'),
  selectExportZipPath: (exportFormat?: string): Promise<string | null> =>
    ipcRenderer.invoke('dialog:selectExportZipPath', exportFormat),
  selectImportZipFile: (): Promise<string | null> =>
    ipcRenderer.invoke('dialog:selectImportZipFile'),
  openReaderFileDialog: (): Promise<{
    filePath: string;
    fileName: string;
    format: 'PDF' | 'EPUB';
    sizeBytes: number;
  } | null> => ipcRenderer.invoke('dialog:openReaderFile'),
  openWithDefaultReader: (params: { documentId?: number; filePath?: string }) =>
    ipcRenderer.invoke('shell:openWithDefaultReader', params),
  openWithSystemPicker: (params: { documentId?: number; filePath?: string }) =>
    ipcRenderer.invoke('shell:openWithSystemPicker', params),
  revealInFolder: (params: { documentId?: number; filePath?: string }) =>
    ipcRenderer.invoke('shell:revealInFolder', params),
  openPdfAtPage: (params: { documentId?: number; filePath?: string; pageNumber?: number }) =>
    ipcRenderer.invoke('shell:openPdfAtPage', params),
  consumePendingExternalFile: () => ipcRenderer.invoke('app:consumePendingExternalFile'),
  onOpenExternalFile: (
    callback: (file: {
      filePath: string;
      fileName: string;
      format: 'PDF' | 'EPUB';
      sizeBytes: number;
    }) => void,
  ) => {
    const handler = (
      _event: unknown,
      payload: {
        filePath: string;
        fileName: string;
        format: 'PDF' | 'EPUB';
        sizeBytes: number;
      },
    ) => callback(payload);
    ipcRenderer.on('reader:open-external-file', handler);
    return () => ipcRenderer.removeListener('reader:open-external-file', handler);
  },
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
  cancelOcr: () => invoke('cancel_ocr'),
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
  searchMultiDatabase: (queryPayload: Record<string, unknown>) =>
    ipcRenderer.invoke('db:searchMulti', queryPayload),
  getSearchFacets: () => invoke('get_search_facets'),
  getSearchHistory: (limit = 15) => invoke('get_search_history', { limit }),
  recordSearchHistory: (query: string, resultCount: number) =>
    invoke('record_search_history', { query, result_count: resultCount }),
  deleteSearchHistoryItem: (historyId: number) =>
    invoke('delete_search_history_item', { history_id: historyId }),
  clearSearchHistory: () => invoke('clear_search_history'),
  relocateDocument: (documentId: number, newFilePath: string) =>
    invoke('relocate_document', { document_id: documentId, new_file_path: newFilePath }),
  exportLibrary: (payload: Record<string, unknown>) => invoke('export_library', payload),
  startExportAsync: (payload: Record<string, unknown>) => invoke('start_export_async', payload),
  getExportProgress: () => invoke('get_export_progress'),
  cancelExport: () => invoke('cancel_export'),
  validateImport: (packagePath: string, verifyHashes = true) =>
    invoke('validate_import', { package_path: packagePath, verify_hashes: verifyHashes }),
  executeImport: (payload: Record<string, unknown>) => invoke('execute_import', payload),
  startImportAsync: (payload: Record<string, unknown>) => invoke('start_import_async', payload),
  getImportProgress: () => invoke('get_import_progress'),
  cancelImport: () => invoke('cancel_import'),
  rebuildFtsIndex: () => invoke('rebuild_fts_index'),
  resetDatabase: () => invoke('reset_database'),
  optimizeDatabase: () => invoke('optimize_database'),
  getPdfFileInfo: (documentId: number) => invoke('get_pdf_file_info', { document_id: documentId }),
  readPdfByteRange: (documentId: number, offset: number, length: number) =>
    invoke('read_pdf_byte_range', { document_id: documentId, offset, length }),
  getPdfPageText: (documentId: number, pageNumber: number) =>
    invoke('get_pdf_page_text', { document_id: documentId, page_number: pageNumber }),
  searchWithinPdf: (documentId: number, query: string) =>
    invoke('search_within_pdf', { document_id: documentId, query }),
  getEpubMetadataAndToc: (documentId: number) =>
    invoke('get_epub_metadata_and_toc', { document_id: documentId }),
  getEpubChapterContent: (
    documentId: number,
    options: { chapterId?: number; sectionIdentifier?: string } = {},
  ) =>
    invoke('get_epub_chapter_content', {
      document_id: documentId,
      ...(options.chapterId !== undefined ? { chapter_id: options.chapterId } : {}),
      ...(options.sectionIdentifier ? { section_identifier: options.sectionIdentifier } : {}),
    }),
  getEpubResource: (documentId: number, resourcePath: string) =>
    invoke('get_epub_resource', { document_id: documentId, resource_path: resourcePath }),
  searchWithinEpub: (documentId: number, query: string) =>
    invoke('search_within_epub', { document_id: documentId, query }),
  listBookmarks: (documentId?: number) =>
    invoke('list_bookmarks', documentId !== undefined ? { document_id: documentId } : {}),
  addBookmark: (payload: Record<string, unknown>) => invoke('add_bookmark', payload),
  deleteBookmark: (bookmarkId: number) => invoke('delete_bookmark', { bookmark_id: bookmarkId }),
  listNotes: (documentId?: number) =>
    invoke('list_notes', documentId !== undefined ? { document_id: documentId } : {}),
  addNote: (payload: Record<string, unknown>) => invoke('add_note', payload),
  updateNote: (payload: Record<string, unknown>) => invoke('update_note', payload),
  deleteNote: (noteId: number) => invoke('delete_note', { note_id: noteId }),
  getReadingHistory: (documentId?: number) =>
    invoke('get_reading_history', documentId !== undefined ? { document_id: documentId } : {}),
  upsertReadingHistory: (payload: Record<string, unknown>) =>
    invoke('upsert_reading_history', payload),
  getLastOpenedDocument: () => invoke('get_last_opened_document'),
  getReaderSettings: (documentId?: number) =>
    invoke('get_reader_settings', documentId !== undefined ? { document_id: documentId } : {}),
  saveReaderSettings: (settings: Record<string, unknown>, documentId?: number) =>
    invoke('save_reader_settings', {
      settings,
      ...(documentId !== undefined ? { document_id: documentId } : {}),
    }),
  resetDocumentReaderSettings: (documentId: number) =>
    invoke('reset_document_reader_settings', { document_id: documentId }),
  resolveDocumentRealPath: (documentId: number) =>
    invoke('resolve_document_real_path', { document_id: documentId }),
  getDirectPdfFileInfo: (filePath: string) =>
    invoke('get_direct_pdf_file_info', { file_path: filePath }),
  readDirectPdfByteRange: (filePath: string, offset: number, length: number) =>
    invoke('read_direct_pdf_byte_range', { file_path: filePath, offset, length }),
  searchDirectPdfText: (filePath: string, query: string) =>
    invoke('search_direct_pdf_text', { file_path: filePath, query }),
  getDirectEpubMetadataAndToc: (filePath: string) =>
    invoke('get_direct_epub_metadata_and_toc', { file_path: filePath }),
  getDirectEpubChapterContent: (
    filePath: string,
    options: { chapterId?: number; sectionIdentifier?: string } = {},
  ) =>
    invoke('get_direct_epub_chapter_content', {
      file_path: filePath,
      ...(options.chapterId !== undefined ? { chapter_id: options.chapterId } : {}),
      ...(options.sectionIdentifier ? { section_identifier: options.sectionIdentifier } : {}),
    }),
  getDirectEpubResource: (filePath: string, resourcePath: string) =>
    invoke('get_direct_epub_resource', { file_path: filePath, resource_path: resourcePath }),
  searchDirectEpubText: (filePath: string, query: string) =>
    invoke('search_direct_epub_text', { file_path: filePath, query }),
});
