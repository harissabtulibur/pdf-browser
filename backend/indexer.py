"""Incremental batch indexer with pause, resume, cancel, retry, and per-document commits."""
from __future__ import annotations

import logging
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from database import LibraryDatabase
from epub_parser import extract_epub
from models.schemas import (
    DocumentFormat,
    IndexingProgress,
    IndexingStatus,
    JobStatus,
    ScannedFile,
)
from pdf_parser import extract_pdf
from scanner import scan_and_diff, scan_library_folder

logger = logging.getLogger("uol.indexer")


def chunk_text(text: str, max_chars: int = 1200) -> list[tuple[int, int, str]]:
    """Split text into bounded chunks at word boundaries with exact start/end offsets."""
    if not text or max_chars <= 0:
        return []
    chunks: list[tuple[int, int, str]] = []
    start = 0
    length = len(text)

    while start < length:
        while start < length and text[start].isspace():
            start += 1
        if start >= length:
            break

        end = min(start + max_chars, length)
        if end < length and not text[end].isspace():
            split_at = text.rfind(" ", start, end)
            if split_at == -1:
                split_at = text.rfind("\n", start, end)
            if split_at > start:
                end = split_at

        while end > start and text[end - 1].isspace():
            end -= 1

        if end > start:
            chunks.append((start, end, text[start:end]))
        start = end + 1 if end < length else length

    return chunks


