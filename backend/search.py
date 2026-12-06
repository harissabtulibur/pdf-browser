"""Offline two-layer SQLite FTS5 search engine (Content/OCR + Metadata Fallback) & Search History."""
from __future__ import annotations

import re
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from database import LibraryDatabase

FALLBACK_NOTICE_UNINDEXED = (
    "Dokumen ini ditemukan berdasarkan judul atau metadata. "
    "Isi dokumen belum berhasil diindeks sehingga belum dapat dicari berdasarkan konten."
)
FALLBACK_NOTICE_INDEXED_META = (
    "Kata kunci tidak ditemukan pada isi teks dokumen; hasil ditemukan berdasarkan judul atau metadata."
)

MIN_QUERY_LENGTH = 2
DEFAULT_PAGE_SIZE = 20
MAX_PAGE_SIZE = 100

_WORD_CHAR_RE = re.compile(r"[\w]+", re.UNICODE)


@dataclass(slots=True)
class SearchQuery:
    query: str
    format_filter: str | None = None
    status_filter: str | None = None
    index_filter: str | None = None  # all | indexed | unindexed | ocr | failed
    folder_prefix: str | None = None
    author_filter: str | None = None
    sort_by: str = "relevance"  # relevance | title_asc | title_desc | recent | format | name | date
    include_missing: bool = False
    limit: int = DEFAULT_PAGE_SIZE
    offset: int = 0


def normalize_search_text(raw: str) -> str:
    """Normalize whitespace and smart quotes safely without mutating stored documents."""
    normalized = (
        raw.replace("\u201c", '"')
        .replace("\u201d", '"')
        .replace("\u2018", "'")
        .replace("\u2019", "'")
    )
    return " ".join(normalized.split()).strip()


def parse_query_components(raw: str) -> tuple[list[str], list[str]]:
    """Extract exact quoted phrases and standalone words safely."""
    cleaned = normalize_search_text(raw)
    if not cleaned:
        return [], []

    phrases: list[str] = []
    remainder = cleaned

    if cleaned.count('"') >= 2:
        def _collect_phrase(match: re.Match[str]) -> str:
            inner = normalize_search_text(match.group(1))
            if inner:
                phrases.append(inner)
            return " "

        remainder = re.sub(r'"([^"]+)"', _collect_phrase, cleaned)

    words: list[str] = []
    for tok in remainder.replace('"', " ").split():
        tok_clean = tok.strip()
        if tok_clean and _WORD_CHAR_RE.search(tok_clean):
            words.append(tok_clean)

    return phrases, words


def _build_fts_expression(phrases: list[str], words: list[str]) -> str:
    """Build an injection-safe FTS5 MATCH query expression."""
    parts: list[str] = []
    for phrase in phrases:
        sub_tokens = _WORD_CHAR_RE.findall(phrase)
        if sub_tokens:
            escaped = " ".join(sub_tokens).replace('"', '""')
            parts.append(f'"{escaped}"')
    for word in words:
        sub_tokens = _WORD_CHAR_RE.findall(word)
        if len(sub_tokens) == 1:
            escaped = sub_tokens[0].replace('"', '""')
            parts.append(f'"{escaped}"')
        elif len(sub_tokens) > 1:
            escaped = " ".join(sub_tokens).replace('"', '""')
            parts.append(f'"{escaped}"')
    return " ".join(parts)


def _extract_highlight_terms(phrases: list[str], words: list[str]) -> list[str]:
    terms: list[str] = []
    seen: set[str] = set()
    for item in [*phrases, *words]:
        lowered = item.lower()
        if lowered and lowered not in seen:
            seen.add(lowered)
            terms.append(item)
    return terms


def _find_matched_terms(text: str, terms: list[str]) -> list[str]:
    if not text or not terms:
        return []
    lowered = text.lower()
    matched: list[str] = []
    for term in terms:
        if term.lower() in lowered:
            matched.append(term)
        else:
            sub_words = _WORD_CHAR_RE.findall(term.lower())
            if sub_words and all(sw in lowered for sw in sub_words):
                matched.append(term)
    return matched


def _compute_proximity_bonus(text: str, words: list[str]) -> float:
    if len(words) < 2 or not text:
        return 0.0
    lowered = text.lower()
    positions: list[int] = []
    for w in words:
        idx = lowered.find(w.lower())
        if idx >= 0:
            positions.append(idx)
    if len(positions) < 2:
        return 0.0
    span = max(positions) - min(positions)
    if span <= 40:
        return 18.0
    if span <= 120:
        return 10.0
    return 4.0


