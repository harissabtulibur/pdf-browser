-- UNIVERSAL OFFLINE LIBRARY — Shared Database Schema (Windows & Android)
-- Database file: library.db
-- Engine: SQLite 3.35+ with FTS5 enabled
-- Schema Version: 3 (Phase 2 Addendum: Offline OCR, Indexing Errors, Metadata Fallback FTS5)

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- 10. schema_version
CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER PRIMARY KEY,
    description TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2. folders (nested hierarchical structure without artificial depth limits)
CREATE TABLE IF NOT EXISTS folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
    folder_name TEXT NOT NULL,
    relative_path TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_folders_parent_id ON folders(parent_id);
CREATE INDEX IF NOT EXISTS idx_folders_relative_path ON folders(relative_path);

-- 1. documents
CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    author TEXT,
    format TEXT NOT NULL CHECK (format IN ('PDF', 'EPUB')),
    relative_path TEXT NOT NULL UNIQUE,
    file_hash TEXT NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    total_pages INTEGER NOT NULL DEFAULT 0,
    extracted_pages INTEGER NOT NULL DEFAULT 0,
    ocr_pages INTEGER NOT NULL DEFAULT 0,
    failed_extract_pages INTEGER NOT NULL DEFAULT 0,
    failed_ocr_pages INTEGER NOT NULL DEFAULT 0,
    pending_pages INTEGER NOT NULL DEFAULT 0,
    total_sections INTEGER NOT NULL DEFAULT 0,
    indexing_status TEXT NOT NULL CHECK (
        indexing_status IN (
            'QUEUED',
            'SCANNING',
            'EXTRACTING',
            'OCR_PENDING',
            'OCR_PROCESSING',
            'COMPLETED',
            'PARTIAL',
            'FAILED',
            'PROTECTED',
            'DRM_PROTECTED',
            'MISSING',
            'SKIPPED',
            'PENDING',
            'INDEXING',
            'TEXT_AVAILABLE',
            'LIKELY_SCANNED',
            'MIXED_CONTENT',
            'ERROR'
        )
    ) DEFAULT 'QUEUED',
    job_status TEXT NOT NULL CHECK (
        job_status IN (
            'QUEUED',
            'PROCESSING',
            'COMPLETED',
            'PARTIAL',
            'FAILED',
            'SKIPPED'
        )
    ) DEFAULT 'QUEUED',
    ocr_status TEXT NOT NULL CHECK (
        ocr_status IN (
            'NOT_NEEDED',
            'PENDING',
            'RUNNING',
            'COMPLETED',
            'PARTIAL',
            'FAILED',
            'TESSERACT_MISSING'
        )
    ) DEFAULT 'NOT_NEEDED',
    ocr_config_hash TEXT NOT NULL DEFAULT '',
    needs_review INTEGER NOT NULL DEFAULT 0,
    last_attempt_at TEXT,
    indexing_message TEXT,
    is_duplicate INTEGER NOT NULL DEFAULT 0,
    duplicate_of_path TEXT,
    is_missing INTEGER NOT NULL DEFAULT 0,
    indexed_at TEXT,
    modified_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_documents_format ON documents(format);
CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(indexing_status);
CREATE INDEX IF NOT EXISTS idx_documents_job_status ON documents(job_status);
CREATE INDEX IF NOT EXISTS idx_documents_ocr_status ON documents(ocr_status);
CREATE INDEX IF NOT EXISTS idx_documents_hash ON documents(file_hash);
CREATE INDEX IF NOT EXISTS idx_documents_folder_id ON documents(folder_id);
CREATE INDEX IF NOT EXISTS idx_documents_relative_path ON documents(relative_path);

