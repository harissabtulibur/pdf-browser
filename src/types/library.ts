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
  | 'TEXT_AVAILABLE'
  | 'LIKELY_SCANNED'
  | 'MIXED_CONTENT'
  | 'PROTECTED'
  | 'DRM_PROTECTED'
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

export interface IndexingProgressSnapshot {
  state: 'idle' | 'running' | 'paused' | 'cancelled' | 'completed' | 'error';
  totalFiles: number;
  totalPdf: number;
  totalEpub: number;
  processedFiles: number;
  succeeded: number;
  failed: number;
  unindexed: number;
  skipped: number;
  currentDocument: string;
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
  extractionStatus: ExtractionStatus;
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
  totalSections: number;
  indexingStatus: IndexingStatus;
  jobStatus?: JobStatus;
  isDuplicate?: boolean;
  duplicateOfPath?: string | null;
  indexingMessage: string;
  indexedAt: string | null;
  modifiedAt: string;
  isDemo: boolean;
  pdfPages?: PdfPageContent[];
  epubChapters?: EpubChapterContent[];
}

export interface SearchFilters {
  query: string;
  format: 'ALL' | DocumentFormat;
  status: 'ALL' | IndexingStatus;
  folderPath: string;
  sortBy: 'relevance' | 'name' | 'date';
}

export interface SearchResultItem {
  id: string;
  documentId: string;
  title: string;
  author: string;
  format: DocumentFormat;
  folderPath: string;
  relativePath: string;
  pageNumber?: number;
  chapterId?: string;
  chapterTitle?: string;
  subchapterTitle?: string;
  sectionIdentifier?: string;
  snippet: string;
  score: number;
}

export interface BookmarkItem {
  id: string;
  documentId: string;
  documentTitle: string;
  format: DocumentFormat;
  pageNumber?: number;
  chapterId?: string;
  chapterTitle?: string;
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
  quotedText: string;
  noteText: string;
  createdAt: string;
}

export interface ReadingHistoryItem {
  documentId: string;
  lastPage?: number;
  lastChapterId?: string;
  lastChapterTitle?: string;
  progressPercent: number;
  lastOpenedAt: string;
}

export interface ActivityEvent {
  id: string;
  type: 'index' | 'read' | 'bookmark' | 'note' | 'import';
  description: string;
  timestamp: string;
}

export type ThemeMode = 'light' | 'dark';
export type UiFontScale = 'small' | 'medium' | 'large';
export type ReaderTheme = 'light' | 'sepia' | 'dark';
export type ReaderFontFamily = 'serif' | 'sans';

export interface AppSettings {
  theme: ThemeMode;
  language: 'id';
  uiFontScale: UiFontScale;
  readerTheme: ReaderTheme;
  readerFontFamily: ReaderFontFamily;
  readerFontSize: number;
  readerLineHeight: number;
  readerMargin: number;
  libraryRootPath: string;
  databasePath: string;
  parallelWorkers: number;
  batchSize: number;
  autoResume: boolean;
  autoIndexNew: boolean;
}

export interface ReaderTarget {
  documentId: string;
  pageNumber?: number;
  chapterId?: string;
  highlightQuery?: string;
}