def _compute_content_relevance(
    *,
    bm25_raw: float,
    snippet_text: str,
    title: str,
    source_type: str,
    phrases: list[str],
    words: list[str],
) -> float:
    """Transparent deterministic relevance score (higher = more relevant)."""
    bm25_component = max(0.0, min(60.0, -float(bm25_raw) * 10.0))
    lowered_snippet = snippet_text.lower()
    lowered_title = title.lower()

    phrase_hits = sum(1 for p in phrases if p.lower() in lowered_snippet)
    phrase_bonus = phrase_hits * 40.0

    all_tokens = [*phrases, *words]
    matched_tokens = _find_matched_terms(snippet_text, all_tokens)
    coverage_ratio = (len(matched_tokens) / len(all_tokens)) if all_tokens else 0.0
    coverage_bonus = coverage_ratio * 30.0
    if all_tokens and len(matched_tokens) == len(all_tokens):
        coverage_bonus += 15.0

    proximity_bonus = _compute_proximity_bonus(snippet_text, words)
    title_hits = len(_find_matched_terms(lowered_title, all_tokens))
    title_bonus = min(15.0, title_hits * 7.5)
    source_bonus = 10.0 if source_type == "OCR" else 20.0

    # Layer A base 100 ensures content/OCR always outranks Layer B metadata fallback
    return round(
        100.0 + bm25_component + phrase_bonus + coverage_bonus + proximity_bonus + title_bonus + source_bonus,
        4,
    )


def _compute_metadata_relevance(
    *,
    bm25_raw: float,
    title: str,
    file_name: str,
    author: str,
    folder_path: str,
    phrases: list[str],
    words: list[str],
) -> tuple[float, str, list[str]]:
    """Score Layer B metadata matches strictly below Layer A content matches."""
    all_terms = [*phrases, *words]
    matched_fields: list[str] = []
    if _find_matched_terms(title, all_terms):
        matched_fields.append("Judul")
    if _find_matched_terms(file_name, all_terms):
        matched_fields.append("Nama File")
    if _find_matched_terms(author, all_terms):
        matched_fields.append("Penulis")
    if _find_matched_terms(folder_path, all_terms):
        matched_fields.append("Folder")

    title_matches = _find_matched_terms(f"{title} {file_name}", all_terms)
    match_type = "TITLE" if ("Judul" in matched_fields or "Nama File" in matched_fields) else "METADATA"

    bm25_component = max(0.0, min(15.0, -float(bm25_raw) * 2.5))
    field_bonus = (
        (16.0 if "Judul" in matched_fields else 0.0)
        + (12.0 if "Nama File" in matched_fields else 0.0)
        + (7.0 if "Penulis" in matched_fields else 0.0)
        + (5.0 if "Folder" in matched_fields else 0.0)
    )
    coverage = (len(title_matches) / len(all_terms)) * 8.0 if all_terms else 0.0
    score = round(min(85.0, 10.0 + bm25_component + field_bonus + coverage), 4)
    return score, match_type, matched_fields or ["Metadata"]


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _build_shared_filters(params: SearchQuery) -> tuple[str, list[Any]]:
    clauses: list[str] = []
    args: list[Any] = []

    show_missing = (
        params.include_missing
        or params.status_filter == "MISSING"
        or params.index_filter == "failed"
    )
    if not show_missing:
        clauses.append("d.is_missing = 0")

    if params.format_filter in ("PDF", "EPUB"):
        clauses.append("d.format = ?")
        args.append(params.format_filter)

    if params.status_filter and params.status_filter != "ALL":
        clauses.append("d.indexing_status = ?")
        args.append(params.status_filter)

    if params.index_filter == "indexed":
        clauses.append("d.indexing_status IN ('COMPLETED', 'TEXT_AVAILABLE')")
    elif params.index_filter == "unindexed":
        clauses.append("d.indexing_status NOT IN ('COMPLETED', 'TEXT_AVAILABLE')")
    elif params.index_filter == "ocr":
        clauses.append("d.ocr_pages > 0")
    elif params.index_filter == "failed":
        clauses.append(
            "(d.indexing_status IN ('FAILED', 'ERROR', 'PROTECTED', 'DRM_PROTECTED', 'MISSING') "
            "OR d.failed_extract_pages > 0 OR d.failed_ocr_pages > 0)"
        )

    if params.folder_prefix:
        clauses.append("(COALESCE(f.relative_path, '') LIKE ? ESCAPE '\\' OR d.relative_path LIKE ? ESCAPE '\\')")
        escaped_prefix = f"{_escape_like(params.folder_prefix)}%"
        args.extend([escaped_prefix, escaped_prefix])

    if params.author_filter:
        clauses.append("LOWER(COALESCE(d.author, '')) = LOWER(?)")
        args.append(params.author_filter)

    return (" AND ".join(clauses) if clauses else "1=1"), args


