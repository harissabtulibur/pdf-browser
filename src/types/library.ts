export type NavSection =
  | 'dashboard'
  | 'pencarian'
  | 'semua-dokumen'
  | 'folder'
  | 'epub'
  | 'pdf'
  | 'belum-terindeks'
  | 'riwayat'
  | 'bookmark'
  | 'catatan'
  | 'impor'
  | 'pengaturan'
  | 'tentang';

export type DocumentFormat = 'PDF' | 'EPUB';

export type IndexingStatus =
  | 'QUEUED'
  | 'SCANNING'
  | 'EXTRACTING'
  | 'OCR_PENDING'
  | 'OCR_PROCESSING'
  | 'COMPLETED'
  | 'PARTIAL'
  | 'FAILED'
  | 'PROTECTED'
  | 'DRM_PROTECTED'
  | 'MISSING'
  | 'SKIPPED'
  | 'TEXT_AVAILABLE'
  | 'LIKELY_SCANNED'
  | 'MIXED_CONTENT'
  | 'ERROR'
  | 'PENDING';

export type ExtractionStatus = 'TEXT_OK' | 'LOW_TEXT' | 'NO_TEXT' | 'ERROR';

export type JobStatus =
  | 'QUEUED'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'PARTIAL'
  | 'FAILED'
  | 'SKIPPED';

export type OcrStatus =
  | 'NOT_NEEDED'
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'PARTIAL'
  | 'FAILED'
  | 'TESSERACT_MISSING';

export type OcrLanguage = 'ind' | 'eng' | 'ind+eng';

export interface OcrCapabilities {
  tesseract_installed: boolean;
  tesseract_path: string | null;
  installed_languages: string[];
  has_ind: boolean;
  has_eng: boolean;
  missing_languages: string[];
  ready: boolean;
  notice: string;
  install_instructions: string[];
  tesseract_version?: string | null;
  tessdata_dir?: string | null;
  dll_dir?: string | null;
  has_osd?: boolean;
  bundled?: boolean;
  source?: string;
  executable_ok?: boolean;
  error_details?: string[];
}

export interface DocumentErrorItem {
  id: number;
  document_id: number;
  page_id: number | null;
  page_number?: number | null;
  error_type: string;
  error_message: string;
  created_at: string;
}

export interface ValidationReport {
  total_documents: number;
  indexed_fully: number;
  indexed_via_ocr_docs: number;
  indexed_via_ocr_pages: number;
  partial_documents: number;
  ocr_pending_documents: number;
  failed_documents: number;
  protected_documents: number;
  skipped_documents: number;
  missing_documents: number;
  unsearchable_content_documents: number;
  content_chunks_count: number;
  content_fts_count: number;
  metadata_fts_count: number;
  pending_ocr_jobs: number;
  fts_in_sync: boolean;
}

export interface IndexingProgressSnapshot {
  state: 'idle' | 'running' | 'paused' | 'cancelled' | 'completed' | 'error';
  phase?: 'idle' | 'scanning' | 'extracting' | 'ocr' | 'completed';
  totalFiles: number;
  totalPdf: number;
  totalEpub: number;
  processedFiles: number;
  succeeded: number;
  partial?: number;
  failed: number;
  unindexed: number;
  skipped: number;
  ocrTotalPages?: number;
  ocrProcessedPages?: number;
  ocrSucceededPages?: number;
  ocrFailedPages?: number;
  ocrPendingDocuments?: number;
  currentDocument: string;
  currentPage?: number;
  progressPercent: number;
  elapsedSeconds: number;
  duplicateCount: number;
  newCount: number;
  changedCount: number;
  missingCount: number;
  errors: string[];
}

export interface FolderNode {
  id: string;
  parentId: string | null;
  name: string;
  relativePath: string;
}

export interface PdfPageContent {
  pageNumber: number;
  extractedText: string;
  ocrText?: string;
  extractionStatus: ExtractionStatus;
  ocrStatus?:
    | 'NONE'
    | 'PENDING'
    | 'PROCESSING'
    | 'DONE'
    | 'COMPLETED'
    | 'FAILED'
    | 'CANCELLED'
    | 'SKIPPED';
  isOcrCandidate?: boolean;
  errorMessage?: string | null;
}

