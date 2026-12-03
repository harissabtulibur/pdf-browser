"""Incremental two-queue batch indexer (Text Extraction Queue + Offline OCR Queue)."""
from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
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
    OcrStatus,
    ScannedFile,
)
from ocr_engine import (
    OcrSettings,
    detect_tesseract_capabilities,
    load_ocr_settings,
    ocr_pdf_page,
    resolve_effective_language,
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


def _is_redundant_ocr(extracted_text: str, ocr_text: str) -> bool:
    """Prevent duplicate FTS indexing when OCR repeats identical short extracted text."""
    ext_norm = " ".join(extracted_text.split()).lower()
    ocr_norm = " ".join(ocr_text.split()).lower()
    if not ocr_norm:
        return True
    if ext_norm and (ocr_norm == ext_norm or ocr_norm in ext_norm):
        return True
    return False


class LibraryIndexer:
    """Indexes PDF/EPUB documents incrementally with separate Text Extraction and OCR queues."""

    def __init__(
        self,
        db: LibraryDatabase,
        chunk_size: int = 1200,
        tesseract_cmd: str | None = None,
    ) -> None:
        self.db = db
        self.chunk_size = chunk_size
        self.tesseract_cmd = tesseract_cmd
        self._lock = threading.Lock()
        self._pause_event = threading.Event()
        self._pause_event.set()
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
            if self.progress.phase == "ocr" and self.progress.ocr_total_pages > 0:
                self.progress.progress_percent = min(
                    100,
                    round((self.progress.ocr_processed_pages / self.progress.ocr_total_pages) * 100),
                )
            elif total > 0:
                self.progress.progress_percent = min(
                    100, round((self.progress.processed_files / total) * 100)
                )
            else:
                self.progress.progress_percent = 100 if self.progress.state == "completed" else 0
            return IndexingProgress(
                state=self.progress.state,
                phase=self.progress.phase,
                total_files=self.progress.total_files,
                total_pdf=self.progress.total_pdf,
                total_epub=self.progress.total_epub,
                processed_files=self.progress.processed_files,
                succeeded=self.progress.succeeded,
                partial=self.progress.partial,
                failed=self.progress.failed,
                unindexed=self.progress.unindexed,
                skipped=self.progress.skipped,
                ocr_total_pages=self.progress.ocr_total_pages,
                ocr_processed_pages=self.progress.ocr_processed_pages,
                ocr_succeeded_pages=self.progress.ocr_succeeded_pages,
                ocr_failed_pages=self.progress.ocr_failed_pages,
                ocr_pending_documents=self.progress.ocr_pending_documents,
                current_document=self.progress.current_document,
                current_page=self.progress.current_page,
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
            if self.progress.phase == "ocr":
                return self.resume_ocr_async()
            root_str = self.db.get_setting("active_library_root", "")
            if root_str and Path(root_str).is_dir():
                return self.start_async(root_str, resume_only=True)
        return self.get_progress()

    def resume_ocr_async(
        self,
        document_id: int | None = None,
        retry_failed: bool = False,
    ) -> IndexingProgress:
        """Resume paused OCR worker or restart offline OCR queue from saved checkpoints."""
        self._pause_event.set()
        if self._worker_thread and self._worker_thread.is_alive():
            if self.progress.state == "paused":
                return self._update_progress(state="running", phase="ocr")
            return self.get_progress()
        return self.start_ocr_async(document_id=document_id, retry_failed=retry_failed)

    def request_cancel(self) -> IndexingProgress:
        self._cancel_requested = True
        self._pause_event.set()
        if self.progress.state in ("running", "paused"):
            return self._update_progress(state="cancelled")
        return self.get_progress()

    def recover_interrupted_ocr_jobs(self, document_id: int | None = None) -> dict[str, int]:
        """Reset stale PROCESSING states after crash/power-loss without removing saved OCR/user data."""
        doc_filter = "AND document_id = ?" if document_id is not None else ""
        args: tuple[object, ...] = (document_id,) if document_id is not None else ()
        now_iso = datetime.now(timezone.utc).isoformat()
        with self.db.connect() as conn:
            cur_jobs = conn.execute(
                f"""
                UPDATE ocr_jobs
                SET status = 'PENDING', updated_at = ?
                WHERE status = 'PROCESSING' {doc_filter}
                """,
                (now_iso, *args),
            )
            cur_pages = conn.execute(
                f"""
                UPDATE pages
                SET ocr_status = 'PENDING'
                WHERE ocr_status = 'PROCESSING' {doc_filter}
                """,
                args,
            )
            doc_rows = conn.execute(
                f"""
                SELECT DISTINCT id
                FROM documents
                WHERE (indexing_status = 'OCR_PROCESSING' OR ocr_status = 'RUNNING')
                {"AND id = ?" if document_id is not None else ""}
                """,
                args,
            ).fetchall()

        cfg_hash = load_ocr_settings(self.db).config_hash()
        for row in doc_rows:
            self._finalize_document_after_ocr(int(row["id"]), cfg_hash)

        return {
            "recovered_jobs": int(cur_jobs.rowcount or 0),
            "recovered_pages": int(cur_pages.rowcount or 0),
            "recovered_documents": len(doc_rows),
        }

    def stop_and_reset(self, timeout_seconds: float = 5.0) -> bool:
        """Cancel any active worker thread, wait for completion, and reset progress state."""
        self._cancel_requested = True
        self._pause_event.set()
        worker = self._worker_thread
        if worker and worker.is_alive() and threading.current_thread() is not worker:
            worker.join(timeout=timeout_seconds)
        if worker and worker.is_alive():
            return False
        with self._lock:
            self._worker_thread = None
            self._cancel_requested = False
            self._start_time = None
            self._active_root = None
            self.progress = IndexingProgress()
        return True

    def start_async(
        self,
        root_folder: str | Path,
        resume_only: bool = False,
        retry_failed_only: bool = False,
        run_ocr_after: bool | None = None,
    ) -> IndexingProgress:
        with self._lock:
            if self._worker_thread and self._worker_thread.is_alive():
                return self.progress
            self._cancel_requested = False
            self._pause_event.set()
            self._active_root = Path(root_folder)
            self._start_time = time.monotonic()
            self.progress = IndexingProgress(state="running", phase="scanning")

        def _runner() -> None:
            try:
                self.index_folder(
                    root_folder,
                    resume_only=resume_only,
                    retry_failed_only=retry_failed_only,
                    run_ocr_after=run_ocr_after,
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

    def start_ocr_async(
        self,
        document_id: int | None = None,
        retry_failed: bool = False,
    ) -> IndexingProgress:
        with self._lock:
            if self._worker_thread and self._worker_thread.is_alive():
                return self.progress
            self._cancel_requested = False
            self._pause_event.set()
            self._start_time = time.monotonic()
            self.progress = IndexingProgress(state="running", phase="ocr")

        def _runner() -> None:
            try:
                self.process_ocr_queue(document_id=document_id, retry_failed=retry_failed)
            except Exception as exc:
                logger.exception("Kesalahan fatal pada thread OCR")
                self._update_progress(
                    state="error",
                    errors=[*self.progress.errors, str(exc)],
                )

        self._worker_thread = threading.Thread(target=_runner, name="uol-ocr-worker", daemon=True)
        self._worker_thread.start()
        return self.get_progress()

    def retry_failed_async(self, root_folder: str | Path | None = None) -> IndexingProgress:
        target = root_folder or self.db.get_setting("active_library_root", "")
        if not target or not Path(target).is_dir():
            return self._update_progress(
                state="error",
                errors=["Folder perpustakaan utama belum dipilih atau tidak ditemukan."],
            )
        return self.start_async(target, retry_failed_only=True, run_ocr_after=True)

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

    def _log_error(
        self,
        conn,
        document_id: int,
        error_type: str,
        error_message: str,
        page_id: int | None = None,
    ) -> None:
        conn.execute(
            """
            INSERT INTO indexing_errors (document_id, page_id, error_type, error_message)
            VALUES (?, ?, ?, ?)
            """,
            (document_id, page_id, error_type, error_message),
        )

    def _stage_queued_files(
        self,
        scanned_files: list[ScannedFile],
        retry_failed_only: bool,
        ocr_settings: OcrSettings,
    ) -> list[ScannedFile]:
        """Register QUEUED rows in library.db so sudden termination can resume reliably."""
        work_queue: list[ScannedFile] = []
        skipped_count = 0
        cfg_hash = ocr_settings.config_hash()

        with self.db.connect() as conn:
            for item in scanned_files:
                folder_id = self._ensure_folder(conn, item.folder_relative_path)
                existing = conn.execute(
                    """
                    SELECT id, file_hash, file_size, indexing_status, job_status, ocr_config_hash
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
                            indexing_status, job_status, ocr_status, ocr_config_hash,
                            indexing_message, is_duplicate, duplicate_of_path, is_missing, modified_at
                        ) VALUES (?, ?, NULL, ?, ?, ?, ?, 'QUEUED', 'QUEUED', 'NOT_NEEDED', ?, 'Menunggu antrean ekstraksi', ?, ?, 0, ?)
                        """,
                        (
                            folder_id,
                            Path(item.file_name).stem,
                            item.format.value,
                            item.relative_path,
                            item.file_hash,
                            item.file_size,
                            cfg_hash,
                            1 if item.is_duplicate else 0,
                            item.duplicate_of_path,
                            item.modified_at,
                        ),
                    )
                    work_queue.append(item)
                else:
                    is_incomplete = existing["job_status"] in ("QUEUED", "PROCESSING") or existing[
                        "indexing_status"
                    ] in ("QUEUED", "SCANNING", "EXTRACTING", "INDEXING", "PENDING")
                    is_failed = existing["job_status"] in ("FAILED", "PARTIAL") or existing[
                        "indexing_status"
                    ] in ("FAILED", "ERROR", "PARTIAL", "OCR_PENDING", "LIKELY_SCANNED", "MIXED_CONTENT")
                    hash_changed = (
                        existing["file_hash"] != item.file_hash
                        or existing["file_size"] != item.file_size
                    )
                    needs_reprocess = (
                        hash_changed
                        or is_incomplete
                        or (retry_failed_only and is_failed)
                    )
                    if needs_reprocess:
                        conn.execute(
                            """
                            UPDATE documents
                            SET folder_id=?, indexing_status='QUEUED', job_status='QUEUED',
                                is_duplicate=?, duplicate_of_path=?, is_missing=0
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
        run_ocr_after: bool | None = None,
    ) -> IndexingProgress:
        root = Path(root_folder)
        self.db.set_setting("active_library_root", str(root.resolve()))
        if self._start_time is None:
            self._start_time = time.monotonic()

        ocr_settings = load_ocr_settings(self.db)
        should_run_ocr = ocr_settings.auto_ocr if run_ocr_after is None else run_ocr_after

        self._update_progress(state="running", phase="scanning")
        diff = scan_and_diff(root, self.db)
        scanned = list(scan_library_folder(root))
        seen_paths = {item.relative_path for item in scanned}
        self._mark_missing_documents(seen_paths)

        self._update_progress(
            state="running",
            phase="extracting",
            total_files=diff.total_files,
            total_pdf=diff.total_pdf,
            total_epub=diff.total_epub,
            duplicate_count=len(diff.duplicate_files),
            new_count=len(diff.new_files),
            changed_count=len(diff.changed_files),
            missing_count=len(diff.missing_paths),
            processed_files=0,
            succeeded=0,
            partial=0,
            failed=0,
            unindexed=0,
            errors=[],
        )

        work_queue = self._stage_queued_files(
            scanned, retry_failed_only=retry_failed_only, ocr_settings=ocr_settings
        )
        already_done = max(0, len(scanned) - len(work_queue))
        self._update_progress(
            processed_files=already_done,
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
                doc_status, job_status = self._index_single_file(item, ocr_settings)
                if job_status == JobStatus.FAILED:
                    self._update_progress(
                        failed=self.progress.failed + 1,
                        unindexed=self.progress.unindexed + 1,
                    )
                elif doc_status in (IndexingStatus.OCR_PENDING, IndexingStatus.PARTIAL):
                    self._update_progress(
                        partial=self.progress.partial + 1,
                        unindexed=self.progress.unindexed + 1,
                    )
                else:
                    self._update_progress(succeeded=self.progress.succeeded + 1)
            except Exception as exc:
                logger.exception("Kesalahan memproses %s", item.relative_path)
                self._mark_document_failed(item.relative_path, str(exc), error_type="UNEXPECTED_ERROR")
                self._update_progress(
                    failed=self.progress.failed + 1,
                    unindexed=self.progress.unindexed + 1,
                    errors=[*self.progress.errors, f"{item.relative_path}: {exc}"],
                )

            self._update_progress(processed_files=self.progress.processed_files + 1)
            if on_progress:
                on_progress(self.get_progress())

        # Phase B: Offline OCR Queue
        if not self._cancel_requested and ocr_settings.enabled and should_run_ocr:
            self.process_ocr_queue(
                on_progress=on_progress,
                retry_failed=retry_failed_only and ocr_settings.retry_failed_ocr,
                from_parent_pipeline=True,
            )

        final_state = "cancelled" if self._cancel_requested else "completed"
        elapsed = round(time.monotonic() - self._start_time, 2) if self._start_time else 0.0
        self._update_progress(
            state=final_state,
            phase="completed" if final_state == "completed" else self.progress.phase,
            current_document="",
            current_page=0,
            elapsed_seconds=elapsed,
        )
        return self.get_progress()

    def reindex_document(self, document_id: int, run_ocr: bool = True) -> dict:
        """Re-extract and optionally re-OCR a single document by ID."""
        root_str = self.db.get_setting("active_library_root", "")
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT relative_path, format, file_size, modified_at FROM documents WHERE id = ?",
                (document_id,),
            ).fetchone()
            if not row:
                raise ValueError(f"Dokumen ID {document_id} tidak ditemukan.")
            rel_path = str(row["relative_path"])

        if not root_str:
            raise ValueError("Folder utama perpustakaan belum dikonfigurasi.")

        root = Path(root_str).resolve()
        abs_path = (root / rel_path).resolve()
        if not str(abs_path).startswith(str(root)):
            raise ValueError("Lokasi berkas berada di luar folder perpustakaan aktif.")
        if not abs_path.is_file():
            with self.db.connect() as conn:
                conn.execute(
                    "UPDATE documents SET is_missing = 1, indexing_status = 'MISSING' WHERE id = ?",
                    (document_id,),
                )
            raise FileNotFoundError(f"Berkas tidak lagi ditemukan di disk: {rel_path}")

        from scanner import compute_sha256

        fmt = DocumentFormat(row["format"])
        stat = abs_path.stat()
        item = ScannedFile(
            absolute_path=str(abs_path),
            relative_path=rel_path,
            folder_relative_path=str(Path(rel_path).parent).replace("\\", "/")
            if "/" in rel_path
            else "",
            file_name=abs_path.name,
            format=fmt,
            file_size=stat.st_size,
            file_hash=compute_sha256(abs_path),
            modified_at=datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
        )
        ocr_settings = load_ocr_settings(self.db)
        self._index_single_file(item, ocr_settings)
        if run_ocr and ocr_settings.enabled:
            self.process_ocr_queue(document_id=document_id, retry_failed=True, from_parent_pipeline=True)

        return {"document_id": document_id, "relative_path": rel_path}

    def _mark_document_failed(
        self, relative_path: str, reason: str, error_type: str = "EXTRACTION_ERROR"
    ) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT id FROM documents WHERE relative_path = ?", (relative_path,)
            ).fetchone()
            conn.execute(
                """
                UPDATE documents
                SET indexing_status = 'FAILED', job_status = 'FAILED',
                    indexing_message = ?, last_attempt_at = ?
                WHERE relative_path = ?
                """,
                (reason, now_iso, relative_path),
            )
            if row:
                self._log_error(conn, int(row["id"]), error_type, reason)

    def _index_single_file(
        self, item: ScannedFile, ocr_settings: OcrSettings
    ) -> tuple[IndexingStatus, JobStatus]:
        now_iso = datetime.now(timezone.utc).isoformat()
        with self.db.connect() as conn:
            conn.execute(
                """
                UPDATE documents
                SET job_status = 'PROCESSING', indexing_status = 'EXTRACTING', last_attempt_at = ?
                WHERE relative_path = ?
                """,
                (now_iso, item.relative_path),
            )

        cfg_hash = ocr_settings.config_hash()
        if item.format == DocumentFormat.PDF:
            report_pdf = extract_pdf(item.absolute_path)
            total_pages = report_pdf.total_pages
            extracted_pages = report_pdf.extracted_pages
            failed_extract_pages = report_pdf.failed_pages
            ocr_candidate_pages = report_pdf.ocr_candidate_pages
            total_sections = 0
            title, author = report_pdf.title, report_pdf.author
            parser_status, message = report_pdf.status, report_pdf.message
            pages_data = report_pdf.pages
            chapters_data = []
        else:
            report_epub = extract_epub(item.absolute_path)
            total_pages = 0
            extracted_pages = 0
            failed_extract_pages = 0
            ocr_candidate_pages = 0
            total_sections = report_epub.total_sections
            title, author = report_epub.title, report_epub.author
            parser_status, message = report_epub.status, report_epub.message
            pages_data = []
            chapters_data = report_epub.chapters

        error_type: str | None = None
        if parser_status in (IndexingStatus.PROTECTED, IndexingStatus.DRM_PROTECTED):
            doc_status = IndexingStatus.PROTECTED
            job_status = JobStatus.FAILED
            ocr_status = OcrStatus.NOT_NEEDED
            pending_pages = 0
            error_type = (
                "DRM_PROTECTED" if parser_status == IndexingStatus.DRM_PROTECTED else "PASSWORD_PROTECTED"
            )
        elif parser_status == IndexingStatus.ERROR:
            doc_status = IndexingStatus.FAILED
            job_status = JobStatus.FAILED
            ocr_status = OcrStatus.NOT_NEEDED
            pending_pages = 0
            error_type = f"CORRUPT_{item.format.value}"
        elif item.format == DocumentFormat.PDF and ocr_candidate_pages > 0:
            if ocr_settings.enabled:
                doc_status = IndexingStatus.OCR_PENDING
                job_status = JobStatus.PROCESSING
                ocr_status = OcrStatus.PENDING
                pending_pages = ocr_candidate_pages
            else:
                ocr_status = OcrStatus.NOT_NEEDED
                pending_pages = ocr_candidate_pages
                if extracted_pages > 0:
                    doc_status = IndexingStatus.PARTIAL
                    job_status = JobStatus.PARTIAL
                else:
                    doc_status = IndexingStatus.OCR_PENDING
                    job_status = JobStatus.PARTIAL
                message = (
                    f"{message} Fitur OCR lokal dinonaktifkan pada pengaturan; "
                    f"{ocr_candidate_pages} halaman belum dapat dicari berdasarkan isi."
                )
        elif failed_extract_pages > 0:
            doc_status = IndexingStatus.PARTIAL
            job_status = JobStatus.PARTIAL
            ocr_status = OcrStatus.NOT_NEEDED
            pending_pages = 0
        else:
            doc_status = IndexingStatus.COMPLETED
            job_status = JobStatus.COMPLETED
            ocr_status = OcrStatus.NOT_NEEDED
            pending_pages = 0

        with self.db.connect() as conn:
            folder_id = self._ensure_folder(conn, item.folder_relative_path)
            existing = conn.execute(
                "SELECT id FROM documents WHERE relative_path = ?",
                (item.relative_path,),
            ).fetchone()

            if existing:
                doc_id = int(existing["id"])
                conn.execute("DELETE FROM indexing_errors WHERE document_id = ?", (doc_id,))
                conn.execute("DELETE FROM ocr_jobs WHERE document_id = ?", (doc_id,))
                conn.execute("DELETE FROM content_chunks WHERE document_id = ?", (doc_id,))
                conn.execute("DELETE FROM pages WHERE document_id = ?", (doc_id,))
                conn.execute("DELETE FROM chapters WHERE document_id = ?", (doc_id,))
                conn.execute(
                    """
                    UPDATE documents
                    SET folder_id=?, title=?, author=?, file_hash=?, file_size=?,
                        total_pages=?, extracted_pages=?, ocr_pages=0,
                        failed_extract_pages=?, failed_ocr_pages=0, pending_pages=?,
                        total_sections=?, indexing_status=?, job_status=?, ocr_status=?,
                        ocr_config_hash=?, indexing_message=?, is_duplicate=?,
                        duplicate_of_path=?, is_missing=0, indexed_at=?,
                        last_attempt_at=?, modified_at=?
                    WHERE id=?
                    """,
                    (
                        folder_id, title, author, item.file_hash, item.file_size,
                        total_pages, extracted_pages, failed_extract_pages, pending_pages,
                        total_sections, doc_status.value, job_status.value, ocr_status.value,
                        cfg_hash, message, 1 if item.is_duplicate else 0, item.duplicate_of_path,
                        now_iso, now_iso, item.modified_at, doc_id,
                    ),
                )
            else:
                cur = conn.execute(
                    """
                    INSERT INTO documents (
                        folder_id, title, author, format, relative_path, file_hash, file_size,
                        total_pages, extracted_pages, ocr_pages, failed_extract_pages,
                        failed_ocr_pages, pending_pages, total_sections, indexing_status,
                        job_status, ocr_status, ocr_config_hash, indexing_message,
                        is_duplicate, duplicate_of_path, is_missing, indexed_at,
                        last_attempt_at, modified_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
                    """,
                    (
                        folder_id, title, author, item.format.value, item.relative_path,
                        item.file_hash, item.file_size, total_pages, extracted_pages,
                        failed_extract_pages, pending_pages, total_sections, doc_status.value,
                        job_status.value, ocr_status.value, cfg_hash, message,
                        1 if item.is_duplicate else 0, item.duplicate_of_path,
                        now_iso, now_iso, item.modified_at,
                    ),
                )
                doc_id = int(cur.lastrowid)

            if error_type:
                self._log_error(conn, doc_id, error_type, message)

            if item.format == DocumentFormat.PDF:
                for page in pages_data:
                    page_ocr_status = (
                        "PENDING"
                        if (page.is_ocr_candidate and ocr_settings.enabled)
                        else ("SKIPPED" if page.is_ocr_candidate else "NONE")
                    )
                    p_cur = conn.execute(
                        """
                        INSERT INTO pages (
                            document_id, page_number, extracted_text, ocr_text,
                            extraction_status, ocr_status, is_ocr_candidate, error_message
                        )
                        VALUES (?, ?, ?, '', ?, ?, ?, ?)
                        """,
                        (
                            doc_id,
                            page.page_number,
                            page.extracted_text,
                            page.extraction_status,
                            page_ocr_status,
                            1 if page.is_ocr_candidate else 0,
                            page.error_message,
                        ),
                    )
                    page_id = int(p_cur.lastrowid)
                    if page.error_message:
                        self._log_error(
                            conn,
                            doc_id,
                            "PAGE_EXTRACT_ERROR",
                            f"Halaman {page.page_number}: {page.error_message}",
                            page_id=page_id,
                        )
                    if page.extracted_text:
                        for start_off, end_off, snippet in chunk_text(page.extracted_text, self.chunk_size):
                            conn.execute(
                                """
                                INSERT INTO content_chunks (
                                    document_id, page_id, source_type, chunk_text, start_offset, end_offset
                                ) VALUES (?, ?, 'TEXT', ?, ?, ?)
                                """,
                                (doc_id, page_id, snippet, start_off, end_off),
                            )
                    if page.is_ocr_candidate and ocr_settings.enabled:
                        conn.execute(
                            """
                            INSERT INTO ocr_jobs (document_id, page_id, language, status)
                            VALUES (?, ?, ?, 'PENDING')
                            """,
                            (doc_id, page_id, ocr_settings.language),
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
                            INSERT INTO content_chunks (
                                document_id, chapter_id, source_type, chunk_text, start_offset, end_offset
                            ) VALUES (?, ?, 'TEXT', ?, ?, ?)
                            """,
                            (doc_id, chapter_id, snippet, start_off, end_off),
                        )

        return doc_status, job_status

    def process_ocr_queue(
        self,
        document_id: int | None = None,
        retry_failed: bool = False,
        on_progress: Callable[[IndexingProgress], None] | None = None,
        from_parent_pipeline: bool = False,
    ) -> IndexingProgress:
        """Process queued offline OCR jobs page-by-page without holding whole PDFs in RAM."""
        self.recover_interrupted_ocr_jobs(document_id=document_id)
        ocr_settings = load_ocr_settings(self.db)
        if self._start_time is None:
            self._start_time = time.monotonic()

        if not ocr_settings.enabled:
            if not from_parent_pipeline:
                self._update_progress(state="completed", phase="completed", current_document="")
            return self.get_progress()

        root_str = self.db.get_setting("active_library_root", "")
        if not root_str:
            if not from_parent_pipeline:
                self._update_progress(state="completed", phase="completed")
            return self.get_progress()
        root = Path(root_str).resolve()

        status_filter = (
            "('PENDING', 'PROCESSING', 'CANCELLED', 'FAILED')"
            if retry_failed
            else "('PENDING', 'PROCESSING', 'CANCELLED')"
        )
        doc_clause = "AND j.document_id = ?" if document_id is not None else ""
        doc_args = [document_id] if document_id is not None else []
        now_iso = datetime.now(timezone.utc).isoformat()

        with self.db.connect() as conn:
            if retry_failed:
                reset_sql = f"""
                    UPDATE ocr_jobs SET status = 'PENDING', error_message = NULL, updated_at = ?
                    WHERE status IN ('FAILED', 'PROCESSING', 'CANCELLED')
                    {"AND document_id = ?" if document_id is not None else ""}
                """
                conn.execute(reset_sql, [now_iso, *doc_args])
            else:
                conn.execute(
                    f"""
                    UPDATE ocr_jobs SET status = 'PENDING', updated_at = ?
                    WHERE status = 'CANCELLED'
                    {"AND document_id = ?" if document_id is not None else ""}
                    """,
                    [now_iso, *doc_args],
                )
                conn.execute(
                    f"""
                    UPDATE pages SET ocr_status = 'PENDING'
                    WHERE ocr_status = 'CANCELLED'
                    {"AND document_id = ?" if document_id is not None else ""}
                    """,
                    doc_args,
                )

            jobs = conn.execute(
                f"""
                SELECT
                    j.id AS job_id,
                    j.document_id,
                    j.page_id,
                    d.relative_path,
                    p.page_number,
                    p.extracted_text,
                    p.ocr_text AS existing_ocr_text,
                    p.ocr_status AS page_ocr_status,
                    p.extraction_status
                FROM ocr_jobs j
                JOIN documents d ON d.id = j.document_id
                JOIN pages p ON p.id = j.page_id
                WHERE d.is_missing = 0
                  AND j.status IN {status_filter}
                  {doc_clause}
                ORDER BY j.document_id ASC, p.page_number ASC
                """,
                doc_args,
            ).fetchall()

        if not jobs:
            if not from_parent_pipeline:
                self._update_progress(
                    state="completed",
                    phase="completed",
                    ocr_total_pages=0,
                    ocr_processed_pages=0,
                    current_document="",
                    current_page=0,
                )
            return self.get_progress()

        pending_jobs: list[dict] = []
        skipped_completed_docs: set[int] = set()
        for row in jobs:
            item = dict(row)
            page_ocr_done = item.get("page_ocr_status") in ("DONE", "COMPLETED") and bool(
                str(item.get("existing_ocr_text") or "").strip()
            )
            if not retry_failed and page_ocr_done:
                with self.db.connect() as conn:
                    conn.execute(
                        "UPDATE ocr_jobs SET status = 'COMPLETED', error_message = NULL, updated_at = ? WHERE id = ?",
                        (now_iso, int(item["job_id"])),
                    )
                skipped_completed_docs.add(int(item["document_id"]))
                continue
            pending_jobs.append(item)

        cfg_hash = ocr_settings.config_hash()
        for done_doc_id in skipped_completed_docs:
            self._finalize_document_after_ocr(done_doc_id, cfg_hash)

        if not pending_jobs:
            if not from_parent_pipeline:
                self._update_progress(
                    state="completed",
                    phase="completed",
                    ocr_total_pages=0,
                    ocr_processed_pages=0,
                    current_document="",
                    current_page=0,
                )
            return self.get_progress()

        jobs_by_doc: dict[int, list[dict]] = {}
        for item in pending_jobs:
            jobs_by_doc.setdefault(int(item["document_id"]), []).append(item)

        self._update_progress(
            state="running",
            phase="ocr",
            ocr_total_pages=len(pending_jobs),
            ocr_processed_pages=0,
            ocr_succeeded_pages=0,
            ocr_failed_pages=0,
            ocr_pending_documents=len(jobs_by_doc),
        )

        capabilities = detect_tesseract_capabilities(
            requested_language=ocr_settings.language,
            tesseract_cmd=self.tesseract_cmd,
        )
        effective_lang = resolve_effective_language(ocr_settings.language, capabilities)

        if effective_lang is None:
            now_iso = datetime.now(timezone.utc).isoformat()
            with self.db.connect() as conn:
                for doc_id in jobs_by_doc:
                    doc_row = conn.execute(
                        "SELECT extracted_pages, total_pages FROM documents WHERE id = ?",
                        (doc_id,),
                    ).fetchone()
                    ext_pages = int(doc_row["extracted_pages"]) if doc_row else 0
                    new_status = "PARTIAL" if ext_pages > 0 else "OCR_PENDING"
                    new_job_status = "PARTIAL" if ext_pages > 0 else "FAILED"
                    conn.execute(
                        """
                        UPDATE documents
                        SET indexing_status = ?, job_status = ?, ocr_status = 'TESSERACT_MISSING',
                            indexing_message = ?, last_attempt_at = ?
                        WHERE id = ?
                        """,
                        (new_status, new_job_status, capabilities.notice, now_iso, doc_id),
                    )
                    self._log_error(conn, doc_id, "TESSERACT_MISSING", capabilities.notice)

            self._update_progress(
                errors=[*self.progress.errors, capabilities.notice],
            )
            if not from_parent_pipeline:
                self._update_progress(state="completed", phase="completed", current_document="")
            return self.get_progress()

        processed_doc_ids: set[int] = set()

        for doc_id, doc_jobs in jobs_by_doc.items():
            self._pause_event.wait()
            if self._cancel_requested:
                self._mark_remaining_jobs_cancelled(list(jobs_by_doc.keys()), processed_doc_ids, cfg_hash)
                self._update_progress(state="cancelled", current_document="", current_page=0)
                return self.get_progress()

            rel_path = doc_jobs[0]["relative_path"]
            try:
                abs_pdf = (root / rel_path).resolve()
                if not str(abs_pdf).startswith(str(root)) or not abs_pdf.is_file():
                    self._mark_document_failed(
                        rel_path,
                        "Berkas PDF tidak ditemukan atau di luar folder koleksi saat OCR.",
                        error_type="OCR_FILE_MISSING",
                    )
                    processed_doc_ids.add(doc_id)
                    continue

                now_iso = datetime.now(timezone.utc).isoformat()
                with self.db.connect() as conn:
                    conn.execute(
                        """
                        UPDATE documents
                        SET indexing_status = 'OCR_PROCESSING', ocr_status = 'RUNNING',
                            job_status = 'PROCESSING', last_attempt_at = ?
                        WHERE id = ?
                        """,
                        (now_iso, doc_id),
                    )

                def _run_page_ocr(job_row: dict, pdf_file: Path = abs_pdf) -> tuple[dict, str | None, str | None]:
                    self._pause_event.wait()
                    if self._cancel_requested:
                        return job_row, "__CANCELLED__", None
                    self._mark_page_ocr_processing(job_row)
                    try:
                        txt = ocr_pdf_page(
                            pdf_file,
                            int(job_row["page_number"]),
                            language=effective_lang,
                            dpi=ocr_settings.dpi,
                            tesseract_cmd=self.tesseract_cmd,
                        )
                        return job_row, txt, None
                    except Exception as exc:
                        return job_row, None, str(exc)

                if ocr_settings.parallel_workers <= 1:
                    for job_row in doc_jobs:
                        self._pause_event.wait()
                        if self._cancel_requested:
                            break
                        self._update_progress(
                            current_document=rel_path,
                            current_page=int(job_row["page_number"]),
                        )
                        j_row, txt, err_msg = _run_page_ocr(job_row)
                        if txt == "__CANCELLED__":
                            self._mark_single_job_cancelled(j_row)
                            break
                        self._persist_page_ocr_result(doc_id, j_row, txt, err_msg, effective_lang)
                        self._bump_ocr_progress(rel_path, err_msg)
                        if on_progress:
                            on_progress(self.get_progress())
                else:
                    with ThreadPoolExecutor(max_workers=ocr_settings.parallel_workers) as pool:
                        futures = [pool.submit(_run_page_ocr, j) for j in doc_jobs]
                        for fut in as_completed(futures):
                            j_row, txt, err_msg = fut.result()
                            if txt == "__CANCELLED__":
                                self._mark_single_job_cancelled(j_row)
                                continue
                            self._update_progress(
                                current_document=rel_path,
                                current_page=int(j_row["page_number"]),
                            )
                            self._persist_page_ocr_result(doc_id, j_row, txt, err_msg, effective_lang)
                            self._bump_ocr_progress(rel_path, err_msg)
                            if on_progress:
                                on_progress(self.get_progress())

                if self._cancel_requested:
                    self._mark_document_unfinished_jobs_cancelled(doc_id)
                self._finalize_document_after_ocr(doc_id, cfg_hash)
                processed_doc_ids.add(doc_id)

                if self._cancel_requested:
                    self._mark_remaining_jobs_cancelled(list(jobs_by_doc.keys()), processed_doc_ids, cfg_hash)
                    self._update_progress(state="cancelled", current_document="", current_page=0)
                    return self.get_progress()
            except Exception as exc:
                logger.exception("Kesalahan tak terduga saat OCR dokumen %s", rel_path)
                self._mark_document_failed(rel_path, str(exc), error_type="OCR_DOCUMENT_ERROR")
                self._update_progress(
                    errors=[*self.progress.errors, f"OCR {rel_path}: {exc}"],
                )
                processed_doc_ids.add(doc_id)

        if not from_parent_pipeline:
            final_state = "cancelled" if self._cancel_requested else "completed"
            elapsed = round(time.monotonic() - self._start_time, 2) if self._start_time else 0.0
            self._update_progress(
                state=final_state,
                phase="completed" if final_state == "completed" else "ocr",
                current_document="",
                current_page=0,
                elapsed_seconds=elapsed,
            )
        return self.get_progress()

    def _mark_page_ocr_processing(self, job_row: dict) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        page_id = int(job_row["page_id"])
        job_id = int(job_row["job_id"])
        with self.db.connect() as conn:
            conn.execute(
                "UPDATE pages SET ocr_status = 'PROCESSING' WHERE id = ?",
                (page_id,),
            )
            conn.execute(
                """
                UPDATE ocr_jobs
                SET status = 'PROCESSING',
                    started_at = COALESCE(started_at, ?),
                    updated_at = ?,
                    attempt_count = COALESCE(attempt_count, 0) + 1
                WHERE id = ?
                """,
                (now_iso, now_iso, job_id),
            )

    def _mark_single_job_cancelled(self, job_row: dict) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        with self.db.connect() as conn:
            conn.execute(
                """
                UPDATE ocr_jobs
                SET status = 'CANCELLED', updated_at = ?
                WHERE id = ? AND status IN ('PENDING', 'PROCESSING')
                """,
                (now_iso, int(job_row["job_id"])),
            )
            conn.execute(
                """
                UPDATE pages
                SET ocr_status = 'CANCELLED'
                WHERE id = ? AND ocr_status IN ('PENDING', 'PROCESSING')
                """,
                (int(job_row["page_id"]),),
            )

    def _mark_document_unfinished_jobs_cancelled(self, doc_id: int) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        with self.db.connect() as conn:
            conn.execute(
                """
                UPDATE ocr_jobs
                SET status = 'CANCELLED', updated_at = ?
                WHERE document_id = ? AND status IN ('PENDING', 'PROCESSING')
                """,
                (now_iso, doc_id),
            )
            conn.execute(
                """
                UPDATE pages
                SET ocr_status = 'CANCELLED'
                WHERE document_id = ? AND ocr_status IN ('PENDING', 'PROCESSING')
                """,
                (doc_id,),
            )

    def _mark_remaining_jobs_cancelled(
        self, all_doc_ids: list[int], already_done_doc_ids: set[int], cfg_hash: str
    ) -> None:
        for rem_doc_id in all_doc_ids:
            if rem_doc_id in already_done_doc_ids:
                continue
            self._mark_document_unfinished_jobs_cancelled(rem_doc_id)
            self._finalize_document_after_ocr(rem_doc_id, cfg_hash)

    def _refresh_document_page_counters_tx(self, conn, doc_id: int) -> None:
        """Incrementally update per-document OCR page counters right after each page checkpoint."""
        counts = conn.execute(
            """
            SELECT
                COALESCE(SUM(CASE WHEN ocr_status IN ('DONE', 'COMPLETED') AND LENGTH(TRIM(ocr_text)) > 0 THEN 1 ELSE 0 END), 0) AS ocr_pages,
                COALESCE(SUM(CASE WHEN ocr_status = 'FAILED' THEN 1 ELSE 0 END), 0) AS failed_ocr_pages,
                COALESCE(SUM(CASE WHEN ocr_status IN ('PENDING', 'PROCESSING', 'CANCELLED') THEN 1 ELSE 0 END), 0) AS pending_pages
            FROM pages
            WHERE document_id = ?
            """,
            (doc_id,),
        ).fetchone()
        if counts:
            conn.execute(
                """
                UPDATE documents
                SET ocr_pages = ?, failed_ocr_pages = ?, pending_pages = ?
                WHERE id = ?
                """,
                (
                    int(counts["ocr_pages"]),
                    int(counts["failed_ocr_pages"]),
                    int(counts["pending_pages"]),
                    doc_id,
                ),
            )

    def _bump_ocr_progress(self, rel_path: str, err_msg: str | None) -> None:
        if err_msg:
            self._update_progress(
                ocr_processed_pages=self.progress.ocr_processed_pages + 1,
                ocr_failed_pages=self.progress.ocr_failed_pages + 1,
                errors=[*self.progress.errors, f"OCR {rel_path}: {err_msg}"],
            )
        else:
            self._update_progress(
                ocr_processed_pages=self.progress.ocr_processed_pages + 1,
                ocr_succeeded_pages=self.progress.ocr_succeeded_pages + 1,
            )

    def _persist_page_ocr_result(
        self,
        doc_id: int,
        job_row: dict,
        ocr_text: str | None,
        err_msg: str | None,
        language: str,
    ) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        page_id = int(job_row["page_id"])
        job_id = int(job_row["job_id"])
        existing_text = str(job_row.get("extracted_text") or "")

        if ocr_text == "__CANCELLED__":
            self._mark_single_job_cancelled(job_row)
            with self.db.connect() as conn:
                self._refresh_document_page_counters_tx(conn, doc_id)
            return

        with self.db.connect() as conn:
            # Remove prior OCR chunks for this page before saving fresh ones
            conn.execute(
                "DELETE FROM content_chunks WHERE page_id = ? AND source_type = 'OCR'",
                (page_id,),
            )
            if err_msg is not None:
                conn.execute(
                    """
                    UPDATE pages
                    SET ocr_status = 'FAILED', error_message = ?
                    WHERE id = ?
                    """,
                    (err_msg, page_id),
                )
                conn.execute(
                    """
                    UPDATE ocr_jobs
                    SET status = 'FAILED', error_message = ?, language = ?, completed_at = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (err_msg, language, now_iso, now_iso, job_id),
                )
                self._log_error(
                    conn,
                    doc_id,
                    "OCR_PAGE_ERROR",
                    f"Halaman {job_row['page_number']}: {err_msg}",
                    page_id=page_id,
                )
                self._refresh_document_page_counters_tx(conn, doc_id)
                return

            cleaned = (ocr_text or "").strip()
            conn.execute(
                """
                UPDATE pages
                SET ocr_text = ?, ocr_status = 'COMPLETED', error_message = NULL
                WHERE id = ?
                """,
                (cleaned, page_id),
            )
            conn.execute(
                """
                UPDATE ocr_jobs
                SET status = 'COMPLETED', error_message = NULL, language = ?, completed_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (language, now_iso, now_iso, job_id),
            )
            if cleaned and not _is_redundant_ocr(existing_text, cleaned):
                for start_off, end_off, snippet in chunk_text(cleaned, self.chunk_size):
                    conn.execute(
                        """
                        INSERT INTO content_chunks (
                            document_id, page_id, source_type, chunk_text, start_offset, end_offset
                        ) VALUES (?, ?, 'OCR', ?, ?, ?)
                        """,
                        (doc_id, page_id, snippet, start_off, end_off),
                    )
            self._refresh_document_page_counters_tx(conn, doc_id)

    def _finalize_document_after_ocr(self, doc_id: int, cfg_hash: str) -> None:
        """Compute exact post-OCR page metrics and enforce strict completion rules."""
        now_iso = datetime.now(timezone.utc).isoformat()
        with self.db.connect() as conn:
            counts = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_pages,
                    COALESCE(SUM(CASE WHEN extraction_status IN ('TEXT_OK', 'LOW_TEXT') THEN 1 ELSE 0 END), 0) AS extracted_pages,
                    COALESCE(SUM(CASE WHEN ocr_status IN ('DONE', 'COMPLETED') AND LENGTH(TRIM(ocr_text)) > 0 THEN 1 ELSE 0 END), 0) AS ocr_pages,
                    COALESCE(SUM(CASE WHEN extraction_status = 'ERROR' THEN 1 ELSE 0 END), 0) AS failed_extract_pages,
                    COALESCE(SUM(CASE WHEN ocr_status = 'FAILED' THEN 1 ELSE 0 END), 0) AS failed_ocr_pages,
                    COALESCE(SUM(CASE WHEN ocr_status IN ('PENDING', 'PROCESSING') THEN 1 ELSE 0 END), 0) AS active_pending_pages,
                    COALESCE(SUM(CASE WHEN ocr_status = 'CANCELLED' THEN 1 ELSE 0 END), 0) AS cancelled_pages
                FROM pages
                WHERE document_id = ?
                """,
                (doc_id,),
            ).fetchone()

            total_pages = int(counts["total_pages"])
            extracted_pages = int(counts["extracted_pages"])
            ocr_pages = int(counts["ocr_pages"])
            failed_extract_pages = int(counts["failed_extract_pages"])
            failed_ocr_pages = int(counts["failed_ocr_pages"])
            active_pending_pages = int(counts["active_pending_pages"])
            cancelled_pages = int(counts["cancelled_pages"])
            pending_pages = active_pending_pages + cancelled_pages

            if cancelled_pages > 0 and active_pending_pages == 0:
                if extracted_pages + ocr_pages > 0:
                    doc_status = IndexingStatus.PARTIAL
                    job_status = JobStatus.PARTIAL
                    ocr_status = OcrStatus.PARTIAL if ocr_pages > 0 else OcrStatus.PENDING
                else:
                    doc_status = IndexingStatus.OCR_PENDING
                    job_status = JobStatus.QUEUED
                    ocr_status = OcrStatus.PENDING
                msg = (
                    f"OCR dijeda/dibatalkan: {extracted_pages} halaman teks, {ocr_pages} halaman OCR tersimpan, "
                    f"{cancelled_pages} halaman menunggu lanjutan OCR."
                )
            elif active_pending_pages > 0:
                doc_status = IndexingStatus.OCR_PENDING
                job_status = JobStatus.PROCESSING
                ocr_status = OcrStatus.PENDING
                msg = (
                    f"{extracted_pages} halaman teks, {ocr_pages} halaman OCR selesai, "
                    f"{pending_pages} halaman masih menunggu OCR."
                )
            elif failed_ocr_pages == 0 and failed_extract_pages == 0:
                if extracted_pages + ocr_pages > 0:
                    doc_status = IndexingStatus.COMPLETED
                    job_status = JobStatus.COMPLETED
                    ocr_status = OcrStatus.COMPLETED if ocr_pages > 0 else OcrStatus.NOT_NEEDED
                    msg = (
                        f"Terindeks penuh: {extracted_pages} halaman teks + {ocr_pages} halaman OCR "
                        f"dari {total_pages} halaman."
                    )
                else:
                    doc_status = IndexingStatus.FAILED
                    job_status = JobStatus.FAILED
                    ocr_status = OcrStatus.FAILED
                    msg = (
                        f"OCR selesai pada {total_pages} halaman, namun tidak ada teks yang berhasil dikenali."
                    )
                    self._log_error(conn, doc_id, "EMPTY_OCR_RESULT", msg)
            else:
                if extracted_pages + ocr_pages > 0:
                    doc_status = IndexingStatus.PARTIAL
                    job_status = JobStatus.PARTIAL
                    ocr_status = OcrStatus.PARTIAL
                    msg = (
                        f"Terindeks sebagian: {extracted_pages} halaman teks, {ocr_pages} halaman OCR, "
                        f"{failed_extract_pages + failed_ocr_pages} halaman gagal diproses."
                    )
                else:
                    doc_status = IndexingStatus.FAILED
                    job_status = JobStatus.FAILED
                    ocr_status = OcrStatus.FAILED
                    msg = (
                        f"OCR gagal pada seluruh {failed_ocr_pages} halaman. Dokumen tetap dapat dicari lewat judul atau metadata."
                    )

            conn.execute(
                """
                UPDATE documents
                SET extracted_pages = ?, ocr_pages = ?, failed_extract_pages = ?,
                    failed_ocr_pages = ?, pending_pages = ?, indexing_status = ?,
                    job_status = ?, ocr_status = ?, ocr_config_hash = ?,
                    indexing_message = ?, indexed_at = ?, last_attempt_at = ?
                WHERE id = ?
                """,
                (
                    extracted_pages,
                    ocr_pages,
                    failed_extract_pages,
                    failed_ocr_pages,
                    pending_pages,
                    doc_status.value,
                    job_status.value,
                    ocr_status.value,
                    cfg_hash,
                    msg,
                    now_iso,
                    now_iso,
                    doc_id,
                ),
            )

    def _mark_missing_documents(self, seen_paths: set[str]) -> None:
        with self.db.connect() as conn:
            rows = conn.execute("SELECT id, relative_path FROM documents WHERE is_missing = 0").fetchall()
            for row in rows:
                if row["relative_path"] not in seen_paths:
                    conn.execute(
                        "UPDATE documents SET is_missing = 1, indexing_status = 'MISSING' WHERE id = ?",
                        (row["id"],),
                    )
