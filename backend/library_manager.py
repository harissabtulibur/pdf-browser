"""High-level library statistics, document listings, error diagnostics, validation report, and CSV export."""
from __future__ import annotations

import csv
import io
from pathlib import Path
from typing import Any

from database import LibraryDatabase

FULLY_INDEXED_STATUSES = ("COMPLETED", "TEXT_AVAILABLE")
PROTECTED_STATUSES = ("PROTECTED", "DRM_PROTECTED")
FAILED_STATUSES = ("FAILED", "ERROR")
PARTIAL_STATUSES = ("PARTIAL", "MIXED_CONTENT")
OCR_PENDING_STATUSES = ("OCR_PENDING", "OCR_PROCESSING", "LIKELY_SCANNED")


def _safe_csv_cell(value: object) -> str:
    """Prevent CSV spreadsheet formula injection while preserving plain values."""
    text = "" if value is None else str(value)
    if text and text[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + text
    return text


class LibraryManager:
    def __init__(self, db: LibraryDatabase) -> None:
        self.db = db

    def get_library_statistics(self) -> dict[str, Any]:
        with self.db.connect() as conn:
            row = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_documents,
                    COALESCE(SUM(CASE WHEN format = 'PDF' THEN 1 ELSE 0 END), 0) AS total_pdf,
                    COALESCE(SUM(CASE WHEN format = 'EPUB' THEN 1 ELSE 0 END), 0) AS total_epub,
                    COALESCE(SUM(CASE WHEN indexing_status IN ('COMPLETED', 'TEXT_AVAILABLE') THEN 1 ELSE 0 END), 0) AS indexed_documents,
                    COALESCE(SUM(CASE WHEN indexing_status IN ('COMPLETED', 'TEXT_AVAILABLE') AND ocr_pages > 0 THEN 1 ELSE 0 END), 0) AS ocr_indexed_documents,
                    COALESCE(SUM(CASE WHEN indexing_status NOT IN ('COMPLETED', 'TEXT_AVAILABLE') THEN 1 ELSE 0 END), 0) AS unindexed_documents,
                    COALESCE(SUM(CASE WHEN indexing_status IN ('PARTIAL', 'MIXED_CONTENT') THEN 1 ELSE 0 END), 0) AS partial_documents,
                    COALESCE(SUM(CASE WHEN indexing_status IN ('OCR_PENDING', 'OCR_PROCESSING', 'LIKELY_SCANNED') THEN 1 ELSE 0 END), 0) AS ocr_pending_documents,
                    COALESCE(SUM(CASE WHEN indexing_status IN ('PROTECTED', 'DRM_PROTECTED') THEN 1 ELSE 0 END), 0) AS protected_documents,
                    COALESCE(SUM(CASE WHEN indexing_status IN ('FAILED', 'ERROR') THEN 1 ELSE 0 END), 0) AS error_documents,
                    COALESCE(SUM(CASE WHEN needs_review = 1 THEN 1 ELSE 0 END), 0) AS needs_review_documents,
                    COALESCE(SUM(ocr_pages), 0) AS total_ocr_pages,
                    COALESCE(SUM(pending_pages), 0) AS pending_ocr_pages,
                    COALESCE(SUM(is_duplicate), 0) AS duplicate_documents,
                    COALESCE(SUM(file_size), 0) AS total_size_bytes
                FROM documents
                WHERE is_missing = 0
                """
            ).fetchone()
            missing_row = conn.execute(
                "SELECT COUNT(*) AS missing_documents FROM documents WHERE is_missing = 1 OR indexing_status = 'MISSING'"
            ).fetchone()
            folders = conn.execute(
                "SELECT id, parent_id, folder_name, relative_path FROM folders ORDER BY relative_path ASC"
            ).fetchall()
            db_size = self.db.db_path.stat().st_size if self.db.db_path.exists() else 0
            return {
                **dict(row),
                "missing_documents": int(missing_row["missing_documents"]) if missing_row else 0,
                "total_folders": len(folders),
                "database_size_bytes": db_size,
                "folders": [dict(f) for f in folders],
                "active_library_root": self.db.get_setting("active_library_root", ""),
            }

    def get_documents(
        self,
        format_filter: str | None = None,
        status_filter: str | None = None,
        folder_prefix: str | None = None,
        limit: int = 1000,
        offset: int = 0,
        include_missing: bool = False,
    ) -> list[dict[str, Any]]:
        where: list[str] = []
        if not include_missing and status_filter != "MISSING":
            where.append("d.is_missing = 0")
        args: list[Any] = []
        if format_filter in ("PDF", "EPUB"):
            where.append("d.format = ?")
            args.append(format_filter)
        if status_filter:
            where.append("d.indexing_status = ?")
            args.append(status_filter)
        if folder_prefix:
            where.append("f.relative_path LIKE ?")
            args.append(f"{folder_prefix}%")

        where_clause = f"WHERE {' AND '.join(where)}" if where else ""
        sql = f"""
            SELECT
                d.id, d.folder_id, COALESCE(f.relative_path, '') AS folder_path,
                d.title, COALESCE(d.author, 'Tidak Diketahui') AS author,
                d.format, d.relative_path, d.file_hash, d.file_size,
                d.total_pages, d.extracted_pages, d.ocr_pages,
                d.failed_extract_pages, d.failed_ocr_pages, d.pending_pages,
                d.total_sections, d.indexing_status, d.job_status, d.ocr_status,
                d.needs_review, d.last_attempt_at,
                COALESCE(d.indexing_message, '') AS indexing_message,
                d.is_duplicate, d.duplicate_of_path, d.is_missing, d.indexed_at, d.modified_at
            FROM documents d
            LEFT JOIN folders f ON f.id = d.folder_id
            {where_clause}
            ORDER BY d.title ASC
            LIMIT ? OFFSET ?
        """
        with self.db.connect() as conn:
            rows = conn.execute(sql, [*args, limit, offset]).fetchall()
            results = []
            for r in rows:
                item = dict(r)
                item["file_name"] = Path(item["relative_path"]).name
                results.append(item)
            return results

    def get_unindexed_documents(self) -> list[dict[str, Any]]:
        with self.db.connect() as conn:
            rows = conn.execute(
                """
                SELECT
                    d.id, d.folder_id, COALESCE(f.relative_path, '') AS folder_path,
                    d.title, COALESCE(d.author, 'Tidak Diketahui') AS author,
                    d.format, d.relative_path, d.file_hash, d.file_size,
                    d.total_pages, d.extracted_pages, d.ocr_pages,
                    d.failed_extract_pages, d.failed_ocr_pages, d.pending_pages,
                    d.total_sections, d.indexing_status, d.job_status, d.ocr_status,
                    d.needs_review, d.last_attempt_at,
                    COALESCE(d.indexing_message, '') AS indexing_message,
                    d.indexed_at, d.modified_at
                FROM documents d
                LEFT JOIN folders f ON f.id = d.folder_id
                WHERE d.indexing_status NOT IN ('COMPLETED', 'TEXT_AVAILABLE')
                ORDER BY d.needs_review DESC, d.modified_at DESC
                """
            ).fetchall()
            results = []
            for r in rows:
                item = dict(r)
                item["file_name"] = Path(item["relative_path"]).name
                results.append(item)
            return results

    def get_document_errors(self, document_id: int) -> list[dict[str, Any]]:
        with self.db.connect() as conn:
            rows = conn.execute(
                """
                SELECT e.id, e.document_id, e.page_id, p.page_number,
                       e.error_type, e.error_message, e.created_at
                FROM indexing_errors e
                LEFT JOIN pages p ON p.id = e.page_id
                WHERE e.document_id = ?
                ORDER BY e.created_at DESC, e.id DESC
                """,
                (document_id,),
            ).fetchall()
            return [dict(r) for r in rows]

    def mark_needs_review(self, document_id: int, needs_review: bool = True) -> dict[str, Any]:
        with self.db.connect() as conn:
            conn.execute(
                "UPDATE documents SET needs_review = ? WHERE id = ?",
                (1 if needs_review else 0, document_id),
            )
            return {"document_id": document_id, "needs_review": needs_review}

    def export_unindexed_csv_text(self) -> str:
        """Build sanitized CSV string of all unindexed/partial/failed documents."""
        docs = self.get_unindexed_documents()
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(
            [
                "Nama File",
                "Judul",
                "Format",
                "Folder / Lokasi",
                "Status",
                "Status OCR",
                "Total Halaman",
                "Halaman Teks",
                "Halaman OCR",
                "Halaman Gagal",
                "Perlu Diperiksa",
                "Alasan / Error",
                "Percobaan Terakhir",
            ]
        )
        for d in docs:
            failed_pages = int(d.get("failed_extract_pages") or 0) + int(
                d.get("failed_ocr_pages") or 0
            )
            writer.writerow(
                [
                    _safe_csv_cell(d.get("file_name")),
                    _safe_csv_cell(d.get("title")),
                    _safe_csv_cell(d.get("format")),
                    _safe_csv_cell(d.get("relative_path")),
                    _safe_csv_cell(d.get("indexing_status")),
                    _safe_csv_cell(d.get("ocr_status")),
                    _safe_csv_cell(d.get("total_pages")),
                    _safe_csv_cell(d.get("extracted_pages")),
                    _safe_csv_cell(d.get("ocr_pages")),
                    _safe_csv_cell(failed_pages),
                    "Ya" if d.get("needs_review") else "Tidak",
                    _safe_csv_cell(d.get("indexing_message")),
                    _safe_csv_cell(d.get("last_attempt_at") or ""),
                ]
            )
        return buf.getvalue()

    def get_validation_report(self) -> dict[str, Any]:
        """Run post-indexing integrity checks and compile the 10 required summary metrics."""
        with self.db.connect() as conn:
            summary = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_documents,
                    COALESCE(SUM(CASE WHEN is_missing = 0 AND indexing_status IN ('COMPLETED', 'TEXT_AVAILABLE') THEN 1 ELSE 0 END), 0) AS indexed_fully,
                    COALESCE(SUM(CASE WHEN is_missing = 0 AND ocr_pages > 0 THEN 1 ELSE 0 END), 0) AS indexed_via_ocr_docs,
                    COALESCE(SUM(CASE WHEN is_missing = 0 THEN ocr_pages ELSE 0 END), 0) AS indexed_via_ocr_pages,
                    COALESCE(SUM(CASE WHEN is_missing = 0 AND indexing_status IN ('PARTIAL', 'MIXED_CONTENT') THEN 1 ELSE 0 END), 0) AS partial_documents,
                    COALESCE(SUM(CASE WHEN is_missing = 0 AND indexing_status IN ('OCR_PENDING', 'OCR_PROCESSING', 'LIKELY_SCANNED') THEN 1 ELSE 0 END), 0) AS ocr_pending_documents,
                    COALESCE(SUM(CASE WHEN is_missing = 0 AND indexing_status IN ('FAILED', 'ERROR') THEN 1 ELSE 0 END), 0) AS failed_documents,
                    COALESCE(SUM(CASE WHEN is_missing = 0 AND indexing_status IN ('PROTECTED', 'DRM_PROTECTED') THEN 1 ELSE 0 END), 0) AS protected_documents,
                    COALESCE(SUM(CASE WHEN is_missing = 0 AND indexing_status = 'SKIPPED' THEN 1 ELSE 0 END), 0) AS skipped_documents,
                    COALESCE(SUM(CASE WHEN is_missing = 1 OR indexing_status = 'MISSING' THEN 1 ELSE 0 END), 0) AS missing_documents,
                    COALESCE(SUM(CASE WHEN is_missing = 0 AND indexing_status NOT IN ('COMPLETED', 'TEXT_AVAILABLE', 'PARTIAL', 'MIXED_CONTENT') THEN 1 ELSE 0 END), 0) AS unsearchable_content_documents
                FROM documents
                """
            ).fetchone()

            chunks_count = int(
                conn.execute("SELECT COUNT(*) AS c FROM content_chunks").fetchone()["c"]
            )
            fts_count = int(
                conn.execute("SELECT COUNT(*) AS c FROM content_chunks_fts").fetchone()["c"]
            )
            meta_fts_count = int(
                conn.execute("SELECT COUNT(*) AS c FROM documents_metadata_fts").fetchone()["c"]
            )
            pending_jobs = int(
                conn.execute(
                    "SELECT COUNT(*) AS c FROM ocr_jobs WHERE status IN ('PENDING', 'PROCESSING', 'CANCELLED')"
                ).fetchone()["c"]
            )

            return {
                **dict(summary),
                "content_chunks_count": chunks_count,
                "content_fts_count": fts_count,
                "metadata_fts_count": meta_fts_count,
                "pending_ocr_jobs": pending_jobs,
                "fts_in_sync": chunks_count == fts_count,
            }

    def get_search_facets(self) -> dict[str, Any]:
        """Return distinct authors and folders for combined search filter controls."""
        with self.db.connect() as conn:
            author_rows = conn.execute(
                """
                SELECT DISTINCT TRIM(COALESCE(author, '')) AS author
                FROM documents
                WHERE TRIM(COALESCE(author, '')) != '' AND TRIM(author) != 'Tidak Diketahui'
                ORDER BY author COLLATE NOCASE ASC
                """
            ).fetchall()
            folder_rows = conn.execute(
                "SELECT id, parent_id, folder_name, relative_path FROM folders ORDER BY relative_path ASC"
            ).fetchall()
            return {
                "authors": [str(r["author"]) for r in author_rows],
                "folders": [dict(r) for r in folder_rows],
            }

    def get_document_details(self, document_id: int) -> dict[str, Any] | None:
        with self.db.connect() as conn:
            doc = conn.execute(
                """
                SELECT
                    d.*, COALESCE(f.relative_path, '') AS folder_path
                FROM documents d
                LEFT JOIN folders f ON f.id = d.folder_id
                WHERE d.id = ?
                """,
                (document_id,),
            ).fetchone()
            if not doc:
                return None
            doc_dict = dict(doc)
            doc_dict["file_name"] = Path(doc_dict["relative_path"]).name
            doc_dict["errors"] = self.get_document_errors(document_id)

            root_str = self.db.get_setting("active_library_root", "")
            file_exists_on_disk = not bool(doc_dict.get("is_missing"))
            if root_str and Path(root_str).is_dir():
                root = Path(root_str).resolve()
                abs_path = (root / str(doc_dict["relative_path"])).resolve()
                inside_root = str(abs_path) == str(root) or str(abs_path).startswith(
                    str(root) + "\\"
                ) or str(abs_path).startswith(str(root) + "/")
                if inside_root and not abs_path.is_file():
                    file_exists_on_disk = False
                    conn.execute(
                        "UPDATE documents SET is_missing = 1, indexing_status = 'MISSING' WHERE id = ?",
                        (document_id,),
                    )
                    doc_dict["is_missing"] = 1
                    doc_dict["indexing_status"] = "MISSING"
                elif inside_root and abs_path.is_file():
                    file_exists_on_disk = True

            doc_dict["file_exists_on_disk"] = file_exists_on_disk

            if doc_dict["format"] == "PDF":
                pages = conn.execute(
                    """
                    SELECT page_number, extracted_text, ocr_text, extraction_status,
                           ocr_status, is_ocr_candidate, error_message
                    FROM pages
                    WHERE document_id = ?
                    ORDER BY page_number ASC
                    """,
                    (document_id,),
                ).fetchall()
                doc_dict["pages"] = [dict(p) for p in pages]
            else:
                chapters = conn.execute(
                    """
                    SELECT
                        c.id, c.title, c.subchapter_title, c.section_order, c.section_identifier,
                        COALESCE(GROUP_CONCAT(cc.chunk_text, '\n\n'), '') AS plain_text
                    FROM chapters c
                    LEFT JOIN content_chunks cc ON cc.chapter_id = c.id
                    WHERE c.document_id = ?
                    GROUP BY c.id
                    ORDER BY c.section_order ASC
                    """,
                    (document_id,),
                ).fetchall()
                doc_dict["chapters"] = [dict(c) for c in chapters]
            return doc_dict

    def relocate_document_path(self, document_id: int, new_file_path: str) -> dict[str, Any]:
        """Relink a MISSING document to its moved file path within the active library folder."""
        root_str = self.db.get_setting("active_library_root", "")
        if not root_str or not Path(root_str).is_dir():
            raise ValueError("Folder perpustakaan aktif belum dipilih.")

        root = Path(root_str).resolve()
        candidate = Path(new_file_path).resolve()
        if not candidate.is_file():
            raise FileNotFoundError(f"Berkas pengganti tidak ditemukan: {new_file_path}")

        try:
            rel_posix = candidate.relative_to(root).as_posix()
        except ValueError as exc:
            raise ValueError(
                "Berkas pengganti harus berada di dalam folder perpustakaan aktif. "
                "Jika seluruh koleksi dipindah, pilih folder baru melalui Tambahkan Folder."
            ) from exc

        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT id, format FROM documents WHERE id = ?", (document_id,)
            ).fetchone()
            if not row:
                raise ValueError(f"Dokumen ID {document_id} tidak ditemukan.")

            expected_ext = f".{str(row['format']).lower()}"
            if candidate.suffix.lower() != expected_ext:
                raise ValueError(f"Format berkas harus sesuai ({expected_ext}).")

            folder_rel = str(Path(rel_posix).parent).replace("\\", "/")
            if folder_rel == ".":
                folder_rel = ""
            folder_id: int | None = None
            if folder_rel:
                parent_id: int | None = None
                acc: list[str] = []
                for part in [p for p in folder_rel.split("/") if p]:
                    acc.append(part)
                    cur_rel = "/".join(acc)
                    existing = conn.execute(
                        "SELECT id FROM folders WHERE relative_path = ?", (cur_rel,)
                    ).fetchone()
                    if existing:
                        parent_id = int(existing["id"])
                    else:
                        cur = conn.execute(
                            "INSERT INTO folders (parent_id, folder_name, relative_path) VALUES (?, ?, ?)",
                            (parent_id, part, cur_rel),
                        )
                        parent_id = int(cur.lastrowid)
                folder_id = parent_id

            conn.execute(
                """
                UPDATE documents
                SET folder_id = ?, relative_path = ?, is_missing = 0,
                    indexing_status = 'QUEUED', indexing_message = 'Lokasi file diperbarui, menunggu verifikasi indeks.'
                WHERE id = ?
                """,
                (folder_id, rel_posix, document_id),
            )

        return {"document_id": document_id, "relative_path": rel_posix}

    def remove_index_entry(self, document_id: int) -> None:
        """Delete document index rows from library.db without touching the original file on disk."""
        with self.db.connect() as conn:
            conn.execute("DELETE FROM documents WHERE id = ?", (document_id,))
