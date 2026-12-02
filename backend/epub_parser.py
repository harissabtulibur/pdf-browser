"""EPUB chapter, TOC hierarchy & metadata extraction using EbookLib and BeautifulSoup4."""
from __future__ import annotations

import logging
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass
from html.parser import HTMLParser
from pathlib import Path
from posixpath import dirname, join, normpath
from urllib.parse import unquote

from models.schemas import ChapterSection, IndexingStatus

logger = logging.getLogger("uol.epub_parser")


@dataclass(slots=True)
class EpubExtractionReport:
    title: str
    author: str | None
    total_sections: int
    status: IndexingStatus
    message: str
    chapters: list[ChapterSection]


def _has_drm(epub_path: Path) -> bool:
    """Check for standard EPUB encryption/rights files without attempting DRM bypass."""
    try:
        with zipfile.ZipFile(epub_path, "r") as zf:
            names = set(zf.namelist())
            return "META-INF/encryption.xml" in names or "META-INF/rights.xml" in names
    except zipfile.BadZipFile:
        return False


class _FallbackHtmlTextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self._skip_depth = 0
        self._chunks: list[str] = []
        self.first_heading: str | None = None
        self.first_subheading: str | None = None
        self._capture_tag: str | None = None
        self._heading_buf: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        low = tag.lower()
        if low in ("script", "style"):
            self._skip_depth += 1
        elif low in ("h1", "h2") and self.first_heading is None:
            self._capture_tag = "h1"
            self._heading_buf = []
        elif low == "h3" and self.first_subheading is None:
            self._capture_tag = "h3"
            self._heading_buf = []

    def handle_endtag(self, tag: str) -> None:
        low = tag.lower()
        if low in ("script", "style") and self._skip_depth > 0:
            self._skip_depth -= 1
        elif self._capture_tag == "h1" and low in ("h1", "h2"):
            self.first_heading = " ".join("".join(self._heading_buf).split()) or None
            self._capture_tag = None
        elif self._capture_tag == "h3" and low == "h3":
            self.first_subheading = " ".join("".join(self._heading_buf).split()) or None
            self._capture_tag = None
        if low in ("p", "div", "li", "h1", "h2", "h3", "h4", "br"):
            self._chunks.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth > 0:
            return
        if self._capture_tag:
            self._heading_buf.append(data)
        self._chunks.append(data)

    def get_text(self) -> str:
        raw = "".join(self._chunks)
        return "\n".join(line.strip() for line in raw.splitlines() if line.strip())


def _flatten_toc_map(toc_entries, parent_title: str | None = None) -> dict[str, tuple[str, str | None]]:
    """Map normalized href -> (chapter_title, subchapter_title) from EbookLib TOC tree."""
    mapping: dict[str, tuple[str, str | None]] = {}
    for entry in toc_entries or []:
        if isinstance(entry, (list, tuple)) and len(entry) >= 2:
            section, children = entry[0], entry[1]
            sec_title = getattr(section, "title", None)
            sec_href = getattr(section, "href", None)
            if sec_href and sec_title:
                clean_href = sec_href.split("#", 1)[0]
                mapping[clean_href] = (str(sec_title).strip(), None)
            nested = _flatten_toc_map(children, parent_title=sec_title or parent_title)
            mapping.update(nested)
        else:
            href = getattr(entry, "href", None)
            title = getattr(entry, "title", None)
            if href and title:
                clean_href = str(href).split("#", 1)[0]
                if parent_title:
                    mapping[clean_href] = (str(parent_title).strip(), str(title).strip())
                else:
                    mapping[clean_href] = (str(title).strip(), None)
    return mapping