def _resolve_item_disk_path(root_dir: Path | None, rel_path: str) -> tuple[str | None, bool]:
    """Resolve physical file path strictly inside active_library_root without touching symlinks or files."""
    if root_dir is None or not rel_path:
        return None, False
    candidate = root_dir / rel_path
    try:
        resolved = candidate.resolve()
        resolved.relative_to(root_dir)
    except (OSError, ValueError):
        return None, False
    if resolved.is_symlink() or not resolved.is_file():
        return None, False
    return str(resolved), True


def _check_db_readiness(conn: sqlite3.Connection) -> tuple[bool, int, int]:
    tables = {
        row["name"]
        for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' "
            "AND name IN ('documents', 'content_chunks_fts', 'documents_metadata_fts')"
        ).fetchall()
    }
    if not {"documents", "content_chunks_fts", "documents_metadata_fts"}.issubset(tables):
        return False, 0, 0
    row = conn.execute(
        """
        SELECT
            COUNT(*) AS total_docs,
            COALESCE(SUM(CASE WHEN indexing_status IN ('COMPLETED', 'TEXT_AVAILABLE', 'PARTIAL', 'MIXED_CONTENT') THEN 1 ELSE 0 END), 0) AS searchable_docs
        FROM documents
        """
    ).fetchone()
    return True, int(row["total_docs"]), int(row["searchable_docs"])


def _read_root_dir_from_conn(conn: sqlite3.Connection) -> Path | None:
    try:
        has_settings = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings'"
        ).fetchone()
        if not has_settings:
            return None
        row = conn.execute(
            "SELECT value FROM settings WHERE key = 'active_library_root'"
        ).fetchone()
        root_str = str(row["value"] if row and row["value"] is not None else "").strip()
        if root_str and Path(root_str).is_dir():
            return Path(root_str).resolve()
    except (sqlite3.Error, OSError):
        return None
    return None


def _sort_search_items(items: list[dict[str, Any]], sort_mode: str) -> None:
    if sort_mode in ("title_asc", "name"):
        items.sort(key=lambda x: (str(x["title"]).lower(), -float(x["rank_score"])))
    elif sort_mode == "title_desc":
        items.sort(key=lambda x: str(x["title"]).lower(), reverse=True)
    elif sort_mode in ("recent", "date"):
        items.sort(
            key=lambda x: (str(x.get("indexed_at") or x["modified_at"]), float(x["rank_score"])),
            reverse=True,
        )
    elif sort_mode == "format":
        items.sort(
            key=lambda x: (str(x["format"]), str(x["title"]).lower(), -float(x["rank_score"]))
        )
    else:
        items.sort(
            key=lambda x: (1 if x["is_fallback_match"] else 0, -float(x["rank_score"]))
        )


