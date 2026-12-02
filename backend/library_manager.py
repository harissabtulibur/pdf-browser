"""High-level library statistics, document listings, details, bookmarks, and notes service."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from database import LibraryDatabase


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
                    COALESCE(SUM(CASE WHEN indexing_status = 'TEXT_AVAILABLE' THEN 1 ELSE 0 END), 0) AS indexed_documents,
                    COALESCE(SUM(CASE WHEN indexing_status IN ('LIKELY_SCANNED', 'MIXED_CONTENT', 'PROTECTED', 'DRM_PROTECTED', 'PENDING', 'INDEXING') THEN 1 ELSE 0 END), 0) AS unindexed_documents,
                    COALESCE(SUM(CASE WHEN indexing_status = 'ERROR' THEN 1 ELSE 0 END), 0) AS error_documents,
                    COALESCE(SUM(CASE WHEN is_duplicate = 1 THEN 1 ELSE 0 END), 0) AS duplicate_documents,
                    COALESCE(SUM(file_size), 0) AS total_size_bytes
                FROM documents
                WHERE is_missing = 0
                """
            ).fetchone()
            folders = conn.execute(
                "SELECT id, parent_id, folder_name, relative_path FROM folders ORDER BY relative_path ASC"
            ).fetchall()
            db_size = self.db.db_path.stat().st_size if self.db.db_path.exists() else 0
            return {
                **dict(row),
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
    ) -> list[dict[str, Any]]:
        where = ["d.is_missing = 0"]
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

        sql = f"""
            SELECT
                d.id, d.folder_id, COALESCE(f.relative_path, '') AS folder_path,
                d.title, COALESCE(d.author, 'Tidak Diketahui') AS author,
                d.format, d.relative_path, d.file_hash, d.file_size,
                d.total_pages, d.extracted_pages, d.total_sections,
                d.indexing_status, d.job_status, COALESCE(d.indexing_message, '') AS indexing_message,
                d.is_duplicate, d.duplicate_of_path, d.indexed_at, d.modified_at
            FROM documents d
            LEFT JOIN folders f ON f.id = d.folder_id
            WHERE {' AND '.join(where)}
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
                    d.total_pages, d.extracted_pages, d.total_sections,
                    d.indexing_status, d.job_status, COALESCE(d.indexing_message, '') AS indexing_message,
                    d.indexed_at, d.modified_at
                FROM documents d
                LEFT JOIN folders f ON f.id = d.folder_id
                WHERE d.is_missing = 0 AND d.indexing_status != 'TEXT_AVAILABLE'
                ORDER BY d.modified_at DESC
                """
            ).fetchall()
            results = []
            for r in rows:
                item = dict(r)
                item["file_name"] = Path(item["relative_path"]).name
                results.append(item)
            return results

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

            if doc_dict["format"] == "PDF":
                pages = conn.execute(
                    """
                    SELECT page_number, extracted_text, extraction_status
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

    def remove_index_entry(self, document_id: int) -> None:
        """Delete document index rows from library.db without touching the original file on disk."""
        with self.db.connect() as conn:
            conn.execute("DELETE FROM documents WHERE id = ?", (document_id,))
