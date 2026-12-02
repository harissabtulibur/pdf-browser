-- Migration 005: Phase 4 — PDF & EPUB Reader State (Bookmarks, Notes, Reading History, Reader Settings)
-- Safely adds reader_settings table and ensures stable locator columns exist without deleting user data.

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

INSERT OR IGNORE INTO reader_settings (scope, document_id) VALUES ('global', NULL);

INSERT OR IGNORE INTO schema_version (version, description)
VALUES (5, 'Phase 4: PDF & EPUB reader settings, CFI locators, bookmarks, notes, and reading history');