def _extract_with_stdlib_zip(path: Path) -> EpubExtractionReport:
    """Standards-compliant ZIP/OPF EPUB parser fallback when EbookLib/BeautifulSoup4 are absent."""
    try:
        with zipfile.ZipFile(path, "r") as zf:
            container_xml = zf.read("META-INF/container.xml")
            container_root = ET.fromstring(container_xml)
            rootfile_el = container_root.find(".//{*}rootfile")
            if rootfile_el is None or not rootfile_el.attrib.get("full-path"):
                return EpubExtractionReport(
                    title=path.stem,
                    author=None,
                    total_sections=0,
                    status=IndexingStatus.ERROR,
                    message="EPUB tidak memiliki deklarasi rootfile OPF yang valid.",
                    chapters=[],
                )

            opf_path = rootfile_el.attrib["full-path"]
            opf_dir = dirname(opf_path)
            opf_root = ET.fromstring(zf.read(opf_path))

            title_el = opf_root.find(".//{*}metadata/{*}title")
            creator_el = opf_root.find(".//{*}metadata/{*}creator")
            title = title_el.text.strip() if title_el is not None and title_el.text else path.stem
            author = creator_el.text.strip() if creator_el is not None and creator_el.text else None

            manifest: dict[str, tuple[str, str]] = {}
            for item in opf_root.findall(".//{*}manifest/{*}item"):
                item_id = item.attrib.get("id", "")
                href = item.attrib.get("href", "")
                media_type = item.attrib.get("media-type", "")
                if item_id and href:
                    manifest[item_id] = (href, media_type)

            chapters: list[ChapterSection] = []
            order = 0
            for itemref in opf_root.findall(".//{*}spine/{*}itemref"):
                idref = itemref.attrib.get("idref", "")
                if idref not in manifest:
                    continue
                href, media_type = manifest[idref]
                if "html" not in media_type and not href.lower().endswith((".xhtml", ".html", ".htm")):
                    continue
                zip_member = normpath(join(opf_dir, href)) if opf_dir else normpath(href)
                if zip_member.startswith("..") or zip_member not in zf.namelist():
                    continue
                raw_html = zf.read(zip_member).decode("utf-8", errors="replace")
                parser = _FallbackHtmlTextExtractor()
                parser.feed(raw_html)
                text_content = parser.get_text()
                if not text_content:
                    continue
                order += 1
                chapters.append(
                    ChapterSection(
                        title=parser.first_heading or f"Bagian {order}",
                        subchapter_title=parser.first_subheading,
                        section_order=order,
                        section_identifier=zip_member,
                        text_content=text_content,
                    )
                )

            if not chapters:
                return EpubExtractionReport(
                    title=title,
                    author=author,
                    total_sections=0,
                    status=IndexingStatus.ERROR,
                    message="EPUB tidak memiliki bagian konten teks yang dapat diekstrak.",
                    chapters=[],
                )

            return EpubExtractionReport(
                title=title,
                author=author,
                total_sections=len(chapters),
                status=IndexingStatus.TEXT_AVAILABLE,
                message=f"{len(chapters)} bagian/bab EPUB berhasil diekstrak.",
                chapters=chapters,
            )
    except Exception as exc:
        logger.exception("Gagal membaca berkas EPUB %s", path)
        return EpubExtractionReport(
            title=path.stem,
            author=None,
            total_sections=0,
            status=IndexingStatus.ERROR,
            message=f"Berkas EPUB rusak atau format tidak didukung: {exc}",
            chapters=[],
        )


def _inspect_epub_zip_layout(path: Path) -> tuple[str, set[str]]:
    """Return (opf_dir, zip_member_names) from container.xml without parsing HTML."""
    with zipfile.ZipFile(path, "r") as zf:
        names = set(zf.namelist())
        opf_dir = ""
        if "META-INF/container.xml" in names:
            try:
                container_root = ET.fromstring(zf.read("META-INF/container.xml"))
                rootfile_el = container_root.find(".//{*}rootfile")
                if rootfile_el is not None and rootfile_el.attrib.get("full-path"):
                    opf_path = normpath(
                        unquote(rootfile_el.attrib["full-path"]).strip().replace("\\", "/").lstrip("/")
                    )
                    opf_dir = dirname(opf_path)
            except ET.ParseError:
                opf_dir = ""
    return opf_dir, names