-- FTS5 Virtual Table for Layer B Metadata Fallback Search (title, author, folder/file path)
CREATE VIRTUAL TABLE IF NOT EXISTS documents_metadata_fts USING fts5(
    title,
    author,
    relative_path,
    content='documents',
    content_rowid='id',
    tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS trg_documents_meta_ai AFTER INSERT ON documents BEGIN
    INSERT INTO documents_metadata_fts(rowid, title, author, relative_path)
    VALUES (new.id, COALESCE(new.title, ''), COALESCE(new.author, ''), COALESCE(new.relative_path, ''));
END;

CREATE TRIGGER IF NOT EXISTS trg_documents_meta_ad AFTER DELETE ON documents BEGIN
    INSERT INTO documents_metadata_fts(documents_metadata_fts, rowid, title, author, relative_path)
    VALUES ('delete', old.id, COALESCE(old.title, ''), COALESCE(old.author, ''), COALESCE(old.relative_path, ''));
END;

CREATE TRIGGER IF NOT EXISTS trg_documents_meta_au AFTER UPDATE ON documents BEGIN
    INSERT INTO documents_metadata_fts(documents_metadata_fts, rowid, title, author, relative_path)
    VALUES ('delete', old.id, COALESCE(old.title, ''), COALESCE(old.author, ''), COALESCE(old.relative_path, ''));
    INSERT INTO documents_metadata_fts(rowid, title, author, relative_path)
    VALUES (new.id, COALESCE(new.title, ''), COALESCE(new.author, ''), COALESCE(new.relative_path, ''));
END;

-- 3. chapters (EPUB structure & nested subchapters)
CREATE TABLE IF NOT EXISTS chapters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    parent_id INTEGER REFERENCES chapters(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    subchapter_title TEXT,
    section_order INTEGER NOT NULL DEFAULT 0,
    start_page INTEGER,
    end_page INTEGER,
    section_identifier TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chapters_document_id ON chapters(document_id, section_order);

-- 4. pages (PDF page-level text extraction + OCR tracking)
CREATE TABLE IF NOT EXISTS pages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_number INTEGER NOT NULL,
    extracted_text TEXT NOT NULL DEFAULT '',
    ocr_text TEXT NOT NULL DEFAULT '',
    extraction_status TEXT NOT NULL CHECK (
        extraction_status IN ('TEXT_OK', 'NO_TEXT', 'LOW_TEXT', 'ERROR')
    ),
    ocr_status TEXT NOT NULL CHECK (
        ocr_status IN ('NONE', 'PENDING', 'PROCESSING', 'DONE', 'COMPLETED', 'FAILED', 'CANCELLED', 'SKIPPED')
    ) DEFAULT 'NONE',
    is_ocr_candidate INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    UNIQUE (document_id, page_number)
);

CREATE INDEX IF NOT EXISTS idx_pages_document_page ON pages(document_id, page_number);

-- 5. content_chunks (unified search chunks for PDF text/OCR pages and EPUB sections)
CREATE TABLE IF NOT EXISTS content_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_id INTEGER REFERENCES pages(id) ON DELETE CASCADE,
    chapter_id INTEGER REFERENCES chapters(id) ON DELETE CASCADE,
    source_type TEXT NOT NULL CHECK (source_type IN ('TEXT', 'OCR')) DEFAULT 'TEXT',
    chunk_text TEXT NOT NULL,
    start_offset INTEGER NOT NULL DEFAULT 0,
    end_offset INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_chunks_document_id ON content_chunks(document_id);
CREATE INDEX IF NOT EXISTS idx_chunks_page_id ON content_chunks(page_id);
CREATE INDEX IF NOT EXISTS idx_chunks_chapter_id ON content_chunks(chapter_id);
CREATE INDEX IF NOT EXISTS idx_chunks_source_type ON content_chunks(source_type);

-- FTS5 Virtual Table synchronized via external content table (content_chunks)
CREATE VIRTUAL TABLE IF NOT EXISTS content_chunks_fts USING fts5(
    chunk_text,
    content='content_chunks',
    content_rowid='id',
    tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS trg_content_chunks_ai AFTER INSERT ON content_chunks BEGIN
    INSERT INTO content_chunks_fts(rowid, chunk_text)
    VALUES (new.id, new.chunk_text);
END;

CREATE TRIGGER IF NOT EXISTS trg_content_chunks_ad AFTER DELETE ON content_chunks BEGIN
    INSERT INTO content_chunks_fts(content_chunks_fts, rowid, chunk_text)
    VALUES ('delete', old.id, old.chunk_text);
END;

CREATE TRIGGER IF NOT EXISTS trg_content_chunks_au AFTER UPDATE ON content_chunks BEGIN
    INSERT INTO content_chunks_fts(content_chunks_fts, rowid, chunk_text)
    VALUES ('delete', old.id, old.chunk_text);
    INSERT INTO content_chunks_fts(rowid, chunk_text)
    VALUES (new.id, new.chunk_text);
END;

-- 11. ocr_jobs (persistent per-page offline OCR queue & checkpoint)
CREATE TABLE IF NOT EXISTS ocr_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    language TEXT NOT NULL DEFAULT 'ind+eng',
    status TEXT NOT NULL CHECK (
        status IN ('PENDING', 'PROCESSING', 'DONE', 'COMPLETED', 'FAILED', 'CANCELLED', 'SKIPPED')
    ) DEFAULT 'PENDING',
    attempt_count INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    started_at TEXT,
    completed_at TEXT,
    updated_at TEXT,
    UNIQUE (document_id, page_id)
);

CREATE INDEX IF NOT EXISTS idx_ocr_jobs_status ON ocr_jobs(status);
CREATE INDEX IF NOT EXISTS idx_ocr_jobs_document_id ON ocr_jobs(document_id);

-- 12. indexing_errors (detailed error diagnostics for unindexed/failed/partial documents)
CREATE TABLE IF NOT EXISTS indexing_errors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_id INTEGER REFERENCES pages(id) ON DELETE CASCADE,
    error_type TEXT NOT NULL,
    error_message TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_indexing_errors_document_id ON indexing_errors(document_id);

-- 6. bookmarks
CREATE TABLE IF NOT EXISTS bookmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_number INTEGER,
    chapter_id INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
    section_identifier TEXT,
    anchor_id TEXT,
    cfi_locator TEXT,
    excerpt TEXT,
    label TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_bookmarks_document_id ON bookmarks(document_id);

-- 7. notes
CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_number INTEGER,
    chapter_id INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
    section_identifier TEXT,
    anchor_id TEXT,
    cfi_locator TEXT,
    quoted_text TEXT,
    note_text TEXT NOT NULL,
    highlight_color TEXT DEFAULT 'amber',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_notes_document_id ON notes(document_id);

-- 8. reading_history
CREATE TABLE IF NOT EXISTS reading_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL UNIQUE REFERENCES documents(id) ON DELETE CASCADE,
    last_page INTEGER,
    last_chapter_id INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
    last_section_identifier TEXT,
    last_anchor_id TEXT,
    last_cfi_locator TEXT,
    last_chapter_title TEXT,
    last_excerpt TEXT,
    scroll_position REAL NOT NULL DEFAULT 0.0,
    progress_percent REAL NOT NULL DEFAULT 0.0,
    last_opened_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 9. settings
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 13. search_history (local search queries only; never stores document content)
CREATE TABLE IF NOT EXISTS search_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    query_text TEXT NOT NULL,
    normalized_query TEXT NOT NULL UNIQUE,
    result_count INTEGER NOT NULL DEFAULT 0,
    search_count INTEGER NOT NULL DEFAULT 1,
    last_searched_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_search_history_last_searched
    ON search_history(last_searched_at DESC);

-- 14. reader_settings (global & per-document EPUB/PDF reading preferences)
CREATE TABLE IF NOT EXISTS reader_settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL UNIQUE DEFAULT 'global',
    document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
    theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'sepia', 'dark')),
    font_family TEXT NOT NULL DEFAULT 'serif' CHECK (font_family IN ('serif', 'sans', 'mono')),
    font_size INTEGER NOT NULL DEFAULT 17,
    line_height REAL NOT NULL DEFAULT 1.7,
    page_margin INTEGER NOT NULL DEFAULT 48,
    reading_width TEXT NOT NULL DEFAULT 'medium' CHECK (reading_width IN ('narrow', 'medium', 'wide')),
    reading_mode TEXT NOT NULL DEFAULT 'scroll' CHECK (reading_mode IN ('scroll', 'paginated')),
    pdf_zoom_mode TEXT NOT NULL DEFAULT 'width' CHECK (pdf_zoom_mode IN ('width', 'page', 'custom')),
    pdf_zoom_percent INTEGER NOT NULL DEFAULT 100,
    pdf_view_mode TEXT NOT NULL DEFAULT 'single' CHECK (pdf_view_mode IN ('single', 'scroll')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_reader_settings_document_id ON reader_settings(document_id);
