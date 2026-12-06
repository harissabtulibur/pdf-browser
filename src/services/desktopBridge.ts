import { DatabaseProfileListPayload } from '../types/library';

export interface ExternalReaderFileDescriptor {
  filePath: string;
  fileName: string;
  format: 'PDF' | 'EPUB';
  sizeBytes: number;
}

export interface UolDesktopBridge {
  isDesktop: boolean;
  getRuntimeInfo?: () => Promise<{
    appVersion: string;
    userDataPath: string;
    dbPath: string;
    activeProfileId?: string;
    activeProfileName?: string;
  }>;
  listDatabaseProfiles?: () => Promise<DatabaseProfileListPayload>;
  createAndSwitchDatabase?: (name?: string) => Promise<DatabaseProfileListPayload>;
  switchDatabaseProfile?: (profileId: string) => Promise<DatabaseProfileListPayload>;
  renameDatabaseProfile?: (
    profileId: string,
    name: string,
  ) => Promise<DatabaseProfileListPayload>;
  deleteDatabaseProfile?: (profileId: string) => Promise<DatabaseProfileListPayload>;
  selectFolder: (title?: string) => Promise<string | null>;
  selectDocumentFile?: () => Promise<string | null>;
  selectExportZipPath?: (exportFormat?: string) => Promise<string | null>;
  selectImportZipFile?: () => Promise<string | null>;
  openReaderFileDialog?: () => Promise<ExternalReaderFileDescriptor | null>;
  openWithDefaultReader?: (params: { documentId?: number; filePath?: string }) => Promise<{ ok: boolean; filePath: string }>;
  openWithSystemPicker?: (params: { documentId?: number; filePath?: string }) => Promise<{ ok: boolean; filePath: string }>;
  openPdfAtPage?: (params: {
    documentId?: number;
    filePath?: string;
    pageNumber?: number;
  }) => Promise<{
    ok: boolean;
    launched: boolean;
    pageNavigationSupported: boolean;
    noExternalViewer?: boolean;
    viewerName: string;
    targetPage: number;
    filePath: string;
    message?: string;
  }>;
  revealInFolder?: (params: { documentId?: number; filePath?: string }) => Promise<{ ok: boolean; filePath: string }>;
  consumePendingExternalFile?: () => Promise<ExternalReaderFileDescriptor | null>;
  onOpenExternalFile?: (callback: (file: ExternalReaderFileDescriptor) => void) => () => void;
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
  cancelOcr?: () => Promise<unknown>;
  retryOcr?: (documentId?: number) => Promise<unknown>;
  reindexDocument?: (documentId: number) => Promise<unknown>;
  getDocumentErrors?: (documentId: number) => Promise<unknown>;
  markNeedsReview?: (documentId: number, needsReview: boolean) => Promise<unknown>;
  getValidationReport?: () => Promise<unknown>;
  exportUnindexedCsv?: () => Promise<unknown>;
  search?: (queryPayload: Record<string, unknown>) => Promise<unknown>;
  searchMultiDatabase?: (queryPayload: Record<string, unknown>) => Promise<unknown>;
  getSearchFacets?: () => Promise<unknown>;
  getSearchHistory?: (limit?: number) => Promise<unknown>;
  recordSearchHistory?: (query: string, resultCount: number) => Promise<unknown>;
  deleteSearchHistoryItem?: (historyId: number) => Promise<unknown>;
  clearSearchHistory?: () => Promise<unknown>;
  relocateDocument?: (documentId: number, newFilePath: string) => Promise<unknown>;
  exportLibrary?: (payload: Record<string, unknown>) => Promise<unknown>;
  startExportAsync?: (payload: Record<string, unknown>) => Promise<unknown>;
  getExportProgress?: () => Promise<unknown>;
  cancelExport?: () => Promise<unknown>;
  validateImport?: (packagePath: string, verifyHashes?: boolean) => Promise<unknown>;
  executeImport?: (payload: Record<string, unknown>) => Promise<unknown>;
  startImportAsync?: (payload: Record<string, unknown>) => Promise<unknown>;
  getImportProgress?: () => Promise<unknown>;
  cancelImport?: () => Promise<unknown>;
  rebuildFtsIndex?: () => Promise<unknown>;
  resetDatabase?: () => Promise<unknown>;
  optimizeDatabase?: () => Promise<unknown>;
  getPdfFileInfo?: (documentId: number) => Promise<unknown>;
  readPdfByteRange?: (documentId: number, offset: number, length: number) => Promise<unknown>;
  getPdfPageText?: (documentId: number, pageNumber: number) => Promise<unknown>;
  searchWithinPdf?: (documentId: number, query: string) => Promise<unknown>;
  getEpubMetadataAndToc?: (documentId: number) => Promise<unknown>;
  getEpubChapterContent?: (
    documentId: number,
    options?: { chapterId?: number; sectionIdentifier?: string },
  ) => Promise<unknown>;
  getEpubResource?: (documentId: number, resourcePath: string) => Promise<unknown>;
  searchWithinEpub?: (documentId: number, query: string) => Promise<unknown>;
  listBookmarks?: (documentId?: number) => Promise<unknown>;
  addBookmark?: (payload: Record<string, unknown>) => Promise<unknown>;
  deleteBookmark?: (bookmarkId: number) => Promise<unknown>;
  listNotes?: (documentId?: number) => Promise<unknown>;
  addNote?: (payload: Record<string, unknown>) => Promise<unknown>;
  updateNote?: (payload: Record<string, unknown>) => Promise<unknown>;
  deleteNote?: (noteId: number) => Promise<unknown>;
  getReadingHistory?: (documentId?: number) => Promise<unknown>;
  upsertReadingHistory?: (payload: Record<string, unknown>) => Promise<unknown>;
  getLastOpenedDocument?: () => Promise<unknown>;
  getReaderSettings?: (documentId?: number) => Promise<unknown>;
  saveReaderSettings?: (settings: Record<string, unknown>, documentId?: number) => Promise<unknown>;
  resetDocumentReaderSettings?: (documentId: number) => Promise<unknown>;
}

