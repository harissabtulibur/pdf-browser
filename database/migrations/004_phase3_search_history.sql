-- Migration 004: Phase 3 — Local Search History & Non-Destructive Search Optimization
-- Safely adds search_history table without altering existing library data.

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

INSERT OR IGNORE INTO schema_version (version, description)
VALUES (4, 'Phase 3: local search_history table for offline search engine');