def _search_on_connection(
    conn: sqlite3.Connection,
    params: SearchQuery,
    *,
    collect_all: bool = False,
    resolve_paths: bool = True,
) -> dict[str, Any]:
    limit = max(1, min(MAX_PAGE_SIZE, int(params.limit or DEFAULT_PAGE_SIZE)))
    offset = max(0, int(params.offset or 0))
    normalized = normalize_search_text(params.query)

    db_ready, library_total_docs, library_indexed_docs = _check_db_readiness(conn)
    if not db_ready:
        return {
            "status": "db_not_ready",
            "db_ready": False,
            "too_short": False,
            "total": 0,
            "limit": limit,
            "offset": offset,
            "has_more": False,
            "library_total_documents": 0,
            "library_indexed_documents": 0,
            "content_match_count": 0,
            "ocr_match_count": 0,
            "metadata_match_count": 0,
            "has_metadata_fallback": False,
            "query_normalized": normalized,
            "terms": [],
            "items": [],
        }

    if library_total_docs == 0:
        return {
            "status": "empty_library",
            "db_ready": True,
            "too_short": False,
            "total": 0,
            "limit": limit,
            "offset": offset,
            "has_more": False,
            "library_total_documents": 0,
            "library_indexed_documents": 0,
            "content_match_count": 0,
            "ocr_match_count": 0,
            "metadata_match_count": 0,
            "has_metadata_fallback": False,
            "query_normalized": normalized,
            "terms": [],
            "items": [],
        }

    if not normalized:
        return {
            "status": "empty_query",
            "db_ready": True,
            "too_short": False,
            "total": 0,
            "limit": limit,
            "offset": offset,
            "has_more": False,
            "library_total_documents": library_total_docs,
            "library_indexed_documents": library_indexed_docs,
            "content_match_count": 0,
            "ocr_match_count": 0,
            "metadata_match_count": 0,
            "has_metadata_fallback": False,
            "query_normalized": normalized,
            "terms": [],
            "items": [],
        }

    phrases, words = parse_query_components(normalized)
    all_terms = _extract_highlight_terms(phrases, words)
    alnum_count = len("".join(_WORD_CHAR_RE.findall(normalized)))
    if alnum_count > 0 and alnum_count < MIN_QUERY_LENGTH:
        return {
            "status": "too_short",
            "db_ready": True,
            "too_short": True,
            "total": 0,
            "limit": limit,
            "offset": offset,
            "has_more": False,
            "library_total_documents": library_total_docs,
            "library_indexed_documents": library_indexed_docs,
            "content_match_count": 0,
            "ocr_match_count": 0,
            "metadata_match_count": 0,
            "has_metadata_fallback": False,
            "query_normalized": normalized,
            "terms": all_terms,
            "items": [],
        }

    fts_expr = _build_fts_expression(phrases, words)
    shared_where, filter_args = _build_shared_filters(params)
    candidate_cap = max(400, offset + limit * 6)

    combined_items: list[dict[str, Any]] = []
    matched_doc_ids: set[int] = set()
    doc_match_counts: dict[int, int] = {}

    if fts_expr:
        content_sql = f"""
            SELECT
                d.id AS document_id,
                d.title,
                COALESCE(d.author, 'Tidak Diketahui') AS author,
                d.format,
                d.relative_path,
                d.indexing_status,
                d.ocr_status,
                d.is_missing,
                d.indexed_at,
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
                snippet(content_chunks_fts, 0, '', '', '...', 28) AS snippet_text,
                bm25(content_chunks_fts) AS rank_score
            FROM content_chunks_fts
            JOIN content_chunks cc ON cc.id = content_chunks_fts.rowid
            JOIN documents d ON d.id = cc.document_id
            LEFT JOIN folders f ON f.id = d.folder_id
            LEFT JOIN pages p ON p.id = cc.page_id
            LEFT JOIN chapters c ON c.id = cc.chapter_id
            WHERE content_chunks_fts MATCH ? AND {shared_where}
            ORDER BY bm25(content_chunks_fts) ASC
            LIMIT ?
        """
        try:
            content_rows = conn.execute(
                content_sql, [fts_expr, *filter_args, candidate_cap]
            ).fetchall()
        except sqlite3.OperationalError:
            content_rows = []

        for row in content_rows:
            item = dict(row)
            doc_id = int(item["document_id"])
            matched_doc_ids.add(doc_id)
            doc_match_counts[doc_id] = doc_match_counts.get(doc_id, 0) + 1
            source_type = item.get("source_type") or "TEXT"
            snippet = str(item.get("snippet_text") or "")
            relevance = _compute_content_relevance(
                bm25_raw=float(item.get("rank_score") or 0.0),
                snippet_text=snippet,
                title=str(item["title"]),
                source_type=source_type,
                phrases=phrases,
                words=words,
            )
            item["file_name"] = Path(str(item["relative_path"])).name
            item["is_missing"] = bool(item["is_missing"]) or item["indexing_status"] == "MISSING"
            item["match_type"] = "OCR" if source_type == "OCR" else "CONTENT"
            item["is_fallback_match"] = False
            item["fallback_notice"] = None
            item["matched_fields"] = ["Isi OCR"] if source_type == "OCR" else ["Isi Dokumen"]
            item["matched_terms"] = _find_matched_terms(
                f"{snippet} {item.get('chapter_title') or ''} {item.get('subchapter_title') or ''}",
                all_terms,
            ) or all_terms
            item["rank_score"] = relevance
            combined_items.append(item)

    # Also search EPUB chapter/subchapter headings directly in chapters table
    if like_terms := [t for t in [*phrases, *words] if len(t) >= 2]:
        matched_chapter_ids = {
            int(it["chapter_id"]) for it in combined_items if it.get("chapter_id") is not None
        }
        chap_clauses: list[str] = []
        chap_args: list[Any] = []
        for term in like_terms[:6]:
            pat = f"%{_escape_like(term)}%"
            chap_clauses.append(
                "(c.title LIKE ? ESCAPE '\\' OR COALESCE(c.subchapter_title, '') LIKE ? ESCAPE '\\')"
            )
            chap_args.extend([pat, pat])

        chap_sql = f"""
            SELECT
                d.id AS document_id,
                d.title,
                COALESCE(d.author, 'Tidak Diketahui') AS author,
                d.format,
                d.relative_path,
                d.indexing_status,
                d.ocr_status,
                d.is_missing,
                d.indexed_at,
                d.modified_at,
                COALESCE(f.relative_path, '') AS folder_path,
                c.id AS chapter_id,
                c.title AS chapter_title,
                c.subchapter_title,
                c.section_identifier,
                COALESCE(
                    (SELECT cc.chunk_text FROM content_chunks cc WHERE cc.chapter_id = c.id ORDER BY cc.id ASC LIMIT 1),
                    c.title
                ) AS preview_text
            FROM chapters c
            JOIN documents d ON d.id = c.document_id
            LEFT JOIN folders f ON f.id = d.folder_id
            WHERE d.format = 'EPUB' AND ({' AND '.join(chap_clauses)}) AND {shared_where}
            LIMIT ?
        """
        for row in conn.execute(chap_sql, [*chap_args, *filter_args, candidate_cap]).fetchall():
            chap_id = int(row["chapter_id"])
            if chap_id in matched_chapter_ids:
                continue
            item = dict(row)
            doc_id = int(item["document_id"])
            matched_doc_ids.add(doc_id)
            doc_match_counts[doc_id] = doc_match_counts.get(doc_id, 0) + 1
            heading_text = " — ".join(
                part for part in [item.get("chapter_title"), item.get("subchapter_title")] if part
            )
            preview = str(item.pop("preview_text", "") or "")
            snippet = f"{heading_text}: {preview[:220]}" if preview and preview != item.get("chapter_title") else heading_text
            relevance = _compute_content_relevance(
                bm25_raw=-1.2,
                snippet_text=heading_text,
                title=str(item["title"]),
                source_type="TEXT",
                phrases=phrases,
                words=words,
            )
            item["file_name"] = Path(str(item["relative_path"])).name
            item["is_missing"] = bool(item["is_missing"]) or item["indexing_status"] == "MISSING"
            item["page_number"] = None
            item["source_type"] = "TEXT"
            item["start_offset"] = 0
            item["end_offset"] = 0
            item["snippet_text"] = snippet
            item["match_type"] = "CONTENT"
            item["is_fallback_match"] = False
            item["fallback_notice"] = None
            item["matched_fields"] = ["Judul Bab EPUB"]
            item["matched_terms"] = _find_matched_terms(heading_text, all_terms) or all_terms
            item["rank_score"] = relevance
            combined_items.append(item)

    # Layer B: Metadata Fallback Search (FTS5 metadata + parameterized LIKE supplement for filenames with _ or .)
    meta_rows_by_doc: dict[int, dict[str, Any]] = {}
    if fts_expr:
        meta_fts_sql = f"""
            SELECT
                d.id AS document_id,
                d.title,
                COALESCE(d.author, 'Tidak Diketahui') AS author,
                d.format,
                d.relative_path,
                d.indexing_status,
                d.ocr_status,
                d.is_missing,
                d.indexed_at,
                d.modified_at,
                COALESCE(d.indexing_message, '') AS indexing_message,
                COALESCE(f.relative_path, '') AS folder_path,
                bm25(documents_metadata_fts) AS rank_score
            FROM documents_metadata_fts
            JOIN documents d ON d.id = documents_metadata_fts.rowid
            LEFT JOIN folders f ON f.id = d.folder_id
            WHERE documents_metadata_fts MATCH ? AND {shared_where}
            ORDER BY bm25(documents_metadata_fts) ASC
            LIMIT ?
        """
        try:
            for row in conn.execute(meta_fts_sql, [fts_expr, *filter_args, candidate_cap]).fetchall():
                doc_id = int(row["document_id"])
                if doc_id not in matched_doc_ids:
                    meta_rows_by_doc[doc_id] = dict(row)
        except sqlite3.OperationalError:
            pass

    # Parameterized LIKE supplement catches filenames/folders with underscores, dots, or substrings
    like_terms = [t for t in [*phrases, *words] if len(t) >= 2]
    if like_terms:
        like_clauses: list[str] = []
        like_args: list[Any] = []
        for term in like_terms[:6]:
            pat = f"%{_escape_like(term)}%"
            like_clauses.append(
                "(d.title LIKE ? ESCAPE '\\' OR COALESCE(d.author, '') LIKE ? ESCAPE '\\' "
                "OR d.relative_path LIKE ? ESCAPE '\\')"
            )
            like_args.extend([pat, pat, pat])
        like_sql = f"""
            SELECT
                d.id AS document_id,
                d.title,
                COALESCE(d.author, 'Tidak Diketahui') AS author,
                d.format,
                d.relative_path,
                d.indexing_status,
                d.ocr_status,
                d.is_missing,
                d.indexed_at,
                d.modified_at,
                COALESCE(d.indexing_message, '') AS indexing_message,
                COALESCE(f.relative_path, '') AS folder_path,
                -0.5 AS rank_score
            FROM documents d
            LEFT JOIN folders f ON f.id = d.folder_id
            WHERE ({' AND '.join(like_clauses)}) AND {shared_where}
            LIMIT ?
        """
        for row in conn.execute(like_sql, [*like_args, *filter_args, candidate_cap]).fetchall():
            doc_id = int(row["document_id"])
            if doc_id not in matched_doc_ids and doc_id not in meta_rows_by_doc:
                meta_rows_by_doc[doc_id] = dict(row)

    for doc_id, item in meta_rows_by_doc.items():
        file_name = Path(str(item["relative_path"])).name
        folder_path = str(item["folder_path"] or "")
        author = str(item["author"] or "Tidak Diketahui")
        title = str(item["title"])
        meta_score, match_type, matched_fields = _compute_metadata_relevance(
            bm25_raw=float(item.get("rank_score") or 0.0),
            title=title,
            file_name=file_name,
            author=author,
            folder_path=folder_path,
            phrases=phrases,
            words=words,
        )
        is_fully_indexed = item["indexing_status"] in ("COMPLETED", "TEXT_AVAILABLE")
        notice = FALLBACK_NOTICE_INDEXED_META if is_fully_indexed else FALLBACK_NOTICE_UNINDEXED
        doc_match_counts[doc_id] = 1

        meta_summary_parts = [f"Berkas: {file_name}"]
        if folder_path:
            meta_summary_parts.append(f"Folder: {folder_path}")
        if author and author != "Tidak Diketahui":
            meta_summary_parts.append(f"Penulis: {author}")
        if item["indexing_message"]:
            meta_summary_parts.append(str(item["indexing_message"]))

        combined_items.append(
            {
                "document_id": doc_id,
                "title": title,
                "file_name": file_name,
                "author": author,
                "format": item["format"],
                "relative_path": item["relative_path"],
                "indexing_status": item["indexing_status"],
                "ocr_status": item["ocr_status"],
                "is_missing": bool(item["is_missing"]) or item["indexing_status"] == "MISSING",
                "indexed_at": item["indexed_at"],
                "modified_at": item["modified_at"],
                "folder_path": folder_path,
                "page_number": 1 if item["format"] == "PDF" else None,
                "chapter_id": None,
                "chapter_title": None,
                "subchapter_title": None,
                "section_identifier": None,
                "source_type": "METADATA",
                "start_offset": 0,
                "end_offset": 0,
                "snippet_text": " · ".join(meta_summary_parts),
                "rank_score": meta_score,
                "match_type": match_type,
                "is_fallback_match": True,
                "fallback_notice": notice,
                "matched_fields": matched_fields,
                "matched_terms": _find_matched_terms(
                    f"{title} {file_name} {author} {folder_path}",
                    all_terms,
                ) or all_terms,
            }
        )

    for item in combined_items:
        item["total_doc_matches"] = doc_match_counts.get(int(item["document_id"]), 1)

    _sort_search_items(combined_items, params.sort_by)

    content_match_count = sum(1 for x in combined_items if x["match_type"] == "CONTENT")
    ocr_match_count = sum(1 for x in combined_items if x["match_type"] == "OCR")
    metadata_match_count = sum(1 for x in combined_items if x["is_fallback_match"])

    total = len(combined_items)
    selected_items = combined_items if collect_all else combined_items[offset : offset + limit]

    if resolve_paths and selected_items:
        root_dir = _read_root_dir_from_conn(conn)
        for item in selected_items:
            if item.get("is_missing"):
                item["absolute_path"] = None
                item["file_exists_on_disk"] = False
            else:
                abs_path, exists = _resolve_item_disk_path(root_dir, str(item.get("relative_path") or ""))
                item["absolute_path"] = abs_path
                item["file_exists_on_disk"] = exists if root_dir is not None else not bool(item.get("is_missing"))

    return {
        "status": "ok" if total > 0 else "no_results",
        "db_ready": True,
        "too_short": False,
        "total": total,
        "limit": limit,
        "offset": offset,
        "has_more": (offset + len(selected_items)) < total if not collect_all else False,
        "library_total_documents": library_total_docs,
        "library_indexed_documents": library_indexed_docs,
        "content_match_count": content_match_count,
        "ocr_match_count": ocr_match_count,
        "metadata_match_count": metadata_match_count,
        "has_metadata_fallback": metadata_match_count > 0,
        "query_normalized": normalized,
        "terms": all_terms,
        "items": selected_items,
    }