declare global {
  interface Window {
    uolDesktop?: UolDesktopBridge;
  }
}

export function isElectronDesktop(): boolean {
  return Boolean(typeof window !== 'undefined' && window.uolDesktop?.isDesktop);
}

export async function getDesktopRuntimeInfo(): Promise<{
  appVersion: string;
  userDataPath: string;
  dbPath: string;
  activeProfileId?: string;
  activeProfileName?: string;
} | null> {
  if (window.uolDesktop?.getRuntimeInfo) {
    return window.uolDesktop.getRuntimeInfo();
  }
  return null;
}

export async function listDesktopDatabaseProfiles(): Promise<DatabaseProfileListPayload | null> {
  if (window.uolDesktop?.listDatabaseProfiles) {
    return window.uolDesktop.listDatabaseProfiles();
  }
  return null;
}

export async function createAndSwitchDesktopDatabase(
  name?: string,
): Promise<DatabaseProfileListPayload | null> {
  if (window.uolDesktop?.createAndSwitchDatabase) {
    return window.uolDesktop.createAndSwitchDatabase(name);
  }
  return null;
}

export async function switchDesktopDatabaseProfile(
  profileId: string,
): Promise<DatabaseProfileListPayload | null> {
  if (window.uolDesktop?.switchDatabaseProfile) {
    return window.uolDesktop.switchDatabaseProfile(profileId);
  }
  return null;
}

export async function renameDesktopDatabaseProfile(
  profileId: string,
  name: string,
): Promise<DatabaseProfileListPayload | null> {
  if (window.uolDesktop?.renameDatabaseProfile) {
    return window.uolDesktop.renameDatabaseProfile(profileId, name);
  }
  return null;
}

export async function deleteDesktopDatabaseProfile(
  profileId: string,
): Promise<DatabaseProfileListPayload | null> {
  if (window.uolDesktop?.deleteDatabaseProfile) {
    return window.uolDesktop.deleteDatabaseProfile(profileId);
  }
  return null;
}

export async function selectDesktopFolder(title?: string): Promise<string | null> {
  if (window.uolDesktop?.selectFolder) {
    return window.uolDesktop.selectFolder(title);
  }
  return null;
}

export async function selectDesktopDocumentFile(): Promise<string | null> {
  if (window.uolDesktop?.selectDocumentFile) {
    return window.uolDesktop.selectDocumentFile();
  }
  return null;
}

export async function selectDesktopExportZipPath(exportFormat?: string): Promise<string | null> {
  if (window.uolDesktop?.selectExportZipPath) {
    return window.uolDesktop.selectExportZipPath(exportFormat);
  }
  return null;
}

export async function selectDesktopImportZipFile(): Promise<string | null> {
  if (window.uolDesktop?.selectImportZipFile) {
    return window.uolDesktop.selectImportZipFile();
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

export async function searchDesktopMultiDatabase<T = unknown>(
  queryPayload: Record<string, unknown>,
): Promise<T | null> {
  if (window.uolDesktop?.searchMultiDatabase) {
    return (await window.uolDesktop.searchMultiDatabase(queryPayload)) as T;
  }
  return null;
}

export async function openDesktopReaderFileDialog(): Promise<ExternalReaderFileDescriptor | null> {
  if (window.uolDesktop?.openReaderFileDialog) {
    return window.uolDesktop.openReaderFileDialog();
  }
  return null;
}

export async function openDesktopWithDefaultReader(params: {
  documentId?: number;
  filePath?: string;
}): Promise<{ ok: boolean; filePath: string } | null> {
  if (window.uolDesktop?.openWithDefaultReader) {
    return window.uolDesktop.openWithDefaultReader(params);
  }
  return null;
}

export async function openDesktopWithSystemPicker(params: {
  documentId?: number;
  filePath?: string;
}): Promise<{ ok: boolean; filePath: string } | null> {
  if (window.uolDesktop?.openWithSystemPicker) {
    return window.uolDesktop.openWithSystemPicker(params);
  }
  return null;
}

export async function openDesktopPdfAtPage(params: {
  documentId?: number;
  filePath?: string;
  pageNumber?: number;
}): Promise<{
  ok: boolean;
  launched: boolean;
  pageNavigationSupported: boolean;
  noExternalViewer?: boolean;
  viewerName: string;
  targetPage: number;
  filePath: string;
  message?: string;
} | null> {
  if (window.uolDesktop?.openPdfAtPage) {
    return window.uolDesktop.openPdfAtPage(params);
  }
  return null;
}

export async function revealDesktopInFolder(params: {
  documentId?: number;
  filePath?: string;
}): Promise<{ ok: boolean; filePath: string } | null> {
  if (window.uolDesktop?.revealInFolder) {
    return window.uolDesktop.revealInFolder(params);
  }
  return null;
}

export async function consumePendingDesktopExternalFile(): Promise<ExternalReaderFileDescriptor | null> {
  if (window.uolDesktop?.consumePendingExternalFile) {
    return window.uolDesktop.consumePendingExternalFile();
  }
  return null;
}

export function onDesktopOpenExternalFile(
  callback: (file: ExternalReaderFileDescriptor) => void,
): () => void {
  if (window.uolDesktop?.onOpenExternalFile) {
    return window.uolDesktop.onOpenExternalFile(callback);
  }
  return () => {};
}
