-- Migration 001: Initial schema for Universal Offline Library
-- Compatible with SQLite 3.35+ (Windows PyMuPDF/Python & Android SQLite FTS5)

BEGIN TRANSACTION;

INSERT OR IGNORE INTO schema_version (version, description)
VALUES (1, 'Initial schema: documents, folders, chapters, pages, content_chunks, FTS5, bookmarks, notes, reading_history, settings');

INSERT OR IGNORE INTO settings (key, value) VALUES
    ('theme', 'light'),
    ('language', 'id'),
    ('ui_font_size', 'medium'),
    ('reader_theme', 'paper'),
    ('reader_font_size', '17'),
    ('indexer_batch_size', '10'),
    ('indexer_workers', '2'),
    ('auto_resume_indexing', 'true');

COMMIT;