def search_documents(db: LibraryDatabase, params: SearchQuery) -> dict[str, Any]:
    with db.connect() as conn:
        return _search_on_connection(conn, params, collect_all=False, resolve_paths=True)


def _open_readonly_secondary_db(db_path: Path) -> sqlite3.Connection | None:
    if not db_path.is_file() or db_path.stat().st_size == 0:
        return None
    resolved = db_path.resolve()
    try:
        conn = sqlite3.connect(
            f"file:{resolved.as_posix()}?mode=ro",
            uri=True,
            timeout=5.0,
            check_same_thread=False,
        )
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout = 5000;")
        conn.execute("PRAGMA query_only = ON;")
        return conn
    except sqlite3.Error:
        try:
            conn = sqlite3.connect(str(resolved), timeout=5.0, check_same_thread=False)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA busy_timeout = 5000;")
            conn.execute("PRAGMA query_only = ON;")
            return conn
        except sqlite3.Error:
            return None


def search_multi_database(
    active_db: LibraryDatabase,
    params: SearchQuery,
    profiles: list[dict[str, Any]],
) -> dict[str, Any]:
    """Search across active database and registered secondary SQLite databases read-only."""
    limit = max(1, min(MAX_PAGE_SIZE, int(params.limit or DEFAULT_PAGE_SIZE)))
    offset = max(0, int(params.offset or 0))
    normalized = normalize_search_text(params.query)
    active_resolved = active_db.db_path.resolve()

    if not profiles:
        result = search_documents(active_db, params)
        for item in result.get("items", []):
            item.setdefault("database_id", "default")
            item.setdefault("database_name", "Database Utama")
        result["searched_database_count"] = 1
        return result

    per_db_params = SearchQuery(
        query=params.query,
        format_filter=params.format_filter,
        status_filter=params.status_filter,
        index_filter=params.index_filter,
        folder_prefix=params.folder_prefix,
        author_filter=params.author_filter,
        sort_by=params.sort_by,
        include_missing=params.include_missing,
        limit=MAX_PAGE_SIZE,
        offset=0,
    )

    merged_items: list[dict[str, Any]] = []
    root_dirs_by_db: dict[str, Path | None] = {}
    seen_db_paths: set[Path] = set()
    any_db_ready = False
    total_library_docs = 0
    total_indexed_docs = 0
    total_content = 0
    total_ocr = 0
    total_metadata = 0
    searched_database_count = 0
    all_terms: list[str] = []
    too_short_flag = False

    for raw_profile in profiles:
        db_id = str(raw_profile.get("id") or "").strip() or "default"
        db_name = str(raw_profile.get("name") or "").strip() or "Database"
        raw_path = raw_profile.get("db_path") or raw_profile.get("dbPath")
        if not isinstance(raw_path, str) or not raw_path.strip():
            continue
        candidate_path = Path(raw_path).resolve()
        if candidate_path in seen_db_paths:
            continue
        seen_db_paths.add(candidate_path)

        is_active = bool(raw_profile.get("is_active") or raw_profile.get("isActive")) or (
            candidate_path == active_resolved
        )

        sub_res: dict[str, Any] | None = None
        if is_active:
            with active_db.connect() as conn:
                root_dirs_by_db[db_id] = _read_root_dir_from_conn(conn)
                sub_res = _search_on_connection(
                    conn, per_db_params, collect_all=True, resolve_paths=False
                )
        else:
            sec_conn = _open_readonly_secondary_db(candidate_path)
            if sec_conn is None:
                continue
            try:
                root_dirs_by_db[db_id] = _read_root_dir_from_conn(sec_conn)
                sub_res = _search_on_connection(
                    sec_conn, per_db_params, collect_all=True, resolve_paths=False
                )
            except sqlite3.Error:
                sub_res = None
            finally:
                try:
                    sec_conn.close()
                except Exception:
                    pass

        if sub_res is None:
            continue

        searched_database_count += 1
        if sub_res.get("db_ready"):
            any_db_ready = True
        total_library_docs += int(sub_res.get("library_total_documents") or 0)
        total_indexed_docs += int(sub_res.get("library_indexed_documents") or 0)
        total_content += int(sub_res.get("content_match_count") or 0)
        total_ocr += int(sub_res.get("ocr_match_count") or 0)
        total_metadata += int(sub_res.get("metadata_match_count") or 0)
        if sub_res.get("too_short"):
            too_short_flag = True
        if not all_terms and sub_res.get("terms"):
            all_terms = list(sub_res["terms"])

        for item in sub_res.get("items", []):
            item["database_id"] = db_id
            item["database_name"] = db_name
            merged_items.append(item)

    if searched_database_count == 0:
        fallback = search_documents(active_db, params)
        for item in fallback.get("items", []):
            item.setdefault("database_id", "default")
            item.setdefault("database_name", "Database Utama")
        fallback["searched_database_count"] = 1
        return fallback

    if not any_db_ready:
        status = "db_not_ready"
    elif total_library_docs == 0:
        status = "empty_library"
    elif not normalized:
        status = "empty_query"
    elif too_short_flag:
        status = "too_short"
    elif merged_items:
        status = "ok"
    else:
        status = "no_results"

    _sort_search_items(merged_items, params.sort_by)
    total = len(merged_items)
    paged = merged_items[offset : offset + limit]

    for item in paged:
        db_id = str(item.get("database_id") or "default")
        root_dir = root_dirs_by_db.get(db_id)
        if item.get("is_missing"):
            item["absolute_path"] = None
            item["file_exists_on_disk"] = False
        else:
            abs_path, exists = _resolve_item_disk_path(root_dir, str(item.get("relative_path") or ""))
            item["absolute_path"] = abs_path
            item["file_exists_on_disk"] = (
                exists if root_dir is not None else not bool(item.get("is_missing"))
            )

    return {
        "status": status,
        "db_ready": any_db_ready,
        "too_short": too_short_flag,
        "total": total,
        "limit": limit,
        "offset": offset,
        "has_more": (offset + len(paged)) < total,
        "library_total_documents": total_library_docs,
        "library_indexed_documents": total_indexed_docs,
        "content_match_count": total_content,
        "ocr_match_count": total_ocr,
        "metadata_match_count": total_metadata,
        "has_metadata_fallback": total_metadata > 0,
        "searched_database_count": searched_database_count,
        "query_normalized": normalized,
        "terms": all_terms,
        "items": paged,
    }



