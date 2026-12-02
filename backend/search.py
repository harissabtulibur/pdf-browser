"""Offline two-layer SQLite FTS5 search engine (Content/OCR + Metadata Fallback)."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from database import LibraryDatabase

FALLBACK_NOTICE_UNINDEXED = (
    "Belum dapat dicari berdasarkan isi dokumen. Hasil ditemukan berdasarkan judul atau metadata."
)
FALLBACK_NOTICE_INDEXED_META = (
    "Kata kunci tidak ditemukan pada isi teks dokumen; hasil ditemukan berdasarkan judul atau metadata."
)


@dataclass(slots=True)
class SearchQuery:
    query: str
    format_filter: str | None = None
    status_filter: str | None = None
    folder_prefix: str | None = None
    sort_by: str = "relevance"  # relevance | name | date
    limit: int = 25
    offset: int = 0


def _sanitize_fts_query(raw: str) -> str:
    """Keep phrase quotes intact while escaping unsafe FTS5 operators."""
    cleaned = raw.strip()
    if not cleaned:
        return ""
    if cleaned.startswith('"') and cleaned.endswith('"') and len(cleaned) > 2:
        inner = cleaned[1:-1].replace('"', '""')
        return f'"{inner}"'
    tokens = [tok.replace('"', "") for tok in cleaned.split() if tok.strip()]
    return " ".join(f'"{tok}"' for tok in tokens)


def _extract_terms(raw: str) -> list[str]:
    cleaned = raw.strip()
    if not cleaned:
        return []
    if cleaned.startswith('"') and cleaned.endswith('"') and len(cleaned) > 2:
        inner = cleaned[1:-1].strip()
        return [inner] if inner else []
    return [tok.replace('"', "").strip() for tok in cleaned.split() if tok.strip()]


def _classify_metadata_match(title: str, file_name: str, terms: list[str]) -> str:
    title_target = f"{title} {file_name}".lower()
    if terms and all(t.lower() in title_target for t in terms):
        return "TITLE"
    return "METADATA"


def search_documents(db: LibraryDatabase, params: SearchQuery) -> dict[str, Any]:
    fts_expr = _sanitize_fts_query(params.query)
    if not fts_expr:
        return {"total": 0, "items": []}

    terms = _extract_terms(params.query)
    shared_filters = ["d.is_missing = 0"]
    filter_args: list[Any] = []

    if params.format_filter in ("PDF", "EPUB"):
        shared_filters.append("d.format = ?")
        filter_args.append(params.format_filter)

    if params.status_filter:
        shared_filters.append("d.indexing_status = ?")
        filter_args.append(params.status_filter)

    if params.folder_prefix:
        shared_filters.append("d.relative_path LIKE ?")
        filter_args.append(f"{params.folder_prefix}%")

    shared_where = " AND ".join(shared_filters)

    content_sql = f"""
        SELECT
            d.id AS document_id,
            d.title,
            COALESCE(d.author, 'Tidak Diketahui') AS author,
            d.format,
            d.relative_path,
            d.indexing_status,
            d.modified_at,
            COALESCE(f.relative_path, '') AS folder_path,
            p.page_number,
            c.id AS chapter_id,
            c.title AS chapter_title,
            c.subchapter_title,
            c.section_identifier,
            cc.source_type,
            cc.start_offset,
            cc.end_offset,
            snippet(content_chunks_fts, 0, '', '', '...', 24) AS snippet_text,
            bm25(content_chunks_fts) AS rank_score
        FROM content_chunks_fts
        JOIN content_chunks cc ON cc.id = content_chunks_fts.rowid
        JOIN documents d ON d.id = cc.document_id
        LEFT JOIN folders f ON f.id = d.folder_id
        LEFT JOIN pages p ON p.id = cc.page_id
        LEFT JOIN chapters c ON c.id = cc.chapter_id
        WHERE content_chunks_fts MATCH ? AND {shared_where}
        ORDER BY bm25(content_chunks_fts) ASC
    """

    meta_sql = f"""
        SELECT
            d.id AS document_id,
            d.title,
            COALESCE(d.author, 'Tidak Diketahui') AS author,
            d.format,
            d.relative_path,
            d.indexing_status,
            d.modified_at,
            COALESCE(d.indexing_message, '') AS indexing_message,
            COALESCE(f.relative_path, '') AS folder_path,
            bm25(documents_metadata_fts) AS rank_score
        FROM documents_metadata_fts
        JOIN documents d ON d.id = documents_metadata_fts.rowid
        LEFT JOIN folders f ON f.id = d.folder_id
        WHERE documents_metadata_fts MATCH ? AND {shared_where}
        ORDER BY bm25(documents_metadata_fts) ASC
    """

    with db.connect() as conn:
        content_rows = conn.execute(content_sql, [fts_expr, *filter_args]).fetchall()
        matched_doc_ids: set[int] = set()
        combined_items: list[dict[str, Any]] = []

        for row in content_rows:
            item = dict(row)
            doc_id = int(item["document_id"])
            matched_doc_ids.add(doc_id)
            source_type = item.get("source_type") or "TEXT"
            item["match_type"] = "OCR" if source_type == "OCR" else "CONTENT"
            item["is_fallback_match"] = False
            item["fallback_notice"] = None
            combined_items.append(item)

        # Layer B: Metadata Fallback Search (for documents with no Layer A content match)
        meta_rows = conn.execute(meta_sql, [fts_expr, *filter_args]).fetchall()
        for row in meta_rows:
            item = dict(row)
            doc_id = int(item["document_id"])
            if doc_id in matched_doc_ids:
                continue
            file_name = item["relative_path"].rsplit("/", 1)[-1]
            match_type = _classify_metadata_match(item["title"], file_name, terms)
            is_fully_indexed = item["indexing_status"] in ("COMPLETED", "TEXT_AVAILABLE")
            notice = (
                FALLBACK_NOTICE_INDEXED_META
                if is_fully_indexed
                else FALLBACK_NOTICE_UNINDEXED
            )
            combined_items.append(
                {
                    "document_id": doc_id,
                    "title": item["title"],
                    "author": item["author"],
                    "format": item["format"],
                    "relative_path": item["relative_path"],
                    "indexing_status": item["indexing_status"],
                    "modified_at": item["modified_at"],
                    "folder_path": item["folder_path"],
                    "page_number": 1 if item["format"] == "PDF" else None,
                    "chapter_id": None,
                    "chapter_title": None,
                    "subchapter_title": None,
                    "section_identifier": None,
                    "source_type": "METADATA",
                    "start_offset": 0,
                    "end_offset": 0,
                    "snippet_text": item["indexing_message"] or f"{item['title']} — {item['relative_path']}",
                    "rank_score": float(item["rank_score"]) + 100.0,
                    "match_type": match_type,
                    "is_fallback_match": True,
                    "fallback_notice": notice,
                }
            )

        if params.sort_by == "name":
            combined_items.sort(key=lambda x: str(x["title"]).lower())
        elif params.sort_by == "date":
            combined_items.sort(key=lambda x: str(x["modified_at"]), reverse=True)
        else:
            combined_items.sort(
                key=lambda x: (1 if x["is_fallback_match"] else 0, float(x["rank_score"]))
            )

        total = len(combined_items)
        paged = combined_items[params.offset : params.offset + params.limit]
        return {
            "total": total,
            "items": paged,
        }
