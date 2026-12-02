import { contextBridge, ipcRenderer } from 'electron';

const invoke = (action: string, params: Record<string, unknown> = {}) =>
  ipcRenderer.invoke('backend:invoke', { action, ...params });

contextBridge.exposeInMainWorld('uolDesktop', {
  isDesktop: true,
  selectFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:selectFolder'),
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
});
