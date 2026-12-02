-- Migration 003: Phase 2 Addendum — Offline OCR, Indexing Errors, Page Breakdown, and Metadata Fallback FTS5
-- Safely upgrades v1/v2 databases without losing existing library data.

CREATE TABLE IF NOT EXISTS ocr_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    language TEXT NOT NULL DEFAULT 'ind+eng',
    status TEXT NOT NULL CHECK (
        status IN ('PENDING', 'PROCESSING', 'DONE', 'FAILED', 'SKIPPED')
    ) DEFAULT 'PENDING',
    error_message TEXT,
    started_at TEXT,
    completed_at TEXT,
    UNIQUE (document_id, page_id)
);

CREATE INDEX IF NOT EXISTS idx_ocr_jobs_status ON ocr_jobs(status);
CREATE INDEX IF NOT EXISTS idx_ocr_jobs_document_id ON ocr_jobs(document_id);

CREATE TABLE IF NOT EXISTS indexing_errors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_id INTEGER REFERENCES pages(id) ON DELETE CASCADE,
    error_type TEXT NOT NULL,
    error_message TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_indexing_errors_document_id ON indexing_errors(document_id);

INSERT OR IGNORE INTO settings (key, value) VALUES
    ('ocr_enabled', '1'),
    ('ocr_language', 'ind+eng'),
    ('ocr_dpi', '200'),
    ('ocr_parallel_workers', '1'),
    ('ocr_auto', '1'),
    ('ocr_retry_failed', '1'),
    ('ocr_max_memory_mb', '1024');

INSERT OR IGNORE INTO schema_version (version, description)
VALUES (3, 'Phase 2 Addendum: offline OCR queue, page/OCR counters, indexing_errors, source_type, documents_metadata_fts');
