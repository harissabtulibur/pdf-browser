-- Migration 006: Phase 7 — Per-page OCR checkpoints, safe pause/cancel/recovery states
-- Table constraint expansion & column upgrades are applied idempotently in LibraryDatabase._upgrade_to_v6.

INSERT OR IGNORE INTO schema_version (version, description)
VALUES (
    6,
    'Phase 7: per-page OCR checkpoints (PROCESSING, COMPLETED, CANCELLED) and safe crash recovery'
);