class LibraryIndexer:
    """Indexes PDF and EPUB documents incrementally without holding collections in RAM."""

    def __init__(self, db: LibraryDatabase, chunk_size: int = 1200) -> None:
        self.db = db
        self.chunk_size = chunk_size
        self._lock = threading.Lock()
        self._pause_event = threading.Event()
        self._pause_event.set()  # set = running (not paused)
        self._cancel_requested = False
        self._worker_thread: threading.Thread | None = None
        self._start_time: float | None = None
        self._active_root: Path | None = None
        self.progress = IndexingProgress()

    def _update_progress(self, **kwargs: object) -> IndexingProgress:
        with self._lock:
            for key, value in kwargs.items():
                setattr(self.progress, key, value)
            if self._start_time is not None and self.progress.state in ("running", "paused"):
                self.progress.elapsed_seconds = round(time.monotonic() - self._start_time, 2)
            total = self.progress.total_files
            if total > 0:
                self.progress.progress_percent = min(
                    100, round((self.progress.processed_files / total) * 100)
                )
            else:
                self.progress.progress_percent = 100 if self.progress.state == "completed" else 0
            return IndexingProgress(
                state=self.progress.state,
                total_files=self.progress.total_files,
                total_pdf=self.progress.total_pdf,
                total_epub=self.progress.total_epub,
                processed_files=self.progress.processed_files,
                succeeded=self.progress.succeeded,
                failed=self.progress.failed,
                unindexed=self.progress.unindexed,
                skipped=self.progress.skipped,
                current_document=self.progress.current_document,
                progress_percent=self.progress.progress_percent,
                elapsed_seconds=self.progress.elapsed_seconds,
                duplicate_count=self.progress.duplicate_count,
                new_count=self.progress.new_count,
                changed_count=self.progress.changed_count,
                missing_count=self.progress.missing_count,
                errors=list(self.progress.errors),
            )

    def get_progress(self) -> IndexingProgress:
        return self._update_progress()

    def request_pause(self) -> IndexingProgress:
        self._pause_event.clear()
        if self.progress.state == "running":
            return self._update_progress(state="paused")
        return self.get_progress()

    def request_resume(self) -> IndexingProgress:
        self._pause_event.set()
        if self.progress.state == "paused":
            return self._update_progress(state="running")
        if self._worker_thread is None or not self._worker_thread.is_alive():
            root_str = self.db.get_setting("active_library_root", "")
            if root_str and Path(root_str).is_dir():
                return self.start_async(root_str, resume_only=True)
        return self.get_progress()

    def request_cancel(self) -> IndexingProgress:
        self._cancel_requested = True
        self._pause_event.set()
        if self.progress.state in ("running", "paused"):
            return self._update_progress(state="cancelled")
        return self.get_progress()

    def start_async(
        self,
        root_folder: str | Path,
        resume_only: bool = False,
        retry_failed_only: bool = False,
    ) -> IndexingProgress:
        with self._lock:
            if self._worker_thread and self._worker_thread.is_alive():
                return self.progress
            self._cancel_requested = False
            self._pause_event.set()
            self._active_root = Path(root_folder)
            self._start_time = time.monotonic()
            self.progress = IndexingProgress(state="running")

        def _runner() -> None:
            try:
                self.index_folder(
                    root_folder,
                    resume_only=resume_only,
                    retry_failed_only=retry_failed_only,
                )
            except Exception as exc:
                logger.exception("Kesalahan fatal pada thread indexing")
                self._update_progress(
                    state="error",
                    errors=[*self.progress.errors, str(exc)],
                )

        self._worker_thread = threading.Thread(target=_runner, name="uol-indexer", daemon=True)
        self._worker_thread.start()
        return self.get_progress()

    def retry_failed_async(self, root_folder: str | Path | None = None) -> IndexingProgress:
        target = root_folder or self.db.get_setting("active_library_root", "")
        if not target or not Path(target).is_dir():
            return self._update_progress(
                state="error",
                errors=["Folder perpustakaan utama belum dipilih atau tidak ditemukan."],
            )
        return self.start_async(target, retry_failed_only=True)

    def _ensure_folder(self, conn, folder_rel_path: str) -> int | None:
        if not folder_rel_path:
            return None
        parts = [p for p in folder_rel_path.split("/") if p]
        parent_id: int | None = None
        acc: list[str] = []
        for part in parts:
            acc.append(part)
            rel = "/".join(acc)
            row = conn.execute(
                "SELECT id FROM folders WHERE relative_path = ?", (rel,)
            ).fetchone()
            if row:
                parent_id = int(row["id"])
            else:
                cur = conn.execute(
                    "INSERT INTO folders (parent_id, folder_name, relative_path) VALUES (?, ?, ?)",
                    (parent_id, part, rel),
                )
                parent_id = int(cur.lastrowid)
        return parent_id

    def _stage_queued_files(
        self,
        root_folder: Path,
        scanned_files: list[ScannedFile],
        retry_failed_only: bool,
    ) -> list[ScannedFile]:
        """Register QUEUED rows in library.db so sudden termination can resume reliably."""
        work_queue: list[ScannedFile] = []
        skipped_count = 0

        with self.db.connect() as conn:
            for item in scanned_files:
                folder_id = self._ensure_folder(conn, item.folder_relative_path)
                existing = conn.execute(
                    """
                    SELECT id, file_hash, file_size, indexing_status, job_status
                    FROM documents
                    WHERE relative_path = ?
                    """,
                    (item.relative_path,),
                ).fetchone()

                if existing is None:
                    if retry_failed_only:
                        continue
                    conn.execute(
                        """
                        INSERT INTO documents (
                            folder_id, title, author, format, relative_path, file_hash, file_size,
                            indexing_status, job_status, indexing_message, is_duplicate,
                            duplicate_of_path, is_missing, modified_at
                        ) VALUES (?, ?, NULL, ?, ?, ?, ?, 'PENDING', 'QUEUED', 'Menunggu indexing', ?, ?, 0, ?)
                        """,
                        (
                            folder_id,
                            Path(item.file_name).stem,
                            item.format.value,
                            item.relative_path,
                            item.file_hash,
                            item.file_size,
                            1 if item.is_duplicate else 0,
                            item.duplicate_of_path,
                            item.modified_at,
                        ),
                    )
                    work_queue.append(item)
                else:
                    needs_reprocess = (
                        existing["file_hash"] != item.file_hash
                        or existing["file_size"] != item.file_size
                        or existing["job_status"] in ("QUEUED", "PROCESSING")
                        or (retry_failed_only and existing["job_status"] == "FAILED")
                    )
                    if needs_reprocess:
                        conn.execute(
                            """
                            UPDATE documents
                            SET folder_id=?, job_status='QUEUED', is_duplicate=?,
                                duplicate_of_path=?, is_missing=0
                            WHERE id=?
                            """,
                            (
                                folder_id,
                                1 if item.is_duplicate else 0,
                                item.duplicate_of_path,
                                existing["id"],
                            ),
                        )
                        work_queue.append(item)
                    else:
                        conn.execute(
                            """
                            UPDATE documents
                            SET is_missing=0, is_duplicate=?, duplicate_of_path=?
                            WHERE id=?
                            """,
                            (
                                1 if item.is_duplicate else 0,
                                item.duplicate_of_path,
                                existing["id"],
                            ),
                        )
                        skipped_count += 1

        self._update_progress(skipped=skipped_count)
        return work_queue

    def index_folder(
        self,
        root_folder: str | Path,
        on_progress: Callable[[IndexingProgress], None] | None = None,
        resume_only: bool = False,
        retry_failed_only: bool = False,
    ) -> IndexingProgress:
        root = Path(root_folder)
        self.db.set_setting("active_library_root", str(root.resolve()))
        if self._start_time is None:
            self._start_time = time.monotonic()

        diff = scan_and_diff(root, self.db)
        scanned = list(scan_library_folder(root))
        seen_paths = {item.relative_path for item in scanned}
        self._mark_missing_documents(seen_paths)

        self._update_progress(
            state="running",
            total_files=diff.total_files,
            total_pdf=diff.total_pdf,
            total_epub=diff.total_epub,
            duplicate_count=len(diff.duplicate_files),
            new_count=len(diff.new_files),
            changed_count=len(diff.changed_files),
            missing_count=len(diff.missing_paths),
            processed_files=0,
            succeeded=0,
            failed=0,
            unindexed=0,
            errors=[],
        )

        work_queue = self._stage_queued_files(root, scanned, retry_failed_only=retry_failed_only)
        already_done = max(0, len(scanned) - len(work_queue))
        self._update_progress(
            processed_files=already_done if not resume_only else already_done,
            succeeded=already_done,
        )

        for item in work_queue:
            self._pause_event.wait()
            if self._cancel_requested:
                self._update_progress(state="cancelled", current_document="")
                return self.get_progress()

            self._update_progress(current_document=item.relative_path)
            if on_progress:
                on_progress(self.get_progress())

            try:
                status, job_status = self._index_single_file(item)
                if job_status == JobStatus.FAILED:
                    self._update_progress(
                        failed=self.progress.failed + 1,
                        unindexed=self.progress.unindexed + 1,
                    )
                elif status in (IndexingStatus.LIKELY_SCANNED, IndexingStatus.MIXED_CONTENT):
                    self._update_progress(
                        succeeded=self.progress.succeeded + 1,
                        unindexed=self.progress.unindexed + 1,
                    )
                else:
                    self._update_progress(succeeded=self.progress.succeeded + 1)
            except Exception as exc:
                logger.exception("Kesalahan memproses %s", item.relative_path)
                self._mark_document_failed(item.relative_path, str(exc))
                self._update_progress(
                    failed=self.progress.failed + 1,
                    unindexed=self.progress.unindexed + 1,
                    errors=[*self.progress.errors, f"{item.relative_path}: {exc}"],
                )

            self._update_progress(processed_files=self.progress.processed_files + 1)
            if on_progress:
                on_progress(self.get_progress())

        final_state = "cancelled" if self._cancel_requested else "completed"
        elapsed = round(time.monotonic() - self._start_time, 2) if self._start_time else 0.0
        self._update_progress(
            state=final_state,
            current_document="",
            elapsed_seconds=elapsed,
        )
        return self.get_progress()

    def _mark_document_failed(self, relative_path: str, reason: str) -> None:
        with self.db.connect() as conn:
            conn.execute(
                """
                UPDATE documents
                SET indexing_status = 'ERROR', job_status = 'FAILED', indexing_message = ?
                WHERE relative_path = ?
                """,
                (reason, relative_path),
            )

    def _index_single_file(self, item: ScannedFile) -> tuple[IndexingStatus, JobStatus]:
        # Mark PROCESSING first so an interrupted run can detect incomplete docs
        with self.db.connect() as conn:
            conn.execute(
                "UPDATE documents SET job_status = 'PROCESSING', indexing_status = 'INDEXING' WHERE relative_path = ?",
                (item.relative_path,),
            )

        if item.format == DocumentFormat.PDF:
            report_pdf = extract_pdf(item.absolute_path)
            total_pages = report_pdf.total_pages
            extracted_pages = report_pdf.extracted_pages
            total_sections = 0
            title, author = report_pdf.title, report_pdf.author
            status, message = report_pdf.status, report_pdf.message
            pages_data = report_pdf.pages
            chapters_data = []
        else:
            report_epub = extract_epub(item.absolute_path)
            total_pages = 0
            extracted_pages = 0
            total_sections = report_epub.total_sections
            title, author = report_epub.title, report_epub.author
            status, message = report_epub.status, report_epub.message
            pages_data = []
            chapters_data = report_epub.chapters

        if status in (IndexingStatus.ERROR, IndexingStatus.PROTECTED, IndexingStatus.DRM_PROTECTED):
            job_status = JobStatus.FAILED
        elif status == IndexingStatus.MIXED_CONTENT:
            job_status = JobStatus.PARTIAL
        else:
            job_status = JobStatus.COMPLETED

        now_iso = datetime.now(timezone.utc).isoformat()
        with self.db.connect() as conn:
            folder_id = self._ensure_folder(conn, item.folder_relative_path)
            existing = conn.execute(
                "SELECT id FROM documents WHERE relative_path = ?",
                (item.relative_path,),
            ).fetchone()

            if existing:
                doc_id = int(existing["id"])
                conn.execute("DELETE FROM content_chunks WHERE document_id = ?", (doc_id,))
                conn.execute("DELETE FROM pages WHERE document_id = ?", (doc_id,))
                conn.execute("DELETE FROM chapters WHERE document_id = ?", (doc_id,))
                conn.execute(
                    """
                    UPDATE documents
                    SET folder_id=?, title=?, author=?, file_hash=?, file_size=?,
                        total_pages=?, extracted_pages=?, total_sections=?,
                        indexing_status=?, job_status=?, indexing_message=?,
                        is_duplicate=?, duplicate_of_path=?, is_missing=0,
                        indexed_at=?, modified_at=?
                    WHERE id=?
                    """,
                    (
                        folder_id, title, author, item.file_hash, item.file_size,
                        total_pages, extracted_pages, total_sections,
                        status.value, job_status.value, message,
                        1 if item.is_duplicate else 0, item.duplicate_of_path,
                        now_iso, item.modified_at, doc_id,
                    ),
                )
            else:
                cur = conn.execute(
                    """
                    INSERT INTO documents (
                        folder_id, title, author, format, relative_path, file_hash, file_size,
                        total_pages, extracted_pages, total_sections, indexing_status, job_status,
                        indexing_message, is_duplicate, duplicate_of_path, is_missing,
                        indexed_at, modified_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
                    """,
                    (
                        folder_id, title, author, item.format.value, item.relative_path,
                        item.file_hash, item.file_size, total_pages, extracted_pages,
                        total_sections, status.value, job_status.value, message,
                        1 if item.is_duplicate else 0, item.duplicate_of_path,
                        now_iso, item.modified_at,
                    ),
                )
                doc_id = int(cur.lastrowid)

            if item.format == DocumentFormat.PDF:
                for page in pages_data:
                    p_cur = conn.execute(
                        """
                        INSERT INTO pages (document_id, page_number, extracted_text, extraction_status)
                        VALUES (?, ?, ?, ?)
                        """,
                        (doc_id, page.page_number, page.extracted_text, page.extraction_status),
                    )
                    page_id = int(p_cur.lastrowid)
                    for start_off, end_off, snippet in chunk_text(page.extracted_text, self.chunk_size):
                        conn.execute(
                            """
                            INSERT INTO content_chunks (document_id, page_id, chunk_text, start_offset, end_offset)
                            VALUES (?, ?, ?, ?, ?)
                            """,
                            (doc_id, page_id, snippet, start_off, end_off),
                        )
            else:
                for chap in chapters_data:
                    c_cur = conn.execute(
                        """
                        INSERT INTO chapters (
                            document_id, title, subchapter_title, section_order, section_identifier
                        ) VALUES (?, ?, ?, ?, ?)
                        """,
                        (
                            doc_id,
                            chap.title,
                            chap.subchapter_title,
                            chap.section_order,
                            chap.section_identifier,
                        ),
                    )
                    chapter_id = int(c_cur.lastrowid)
                    for start_off, end_off, snippet in chunk_text(chap.text_content, self.chunk_size):
                        conn.execute(
                            """
                            INSERT INTO content_chunks (document_id, chapter_id, chunk_text, start_offset, end_offset)
                            VALUES (?, ?, ?, ?, ?)
                            """,
                            (doc_id, chapter_id, snippet, start_off, end_off),
                        )

        return status, job_status

    def _mark_missing_documents(self, seen_paths: set[str]) -> None:
        with self.db.connect() as conn:
            rows = conn.execute("SELECT id, relative_path FROM documents WHERE is_missing = 0").fetchall()
            for row in rows:
                if row["relative_path"] not in seen_paths:
                    conn.execute(
                        "UPDATE documents SET is_missing = 1, indexing_status = 'MISSING' WHERE id = ?",
                        (row["id"],),
                    )
