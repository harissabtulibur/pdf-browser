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

export async function invokeDesktopBackend<T = unknown>(
  payload: Record<string, unknown>,
): Promise<T | null> {
  if (window.uolDesktop?.invokeBackend) {
    return (await window.uolDesktop.invokeBackend(payload)) as T;
  }
  return null;
}
