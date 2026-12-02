"""Offline SQLite FTS5 full-text search query engine with pagination and filtering."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from database import LibraryDatabase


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


def search_documents(db: LibraryDatabase, params: SearchQuery) -> dict[str, Any]:
    fts_expr = _sanitize_fts_query(params.query)
    if not fts_expr:
        return {"total": 0, "items": []}

    where_clauses = ["content_chunks_fts MATCH ?", "d.is_missing = 0"]
    args: list[Any] = [fts_expr]

    if params.format_filter in ("PDF", "EPUB"):
        where_clauses.append("d.format = ?")
        args.append(params.format_filter)

    if params.status_filter:
        where_clauses.append("d.indexing_status = ?")
        args.append(params.status_filter)

    if params.folder_prefix:
        where_clauses.append("d.relative_path LIKE ?")
        args.append(f"{params.folder_prefix}%")

    where_sql = " AND ".join(where_clauses)
    order_sql = {
        "name": "d.title ASC",
        "date": "d.modified_at DESC",
        "relevance": "bm25(content_chunks_fts) ASC",
    }.get(params.sort_by, "bm25(content_chunks_fts) ASC")

    sql = f"""
        SELECT
            d.id AS document_id,
            d.title,
            COALESCE(d.author, 'Tidak Diketahui') AS author,
            d.format,
            d.relative_path,
            COALESCE(f.relative_path, '') AS folder_path,
            p.page_number,
            c.id AS chapter_id,
            c.title AS chapter_title,
            c.subchapter_title,
            c.section_identifier,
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
        WHERE {where_sql}
        ORDER BY {order_sql}
        LIMIT ? OFFSET ?
    """

    count_sql = f"""
        SELECT COUNT(*) AS total
        FROM content_chunks_fts
        JOIN content_chunks cc ON cc.id = content_chunks_fts.rowid
        JOIN documents d ON d.id = cc.document_id
        WHERE {where_sql}
    """

    with db.connect() as conn:
        total = int(conn.execute(count_sql, args).fetchone()["total"])
        rows = conn.execute(sql, [*args, params.limit, params.offset]).fetchall()
        return {
            "total": total,
            "items": [dict(row) for row in rows],
        }