export interface EpubChapterContent {
  id: string;
  title: string;
  subchapterTitle?: string;
  order: number;
  sectionIdentifier: string;
  htmlContent: string;
  plainText: string;
}

export interface LibraryDocument {
  id: string;
  folderId: string;
  folderPath: string;
  title: string;
  author: string;
  format: DocumentFormat;
  fileName: string;
  relativePath: string;
  fileHash: string;
  fileSizeBytes: number;
  totalPages: number;
  extractedPages: number;
  ocrPages?: number;
  failedExtractPages?: number;
  failedOcrPages?: number;
  pendingPages?: number;
  totalSections: number;
  indexingStatus: IndexingStatus;
  jobStatus?: JobStatus;
  ocrStatus?: OcrStatus;
  needsReview?: boolean;
  lastAttemptAt?: string | null;
  isDuplicate?: boolean;
  duplicateOfPath?: string | null;
  indexingMessage: string;
  indexedAt: string | null;
  modifiedAt: string;
  isDemo: boolean;
  fileExistsOnDisk?: boolean;
  absolutePath?: string | null;
  isDirectFile?: boolean;
  sourceFile?: File;
  pdfPages?: PdfPageContent[];
  epubChapters?: EpubChapterContent[];
  errorDetails?: DocumentErrorItem[];
}

export type SearchMatchType = 'CONTENT' | 'OCR' | 'TITLE' | 'METADATA';
export type SearchIndexFilter = 'all' | 'indexed' | 'unindexed' | 'ocr' | 'failed';
export type SearchSortBy = 'relevance' | 'title_asc' | 'title_desc' | 'recent' | 'format';

export interface SearchFilters {
  query: string;
  format: 'ALL' | DocumentFormat;
  status: 'ALL' | IndexingStatus;
  indexFilter: SearchIndexFilter;
  folderPath: string;
  author: string;
  includeMissing?: boolean;
  searchAllDatabases?: boolean;
  sortBy: SearchSortBy;
}

export interface SearchResultItem {
  id: string;
  documentId: string;
  databaseId?: string;
  databaseName?: string;
  title: string;
  fileName: string;
  author: string;
  format: DocumentFormat;
  folderPath: string;
  relativePath: string;
  absolutePath?: string | null;
  fileExistsOnDisk?: boolean;
  indexingStatus: IndexingStatus;
  isMissing?: boolean;
  pageNumber?: number;
  chapterId?: string;
  chapterTitle?: string;
  subchapterTitle?: string;
  sectionIdentifier?: string;
  startOffset?: number;
  endOffset?: number;
  snippet: string;
  score: number;
  matchType: SearchMatchType;
  isFallbackMatch?: boolean;
  fallbackNotice?: string | null;
  matchedFields?: string[];
  matchedTerms?: string[];
  totalDocMatches?: number;
}

export interface ExternalPdfOpenResult {
  ok: boolean;
  launched: boolean;
  pageNavigationSupported: boolean;
  noExternalViewer?: boolean;
  viewerName: string;
  targetPage: number;
  filePath: string;
  message: string;
}

export type SearchResponseStatus =
  | 'ok'
  | 'empty_library'
  | 'empty_query'
  | 'too_short'
  | 'db_not_ready'
  | 'no_results';

export interface SearchResponsePayload {
  status: SearchResponseStatus;
  dbReady: boolean;
  tooShort: boolean;
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  libraryTotalDocuments: number;
  libraryIndexedDocuments: number;
  contentMatchCount: number;
  ocrMatchCount: number;
  metadataMatchCount: number;
  hasMetadataFallback: boolean;
  searchedDatabaseCount?: number;
  queryNormalized: string;
  terms: string[];
  items: SearchResultItem[];
}

export interface SearchHistoryItem {
  id: string;
  queryText: string;
  resultCount: number;
  searchCount: number;
  lastSearchedAt: string;
}

export interface BookmarkItem {
  id: string;
  documentId: string;
  documentTitle: string;
  format: DocumentFormat;
  pageNumber?: number;
  chapterId?: string;
  chapterTitle?: string;
  sectionIdentifier?: string;
  anchorId?: string;
  cfiLocator?: string;
  excerpt?: string;
  label: string;
  createdAt: string;
}

