-- Migration 002: Phase 2 indexing job states, duplicate tracking, and subchapter metadata
-- Safely upgrades v1 databases without recreating library.db.

-- Note: backend/database.py runs schema-aware column checks for ALTER TABLE compatibility,
-- and applies this migration inside a transaction.

INSERT OR IGNORE INTO settings (key, value) VALUES
    ('chunk_size_chars', '1200'),
    ('indexer_workers', '1'),
    ('active_library_root', '');

INSERT OR IGNORE INTO schema_version (version, description)
VALUES (2, 'Phase 2: job_status queue tracking, duplicate file tracking, subchapter_title, chunk_size setting');