def _resolve_epub_zip_member(raw_href: str, opf_dir: str, zip_names: set[str]) -> str:
    """Resolve an OPF/EbookLib item path to its canonical POSIX ZIP member path."""
    cleaned = unquote(raw_href or "").strip().replace("\\", "/").lstrip("/")
    norm_item = normpath(cleaned) if cleaned else ""
    if norm_item and norm_item in zip_names:
        return norm_item
    if opf_dir and norm_item:
        candidate = normpath(join(opf_dir, norm_item))
        if not candidate.startswith("..") and candidate in zip_names:
            return candidate
        return candidate
    return norm_item


def extract_epub(file_path: str | Path) -> EpubExtractionReport:
    """Extract EPUB metadata, TOC hierarchy, and HTML chapter text safely."""
    path = Path(file_path)
    if _has_drm(path):
        return EpubExtractionReport(
            title=path.stem,
            author=None,
            total_sections=0,
            status=IndexingStatus.DRM_PROTECTED,
            message="EPUB dilindungi DRM (encryption.xml/rights.xml) sehingga tidak dapat diindeks.",
            chapters=[],
        )

    try:
        import ebooklib
        from bs4 import BeautifulSoup
        from ebooklib import epub
    except ImportError:
        logger.warning("EbookLib/BeautifulSoup4 belum terpasang; menggunakan parser EPUB stdlib ZIP/OPF.")
        return _extract_with_stdlib_zip(path)

    try:
        opf_dir, zip_names = _inspect_epub_zip_layout(path)
        book = epub.read_epub(str(path))
        title_meta = book.get_metadata("DC", "title")
        author_meta = book.get_metadata("DC", "creator")
        title = title_meta[0][0].strip() if title_meta and title_meta[0][0] else path.stem
        author = author_meta[0][0].strip() if author_meta and author_meta[0][0] else None
        toc_map = _flatten_toc_map(getattr(book, "toc", []))

        chapters: list[ChapterSection] = []
        order = 0
        # Follow spine order when available, falling back to document items
        spine_ids = [item_id for item_id, _linear in getattr(book, "spine", [])]
        doc_items = list(book.get_items_of_type(ebooklib.ITEM_DOCUMENT))
        items_by_id = {item.get_id(): item for item in doc_items}
        ordered_items = [items_by_id[sid] for sid in spine_ids if sid in items_by_id]
        for item in doc_items:
            if item not in ordered_items:
                ordered_items.append(item)

        for item in ordered_items:
            raw_html = item.get_content().decode("utf-8", errors="replace")
            soup = BeautifulSoup(raw_html, "html.parser")
            for tag in soup(["script", "style"]):
                tag.decompose()

            item_name = item.get_name()
            section_identifier = _resolve_epub_zip_member(item_name, opf_dir, zip_names)
            toc_title, toc_sub = toc_map.get(
                item_name, toc_map.get(section_identifier, (None, None))
            )
            heading = soup.find(["h1", "h2"])
            subheading = soup.find("h3")
            section_title = toc_title or (heading.get_text(" ", strip=True) if heading else item_name)
            sub_title = toc_sub or (subheading.get_text(" ", strip=True) if subheading else None)

            text_content = "\n".join(
                line.strip() for line in soup.get_text("\n").splitlines() if line.strip()
            )
            if not text_content:
                continue
            order += 1
            chapters.append(
                ChapterSection(
                    title=section_title or f"Bagian {order}",
                    subchapter_title=sub_title,
                    section_order=order,
                    section_identifier=section_identifier,
                    text_content=text_content,
                )
            )

        if not chapters:
            return EpubExtractionReport(
                title=title,
                author=author,
                total_sections=0,
                status=IndexingStatus.ERROR,
                message="EPUB tidak memiliki konten teks HTML yang dapat diekstrak.",
                chapters=[],
            )

        return EpubExtractionReport(
            title=title,
            author=author,
            total_sections=len(chapters),
            status=IndexingStatus.TEXT_AVAILABLE,
            message=f"{len(chapters)} bagian/bab EPUB berhasil diekstrak.",
            chapters=chapters,
        )
    except Exception as exc:
        logger.exception("Gagal membaca berkas EPUB %s", path)
        return EpubExtractionReport(
            title=path.stem,
            author=None,
            total_sections=0,
            status=IndexingStatus.ERROR,
            message=f"Gagal membaca berkas EPUB: {exc}",
            chapters=[],
        )