export interface NoteItem {
  id: string;
  documentId: string;
  documentTitle: string;
  format: DocumentFormat;
  pageNumber?: number;
  chapterId?: string;
  chapterTitle?: string;
  sectionIdentifier?: string;
  anchorId?: string;
  cfiLocator?: string;
  quotedText: string;
  noteText: string;
  highlightColor?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface ReadingHistoryItem {
  documentId: string;
  documentTitle?: string;
  format?: DocumentFormat;
  lastPage?: number;
  lastChapterId?: string;
  lastChapterTitle?: string;
  lastSectionIdentifier?: string;
  lastAnchorId?: string;
  lastCfiLocator?: string;
  lastExcerpt?: string;
  scrollPosition?: number;
  progressPercent: number;
  lastOpenedAt: string;
}

export interface ActivityEvent {
  id: string;
  type: 'index' | 'read' | 'bookmark' | 'note' | 'import';
  description: string;
  timestamp: string;
}

export type ThemeMode = 'light' | 'dark' | 'system';
export type UiFontScale = 'small' | 'medium' | 'large';
export type ReaderTheme = 'light' | 'sepia' | 'dark';
export type ReaderFontFamily = 'serif' | 'sans' | 'mono';
export type ReaderWidth = 'narrow' | 'medium' | 'wide';
export type ReaderMode = 'scroll' | 'paginated';
export type PdfViewMode = 'single' | 'scroll';
export type PdfZoomMode = 'width' | 'page' | 'custom';

export interface ReaderSettingsConfig {
  theme: ReaderTheme;
  fontFamily: ReaderFontFamily;
  fontSize: number;
  lineHeight: number;
  pageMargin: number;
  readingWidth: ReaderWidth;
  readingMode: ReaderMode;
  pdfZoomMode: PdfZoomMode;
  pdfZoomPercent: number;
  pdfViewMode: PdfViewMode;
}

export interface ReaderSettingsScopePayload {
  global: ReaderSettingsConfig;
  documentOverride: ReaderSettingsConfig | null;
  hasOverride: boolean;
  effective: ReaderSettingsConfig;
}

export interface AppSettings {
  theme: ThemeMode;
  syncReaderThemeWithApp?: boolean;
  language: 'id';
  uiFontScale: UiFontScale;
  readerTheme: ReaderTheme;
  readerFontFamily: ReaderFontFamily;
  readerFontSize: number;
  readerLineHeight: number;
  readerMargin: number;
  readerWidth: ReaderWidth;
  readerMode: ReaderMode;
  pdfViewMode: PdfViewMode;
  pdfZoomMode: PdfZoomMode;
  pdfZoomPercent: number;
  libraryRootPath: string;
  databasePath: string;
  parallelWorkers: number;
  batchSize: number;
  autoResume: boolean;
  autoIndexNew: boolean;
  ocrEnabled: boolean;
  ocrLanguage: OcrLanguage;
  ocrDpi: 200 | 300;
  ocrParallelWorkers: number;
  ocrAuto: boolean;
  ocrRetryFailed: boolean;
  ocrMaxMemoryMb: number;
}

export interface ReaderTarget {
  documentId: string;
  databaseId?: string;
  pageNumber?: number;
  chapterId?: string;
  sectionIdentifier?: string;
  anchorId?: string;
  cfiLocator?: string;
  excerpt?: string;
  highlightQuery?: string;
  skipResumePrompt?: boolean;
}

export interface PdfFileInfo {
  documentId: string;
  title: string;
  relativePath: string;
  absolutePath?: string | null;
  fileSize: number;
  totalPages: number;
  extractedPages: number;
  ocrPages: number;
  indexingStatus: IndexingStatus;
  ocrStatus: OcrStatus;
  fileExistsOnDisk: boolean;
  hasSearchableText: boolean;
  error: string | null;
}

export interface PdfInDocMatch {
  pageNumber: number;
  matchCount: number;
  sourceType: 'TEXT' | 'OCR';
  snippet: string;
}

export interface PdfInDocSearchResult {
  documentId: string;
  searchableAvailable: boolean;
  totalOccurrences: number;
  matches: PdfInDocMatch[];
  notice: string | null;
}

export interface EpubTocEntry {
  label: string;
  sectionIdentifier: string;
  anchorId: string | null;
  depth: number;
  chapterId: string | null;
}

export interface EpubChapterMeta {
  id: string;
  title: string;
  subchapterTitle?: string | null;
  sectionOrder: number;
  sectionIdentifier: string;
  spineIndex: number;
}

export interface EpubMetadataResponse {
  documentId: string;
  title: string;
  author: string;
  relativePath?: string;
  absolutePath?: string | null;
  fileExistsOnDisk: boolean;
  error: string | null;
  coverDataUrl: string | null;
  chapters: EpubChapterMeta[];
  toc: EpubTocEntry[];
}

export interface EpubChapterPayload {
  documentId: string;
  chapterId: string;
  title: string;
  subchapterTitle?: string | null;
  sectionOrder: number;
  sectionIdentifier: string;
  spineIndex: number;
  cfiBase: string;
  anchors: string[];
  htmlContent: string;
  plainText: string;
}

export interface EpubInDocMatch {
  chapterId: string;
  title: string;
  subchapterTitle?: string | null;
  sectionIdentifier: string;
  matchCount: number;
  snippet: string;
}

export interface EpubInDocSearchResult {
  documentId: string;
  totalOccurrences: number;
  matches: EpubInDocMatch[];
}

export interface DatabaseProfileInfo {
  id: string;
  name: string;
  dbPath: string;
  fileName: string;
  sizeBytes: number;
  isDefault: boolean;
  createdAt: string;
  lastOpenedAt: string;
}

export interface DatabaseProfileListPayload {
  activeId: string;
  profiles: DatabaseProfileInfo[];
  activeProfile?: DatabaseProfileInfo;
  activeChanged?: boolean;
}

export interface DesktopRuntimeInfo {
  appVersion: string;
  userDataPath: string;
  dbPath: string;
  activeProfileId?: string;
  activeProfileName?: string;
}

export type ExportFormat = 'folder' | 'zip' | 'uolbackup' | 'sqlite_db';
export type ExportScope = 'full' | 'db_ocr_index' | 'db_only';

export interface ExportProgressSnapshot {
  state: 'idle' | 'running' | 'completed' | 'cancelled' | 'error';
  phase: 'idle' | 'preparing_db' | 'copying' | 'packaging_zip' | 'finalizing' | 'completed';
  exportFormat: ExportFormat;
  exportScope?: ExportScope;
  folderPrefix: string;
  totalFiles: number;
  processedFiles: number;
  pdfCount: number;
  epubCount: number;
  totalBytes: number;
  bytesWritten: number;
  currentFile: string;
  progressPercent: number;
  elapsedSeconds: number;
  exportPath: string;
  missingSourceFiles: string[];
  error: string | null;
}

export type ImportMode = 'new_library' | 'merge' | 'cancel';

export interface ImportValidationResult {
  isValid: boolean;
  sourceType: 'folder' | 'zip' | 'uolbackup';
  sourcePath: string;
  packageFormatVersion: string | null;
  schemaVersion: number | null;
  exportedAt: string | null;
  exportScope?: ExportScope;
  includesFiles?: boolean;
  includesOcrAndIndex?: boolean;
  ocrPagesCount?: number;
  textPagesCount?: number;
  totalManifestFiles: number;
  pdfCount: number;
  epubCount: number;
  verifiedFiles: number;
  missingFiles: string[];
  hashMismatches: string[];
  corruptFiles: string[];
  duplicateCount: number;
  duplicateFiles: string[];
  newCount: number;
  estimatedSizeBytes: number;
  dbValid: boolean;
  fts5Compatible: boolean;
  fts5NeedsRebuild: boolean;
  errors: string[];
  warnings: string[];
  compatibilityNotes: string[];
}

export interface ImportProgressSnapshot {
  state:
    | 'idle'
    | 'validating'
    | 'staging'
    | 'verifying_db'
    | 'applying'
    | 'completed'
    | 'cancelled'
    | 'error';
  mode: ImportMode;
  totalFiles: number;
  processedFiles: number;
  importedDocuments: number;
  skippedDuplicates: number;
  renamedConflicts: number;
  currentFile: string;
  progressPercent: number;
  elapsedSeconds: number;
  targetDocumentsDir: string;
  backupDbPath: string;
  fts5Rebuilt: boolean;
  error: string | null;
  warnings: string[];
}