def record_search_history(
    db: LibraryDatabase, query: str, result_count: int = 0
) -> dict[str, Any] | None:
    """Persist search query text only (never document content) into local search_history."""
    cleaned = normalize_search_text(query)
    if not cleaned:
        return None
    alnum_count = len("".join(_WORD_CHAR_RE.findall(cleaned)))
    if alnum_count < MIN_QUERY_LENGTH:
        return None
    normalized_key = cleaned.lower()

    with db.connect() as conn:
        conn.execute(
            """
            INSERT INTO search_history (query_text, normalized_query, result_count, search_count, last_searched_at)
            VALUES (?, ?, ?, 1, datetime('now'))
            ON CONFLICT(normalized_query) DO UPDATE SET
                query_text = excluded.query_text,
                result_count = excluded.result_count,
                search_count = search_history.search_count + 1,
                last_searched_at = datetime('now')
            """,
            (cleaned, normalized_key, max(0, int(result_count))),
        )
        row = conn.execute(
            """
            SELECT id, query_text, normalized_query, result_count, search_count, last_searched_at
            FROM search_history
            WHERE normalized_query = ?
            """,
            (normalized_key,),
        ).fetchone()
        return dict(row) if row else None


def get_search_history(db: LibraryDatabase, limit: int = 15) -> list[dict[str, Any]]:
    bounded = max(1, min(100, int(limit)))
    with db.connect() as conn:
        rows = conn.execute(
            """
            SELECT id, query_text, normalized_query, result_count, search_count, last_searched_at
            FROM search_history
            ORDER BY last_searched_at DESC, id DESC
            LIMIT ?
            """,
            (bounded,),
        ).fetchall()
        return [dict(r) for r in rows]


def delete_search_history_item(db: LibraryDatabase, history_id: int) -> dict[str, Any]:
    with db.connect() as conn:
        conn.execute("DELETE FROM search_history WHERE id = ?", (int(history_id),))
    return {"deleted_id": int(history_id)}


def clear_search_history(db: LibraryDatabase) -> dict[str, Any]:
    with db.connect() as conn:
        conn.execute("DELETE FROM search_history")
    return {"cleared": True}
