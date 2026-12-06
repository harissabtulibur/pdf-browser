"""SQLite FTS5 database manager and versioned migration runner for library.db."""
from __future__ import annotations

import logging
import sqlite3
import sys
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

logger = logging.getLogger("uol.database")

CURRENT_SCHEMA_VERSION = 6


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
        last_err: sqlite3.OperationalError | None = None
        conn: sqlite3.Connection | None = None
        for attempt in range(6):
            try:
                conn = sqlite3.connect(str(self.db_path), timeout=30.0, check_same_thread=False)
                conn.row_factory = sqlite3.Row
                conn.execute("PRAGMA busy_timeout = 30000;")
                conn.execute("PRAGMA foreign_keys = ON;")
                conn.execute("PRAGMA journal_mode = WAL;")
                conn.execute("PRAGMA synchronous = NORMAL;")
                last_err = None
                break
            except sqlite3.OperationalError as exc:
                last_err = exc
                if conn is not None:
                    try:
                        conn.close()
                    except Exception:
                        pass
                    conn = None
                if "locked" not in str(exc).lower() and "busy" not in str(exc).lower():
                    raise
                time.sleep(0.2 * (attempt + 1))

        if conn is None:
            assert last_err is not None
            raise last_err

        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def checkpoint_wal(self, mode: str = "TRUNCATE") -> None:
        """Flush WAL pages back into library.db safely before shutdown or backup."""
        if not self.db_path.exists():
            return
        safe_mode = mode if mode in ("PASSIVE", "FULL", "RESTART", "TRUNCATE") else "PASSIVE"
        try:
            conn = sqlite3.connect(str(self.db_path), timeout=10.0)
            try:
                conn.execute("PRAGMA busy_timeout = 10000;")
                conn.execute(f"PRAGMA wal_checkpoint({safe_mode});")
                conn.commit()
            finally:
                conn.close()
        except sqlite3.Error as exc:
            logger.debug("WAL checkpoint skipped (%s): %s", safe_mode, exc)

    @staticmethod
    def _ensure_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
        existing = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        if column not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition};")

    @staticmethod
    def _table_exists(conn: sqlite3.Connection, table: str) -> bool:
        row = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name=?", (table,)
        ).fetchone()
        return row is not None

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
        if self._table_exists(conn, "chapters"):
            self._ensure_column(conn, "chapters", "subchapter_title", "TEXT")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_documents_job_status ON documents(job_status);")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_relative_path ON documents(relative_path);"
        )

    def _upgrade_to_v3(self, conn: sqlite3.Connection) -> None:
        """Idempotently upgrade v1/v2 schemas to v3 with OCR, error logging, and metadata FTS5."""
        self._upgrade_v1_to_v2_columns(conn)

        # Ensure v3 columns on documents
        self._ensure_column(conn, "documents", "ocr_pages", "INTEGER NOT NULL DEFAULT 0")
        self._ensure_column(conn, "documents", "failed_extract_pages", "INTEGER NOT NULL DEFAULT 0")
        self._ensure_column(conn, "documents", "failed_ocr_pages", "INTEGER NOT NULL DEFAULT 0")
        self._ensure_column(conn, "documents", "pending_pages", "INTEGER NOT NULL DEFAULT 0")
        self._ensure_column(conn, "documents", "ocr_status", "TEXT NOT NULL DEFAULT 'NOT_NEEDED'")
        self._ensure_column(conn, "documents", "ocr_config_hash", "TEXT NOT NULL DEFAULT ''")
        self._ensure_column(conn, "documents", "needs_review", "INTEGER NOT NULL DEFAULT 0")
        self._ensure_column(conn, "documents", "last_attempt_at", "TEXT")

        # Ensure documents table CHECK constraint supports all v3 Addendum statuses
        doc_ddl_row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='documents'"
        ).fetchone()
        doc_ddl = str(doc_ddl_row["sql"]) if doc_ddl_row and doc_ddl_row["sql"] else ""
        if "OCR_PENDING" not in doc_ddl:
            conn.execute("PRAGMA foreign_keys = OFF;")
            conn.executescript(
                """
                DROP TRIGGER IF EXISTS trg_documents_meta_ai;
                DROP TRIGGER IF EXISTS trg_documents_meta_ad;
                DROP TRIGGER IF EXISTS trg_documents_meta_au;
                CREATE TABLE documents_v3_tmp (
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
                            'QUEUED', 'SCANNING', 'EXTRACTING', 'OCR_PENDING', 'OCR_PROCESSING',
                            'COMPLETED', 'PARTIAL', 'FAILED', 'PROTECTED', 'DRM_PROTECTED',
                            'MISSING', 'SKIPPED', 'PENDING', 'INDEXING', 'TEXT_AVAILABLE',
                            'LIKELY_SCANNED', 'MIXED_CONTENT', 'ERROR'
                        )
                    ) DEFAULT 'QUEUED',
                    job_status TEXT NOT NULL CHECK (
                        job_status IN ('QUEUED', 'PROCESSING', 'COMPLETED', 'PARTIAL', 'FAILED', 'SKIPPED')
                    ) DEFAULT 'QUEUED',
                    ocr_status TEXT NOT NULL CHECK (
                        ocr_status IN ('NOT_NEEDED', 'PENDING', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED', 'TESSERACT_MISSING')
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
                INSERT INTO documents_v3_tmp (
                    id, folder_id, title, author, format, relative_path, file_hash, file_size,
                    total_pages, extracted_pages, ocr_pages, failed_extract_pages,
                    failed_ocr_pages, pending_pages, total_sections, indexing_status,
                    job_status, ocr_status, ocr_config_hash, needs_review, last_attempt_at,
                    indexing_message, is_duplicate, duplicate_of_path, is_missing,
                    indexed_at, modified_at
                )
                SELECT
                    id, folder_id, title, author, format, relative_path, file_hash, file_size,
                    total_pages, extracted_pages, ocr_pages, failed_extract_pages,
                    failed_ocr_pages, pending_pages, total_sections, indexing_status,
                    job_status, ocr_status, ocr_config_hash, needs_review, last_attempt_at,
                    indexing_message, is_duplicate, duplicate_of_path, is_missing,
                    indexed_at, modified_at
                FROM documents;
                DROP TABLE documents;
                ALTER TABLE documents_v3_tmp RENAME TO documents;
                CREATE INDEX IF NOT EXISTS idx_documents_format ON documents(format);
                CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(indexing_status);
                CREATE INDEX IF NOT EXISTS idx_documents_job_status ON documents(job_status);
                CREATE INDEX IF NOT EXISTS idx_documents_ocr_status ON documents(ocr_status);
                CREATE INDEX IF NOT EXISTS idx_documents_hash ON documents(file_hash);
                CREATE INDEX IF NOT EXISTS idx_documents_folder_id ON documents(folder_id);
                CREATE INDEX IF NOT EXISTS idx_documents_relative_path ON documents(relative_path);
                """
            )
            conn.execute("PRAGMA foreign_keys = ON;")

        # Ensure pages table exists & has v3 columns
        if not self._table_exists(conn, "pages"):
            conn.executescript(
                """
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
                        ocr_status IN ('NONE', 'PENDING', 'DONE', 'FAILED', 'SKIPPED')
                    ) DEFAULT 'NONE',
                    is_ocr_candidate INTEGER NOT NULL DEFAULT 0,
                    error_message TEXT,
                    UNIQUE (document_id, page_number)
                );
                CREATE INDEX IF NOT EXISTS idx_pages_document_page ON pages(document_id, page_number);
                """
            )
        else:
            self._ensure_column(conn, "pages", "ocr_text", "TEXT NOT NULL DEFAULT ''")
            self._ensure_column(conn, "pages", "ocr_status", "TEXT NOT NULL DEFAULT 'NONE'")
            self._ensure_column(conn, "pages", "is_ocr_candidate", "INTEGER NOT NULL DEFAULT 0")
            self._ensure_column(conn, "pages", "error_message", "TEXT")

        # Ensure content_chunks & FTS5 exist (especially when upgrading a minimal v1 DB)
        if not self._table_exists(conn, "content_chunks"):
            conn.executescript(
                """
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
                CREATE VIRTUAL TABLE IF NOT EXISTS content_chunks_fts USING fts5(
                    chunk_text,
                    content='content_chunks',
                    content_rowid='id',
                    tokenize='unicode61 remove_diacritics 2'
                );
                CREATE TRIGGER IF NOT EXISTS trg_content_chunks_ai AFTER INSERT ON content_chunks BEGIN
                    INSERT INTO content_chunks_fts(rowid, chunk_text) VALUES (new.id, new.chunk_text);
                END;
                CREATE TRIGGER IF NOT EXISTS trg_content_chunks_ad AFTER DELETE ON content_chunks BEGIN
                    INSERT INTO content_chunks_fts(content_chunks_fts, rowid, chunk_text) VALUES ('delete', old.id, old.chunk_text);
                END;
                CREATE TRIGGER IF NOT EXISTS trg_content_chunks_au AFTER UPDATE ON content_chunks BEGIN
                    INSERT INTO content_chunks_fts(content_chunks_fts, rowid, chunk_text) VALUES ('delete', old.id, old.chunk_text);
                    INSERT INTO content_chunks_fts(rowid, chunk_text) VALUES (new.id, new.chunk_text);
                END;
                """
            )
        else:
            self._ensure_column(conn, "content_chunks", "source_type", "TEXT NOT NULL DEFAULT 'TEXT'")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_chunks_source_type ON content_chunks(source_type);")

        # Ensure metadata fallback FTS5 table + triggers + initial backfill
        meta_fts_existed = self._table_exists(conn, "documents_metadata_fts")
        conn.executescript(
            """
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
            """
        )
        if not meta_fts_existed:
            conn.execute("INSERT INTO documents_metadata_fts(documents_metadata_fts) VALUES('rebuild');")

    def _upgrade_to_v4(self, conn: sqlite3.Connection) -> None:
        """Idempotently add Phase 3 search_history table without altering existing library data."""
        conn.executescript(
            """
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
            """
        )

    def _upgrade_to_v5(self, conn: sqlite3.Connection) -> None:
        """Idempotently add Phase 4 reader columns and reader_settings without touching user data."""
        if self._table_exists(conn, "bookmarks"):
            self._ensure_column(conn, "bookmarks", "section_identifier", "TEXT")
            self._ensure_column(conn, "bookmarks", "anchor_id", "TEXT")
            self._ensure_column(conn, "bookmarks", "cfi_locator", "TEXT")
            self._ensure_column(conn, "bookmarks", "excerpt", "TEXT")

        if self._table_exists(conn, "notes"):
            self._ensure_column(conn, "notes", "section_identifier", "TEXT")
            self._ensure_column(conn, "notes", "anchor_id", "TEXT")
            self._ensure_column(conn, "notes", "cfi_locator", "TEXT")
            self._ensure_column(conn, "notes", "highlight_color", "TEXT DEFAULT 'amber'")

        if self._table_exists(conn, "reading_history"):
            self._ensure_column(conn, "reading_history", "last_section_identifier", "TEXT")
            self._ensure_column(conn, "reading_history", "last_anchor_id", "TEXT")
            self._ensure_column(conn, "reading_history", "last_cfi_locator", "TEXT")
            self._ensure_column(conn, "reading_history", "last_chapter_title", "TEXT")
            self._ensure_column(conn, "reading_history", "last_excerpt", "TEXT")
            self._ensure_column(conn, "reading_history", "scroll_position", "REAL NOT NULL DEFAULT 0.0")

        conn.executescript(
            """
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
            """
        )

    def _upgrade_to_v6(self, conn: sqlite3.Connection) -> None:
        """Idempotently expand pages.ocr_status and ocr_jobs.status CHECK constraints without touching user data."""
        if self._table_exists(conn, "pages"):
            pages_ddl_row = conn.execute(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name='pages'"
            ).fetchone()
            pages_ddl = str(pages_ddl_row["sql"]) if pages_ddl_row and pages_ddl_row["sql"] else ""
            if "'CANCELLED'" not in pages_ddl or "'PROCESSING'" not in pages_ddl:
                conn.execute("PRAGMA foreign_keys = OFF;")
                conn.executescript(
                    """
                    CREATE TABLE pages_v6_tmp (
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
                    INSERT INTO pages_v6_tmp (
                        id, document_id, page_number, extracted_text, ocr_text,
                        extraction_status, ocr_status, is_ocr_candidate, error_message
                    )
                    SELECT
                        id, document_id, page_number, extracted_text, ocr_text,
                        extraction_status, ocr_status, is_ocr_candidate, error_message
                    FROM pages;
                    DROP TABLE pages;
                    ALTER TABLE pages_v6_tmp RENAME TO pages;
                    CREATE INDEX IF NOT EXISTS idx_pages_document_page ON pages(document_id, page_number);
                    """
                )
                conn.execute("PRAGMA foreign_keys = ON;")

        if self._table_exists(conn, "ocr_jobs"):
            self._ensure_column(conn, "ocr_jobs", "attempt_count", "INTEGER NOT NULL DEFAULT 0")
            self._ensure_column(conn, "ocr_jobs", "updated_at", "TEXT")
            jobs_ddl_row = conn.execute(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name='ocr_jobs'"
            ).fetchone()
            jobs_ddl = str(jobs_ddl_row["sql"]) if jobs_ddl_row and jobs_ddl_row["sql"] else ""
            if "'CANCELLED'" not in jobs_ddl or "'COMPLETED'" not in jobs_ddl:
                conn.execute("PRAGMA foreign_keys = OFF;")
                conn.executescript(
                    """
                    CREATE TABLE ocr_jobs_v6_tmp (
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
                    INSERT INTO ocr_jobs_v6_tmp (
                        id, document_id, page_id, language, status,
                        attempt_count, error_message, started_at, completed_at, updated_at
                    )
                    SELECT
                        id, document_id, page_id, language, status,
                        COALESCE(attempt_count, 0), error_message, started_at, completed_at, updated_at
                    FROM ocr_jobs;
                    DROP TABLE ocr_jobs;
                    ALTER TABLE ocr_jobs_v6_tmp RENAME TO ocr_jobs;
                    CREATE INDEX IF NOT EXISTS idx_ocr_jobs_status ON ocr_jobs(status);
                    CREATE INDEX IF NOT EXISTS idx_ocr_jobs_document_id ON ocr_jobs(document_id);
                    """
                )
                conn.execute("PRAGMA foreign_keys = ON;")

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
                self._upgrade_to_v3(conn)
                self._upgrade_to_v4(conn)
                self._upgrade_to_v5(conn)
                self._upgrade_to_v6(conn)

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
                            elif ver_num == 3:
                                self._upgrade_to_v3(conn)
                            elif ver_num == 4:
                                self._upgrade_to_v4(conn)
                            elif ver_num == 5:
                                self._upgrade_to_v5(conn)
                            elif ver_num == 6:
                                self._upgrade_to_v6(conn)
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
            conn.execute("INSERT INTO documents_metadata_fts(documents_metadata_fts) VALUES('optimize');")
            conn.commit()
            conn.execute("VACUUM;")

    def rebuild_fts_indexes(self) -> dict[str, int]:
        """Safely rebuild FTS5 virtual tables from existing content_chunks and documents without losing user data."""
        with self.connect() as conn:
            conn.execute("INSERT INTO content_chunks_fts(content_chunks_fts) VALUES('rebuild');")
            conn.execute("INSERT INTO documents_metadata_fts(documents_metadata_fts) VALUES('rebuild');")
            content_count = int(conn.execute("SELECT COUNT(*) AS c FROM content_chunks_fts").fetchone()["c"])
            meta_count = int(conn.execute("SELECT COUNT(*) AS c FROM documents_metadata_fts").fetchone()["c"])
            return {
                "content_fts_count": content_count,
                "metadata_fts_count": meta_count,
            }

    def backup_to(self, dest_db_path: str | Path, journal_mode: str = "DELETE") -> Path:
        """Create a self-contained consistent SQLite backup of library.db safe under WAL mode."""
        dest = Path(dest_db_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists():
            dest.unlink()

        src_conn = sqlite3.connect(str(self.db_path), timeout=30.0)
        dest_conn = sqlite3.connect(str(dest), timeout=30.0)
        try:
            dest_conn.execute("PRAGMA synchronous = OFF;")
            dest_conn.execute("PRAGMA temp_store = MEMORY;")
            src_conn.execute("PRAGMA wal_checkpoint(PASSIVE);")
            src_conn.backup(dest_conn)
            dest_conn.commit()
            if journal_mode in ("DELETE", "WAL"):
                dest_conn.execute(f"PRAGMA journal_mode = {journal_mode};")
                dest_conn.commit()
        finally:
            dest_conn.close()
            src_conn.close()
        return dest

    def restore_from(self, src_db_path: str | Path) -> int:
        """Atomically replace active library.db contents from a validated source SQLite file."""
        src = Path(src_db_path)
        if not src.is_file():
            raise FileNotFoundError(f"Database sumber tidak ditemukan: {src}")

        src_conn = sqlite3.connect(str(src), timeout=30.0)
        dest_conn = sqlite3.connect(str(self.db_path), timeout=30.0)
        try:
            src_conn.execute("PRAGMA wal_checkpoint(PASSIVE);")
            src_conn.backup(dest_conn)
            dest_conn.commit()
            dest_conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
            dest_conn.commit()
        finally:
            dest_conn.close()
            src_conn.close()
        return self.initialize()

    def reset_database(self) -> int:
        """Wipe all tables/FTS5 indexes inside library.db and recreate fresh v4 schema safely."""
        with self.connect() as conn:
            conn.execute("PRAGMA foreign_keys = OFF;")
            triggers = [
                row["name"]
                for row in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'trigger'"
                ).fetchall()
            ]
            for trig in triggers:
                safe_name = str(trig).replace('"', '""')
                conn.execute(f'DROP TRIGGER IF EXISTS "{safe_name}";')

            views = [
                row["name"]
                for row in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'view'"
                ).fetchall()
            ]
            for view in views:
                safe_name = str(view).replace('"', '""')
                conn.execute(f'DROP VIEW IF EXISTS "{safe_name}";')

            # Drop FTS5 virtual tables first so SQLite removes their shadow tables cleanly
            for fts_table in ("content_chunks_fts", "documents_metadata_fts"):
                conn.execute(f"DROP TABLE IF EXISTS {fts_table};")

            tables = [
                row["name"]
                for row in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
                ).fetchall()
            ]
            for tbl in tables:
                safe_name = str(tbl).replace('"', '""')
                conn.execute(f'DROP TABLE IF EXISTS "{safe_name}";')

            conn.commit()
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
            conn.commit()
            conn.execute("VACUUM;")

        return self.initialize()

