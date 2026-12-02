-- UNIVERSAL OFFLINE LIBRARY — Shared Database Schema (Windows & Android)
-- Database file: library.db
-- Engine: SQLite 3.35+ with FTS5 enabled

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
    total_sections INTEGER NOT NULL DEFAULT 0,
    indexing_status TEXT NOT NULL CHECK (
        indexing_status IN (
            'PENDING',
            'INDEXING',
            'TEXT_AVAILABLE',
            'LIKELY_SCANNED',
            'MIXED_CONTENT',
            'PROTECTED',
            'DRM_PROTECTED',
            'ERROR',
            'MISSING'
        )
    ) DEFAULT 'PENDING',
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
CREATE INDEX IF NOT EXISTS idx_documents_hash ON documents(file_hash);
CREATE INDEX IF NOT EXISTS idx_documents_folder_id ON documents(folder_id);
CREATE INDEX IF NOT EXISTS idx_documents_relative_path ON documents(relative_path);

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

-- 4. pages (PDF page-level extraction tracking)
CREATE TABLE IF NOT EXISTS pages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_number INTEGER NOT NULL,
    extracted_text TEXT NOT NULL DEFAULT '',
    extraction_status TEXT NOT NULL CHECK (
        extraction_status IN ('TEXT_OK', 'NO_TEXT', 'LOW_TEXT', 'ERROR')
    ),
    UNIQUE (document_id, page_number)
);

CREATE INDEX IF NOT EXISTS idx_pages_document_page ON pages(document_id, page_number);

-- 5. content_chunks (unified search chunks for PDF pages and EPUB sections)
CREATE TABLE IF NOT EXISTS content_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_id INTEGER REFERENCES pages(id) ON DELETE CASCADE,
    chapter_id INTEGER REFERENCES chapters(id) ON DELETE CASCADE,
    chunk_text TEXT NOT NULL,
    start_offset INTEGER NOT NULL DEFAULT 0,
    end_offset INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_chunks_document_id ON content_chunks(document_id);
CREATE INDEX IF NOT EXISTS idx_chunks_page_id ON content_chunks(page_id);
CREATE INDEX IF NOT EXISTS idx_chunks_chapter_id ON content_chunks(chapter_id);

-- FTS5 Virtual Table synchronized via external content table (content_chunks)
CREATE VIRTUAL TABLE IF NOT EXISTS content_chunks_fts USING fts5(
    chunk_text,
    content='content_chunks',
    content_rowid='id',
    tokenize='unicode61 remove_diacritics 2'
);

-- Synchronization triggers so content_chunks and content_chunks_fts stay strictly in sync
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

-- 6. bookmarks
CREATE TABLE IF NOT EXISTS bookmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_number INTEGER,
    chapter_id INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
    section_identifier TEXT,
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
