export interface UolDesktopBridge {
  isDesktop: boolean;
  selectFolder: () => Promise<string | null>;
  invokeBackend: (payload: Record<string, unknown>) => Promise<unknown>;
  scanFolder?: (folderPath: string) => Promise<unknown>;
  getDocuments?: (filters?: Record<string, unknown>) => Promise<unknown>;
  getDocumentDetails?: (documentId: number) => Promise<unknown>;
  startIndexing?: (folderPath?: string) => Promise<unknown>;
  pauseIndexing?: () => Promise<unknown>;
  resumeIndexing?: () => Promise<unknown>;
  cancelIndexing?: () => Promise<unknown>;
  retryFailed?: (folderPath?: string) => Promise<unknown>;
  getIndexingProgress?: () => Promise<unknown>;
  getUnindexedDocuments?: () => Promise<unknown>;
  getLibraryStatistics?: () => Promise<unknown>;
  getOcrCapabilities?: () => Promise<unknown>;
  getOcrSettings?: () => Promise<unknown>;
  updateOcrSettings?: (settings: Record<string, unknown>) => Promise<unknown>;
  startOcr?: (documentId?: number) => Promise<unknown>;
  pauseOcr?: () => Promise<unknown>;
  resumeOcr?: () => Promise<unknown>;
  retryOcr?: (documentId?: number) => Promise<unknown>;
  reindexDocument?: (documentId: number) => Promise<unknown>;
  getDocumentErrors?: (documentId: number) => Promise<unknown>;
  markNeedsReview?: (documentId: number, needsReview: boolean) => Promise<unknown>;
  getValidationReport?: () => Promise<unknown>;
  exportUnindexedCsv?: () => Promise<unknown>;
  search?: (queryPayload: Record<string, unknown>) => Promise<unknown>;
  selectDocumentFile?: () => Promise<string | null>;
  getSearchFacets?: () => Promise<unknown>;
  getSearchHistory?: (limit?: number) => Promise<unknown>;
  recordSearchHistory?: (query: string, resultCount: number) => Promise<unknown>;
  deleteSearchHistoryItem?: (historyId: number) => Promise<unknown>;
  clearSearchHistory?: () => Promise<unknown>;
  relocateDocument?: (documentId: number, newFilePath: string) => Promise<unknown>;
  resetDatabase?: () => Promise<unknown>;
  optimizeDatabase?: () => Promise<unknown>;
}

declare global {
  interface Window {
    uolDesktop?: UolDesktopBridge;
  }
}

export function isElectronDesktop(): boolean {
  return Boolean(typeof window !== 'undefined' && window.uolDesktop?.isDesktop);
}

export async function selectDesktopFolder(): Promise<string | null> {
  if (window.uolDesktop?.selectFolder) {
    return window.uolDesktop.selectFolder();
  }
  return null;
}

export async function selectDesktopDocumentFile(): Promise<string | null> {
  if (window.uolDesktop?.selectDocumentFile) {
    return window.uolDesktop.selectDocumentFile();
  }
  return null;
}

export async function invokeDesktopBackend<T = unknown>(
  payload: Record<string, unknown>,
): Promise<T | null> {
  if (window.uolDesktop?.invokeBackend) {
    return (await window.uolDesktop.invokeBackend(payload)) as T;
  }
  return null;
}
