"""SQLite FTS5 database manager and versioned migration runner for library.db."""
from __future__ import annotations

import logging
import sqlite3
import sys
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

logger = logging.getLogger("uol.database")

CURRENT_SCHEMA_VERSION = 2


def _resolve_default_schema_dir() -> Path:
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidate = Path(meipass) / "database"
        if candidate.exists():
            return candidate
    if getattr(sys, "frozen", False):
        exe_candidate = Path(sys.executable).resolve().parent.parent / "database"
        if exe_candidate.exists():
            return exe_candidate
    return Path(__file__).resolve().parent.parent / "database"


class LibraryDatabase:
    """Thread-safe connection factory and migration manager for library.db."""

    def __init__(self, db_path: str | Path, schema_dir: str | Path | None = None) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        if schema_dir is None:
            self.schema_dir = _resolve_default_schema_dir()
        else:
            self.schema_dir = Path(schema_dir)

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA synchronous = NORMAL;")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    @staticmethod
    def _ensure_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
        existing = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        if column not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition};")

    def _upgrade_v1_to_v2_columns(self, conn: sqlite3.Connection) -> None:
        """Idempotently add Phase 2 columns when opening a pre-existing v1 library.db."""
        self._ensure_column(
            conn,
            "documents",
            "job_status",
            "TEXT NOT NULL DEFAULT 'COMPLETED'",
        )
        self._ensure_column(conn, "documents", "is_duplicate", "INTEGER NOT NULL DEFAULT 0")
        self._ensure_column(conn, "documents", "duplicate_of_path", "TEXT")
        self._ensure_column(conn, "chapters", "subchapter_title", "TEXT")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_documents_job_status ON documents(job_status);")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_relative_path ON documents(relative_path);"
        )

    def initialize(self) -> int:
        """Open existing library.db (or create if absent) and apply pending migrations."""
        schema_file = self.schema_dir / "schema.sql"
        if not schema_file.exists():
            raise FileNotFoundError(f"Schema file not found: {schema_file}")

        with self.connect() as conn:
            has_schema_table = conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='schema_version'"
            ).fetchone()

            if not has_schema_table:
                conn.executescript(schema_file.read_text(encoding="utf-8"))
            else:
                # Existing DB: verify Phase 2 columns exist before running SQL migrations
                self._upgrade_v1_to_v2_columns(conn)

            applied_versions = {
                row["version"]
                for row in conn.execute("SELECT version FROM schema_version").fetchall()
            }

            migrations_dir = self.schema_dir / "migrations"
            if migrations_dir.exists():
                for migration_file in sorted(migrations_dir.glob("*.sql")):
                    version_prefix = migration_file.name.split("_", 1)[0]
                    if version_prefix.isdigit():
                        ver_num = int(version_prefix)
                        if ver_num not in applied_versions:
                            logger.info("Applying database migration: %s", migration_file.name)
                            if ver_num == 2:
                                self._upgrade_v1_to_v2_columns(conn)
                            conn.executescript(migration_file.read_text(encoding="utf-8"))

            row = conn.execute("SELECT COALESCE(MAX(version), 0) AS ver FROM schema_version").fetchone()
            return int(row["ver"]) if row else 0

    def get_setting(self, key: str, default: str = "") -> str:
        with self.connect() as conn:
            row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
            return str(row["value"]) if row else default

    def set_setting(self, key: str, value: str) -> None:
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO settings (key, value, updated_at)
                VALUES (?, ?, datetime('now'))
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
                """,
                (key, value),
            )

    def optimize(self) -> None:
        """Rebuild FTS5 index optimization and compact free pages."""
        with self.connect() as conn:
            conn.execute("INSERT INTO content_chunks_fts(content_chunks_fts) VALUES('optimize');")
            conn.execute("VACUUM;")
