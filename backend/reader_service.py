"""Offline Phase 4 reader backend: PDF byte-range streaming, EPUB chapter/resource sanitization,
and SQLite persistence for bookmarks, notes, reading history, and reader settings.
"""
from __future__ import annotations

import base64
import html
import logging
import mimetypes
import posixpath
import re
import xml.etree.ElementTree as ET
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import unquote

from database import LibraryDatabase
from search import _extract_highlight_terms, parse_query_components

logger = logging.getLogger("uol.reader_service")


def parse_search_query(query: str) -> dict[str, list[str]]:
    phrases, words = parse_query_components(query)
    return {
        "phrases": phrases,
        "words": words,
        "all_terms": _extract_highlight_terms(phrases, words),
    }

MAX_PDF_RANGE_BYTES = 512 * 1024  # 512 KB max per IPC range fetch
MAX_EPUB_COVER_BYTES = 5 * 1024 * 1024
MAX_EPUB_RESOURCE_BYTES = 10 * 1024 * 1024

ALLOWED_EPUB_IMAGE_EXTS = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".svg": "image/svg+xml",
    ".avif": "image/avif",
}

FORBIDDEN_HTML_TAGS = {
    "script",
    "style",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "applet",
    "form",
    "input",
    "button",
    "textarea",
    "select",
    "option",
    "meta",
    "link",
    "base",
    "noscript",
    "template",
    "audio",
    "video",
    "source",
    "track",
    "canvas",
    "svg",
    "math",
}

ALLOWED_HTML_TAGS = {
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "p",
    "br",
    "hr",
    "div",
    "span",
    "section",
    "article",
    "aside",
    "header",
    "footer",
    "main",
    "nav",
    "blockquote",
    "pre",
    "code",
    "kbd",
    "samp",
    "var",
    "em",
    "strong",
    "b",
    "i",
    "u",
    "s",
    "del",
    "ins",
    "mark",
    "small",
    "sub",
    "sup",
    "abbr",
    "cite",
    "q",
    "dfn",
    "time",
    "ul",
    "ol",
    "li",
    "dl",
    "dt",
    "dd",
    "table",
    "caption",
    "colgroup",
    "col",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "th",
    "td",
    "figure",
    "figcaption",
    "img",
    "a",
    "ruby",
    "rt",
    "rp",
    "bdi",
    "bdo",
}

VOID_HTML_TAGS = {"br", "hr", "img", "col"}

SAFE_GLOBAL_ATTRS = {"id", "title", "lang", "dir", "role", "aria-label"}
SAFE_TABLE_ATTRS = {"colspan", "rowspan", "scope", "headers"}


def _safe_zip_member_path(raw_path: str, base_dir: str = "") -> str | None:
    """Resolve and normalize a POSIX ZIP member path, rejecting traversal or schemes."""
    if not raw_path:
        return None
    cleaned = unquote(raw_path).strip().replace("\\", "/")
    low = cleaned.lower()
    if any(
        low.startswith(prefix)
        for prefix in ("http://", "https://", "file:", "javascript:", "vbscript:", "data:", "//")
    ):
        return None
    if "\x00" in cleaned:
        return None
    cleaned = cleaned.split("#", 1)[0].split("?", 1)[0]
    if not cleaned:
        return None
    if cleaned.startswith("/"):
        joined = posixpath.normpath(cleaned.lstrip("/"))
    elif base_dir:
        joined = posixpath.normpath(posixpath.join(base_dir, cleaned))
    else:
        joined = posixpath.normpath(cleaned)
    if joined == "." or joined.startswith("..") or "/../" in f"/{joined}/":
        return None
    return joined


def _sanitize_svg_bytes(raw_bytes: bytes) -> bytes:
    """Strip script, foreignObject, and event handlers from inline SVG image resources."""
    text = raw_bytes.decode("utf-8", errors="replace")
    text = re.sub(r"<\s*script\b[^>]*>.*?<\s*/\s*script\s*>", "", text, flags=re.IGNORECASE | re.DOTALL)
    text = re.sub(
        r"<\s*foreignObject\b[^>]*>.*?<\s*/\s*foreignObject\s*>",
        "",
        text,
        flags=re.IGNORECASE | re.DOTALL,
    )
    text = re.sub(r"\son[a-z]+\s*=\s*(['\"]).*?\1", "", text, flags=re.IGNORECASE | re.DOTALL)
    text = re.sub(r"\son[a-z]+\s*=\s*[^\s>]+", "", text, flags=re.IGNORECASE)
    text = re.sub(r"(href|xlink:href)\s*=\s*(['\"])\s*javascript:.*?\2", "", text, flags=re.IGNORECASE)
    return text.encode("utf-8")


class _EpubSafeHtmlSanitizer(HTMLParser):
    """Strict allowlist HTML sanitizer for EPUB XHTML chapters."""

    def __init__(self, chapter_zip_dir: str, valid_zip_members: set[str]) -> None:
        super().__init__(convert_charrefs=False)
        self.chapter_zip_dir = chapter_zip_dir
        self.valid_zip_members = valid_zip_members
        self._skip_stack: list[str] = []
        self._parts: list[str] = []
        self._text_parts: list[str] = []
        self.anchors: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        low = tag.lower()
        if self._skip_stack:
            if low in FORBIDDEN_HTML_TAGS:
                self._skip_stack.append(low)
            return

        if low in FORBIDDEN_HTML_TAGS:
            if low not in VOID_HTML_TAGS:
                self._skip_stack.append(low)
            return

        if low not in ALLOWED_HTML_TAGS:
            return

        attr_map = {k.lower(): (v or "") for k, v in attrs if k}
        out_attrs: list[str] = []

        for attr_name in SAFE_GLOBAL_ATTRS:
            if attr_name in attr_map and attr_map[attr_name].strip():
                val = attr_map[attr_name].strip()
                if attr_name == "id":
                    val = re.sub(r"[^A-Za-z0-9_.:-]", "_", val)
                    if val and val not in self.anchors:
                        self.anchors.append(val)
                out_attrs.append(f'{attr_name}="{html.escape(val, quote=True)}"')

        if low in ("th", "td", "col", "colgroup"):
            for attr_name in SAFE_TABLE_ATTRS:
                if attr_name in attr_map and attr_map[attr_name].strip():
                    out_attrs.append(
                        f'{attr_name}="{html.escape(attr_map[attr_name].strip(), quote=True)}"'
                    )

        if low == "img":
            raw_src = attr_map.get("src", "").strip()
            alt_text = attr_map.get("alt", "").strip()
            resolved_member = _safe_zip_member_path(raw_src, self.chapter_zip_dir)
            if resolved_member and resolved_member in self.valid_zip_members:
                out_attrs.append(
                    f'data-epub-src="{html.escape(resolved_member, quote=True)}"'
                )
                out_attrs.append(f'alt="{html.escape(alt_text, quote=True)}"')
                out_attrs.append('loading="lazy"')
                out_attrs.append('class="uol-epub-img"')
                self._parts.append(f"<img {' '.join(out_attrs)} />")
            return

        if low == "a":
            raw_href = attr_map.get("href", "").strip()
            low_href = raw_href.lower()
            if not raw_href or low_href.startswith(("javascript:", "vbscript:", "data:", "file:")):
                out_attrs.append('data-blocked-link="true"')
            elif low_href.startswith(("http://", "https://", "mailto:", "ftp://", "//")):
                out_attrs.append('href="#external-blocked"')
                out_attrs.append('data-external-blocked="true"')
                out_attrs.append(f'data-external-url="{html.escape(raw_href, quote=True)}"')
                out_attrs.append('rel="noopener noreferrer"')
            elif raw_href.startswith("#"):
                anchor = re.sub(r"[^A-Za-z0-9_.:-]", "_", raw_href[1:])
                out_attrs.append(f'href="#{html.escape(anchor, quote=True)}"')
                out_attrs.append(f'data-epub-anchor="{html.escape(anchor, quote=True)}"')
            else:
                file_part, _, frag_part = raw_href.partition("#")
                target_member = _safe_zip_member_path(file_part, self.chapter_zip_dir)
                if target_member and target_member in self.valid_zip_members:
                    out_attrs.append('href="#epub-internal"')
                    out_attrs.append(
                        f'data-epub-href="{html.escape(target_member, quote=True)}"'
                    )
                    if frag_part:
                        safe_frag = re.sub(r"[^A-Za-z0-9_.:-]", "_", frag_part)
                        out_attrs.append(
                            f'data-epub-anchor="{html.escape(safe_frag, quote=True)}"'
                        )
                else:
                    out_attrs.append('data-blocked-link="true"')

        attr_str = f" {' '.join(out_attrs)}" if out_attrs else ""
        if low in VOID_HTML_TAGS:
            self._parts.append(f"<{low}{attr_str} />")
        else:
            self._parts.append(f"<{low}{attr_str}>")

    def handle_endtag(self, tag: str) -> None:
        low = tag.lower()
        if self._skip_stack:
            if low == self._skip_stack[-1]:
                self._skip_stack.pop()
            elif low in self._skip_stack:
                while self._skip_stack and self._skip_stack[-1] != low:
                    self._skip_stack.pop()
                if self._skip_stack:
                    self._skip_stack.pop()
            return
        if low in ALLOWED_HTML_TAGS and low not in VOID_HTML_TAGS:
            self._parts.append(f"</{low}>")
            if low in ("p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "blockquote"):
                self._text_parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_stack:
            return
        self._parts.append(html.escape(data, quote=False))
        self._text_parts.append(data)

    def handle_entityref(self, name: str) -> None:
        if self._skip_stack:
            return
        self._parts.append(f"&{name};")
        self._text_parts.append(html.unescape(f"&{name};"))

    def handle_charref(self, name: str) -> None:
        if self._skip_stack:
            return
        self._parts.append(f"&#{name};")
        self._text_parts.append(html.unescape(f"&#{name};"))

    def get_sanitized_html(self) -> str:
        return "".join(self._parts).strip()

    def get_plain_text(self) -> str:
        raw = "".join(self._text_parts)
        return "\n".join(line.strip() for line in raw.splitlines() if line.strip())


def sanitize_epub_html_fragment(
    raw_html: str, chapter_zip_path: str = "", valid_zip_members: set[str] | None = None
) -> tuple[str, str, list[str]]:
    """Sanitize EPUB HTML safely, returning (sanitized_html, plain_text, anchors)."""
    # Extract <body> content if present
    body_match = re.search(r"<body\b[^>]*>(.*?)</body>", raw_html, flags=re.IGNORECASE | re.DOTALL)
    fragment = body_match.group(1) if body_match else raw_html
    chapter_dir = posixpath.dirname(chapter_zip_path) if chapter_zip_path else ""
    sanitizer = _EpubSafeHtmlSanitizer(chapter_dir, valid_zip_members or set())
    sanitizer.feed(fragment)
    sanitizer.close()
    return sanitizer.get_sanitized_html(), sanitizer.get_plain_text(), sanitizer.anchors


def _resolve_document_path(db: LibraryDatabase, document_id: int) -> tuple[dict[str, Any], Path | None, str | None]:
    """Verify document_id and confine its physical path strictly within active_library_root."""
    with db.connect() as conn:
        row = conn.execute(
            """
            SELECT d.*, COALESCE(f.relative_path, '') AS folder_path
            FROM documents d
            LEFT JOIN folders f ON f.id = d.folder_id
            WHERE d.id = ?
            """,
            (document_id,),
        ).fetchone()
        if not row:
            raise ValueError(f"Dokumen ID {document_id} tidak ditemukan.")
        doc_dict = dict(row)

    root_str = db.get_setting("active_library_root", "")
    if not root_str or not Path(root_str).is_dir():
        return doc_dict, None, "Folder utama perpustakaan belum dipilih atau tidak ditemukan di disk."

    root = Path(root_str).resolve()
    rel_path = str(doc_dict["relative_path"])
    candidate = root / rel_path
    try:
        resolved = candidate.resolve()
    except OSError:
        resolved = candidate.absolute()

    try:
        resolved.relative_to(root)
    except ValueError:
        return doc_dict, None, "Akses ditolak: lokasi berkas berada di luar folder perpustakaan aktif."

    if resolved.is_symlink() or not resolved.is_file():
        with db.connect() as conn:
            conn.execute(
                "UPDATE documents SET is_missing = 1, indexing_status = 'MISSING' WHERE id = ?",
                (document_id,),
            )
        doc_dict["is_missing"] = 1
        doc_dict["indexing_status"] = "MISSING"
        return doc_dict, None, f"Berkas sumber tidak ditemukan di disk: {rel_path}"

    return doc_dict, resolved, None


def get_pdf_file_info(db: LibraryDatabase, document_id: int) -> dict[str, Any]:
    doc_dict, abs_path, missing_err = _resolve_document_path(db, document_id)
    if str(doc_dict.get("format")) != "PDF":
        raise ValueError("Dokumen yang diminta bukan berformat PDF.")

    actual_size = abs_path.stat().st_size if abs_path else int(doc_dict.get("file_size") or 0)
    extracted_pages = int(doc_dict.get("extracted_pages") or 0)
    ocr_pages = int(doc_dict.get("ocr_pages") or 0)
    return {
        "document_id": document_id,
        "title": doc_dict["title"],
        "relative_path": doc_dict["relative_path"],
        "absolute_path": str(abs_path) if abs_path else None,
        "file_size": actual_size,
        "total_pages": int(doc_dict.get("total_pages") or 0),
        "extracted_pages": extracted_pages,
        "ocr_pages": ocr_pages,
        "indexing_status": doc_dict["indexing_status"],
        "ocr_status": doc_dict.get("ocr_status") or "NOT_NEEDED",
        "file_exists_on_disk": abs_path is not None,
        "has_searchable_text": (extracted_pages + ocr_pages) > 0,
        "error": missing_err,
    }


def read_pdf_byte_range(
    db: LibraryDatabase, document_id: int, offset: int, length: int
) -> dict[str, Any]:
    if offset < 0 or length <= 0 or length > MAX_PDF_RANGE_BYTES:
        raise ValueError(
            f"Rentang pembacaan byte PDF tidak valid (maksimal {MAX_PDF_RANGE_BYTES} byte per permintaan)."
        )
    doc_dict, abs_path, missing_err = _resolve_document_path(db, document_id)
    if str(doc_dict.get("format")) != "PDF":
        raise ValueError("Dokumen yang diminta bukan berformat PDF.")
    if abs_path is None:
        raise FileNotFoundError(missing_err or "Berkas PDF tidak ditemukan di disk.")

    file_size = abs_path.stat().st_size
    if offset >= file_size:
        return {
            "document_id": document_id,
            "offset": offset,
            "bytes_read": 0,
            "file_size": file_size,
            "data_base64": "",
        }
    with abs_path.open("rb") as fh:
        fh.seek(offset)
        chunk = fh.read(length)
    return {
        "document_id": document_id,
        "offset": offset,
        "bytes_read": len(chunk),
        "file_size": file_size,
        "data_base64": base64.b64encode(chunk).decode("ascii"),
    }


def get_pdf_page_text(db: LibraryDatabase, document_id: int, page_number: int) -> dict[str, Any]:
    with db.connect() as conn:
        row = conn.execute(
            """
            SELECT page_number, extracted_text, ocr_text, extraction_status, ocr_status, error_message
            FROM pages
            WHERE document_id = ? AND page_number = ?
            """,
            (document_id, page_number),
        ).fetchone()
        if not row:
            return {
                "document_id": document_id,
                "page_number": page_number,
                "extracted_text": "",
                "ocr_text": "",
                "extraction_status": "NO_TEXT",
                "ocr_status": "NONE",
                "error_message": None,
            }
        return {"document_id": document_id, **dict(row)}


def search_within_pdf(db: LibraryDatabase, document_id: int, query: str) -> dict[str, Any]:
    """Search inside an indexed/OCR PDF using stored SQLite page text without re-running OCR."""
    parsed = parse_search_query(query)
    terms = parsed["all_terms"]
    if not terms:
        return {
            "document_id": document_id,
            "searchable_available": True,
            "total_occurrences": 0,
            "matches": [],
            "notice": None,
        }

    with db.connect() as conn:
        doc_row = conn.execute(
            "SELECT id, format, total_pages, extracted_pages, ocr_pages, indexing_status FROM documents WHERE id = ?",
            (document_id,),
        ).fetchone()
        if not doc_row:
            raise ValueError(f"Dokumen ID {document_id} tidak ditemukan.")

        rows = conn.execute(
            """
            SELECT page_number, extracted_text, ocr_text, extraction_status, ocr_status
            FROM pages
            WHERE document_id = ?
            ORDER BY page_number ASC
            """,
            (document_id,),
        ).fetchall()

    any_text = any(
        (str(r["extracted_text"] or "").strip() or str(r["ocr_text"] or "").strip())
        for r in rows
    )
    if not any_text:
        return {
            "document_id": document_id,
            "searchable_available": False,
            "total_occurrences": 0,
            "matches": [],
            "notice": (
                "Pencarian isi dokumen belum tersedia karena PDF hasil pindai ini belum memiliki teks OCR. "
                "Jalankan OCR lokal melalui halaman Dashboard atau Dokumen Belum Terindeks."
            ),
        }

    matches: list[dict[str, Any]] = []
    total_occurrences = 0
    phrases_low = [p.lower() for p in parsed["phrases"]]
    words_low = [w.lower() for w in parsed["words"]]
    all_low = [t.lower() for t in terms]

    for r in rows:
        ext = str(r["extracted_text"] or "")
        ocr = str(r["ocr_text"] or "")
        combined = "\n".join(part for part in (ext, ocr) if part).strip()
        if not combined:
            continue
        low = combined.lower()
        if not (all(p in low for p in phrases_low) and all(w in low for w in words_low)):
            continue

        count = sum(low.count(t) for t in all_low)
        total_occurrences += max(1, count)
        source_type = "OCR" if (ocr and not ext) or (ocr and any(t in ocr.lower() and t not in ext.lower() for t in all_low)) else "TEXT"

        # Extract compact snippet around first matched term
        first_pos = len(low)
        for t in all_low:
            pos = low.find(t)
            if pos != -1 and pos < first_pos:
                first_pos = pos
        start = max(0, first_pos - 70)
        end = min(len(combined), first_pos + 140)
        snippet = ("..." if start > 0 else "") + " ".join(combined[start:end].split()) + ("..." if end < len(combined) else "")
        matches.append(
            {
                "page_number": int(r["page_number"]),
                "match_count": max(1, count),
                "source_type": source_type,
                "snippet": snippet,
            }
        )

    return {
        "document_id": document_id,
        "searchable_available": True,
        "total_occurrences": total_occurrences,
        "matches": matches,
        "notice": None,
    }


def _parse_epub_package(zf: zipfile.ZipFile) -> dict[str, Any]:
    """Parse OPF metadata, spine order, manifest, cover path, and TOC from an open EPUB ZIP."""
    names = set(zf.namelist())
    if "META-INF/encryption.xml" in names or "META-INF/rights.xml" in names:
        raise PermissionError("EPUB dilindungi DRM sehingga tidak dapat dibuka oleh reader.")
    if "META-INF/container.xml" not in names:
        raise ValueError("Struktur EPUB tidak valid: META-INF/container.xml tidak ditemukan.")

    container_root = ET.fromstring(zf.read("META-INF/container.xml"))
    rootfile_el = container_root.find(".//{*}rootfile")
    if rootfile_el is None or not rootfile_el.attrib.get("full-path"):
        raise ValueError("Struktur EPUB tidak valid: berkas OPF tidak tercantum.")

    opf_path = _safe_zip_member_path(rootfile_el.attrib["full-path"])
    if not opf_path or opf_path not in names:
        raise ValueError("Berkas metadata OPF tidak ditemukan di dalam arsip EPUB.")

    opf_dir = posixpath.dirname(opf_path)
    opf_root = ET.fromstring(zf.read(opf_path))

    title_el = opf_root.find(".//{*}metadata/{*}title")
    creator_el = opf_root.find(".//{*}metadata/{*}creator")
    title = title_el.text.strip() if title_el is not None and title_el.text else None
    author = creator_el.text.strip() if creator_el is not None and creator_el.text else None

    manifest: dict[str, dict[str, str]] = {}
    cover_id: str | None = None
    cover_href: str | None = None
    ncx_href: str | None = None
    nav_href: str | None = None

    for meta in opf_root.findall(".//{*}metadata/{*}meta"):
        if meta.attrib.get("name", "").lower() == "cover":
            cover_id = meta.attrib.get("content", "").strip()

    for item in opf_root.findall(".//{*}manifest/{*}item"):
        item_id = item.attrib.get("id", "").strip()
        href = item.attrib.get("href", "").strip()
        media_type = item.attrib.get("media-type", "").strip().lower()
        props = item.attrib.get("properties", "").lower().split()
        resolved = _safe_zip_member_path(href, opf_dir)
        if not item_id or not resolved:
            continue
        manifest[item_id] = {"href": resolved, "media_type": media_type}
        if "cover-image" in props or (cover_id and item_id == cover_id):
            cover_href = resolved
        if media_type == "application/x-dtbncx+xml":
            ncx_href = resolved
        if "nav" in props:
            nav_href = resolved

    spine_items: list[dict[str, Any]] = []
    for idx, itemref in enumerate(opf_root.findall(".//{*}spine/{*}itemref"), start=1):
        idref = itemref.attrib.get("idref", "").strip()
        if idref in manifest:
            m = manifest[idref]
            if "html" in m["media_type"] or m["href"].lower().endswith((".xhtml", ".html", ".htm")):
                spine_items.append(
                    {
                        "spine_index": idx,
                        "section_identifier": m["href"],
                    }
                )

    toc_entries: list[dict[str, Any]] = []
    if nav_href and nav_href in names:
        try:
            nav_html = zf.read(nav_href).decode("utf-8", errors="replace")
            nav_dir = posixpath.dirname(nav_href)
            nav_root = ET.fromstring(nav_html)
            for nav_el in nav_root.findall(".//{*}nav"):
                nav_type = nav_el.attrib.get("{http://www.idpf.org/2007/ops}type") or nav_el.attrib.get("epub:type") or ""
                if nav_type and nav_type != "toc":
                    continue
                for a_el in nav_el.findall(".//{*}a"):
                    href_raw = a_el.attrib.get("href", "").strip()
                    label = " ".join("".join(a_el.itertext()).split())
                    if not href_raw or not label:
                        continue
                    file_part, _, frag_part = href_raw.partition("#")
                    target_sec = _safe_zip_member_path(file_part, nav_dir) if file_part else nav_href
                    if target_sec:
                        toc_entries.append(
                            {
                                "label": label,
                                "section_identifier": target_sec,
                                "anchor_id": frag_part or None,
                            }
                        )
                if toc_entries:
                    break
        except Exception:
            toc_entries = []

    if not toc_entries and ncx_href and ncx_href in names:
        try:
            ncx_dir = posixpath.dirname(ncx_href)
            ncx_root = ET.fromstring(zf.read(ncx_href))

            def _walk_navpoints(parent_el: ET.Element, depth: int = 0) -> None:
                for np in parent_el.findall("./{*}navPoint"):
                    text_el = np.find("./{*}navLabel/{*}text")
                    content_el = np.find("./{*}content")
                    label = text_el.text.strip() if text_el is not None and text_el.text else ""
                    src = content_el.attrib.get("src", "").strip() if content_el is not None else ""
                    if label and src:
                        file_part, _, frag_part = src.partition("#")
                        target_sec = _safe_zip_member_path(file_part, ncx_dir)
                        if target_sec:
                            toc_entries.append(
                                {
                                    "label": label,
                                    "section_identifier": target_sec,
                                    "anchor_id": frag_part or None,
                                    "depth": depth,
                                }
                            )
                    _walk_navpoints(np, depth + 1)

            nav_map = ncx_root.find(".//{*}navMap")
            if nav_map is not None:
                _walk_navpoints(nav_map, 0)
        except Exception:
            toc_entries = []

    return {
        "title": title,
        "author": author,
        "opf_dir": opf_dir,
        "cover_href": cover_href,
        "spine": spine_items,
        "toc": toc_entries,
        "valid_members": names,
    }


def get_epub_metadata_and_toc(db: LibraryDatabase, document_id: int) -> dict[str, Any]:
    doc_dict, abs_path, missing_err = _resolve_document_path(db, document_id)
    if str(doc_dict.get("format")) != "EPUB":
        raise ValueError("Dokumen yang diminta bukan berformat EPUB.")

    with db.connect() as conn:
        db_chapters = [
            dict(r)
            for r in conn.execute(
                """
                SELECT id, title, subchapter_title, section_order, section_identifier
                FROM chapters
                WHERE document_id = ?
                ORDER BY section_order ASC, id ASC
                """,
                (document_id,),
            ).fetchall()
        ]

    if abs_path is None:
        return {
            "document_id": document_id,
            "title": doc_dict["title"],
            "author": doc_dict.get("author") or "Tidak Diketahui",
            "relative_path": doc_dict["relative_path"],
            "absolute_path": None,
            "file_exists_on_disk": False,
            "error": missing_err,
            "cover_data_url": None,
            "chapters": db_chapters,
            "toc": [],
        }

    try:
        with zipfile.ZipFile(abs_path, "r") as zf:
            pkg = _parse_epub_package(zf)
            cover_data_url: str | None = None
            cover_href = pkg.get("cover_href")
            if cover_href and cover_href in pkg["valid_members"]:
                ext = posixpath.splitext(cover_href)[1].lower()
                mime = ALLOWED_EPUB_IMAGE_EXTS.get(ext)
                if mime:
                    raw_cover = zf.read(cover_href)
                    if len(raw_cover) <= MAX_EPUB_COVER_BYTES:
                        if ext == ".svg":
                            raw_cover = _sanitize_svg_bytes(raw_cover)
                        cover_data_url = f"data:{mime};base64,{base64.b64encode(raw_cover).decode('ascii')}"
    except PermissionError as exc:
        return {
            "document_id": document_id,
            "title": doc_dict["title"],
            "author": doc_dict.get("author") or "Tidak Diketahui",
            "file_exists_on_disk": True,
            "error": str(exc),
            "cover_data_url": None,
            "chapters": db_chapters,
            "toc": [],
        }
    except (zipfile.BadZipFile, ET.ParseError, ValueError) as exc:
        return {
            "document_id": document_id,
            "title": doc_dict["title"],
            "author": doc_dict.get("author") or "Tidak Diketahui",
            "file_exists_on_disk": True,
            "error": f"Berkas EPUB rusak atau struktur tidak valid: {exc}",
            "cover_data_url": None,
            "chapters": db_chapters,
            "toc": [],
        }

    opf_dir = str(pkg.get("opf_dir") or "")
    by_section: dict[str, dict[str, Any]] = {}
    for ch in db_chapters:
        sec_key = str(ch["section_identifier"])
        by_section[sec_key] = ch
        if opf_dir:
            resolved_key = _safe_zip_member_path(sec_key, opf_dir)
            if resolved_key and resolved_key not in by_section:
                by_section[resolved_key] = ch
    chapters_out: list[dict[str, Any]] = []
    if db_chapters:
        for idx, ch in enumerate(db_chapters):
            chapters_out.append(
                {
                    "id": int(ch["id"]),
                    "title": ch["title"],
                    "subchapter_title": ch.get("subchapter_title"),
                    "section_order": int(ch["section_order"]),
                    "section_identifier": ch["section_identifier"],
                    "spine_index": idx + 1,
                }
            )
    else:
        for sp in pkg["spine"]:
            chapters_out.append(
                {
                    "id": sp["spine_index"],
                    "title": f"Bagian {sp['spine_index']}",
                    "subchapter_title": None,
                    "section_order": sp["spine_index"],
                    "section_identifier": sp["section_identifier"],
                    "spine_index": sp["spine_index"],
                }
            )

    toc_out: list[dict[str, Any]] = []
    for entry in pkg["toc"]:
        sec = entry["section_identifier"]
        matched_ch = by_section.get(sec)
        toc_out.append(
            {
                "label": entry["label"],
                "section_identifier": sec,
                "anchor_id": entry.get("anchor_id"),
                "depth": int(entry.get("depth") or 0),
                "chapter_id": int(matched_ch["id"]) if matched_ch else None,
            }
        )

    return {
        "document_id": document_id,
        "title": pkg.get("title") or doc_dict["title"],
        "author": pkg.get("author") or doc_dict.get("author") or "Tidak Diketahui",
        "relative_path": doc_dict["relative_path"],
        "absolute_path": str(abs_path),
        "file_exists_on_disk": True,
        "error": None,
        "cover_data_url": cover_data_url,
        "chapters": chapters_out,
        "toc": toc_out,
    }


def get_epub_chapter_content(
    db: LibraryDatabase,
    document_id: int,
    chapter_id: int | None = None,
    section_identifier: str | None = None,
) -> dict[str, Any]:
    """Load and sanitize ONLY the requested chapter from the EPUB ZIP archive."""
    doc_dict, abs_path, missing_err = _resolve_document_path(db, document_id)
    if str(doc_dict.get("format")) != "EPUB":
        raise ValueError("Dokumen yang diminta bukan berformat EPUB.")
    if abs_path is None:
        raise FileNotFoundError(missing_err or "Berkas EPUB tidak ditemukan di disk.")

    with db.connect() as conn:
        db_chapters = [
            dict(r)
            for r in conn.execute(
                """
                SELECT id, title, subchapter_title, section_order, section_identifier
                FROM chapters
                WHERE document_id = ?
                ORDER BY section_order ASC, id ASC
                """,
                (document_id,),
            ).fetchall()
        ]

    target_ch: dict[str, Any] | None = None
    if chapter_id is not None:
        target_ch = next((c for c in db_chapters if int(c["id"]) == int(chapter_id)), None)
    if target_ch is None and section_identifier:
        norm_sec = _safe_zip_member_path(section_identifier) or section_identifier
        target_ch = next(
            (c for c in db_chapters if str(c["section_identifier"]) == norm_sec), None
        )

    try:
        with zipfile.ZipFile(abs_path, "r") as zf:
            pkg = _parse_epub_package(zf)
            names = pkg["valid_members"]
            opf_dir = str(pkg.get("opf_dir") or "")
            if target_ch is None and section_identifier:
                norm_sec = _safe_zip_member_path(section_identifier) or section_identifier
                target_ch = next(
                    (
                        c
                        for c in db_chapters
                        if opf_dir
                        and _safe_zip_member_path(str(c["section_identifier"]), opf_dir) == norm_sec
                    ),
                    None,
                )
            if target_ch is None and db_chapters:
                target_ch = db_chapters[0]
            sec_id = (
                str(target_ch["section_identifier"])
                if target_ch
                else (section_identifier or (pkg["spine"][0]["section_identifier"] if pkg["spine"] else ""))
            )
            safe_sec = _safe_zip_member_path(sec_id)
            if (not safe_sec or safe_sec not in names) and opf_dir:
                alt_sec = _safe_zip_member_path(sec_id, opf_dir)
                if alt_sec and alt_sec in names:
                    safe_sec = alt_sec
            if not safe_sec or safe_sec not in names:
                raise FileNotFoundError(f"Bagian EPUB tidak ditemukan di dalam arsip: {sec_id}")
            raw_html = zf.read(safe_sec).decode("utf-8", errors="replace")
            sanitized_html, plain_text, anchors = sanitize_epub_html_fragment(
                raw_html, safe_sec, names
            )
    except PermissionError:
        raise
    except (zipfile.BadZipFile, ET.ParseError) as exc:
        raise ValueError(f"Berkas EPUB rusak saat memuat bab: {exc}") from exc

    spine_idx = 1
    if db_chapters and target_ch:
        spine_idx = next(
            (idx + 1 for idx, c in enumerate(db_chapters) if int(c["id"]) == int(target_ch["id"])),
            1,
        )

    # Deterministic EPUB-CFI-compatible locator pointing to this spine item
    cfi_base = f"epubcfi(/6/{spine_idx * 2}!/4)"

    return {
        "document_id": document_id,
        "chapter_id": int(target_ch["id"]) if target_ch else spine_idx,
        "title": target_ch["title"] if target_ch else Path(safe_sec).stem,
        "subchapter_title": target_ch.get("subchapter_title") if target_ch else None,
        "section_order": int(target_ch["section_order"]) if target_ch else spine_idx,
        "section_identifier": safe_sec,
        "spine_index": spine_idx,
        "cfi_base": cfi_base,
        "anchors": anchors,
        "html_content": sanitized_html,
        "plain_text": plain_text,
    }


def get_epub_resource(db: LibraryDatabase, document_id: int, resource_path: str) -> dict[str, Any]:
    """Safely stream an image resource from inside the EPUB ZIP archive (blocking path traversal)."""
    doc_dict, abs_path, missing_err = _resolve_document_path(db, document_id)
    if str(doc_dict.get("format")) != "EPUB":
        raise ValueError("Dokumen yang diminta bukan berformat EPUB.")
    if abs_path is None:
        raise FileNotFoundError(missing_err or "Berkas EPUB tidak ditemukan.")

    safe_member = _safe_zip_member_path(resource_path)
    if not safe_member:
        raise ValueError("Akses resource EPUB ditolak: jalur tidak valid atau path traversal terdeteksi.")

    ext = posixpath.splitext(safe_member)[1].lower()
    mime = ALLOWED_EPUB_IMAGE_EXTS.get(ext) or mimetypes.guess_type(safe_member)[0]
    if ext not in ALLOWED_EPUB_IMAGE_EXTS or not mime:
        raise ValueError(f"Tipe resource EPUB tidak diizinkan untuk pratinjau langsung: {ext or safe_member}")

    with zipfile.ZipFile(abs_path, "r") as zf:
        if safe_member not in set(zf.namelist()):
            raise FileNotFoundError(f"Resource gambar EPUB tidak ditemukan: {safe_member}")
        info = zf.getinfo(safe_member)
        if info.file_size > MAX_EPUB_RESOURCE_BYTES:
            raise ValueError("Ukuran gambar EPUB melebihi batas aman 10 MB.")
        raw_bytes = zf.read(safe_member)
        if ext == ".svg":
            raw_bytes = _sanitize_svg_bytes(raw_bytes)

    return {
        "resource_path": safe_member,
        "mime_type": mime,
        "data_base64": base64.b64encode(raw_bytes).decode("ascii"),
    }


def search_within_epub(db: LibraryDatabase, document_id: int, query: str) -> dict[str, Any]:
    """Search inside EPUB chapters stored in SQLite without loading the whole EPUB into DOM."""
    parsed = parse_search_query(query)
    terms = parsed["all_terms"]
    if not terms:
        return {"document_id": document_id, "total_occurrences": 0, "matches": []}

    with db.connect() as conn:
        rows = conn.execute(
            """
            SELECT
                c.id AS chapter_id,
                c.title,
                c.subchapter_title,
                c.section_order,
                c.section_identifier,
                COALESCE(GROUP_CONCAT(cc.chunk_text, '\n\n'), '') AS body_text
            FROM chapters c
            LEFT JOIN content_chunks cc ON cc.chapter_id = c.id
            WHERE c.document_id = ?
            GROUP BY c.id
            ORDER BY c.section_order ASC, c.id ASC
            """,
            (document_id,),
        ).fetchall()

    phrases_low = [p.lower() for p in parsed["phrases"]]
    words_low = [w.lower() for w in parsed["words"]]
    all_low = [t.lower() for t in terms]
    matches: list[dict[str, Any]] = []
    total_occurrences = 0

    for r in rows:
        combined = f"{r['title']} {r['subchapter_title'] or ''}\n{r['body_text']}".strip()
        low = combined.lower()
        if not (all(p in low for p in phrases_low) and all(w in low for w in words_low)):
            continue
        count = sum(low.count(t) for t in all_low)
        total_occurrences += max(1, count)
        first_pos = len(low)
        for t in all_low:
            pos = low.find(t)
            if pos != -1 and pos < first_pos:
                first_pos = pos
        start = max(0, first_pos - 70)
        end = min(len(combined), first_pos + 140)
        snippet = ("..." if start > 0 else "") + " ".join(combined[start:end].split()) + ("..." if end < len(combined) else "")
        matches.append(
            {
                "chapter_id": int(r["chapter_id"]),
                "title": r["title"],
                "subchapter_title": r["subchapter_title"],
                "section_identifier": r["section_identifier"],
                "match_count": max(1, count),
                "snippet": snippet,
            }
        )

    return {
        "document_id": document_id,
        "total_occurrences": total_occurrences,
        "matches": matches,
    }


# ---------------- Bookmarks, Notes, Reading History & Reader Settings ----------------


def list_bookmarks(db: LibraryDatabase, document_id: int | None = None) -> list[dict[str, Any]]:
    with db.connect() as conn:
        where = "WHERE b.document_id = ?" if document_id is not None else ""
        args = (document_id,) if document_id is not None else ()
        rows = conn.execute(
            f"""
            SELECT
                b.id, b.document_id, d.title AS document_title, d.format,
                b.page_number, b.chapter_id, c.title AS chapter_title,
                COALESCE(b.section_identifier, c.section_identifier) AS section_identifier,
                b.anchor_id, b.cfi_locator, b.excerpt, b.label, b.created_at
            FROM bookmarks b
            JOIN documents d ON d.id = b.document_id
            LEFT JOIN chapters c ON c.id = b.chapter_id
            {where}
            ORDER BY b.created_at DESC, b.id DESC
            """,
            args,
        ).fetchall()
        return [dict(r) for r in rows]


def add_bookmark(
    db: LibraryDatabase,
    document_id: int,
    label: str,
    page_number: int | None = None,
    chapter_id: int | None = None,
    section_identifier: str | None = None,
    anchor_id: str | None = None,
    cfi_locator: str | None = None,
    excerpt: str | None = None,
) -> dict[str, Any]:
    clean_label = label.strip()
    if not clean_label:
        raise ValueError("Nama bookmark tidak boleh kosong.")
    with db.connect() as conn:
        doc = conn.execute(
            "SELECT id, title, format, total_pages FROM documents WHERE id = ?", (document_id,)
        ).fetchone()
        if not doc:
            raise ValueError(f"Dokumen ID {document_id} tidak ditemukan.")
        valid_page: int | None = None
        if doc["format"] == "PDF":
            total = max(1, int(doc["total_pages"] or 1))
            valid_page = max(1, min(total, int(page_number or 1)))
        valid_chap_id: int | None = None
        if chapter_id is not None:
            ch_row = conn.execute(
                "SELECT id FROM chapters WHERE id = ? AND document_id = ?",
                (chapter_id, document_id),
            ).fetchone()
            if ch_row:
                valid_chap_id = int(ch_row["id"])
        cur = conn.execute(
            """
            INSERT INTO bookmarks (
                document_id, page_number, chapter_id, section_identifier,
                anchor_id, cfi_locator, excerpt, label
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                document_id,
                valid_page,
                valid_chap_id,
                section_identifier,
                anchor_id,
                cfi_locator,
                excerpt,
                clean_label,
            ),
        )
        bm_id = int(cur.lastrowid)
    return next(b for b in list_bookmarks(db, document_id) if int(b["id"]) == bm_id)


def delete_bookmark(db: LibraryDatabase, bookmark_id: int) -> dict[str, Any]:
    with db.connect() as conn:
        conn.execute("DELETE FROM bookmarks WHERE id = ?", (bookmark_id,))
    return {"deleted_id": bookmark_id}


def list_notes(db: LibraryDatabase, document_id: int | None = None) -> list[dict[str, Any]]:
    with db.connect() as conn:
        where = "WHERE n.document_id = ?" if document_id is not None else ""
        args = (document_id,) if document_id is not None else ()
        rows = conn.execute(
            f"""
            SELECT
                n.id, n.document_id, d.title AS document_title, d.format,
                n.page_number, n.chapter_id, c.title AS chapter_title,
                COALESCE(n.section_identifier, c.section_identifier) AS section_identifier,
                n.anchor_id, n.cfi_locator,
                COALESCE(n.quoted_text, '') AS quoted_text,
                n.note_text, COALESCE(n.highlight_color, 'amber') AS highlight_color,
                n.created_at, n.updated_at
            FROM notes n
            JOIN documents d ON d.id = n.document_id
            LEFT JOIN chapters c ON c.id = n.chapter_id
            {where}
            ORDER BY n.updated_at DESC, n.id DESC
            """,
            args,
        ).fetchall()
        return [dict(r) for r in rows]


def add_note(
    db: LibraryDatabase,
    document_id: int,
    note_text: str,
    quoted_text: str = "",
    page_number: int | None = None,
    chapter_id: int | None = None,
    section_identifier: str | None = None,
    anchor_id: str | None = None,
    cfi_locator: str | None = None,
    highlight_color: str = "amber",
) -> dict[str, Any]:
    clean_note = note_text.strip()
    if not clean_note:
        raise ValueError("Isi catatan tidak boleh kosong.")
    with db.connect() as conn:
        doc = conn.execute(
            "SELECT id, format, total_pages FROM documents WHERE id = ?", (document_id,)
        ).fetchone()
        if not doc:
            raise ValueError(f"Dokumen ID {document_id} tidak ditemukan.")
        valid_page: int | None = None
        if doc["format"] == "PDF":
            total = max(1, int(doc["total_pages"] or 1))
            valid_page = max(1, min(total, int(page_number or 1)))
        valid_chap_id: int | None = None
        if chapter_id is not None:
            ch_row = conn.execute(
                "SELECT id FROM chapters WHERE id = ? AND document_id = ?",
                (chapter_id, document_id),
            ).fetchone()
            if ch_row:
                valid_chap_id = int(ch_row["id"])
        cur = conn.execute(
            """
            INSERT INTO notes (
                document_id, page_number, chapter_id, section_identifier,
                anchor_id, cfi_locator, quoted_text, note_text, highlight_color
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                document_id,
                valid_page,
                valid_chap_id,
                section_identifier,
                anchor_id,
                cfi_locator,
                quoted_text.strip(),
                clean_note,
                highlight_color or "amber",
            ),
        )
        note_id = int(cur.lastrowid)
    return next(n for n in list_notes(db, document_id) if int(n["id"]) == note_id)


def update_note(
    db: LibraryDatabase, note_id: int, note_text: str, quoted_text: str | None = None
) -> dict[str, Any]:
    clean_note = note_text.strip()
    if not clean_note:
        raise ValueError("Isi catatan tidak boleh kosong.")
    with db.connect() as conn:
        existing = conn.execute("SELECT id, document_id FROM notes WHERE id = ?", (note_id,)).fetchone()
        if not existing:
            raise ValueError(f"Catatan ID {note_id} tidak ditemukan.")
        if quoted_text is not None:
            conn.execute(
                """
                UPDATE notes
                SET note_text = ?, quoted_text = ?, updated_at = datetime('now')
                WHERE id = ?
                """,
                (clean_note, quoted_text.strip(), note_id),
            )
        else:
            conn.execute(
                "UPDATE notes SET note_text = ?, updated_at = datetime('now') WHERE id = ?",
                (clean_note, note_id),
            )
        doc_id = int(existing["document_id"])
    return next(n for n in list_notes(db, doc_id) if int(n["id"]) == note_id)


def delete_note(db: LibraryDatabase, note_id: int) -> dict[str, Any]:
    with db.connect() as conn:
        conn.execute("DELETE FROM notes WHERE id = ?", (note_id,))
    return {"deleted_id": note_id}


def get_reading_history(
    db: LibraryDatabase, document_id: int | None = None
) -> list[dict[str, Any]]:
    with db.connect() as conn:
        where = "WHERE rh.document_id = ?" if document_id is not None else ""
        args = (document_id,) if document_id is not None else ()
        rows = conn.execute(
            f"""
            SELECT
                rh.document_id, d.title AS document_title, d.format,
                rh.last_page, rh.last_chapter_id,
                COALESCE(rh.last_chapter_title, c.title) AS last_chapter_title,
                COALESCE(rh.last_section_identifier, c.section_identifier) AS last_section_identifier,
                rh.last_anchor_id, rh.last_cfi_locator, rh.last_excerpt,
                rh.scroll_position, rh.progress_percent, rh.last_opened_at
            FROM reading_history rh
            JOIN documents d ON d.id = rh.document_id
            LEFT JOIN chapters c ON c.id = rh.last_chapter_id
            {where}
            ORDER BY rh.last_opened_at DESC, rh.id DESC
            """,
            args,
        ).fetchall()
        return [dict(r) for r in rows]


def upsert_reading_history(
    db: LibraryDatabase,
    document_id: int,
    last_page: int | None = None,
    last_chapter_id: int | None = None,
    last_section_identifier: str | None = None,
    last_anchor_id: str | None = None,
    last_cfi_locator: str | None = None,
    last_chapter_title: str | None = None,
    last_excerpt: str | None = None,
    scroll_position: float = 0.0,
    progress_percent: float | None = None,
) -> dict[str, Any]:
    with db.connect() as conn:
        doc = conn.execute(
            "SELECT id, format, total_pages FROM documents WHERE id = ?", (document_id,)
        ).fetchone()
        if not doc:
            raise ValueError(f"Dokumen ID {document_id} tidak ditemukan.")

        valid_page: int | None = None
        computed_pct = float(progress_percent) if progress_percent is not None else 0.0
        if doc["format"] == "PDF":
            total_pages = max(1, int(doc["total_pages"] or 1))
            if last_page is not None:
                valid_page = max(1, min(total_pages, int(last_page)))
                if progress_percent is None:
                    computed_pct = round(min(100.0, (valid_page / total_pages) * 100.0), 1)
        else:
            valid_chap_id: int | None = None
            if last_chapter_id is not None:
                ch_row = conn.execute(
                    "SELECT id, title, section_identifier, section_order FROM chapters WHERE id = ? AND document_id = ?",
                    (last_chapter_id, document_id),
                ).fetchone()
                if ch_row:
                    valid_chap_id = int(ch_row["id"])
                    if not last_chapter_title:
                        last_chapter_title = ch_row["title"]
                    if not last_section_identifier:
                        last_section_identifier = ch_row["section_identifier"]
            last_chapter_id = valid_chap_id

        conn.execute(
            """
            INSERT INTO reading_history (
                document_id, last_page, last_chapter_id, last_section_identifier,
                last_anchor_id, last_cfi_locator, last_chapter_title, last_excerpt,
                scroll_position, progress_percent, last_opened_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
            ON CONFLICT(document_id) DO UPDATE SET
                last_page = COALESCE(excluded.last_page, reading_history.last_page),
                last_chapter_id = COALESCE(excluded.last_chapter_id, reading_history.last_chapter_id),
                last_section_identifier = COALESCE(excluded.last_section_identifier, reading_history.last_section_identifier),
                last_anchor_id = excluded.last_anchor_id,
                last_cfi_locator = COALESCE(excluded.last_cfi_locator, reading_history.last_cfi_locator),
                last_chapter_title = COALESCE(excluded.last_chapter_title, reading_history.last_chapter_title),
                last_excerpt = COALESCE(excluded.last_excerpt, reading_history.last_excerpt),
                scroll_position = excluded.scroll_position,
                progress_percent = CASE
                    WHEN excluded.progress_percent > 0 THEN excluded.progress_percent
                    ELSE reading_history.progress_percent
                END,
                last_opened_at = datetime('now')
            """,
            (
                document_id,
                valid_page,
                last_chapter_id if doc["format"] == "EPUB" else None,
                last_section_identifier,
                last_anchor_id,
                last_cfi_locator,
                last_chapter_title,
                last_excerpt,
                float(max(0.0, scroll_position)),
                float(max(0.0, min(100.0, computed_pct))),
            ),
        )
    db.set_setting("last_opened_document_id", str(document_id))
    rows = get_reading_history(db, document_id)
    return rows[0]


def get_last_opened_document(db: LibraryDatabase) -> dict[str, Any] | None:
    last_id_str = db.get_setting("last_opened_document_id", "")
    with db.connect() as conn:
        if last_id_str.isdigit():
            row = conn.execute(
                """
                SELECT rh.*, d.title AS document_title, d.format
                FROM documents d
                LEFT JOIN reading_history rh ON rh.document_id = d.id
                WHERE d.id = ? AND d.is_missing = 0
                """,
                (int(last_id_str),),
            ).fetchone()
            if row:
                return dict(row)
        row = conn.execute(
            """
            SELECT rh.*, d.title AS document_title, d.format
            FROM reading_history rh
            JOIN documents d ON d.id = rh.document_id
            WHERE d.is_missing = 0
            ORDER BY rh.last_opened_at DESC, rh.id DESC
            LIMIT 1
            """
        ).fetchone()
        return dict(row) if row else None


DEFAULT_READER_SETTINGS = {
    "theme": "light",
    "font_family": "serif",
    "font_size": 17,
    "line_height": 1.7,
    "page_margin": 48,
    "reading_width": "medium",
    "reading_mode": "scroll",
    "pdf_zoom_mode": "width",
    "pdf_zoom_percent": 100,
    "pdf_view_mode": "single",
}


def get_reader_settings(db: LibraryDatabase, document_id: int | None = None) -> dict[str, Any]:
    with db.connect() as conn:
        global_row = conn.execute(
            "SELECT * FROM reader_settings WHERE scope = 'global'"
        ).fetchone()
        global_cfg = dict(DEFAULT_READER_SETTINGS)
        if global_row:
            for k in DEFAULT_READER_SETTINGS:
                global_cfg[k] = global_row[k]

        override_cfg: dict[str, Any] | None = None
        if document_id is not None:
            doc_row = conn.execute(
                "SELECT * FROM reader_settings WHERE scope = ?", (f"doc:{document_id}",)
            ).fetchone()
            if doc_row:
                override_cfg = {k: doc_row[k] for k in DEFAULT_READER_SETTINGS}

        effective = dict(override_cfg if override_cfg is not None else global_cfg)
        return {
            "global": global_cfg,
            "document_override": override_cfg,
            "has_override": override_cfg is not None,
            "effective": effective,
        }


def save_reader_settings(
    db: LibraryDatabase,
    payload: dict[str, Any],
    document_id: int | None = None,
) -> dict[str, Any]:
    theme = str(payload.get("theme", "light"))
    if theme not in ("light", "sepia", "dark"):
        theme = "light"
    font_family = str(payload.get("font_family", "serif"))
    if font_family not in ("serif", "sans", "mono"):
        font_family = "serif"
    font_size = max(12, min(28, int(payload.get("font_size", 17))))
    line_height = max(1.2, min(2.4, round(float(payload.get("line_height", 1.7)), 2)))
    page_margin = max(16, min(96, int(payload.get("page_margin", 48))))
    reading_width = str(payload.get("reading_width", "medium"))
    if reading_width not in ("narrow", "medium", "wide"):
        reading_width = "medium"
    reading_mode = str(payload.get("reading_mode", "scroll"))
    if reading_mode not in ("scroll", "paginated"):
        reading_mode = "scroll"
    pdf_zoom_mode = str(payload.get("pdf_zoom_mode", "width"))
    if pdf_zoom_mode not in ("width", "page", "custom"):
        pdf_zoom_mode = "width"
    pdf_zoom_percent = max(50, min(250, int(payload.get("pdf_zoom_percent", 100))))
    pdf_view_mode = str(payload.get("pdf_view_mode", "single"))
    if pdf_view_mode not in ("single", "scroll"):
        pdf_view_mode = "single"

    scope = f"doc:{document_id}" if document_id is not None else "global"
    with db.connect() as conn:
        if document_id is not None:
            exists = conn.execute("SELECT id FROM documents WHERE id = ?", (document_id,)).fetchone()
            if not exists:
                raise ValueError(f"Dokumen ID {document_id} tidak ditemukan.")
        conn.execute(
            """
            INSERT INTO reader_settings (
                scope, document_id, theme, font_family, font_size, line_height,
                page_margin, reading_width, reading_mode,
                pdf_zoom_mode, pdf_zoom_percent, pdf_view_mode, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
            ON CONFLICT(scope) DO UPDATE SET
                theme = excluded.theme,
                font_family = excluded.font_family,
                font_size = excluded.font_size,
                line_height = excluded.line_height,
                page_margin = excluded.page_margin,
                reading_width = excluded.reading_width,
                reading_mode = excluded.reading_mode,
                pdf_zoom_mode = excluded.pdf_zoom_mode,
                pdf_zoom_percent = excluded.pdf_zoom_percent,
                pdf_view_mode = excluded.pdf_view_mode,
                updated_at = datetime('now')
            """,
            (
                scope,
                document_id,
                theme,
                font_family,
                font_size,
                line_height,
                page_margin,
                reading_width,
                reading_mode,
                pdf_zoom_mode,
                pdf_zoom_percent,
                pdf_view_mode,
            ),
        )
    return get_reader_settings(db, document_id)


def reset_document_reader_settings(db: LibraryDatabase, document_id: int) -> dict[str, Any]:
    with db.connect() as conn:
        conn.execute("DELETE FROM reader_settings WHERE scope = ?", (f"doc:{document_id}",))
    return get_reader_settings(db, document_id)


# ---------------- Direct Real-Path Reader & System Open Helpers ----------------


def resolve_document_real_path(db: LibraryDatabase, document_id: int) -> dict[str, Any]:
    """Resolve and verify the real physical path on disk for a library document."""
    doc_dict, abs_path, missing_err = _resolve_document_path(db, document_id)
    return {
        "document_id": document_id,
        "format": str(doc_dict.get("format") or ""),
        "title": str(doc_dict.get("title") or ""),
        "relative_path": str(doc_dict.get("relative_path") or ""),
        "absolute_path": str(abs_path) if abs_path else None,
        "file_exists_on_disk": abs_path is not None,
        "error": missing_err,
    }


def _validate_direct_file_path(file_path: str, expected_ext: str) -> Path:
    if not file_path or not isinstance(file_path, str):
        raise ValueError("Path berkas wajib diisi.")
    candidate = Path(file_path)
    if candidate.is_symlink():
        raise FileNotFoundError(f"Berkas symlink tidak diizinkan: {file_path}")
    try:
        resolved = candidate.resolve()
    except OSError as exc:
        raise FileNotFoundError(f"Path berkas tidak dapat diakses: {exc}") from exc
    if resolved.is_symlink() or not resolved.is_file():
        raise FileNotFoundError(f"Berkas tidak ditemukan di disk: {file_path}")
    if resolved.suffix.lower() != expected_ext:
        raise ValueError(f"Ekstensi berkas harus {expected_ext}, ditemukan {resolved.suffix or '(kosong)'}.")
    return resolved


def get_direct_pdf_file_info(file_path: str) -> dict[str, Any]:
    abs_path = _validate_direct_file_path(file_path, ".pdf")
    file_size = abs_path.stat().st_size
    title = abs_path.stem
    author = "Tidak Diketahui"
    total_pages = 0
    try:
        import fitz  # type: ignore

        with fitz.open(str(abs_path)) as doc:
            total_pages = len(doc)
            meta = doc.metadata or {}
            if str(meta.get("title") or "").strip():
                title = str(meta["title"]).strip()
            if str(meta.get("author") or "").strip():
                author = str(meta["author"]).strip()
    except Exception as exc:
        import gc
        import traceback

        tb = exc.__traceback__
        if tb is not None and tb.tb_next is not None:
            try:
                traceback.clear_frames(tb.tb_next)
            except Exception:
                pass
        if exc.__cause__ is not None and exc.__cause__.__traceback__ is not None:
            try:
                traceback.clear_frames(exc.__cause__.__traceback__)
            except Exception:
                pass
        del exc
        gc.collect()

    return {
        "file_path": str(abs_path),
        "file_name": abs_path.name,
        "title": title,
        "author": author,
        "file_size": file_size,
        "total_pages": total_pages,
        "file_exists_on_disk": True,
        "error": None,
    }


def read_direct_pdf_byte_range(file_path: str, offset: int, length: int) -> dict[str, Any]:
    if offset < 0 or length <= 0 or length > MAX_PDF_RANGE_BYTES:
        raise ValueError(
            f"Rentang pembacaan byte PDF tidak valid (maksimal {MAX_PDF_RANGE_BYTES} byte per permintaan)."
        )
    abs_path = _validate_direct_file_path(file_path, ".pdf")
    file_size = abs_path.stat().st_size
    if offset >= file_size:
        return {
            "file_path": str(abs_path),
            "offset": offset,
            "bytes_read": 0,
            "file_size": file_size,
            "data_base64": "",
        }
    with abs_path.open("rb") as fh:
        fh.seek(offset)
        chunk = fh.read(length)
    return {
        "file_path": str(abs_path),
        "offset": offset,
        "bytes_read": len(chunk),
        "file_size": file_size,
        "data_base64": base64.b64encode(chunk).decode("ascii"),
    }


def search_direct_pdf_text(file_path: str, query: str) -> dict[str, Any]:
    abs_path = _validate_direct_file_path(file_path, ".pdf")
    parsed = parse_search_query(query)
    terms = parsed["all_terms"]
    if not terms:
        return {
            "file_path": str(abs_path),
            "searchable_available": True,
            "total_occurrences": 0,
            "matches": [],
            "notice": None,
        }

    try:
        import fitz  # type: ignore
    except ImportError:
        return {
            "file_path": str(abs_path),
            "searchable_available": False,
            "total_occurrences": 0,
            "matches": [],
            "notice": "Pencarian teks langsung membutuhkan PyMuPDF pada backend.",
        }

    phrases_low = [p.lower() for p in parsed["phrases"]]
    words_low = [w.lower() for w in parsed["words"]]
    all_low = [t.lower() for t in terms]
    matches: list[dict[str, Any]] = []
    total_occurrences = 0
    any_text = False

    with fitz.open(str(abs_path)) as doc:
        if getattr(doc, "needs_pass", False):
            return {
                "file_path": str(abs_path),
                "searchable_available": False,
                "total_occurrences": 0,
                "matches": [],
                "notice": "PDF ini dilindungi kata sandi.",
            }
        for idx in range(len(doc)):
            text = doc.load_page(idx).get_text("text") or ""
            if text.strip():
                any_text = True
            else:
                continue
            low = text.lower()
            if not (all(p in low for p in phrases_low) and all(w in low for w in words_low)):
                continue
            count = sum(low.count(t) for t in all_low)
            total_occurrences += max(1, count)
            first_pos = len(low)
            for t in all_low:
                pos = low.find(t)
                if pos != -1 and pos < first_pos:
                    first_pos = pos
            start = max(0, first_pos - 70)
            end = min(len(text), first_pos + 140)
            snippet = (
                ("..." if start > 0 else "")
                + " ".join(text[start:end].split())
                + ("..." if end < len(text) else "")
            )
            matches.append(
                {
                    "page_number": idx + 1,
                    "match_count": max(1, count),
                    "source_type": "TEXT",
                    "snippet": snippet,
                }
            )

    if not any_text:
        return {
            "file_path": str(abs_path),
            "searchable_available": False,
            "total_occurrences": 0,
            "matches": [],
            "notice": "PDF langsung ini belum memiliki layer teks (kemungkinan hasil pindai). Tambahkan folder ke perpustakaan untuk menjalankan OCR lokal.",
        }

    return {
        "file_path": str(abs_path),
        "searchable_available": True,
        "total_occurrences": total_occurrences,
        "matches": matches,
        "notice": None,
    }


def get_direct_epub_metadata_and_toc(file_path: str) -> dict[str, Any]:
    abs_path = _validate_direct_file_path(file_path, ".epub")
    try:
        with zipfile.ZipFile(abs_path, "r") as zf:
            pkg = _parse_epub_package(zf)
            cover_data_url: str | None = None
            cover_href = pkg.get("cover_href")
            if cover_href and cover_href in pkg["valid_members"]:
                ext = posixpath.splitext(cover_href)[1].lower()
                mime = ALLOWED_EPUB_IMAGE_EXTS.get(ext)
                if mime:
                    raw_cover = zf.read(cover_href)
                    if len(raw_cover) <= MAX_EPUB_COVER_BYTES:
                        if ext == ".svg":
                            raw_cover = _sanitize_svg_bytes(raw_cover)
                        cover_data_url = (
                            f"data:{mime};base64,{base64.b64encode(raw_cover).decode('ascii')}"
                        )
    except PermissionError as exc:
        return {
            "file_path": str(abs_path),
            "file_name": abs_path.name,
            "title": abs_path.stem,
            "author": "Tidak Diketahui",
            "file_exists_on_disk": True,
            "error": str(exc),
            "cover_data_url": None,
            "chapters": [],
            "toc": [],
        }
    except (zipfile.BadZipFile, ET.ParseError, ValueError) as exc:
        return {
            "file_path": str(abs_path),
            "file_name": abs_path.name,
            "title": abs_path.stem,
            "author": "Tidak Diketahui",
            "file_exists_on_disk": True,
            "error": f"Berkas EPUB rusak atau struktur tidak valid: {exc}",
            "cover_data_url": None,
            "chapters": [],
            "toc": [],
        }

    toc_label_by_sec: dict[str, str] = {}
    for entry in pkg["toc"]:
        sec = entry["section_identifier"]
        if sec not in toc_label_by_sec:
            toc_label_by_sec[sec] = entry["label"]

    chapters_out: list[dict[str, Any]] = []
    chapter_id_by_sec: dict[str, int] = {}
    for sp in pkg["spine"]:
        idx = int(sp["spine_index"])
        sec = str(sp["section_identifier"])
        label = toc_label_by_sec.get(sec) or f"Bagian {idx}"
        chapter_id_by_sec[sec] = idx
        chapters_out.append(
            {
                "id": idx,
                "title": label,
                "subchapter_title": None,
                "section_order": idx,
                "section_identifier": sec,
                "spine_index": idx,
            }
        )

    toc_out: list[dict[str, Any]] = []
    for entry in pkg["toc"]:
        sec = entry["section_identifier"]
        toc_out.append(
            {
                "label": entry["label"],
                "section_identifier": sec,
                "anchor_id": entry.get("anchor_id"),
                "depth": int(entry.get("depth") or 0),
                "chapter_id": chapter_id_by_sec.get(sec),
            }
        )

    return {
        "file_path": str(abs_path),
        "file_name": abs_path.name,
        "title": pkg.get("title") or abs_path.stem,
        "author": pkg.get("author") or "Tidak Diketahui",
        "file_exists_on_disk": True,
        "error": None,
        "cover_data_url": cover_data_url,
        "chapters": chapters_out,
        "toc": toc_out,
    }


def get_direct_epub_chapter_content(
    file_path: str,
    chapter_id: int | None = None,
    section_identifier: str | None = None,
) -> dict[str, Any]:
    abs_path = _validate_direct_file_path(file_path, ".epub")
    with zipfile.ZipFile(abs_path, "r") as zf:
        pkg = _parse_epub_package(zf)
        names = pkg["valid_members"]
        opf_dir = str(pkg.get("opf_dir") or "")
        spine = pkg["spine"]
        if not spine:
            raise ValueError("EPUB tidak memiliki konten bacaan pada spine.")

        toc_label_by_sec: dict[str, str] = {}
        for entry in pkg["toc"]:
            sec = entry["section_identifier"]
            if sec not in toc_label_by_sec:
                toc_label_by_sec[sec] = entry["label"]

        chosen = None
        if section_identifier:
            norm_sec = _safe_zip_member_path(section_identifier) or section_identifier
            chosen = next((sp for sp in spine if sp["section_identifier"] == norm_sec), None)
            if chosen is None and opf_dir:
                alt = _safe_zip_member_path(section_identifier, opf_dir)
                chosen = next((sp for sp in spine if sp["section_identifier"] == alt), None)
        if chosen is None and chapter_id is not None:
            chosen = next((sp for sp in spine if int(sp["spine_index"]) == int(chapter_id)), None)
        if chosen is None:
            chosen = spine[0]

        safe_sec = _safe_zip_member_path(str(chosen["section_identifier"]))
        if (not safe_sec or safe_sec not in names) and opf_dir:
            alt_sec = _safe_zip_member_path(str(chosen["section_identifier"]), opf_dir)
            if alt_sec and alt_sec in names:
                safe_sec = alt_sec
        if not safe_sec or safe_sec not in names:
            raise FileNotFoundError(f"Bagian EPUB tidak ditemukan di dalam arsip: {chosen['section_identifier']}")

        raw_html = zf.read(safe_sec).decode("utf-8", errors="replace")
        sanitized_html, plain_text, anchors = sanitize_epub_html_fragment(raw_html, safe_sec, names)

    spine_idx = int(chosen["spine_index"])
    return {
        "file_path": str(abs_path),
        "chapter_id": spine_idx,
        "title": toc_label_by_sec.get(chosen["section_identifier"]) or f"Bagian {spine_idx}",
        "subchapter_title": None,
        "section_order": spine_idx,
        "section_identifier": safe_sec,
        "spine_index": spine_idx,
        "cfi_base": f"epubcfi(/6/{spine_idx * 2}!/4)",
        "anchors": anchors,
        "html_content": sanitized_html,
        "plain_text": plain_text,
    }


def get_direct_epub_resource(file_path: str, resource_path: str) -> dict[str, Any]:
    abs_path = _validate_direct_file_path(file_path, ".epub")
    safe_member = _safe_zip_member_path(resource_path)
    if not safe_member:
        raise ValueError("Akses resource EPUB ditolak: jalur tidak valid.")
    ext = posixpath.splitext(safe_member)[1].lower()
    mime = ALLOWED_EPUB_IMAGE_EXTS.get(ext) or mimetypes.guess_type(safe_member)[0]
    if ext not in ALLOWED_EPUB_IMAGE_EXTS or not mime:
        raise ValueError(f"Tipe resource EPUB tidak diizinkan: {ext or safe_member}")

    with zipfile.ZipFile(abs_path, "r") as zf:
        if safe_member not in set(zf.namelist()):
            raise FileNotFoundError(f"Resource gambar EPUB tidak ditemukan: {safe_member}")
        info = zf.getinfo(safe_member)
        if info.file_size > MAX_EPUB_RESOURCE_BYTES:
            raise ValueError("Ukuran gambar EPUB melebihi batas aman 10 MB.")
        raw_bytes = zf.read(safe_member)
        if ext == ".svg":
            raw_bytes = _sanitize_svg_bytes(raw_bytes)
    return {
        "resource_path": safe_member,
        "mime_type": mime,
        "data_base64": base64.b64encode(raw_bytes).decode("ascii"),
    }


def search_direct_epub_text(file_path: str, query: str) -> dict[str, Any]:
    abs_path = _validate_direct_file_path(file_path, ".epub")
    parsed = parse_search_query(query)
    terms = parsed["all_terms"]
    if not terms:
        return {"file_path": str(abs_path), "total_occurrences": 0, "matches": []}

    phrases_low = [p.lower() for p in parsed["phrases"]]
    words_low = [w.lower() for w in parsed["words"]]
    all_low = [t.lower() for t in terms]
    matches: list[dict[str, Any]] = []
    total_occurrences = 0

    with zipfile.ZipFile(abs_path, "r") as zf:
        pkg = _parse_epub_package(zf)
        names = pkg["valid_members"]
        toc_label_by_sec = {
            entry["section_identifier"]: entry["label"] for entry in pkg["toc"]
        }
        for sp in pkg["spine"]:
            sec = sp["section_identifier"]
            if sec not in names:
                continue
            raw_html = zf.read(sec).decode("utf-8", errors="replace")
            _, plain_text, _ = sanitize_epub_html_fragment(raw_html, sec, names)
            title = toc_label_by_sec.get(sec) or f"Bagian {sp['spine_index']}"
            combined = f"{title}\n{plain_text}".strip()
            low = combined.lower()
            if not (all(p in low for p in phrases_low) and all(w in low for w in words_low)):
                continue
            count = sum(low.count(t) for t in all_low)
            total_occurrences += max(1, count)
            first_pos = len(low)
            for t in all_low:
                pos = low.find(t)
                if pos != -1 and pos < first_pos:
                    first_pos = pos
            start = max(0, first_pos - 70)
            end = min(len(combined), first_pos + 140)
            snippet = (
                ("..." if start > 0 else "")
                + " ".join(combined[start:end].split())
                + ("..." if end < len(combined) else "")
            )
            matches.append(
                {
                    "chapter_id": int(sp["spine_index"]),
                    "title": title,
                    "subchapter_title": None,
                    "section_identifier": sec,
                    "match_count": max(1, count),
                    "snippet": snippet,
                }
            )

    return {
        "file_path": str(abs_path),
        "total_occurrences": total_occurrences,
        "matches": matches,
    }

