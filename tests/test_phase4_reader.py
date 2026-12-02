"""Automated Phase 4 test suite: 25 scenarios covering PDF streaming, EPUB reader, sanitization,
bookmarks, notes, reading history, scoped settings, large-file memory bounds, and Windows JSON stdio.
"""
from __future__ import annotations

from contextlib import closing
import base64
import json
import sqlite3
import sys
import tempfile
import tracemalloc
import types
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

TESTS_DIR = Path(__file__).resolve().parent
ROOT_DIR = TESTS_DIR.parent
sys.path.insert(0, str(ROOT_DIR / "backend"))
sys.path.insert(0, str(TESTS_DIR / "fixtures"))

from database import CURRENT_SCHEMA_VERSION, LibraryDatabase
from generator import create_corrupted_file, create_epub_file, create_minimal_pdf_bytes
from indexer import LibraryIndexer
from library_manager import LibraryManager
from main import _serialize_json_line, handle_command
from reader_service import (
    MAX_PDF_RANGE_BYTES,
    add_bookmark,
    add_note,
    delete_bookmark,
    delete_note,
    get_direct_epub_chapter_content,
    get_direct_epub_metadata_and_toc,
    get_direct_epub_resource,
    get_direct_pdf_file_info,
    get_epub_chapter_content,
    get_epub_metadata_and_toc,
    get_epub_resource,
    get_last_opened_document,
    get_pdf_file_info,
    get_pdf_page_text,
    get_reader_settings,
    get_reading_history,
    list_bookmarks,
    list_notes,
    read_direct_pdf_byte_range,
    read_pdf_byte_range,
    reset_document_reader_settings,
    resolve_document_real_path,
    sanitize_epub_html_fragment,
    save_reader_settings,
    search_direct_epub_text,
    search_direct_pdf_text,
    search_within_epub,
    search_within_pdf,
    update_note,
    upsert_reading_history,
)
from search import SearchQuery, search_documents

# Minimal 1x1 PNG binary
TINY_PNG_BYTES = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc```\x00\x00"
    b"\x00\x04\x00\x01\xf6\x178U\x00\x00\x00\x00IEND\xaeB`\x82"
)


def _install_fake_fitz_module(page_map: dict[str, list[str]], encrypted: set[str] | None = None):
    encrypted = encrypted or set()
    fake_fitz = types.ModuleType("fitz")

    class FakePage:
        def __init__(self, text: str) -> None:
            self._text = text

        def get_text(self, mode: str = "text") -> str:
            return self._text

    class FakeDoc:
        def __init__(self, path: str) -> None:
            name = Path(path).name
            raw = Path(path).read_bytes()
            if not raw.startswith(b"%PDF-"):
                raise ValueError("Invalid PDF header")
            self.needs_pass = name in encrypted
            self.metadata = {"title": Path(path).stem, "author": "Dr. Ardiansyah"}
            self._pages = page_map.get(name, [])

        def __len__(self) -> int:
            return len(self._pages)

        def load_page(self, idx: int) -> FakePage:
            return FakePage(self._pages[idx])

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

    fake_fitz.open = lambda p: FakeDoc(str(p))
    return fake_fitz


def _create_rich_epub(target: Path, include_drm: bool = False) -> Path:
    """Create a rich EPUB 3/NCX test archive with cover, nested TOC, tables, images, and XSS vectors."""
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        zf.writestr(
            "META-INF/container.xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
            '<rootfiles><rootfile full-path="OEBPS/content.opf" '
            'media-type="application/oebps-package+xml"/></rootfiles></container>',
        )
        if include_drm:
            zf.writestr("META-INF/encryption.xml", "<encryption><EncryptedData/></encryption>")

        zf.writestr("OEBPS/Images/cover.png", TINY_PNG_BYTES)
        zf.writestr(
            "OEBPS/Images/diagram.svg",
            '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40">'
            '<script>alert("xss")</script>'
            '<rect width="40" height="40" onclick="evil()"/>'
            "</svg>",
        )

        ch1_xhtml = (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Bab 1</title>'
            '<script>window.pwned = true;</script></head><body>'
            '<h1 id="bab1">Bab 1: Metodologi Arsip Digital</h1>'
            '<h3 id="sub1_1">1.1 Struktur Penyimpanan Offline</h3>'
            '<p id="p1">Pembaca <strong>EPUB lokal</strong> menjaga performa serta keamanan data — bebas pelacakan awan.</p>'
            '<blockquote>Kutipan arsip kolonial abad ke-19.</blockquote>'
            '<table><thead><tr><th>Komponen</th><th>Fungsi</th></tr></thead>'
            '<tbody><tr><td>SQLite FTS5</td><td>Pencarian teks instan</td></tr></tbody></table>'
            '<img src="../Images/cover.png" alt="Ilustrasi Sampul" onerror="alert(1)" />'
            '<img src="../../etc/passwd" alt="Blocked traversal" />'
            '<a id="link-next" href="chapter_2.xhtml#sub2_1">Lanjut ke Bab 2.1</a>'
            '<a id="link-ext" href="https://example.org/tracker">Tautan Eksternal</a>'
            '<a id="link-js" href="javascript:alert(99)">Skrip Berbahaya</a>'
            '<iframe src="https://evil.invalid/embed"></iframe>'
            "</body></html>"
        )
        ch2_xhtml = (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Bab 2</title></head><body>'
            '<h1 id="bab2">Bab 2: Navigasi Anchor &amp; Pencarian</h1>'
            '<h3 id="sub2_1">2.1 Resolusi Anchor Internal</h3>'
            '<p id="p2">Konten bab kedua membahas isolasi <em>DOMPurify</em> dan tautan antarbab offline.</p>'
            '<a href="#bab2">Kembali ke atas bab</a>'
            "</body></html>"
        )
        zf.writestr("OEBPS/Text/chapter_1.xhtml", ch1_xhtml)
        zf.writestr("OEBPS/Text/chapter_2.xhtml", ch2_xhtml)

        ncx = (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">'
            "<head><meta name='dtb:uid' content='urn:uuid:rich-epub-1'/></head>"
            "<docTitle><text>Panduan EPUB Aman</text></docTitle>"
            "<navMap>"
            '  <navPoint id="np1" playOrder="1">'
            "    <navLabel><text>Bab 1: Metodologi Arsip Digital</text></navLabel>"
            '    <content src="Text/chapter_1.xhtml"/>'
            '    <navPoint id="np1_1" playOrder="2">'
            "      <navLabel><text>1.1 Struktur Penyimpanan Offline</text></navLabel>"
            '      <content src="Text/chapter_1.xhtml#sub1_1"/>'
            "    </navPoint>"
            "  </navPoint>"
            '  <navPoint id="np2" playOrder="3">'
            "    <navLabel><text>Bab 2: Navigasi Anchor &amp; Pencarian</text></navLabel>"
            '    <content src="Text/chapter_2.xhtml#sub2_1"/>'
            "  </navPoint>"
            "</navMap></ncx>"
        )
        zf.writestr("OEBPS/toc.ncx", ncx)

        opf = (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">'
            '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
            '<dc:identifier id="uid">urn:uuid:rich-epub-1</dc:identifier>'
            "<dc:title>Panduan EPUB Aman</dc:title>"
            "<dc:creator>Tim Pustaka Nusantara</dc:creator>"
            '<meta name="cover" content="cover-img"/>'
            "</metadata>"
            "<manifest>"
            '  <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'
            '  <item id="cover-img" href="Images/cover.png" media-type="image/png" properties="cover-image"/>'
            '  <item id="diag-img" href="Images/diagram.svg" media-type="image/svg+xml"/>'
            '  <item id="ch1" href="Text/chapter_1.xhtml" media-type="application/xhtml+xml"/>'
            '  <item id="ch2" href="Text/chapter_2.xhtml" media-type="application/xhtml+xml"/>'
            "</manifest>"
            '<spine toc="ncx"><itemref idref="ch1"/><itemref idref="ch2"/></spine>'
            "</package>"
        )
        zf.writestr("OEBPS/content.opf", opf)
    return target


class Phase4ReaderTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp_dir.name)
        self.lib_dir = self.root / "Perpustakaan"
        self.lib_dir.mkdir()
        self.db_path = self.root / "library_phase4_test.db"
        self.db = LibraryDatabase(self.db_path)
        self.db.initialize()
        self._seed_documents()

    def tearDown(self) -> None:
        self.tmp_dir.cleanup()

    def _seed_documents(self) -> None:
        self.pdf_normal = self.lib_dir / "Kuliah" / "Komunikasi Organisasi.pdf"
        self.pdf_normal.parent.mkdir(parents=True)
        self.pdf_normal.write_bytes(
            create_minimal_pdf_bytes(
                [
                    "Halaman satu membahas pengantar teori organisasi modern.",
                    "Halaman dua berisi pembahasan mendalam tentang komunikasi organisasi efektif.",
                    "Halaman tiga menguraikan studi kasus koordinasi lintas divisi.",
                ]
            )
        )

        self.pdf_scanned = self.lib_dir / "Arsip" / "Prasasti Kedukan Bukit.pdf"
        self.pdf_scanned.parent.mkdir(parents=True)
        self.pdf_scanned.write_bytes(create_minimal_pdf_bytes(["", ""]))

        self.pdf_no_ocr = self.lib_dir / "Arsip" / "Naskah Tanpa OCR.pdf"
        self.pdf_no_ocr.write_bytes(create_minimal_pdf_bytes([""]))

        self.pdf_corrupt = create_corrupted_file(self.lib_dir / "Arsip" / "Dokumen Rusak.pdf")

        self.epub_rich = _create_rich_epub(self.lib_dir / "Buku" / "Panduan EPUB Aman.epub")
        self.epub_drm = _create_rich_epub(
            self.lib_dir / "Buku" / "Ebook Terenkripsi DRM.epub", include_drm=True
        )

        self.page_map = {
            "Komunikasi Organisasi.pdf": [
                "Halaman satu membahas pengantar teori organisasi modern.",
                "Halaman dua berisi pembahasan mendalam tentang komunikasi organisasi efektif.",
                "Halaman tiga menguraikan studi kasus koordinasi lintas divisi.",
            ],
            "Prasasti Kedukan Bukit.pdf": ["", ""],
            "Naskah Tanpa OCR.pdf": [""],
        }
        fake_fitz = _install_fake_fitz_module(self.page_map)
        self.indexer = LibraryIndexer(self.db)
        with patch.dict(sys.modules, {"fitz": fake_fitz}):
            self.indexer.index_folder(self.lib_dir)

        # Populate OCR text onto Prasasti Kedukan Bukit page 2 directly for OCR reader tests
        self.doc_ids = self._map_doc_ids()
        scanned_id = self.doc_ids["Prasasti Kedukan Bukit.pdf"]
        with self.db.connect() as conn:
            conn.execute(
                """
                UPDATE pages
                SET ocr_text = ?, ocr_status = 'DONE'
                WHERE document_id = ? AND page_number = 2
                """,
                ("Hasil OCR offline memuat aksara Pallawa prasasti kedukan bukit di Palembang.", scanned_id),
            )
            conn.execute(
                """
                INSERT INTO content_chunks(document_id, page_id, source_type, chunk_text)
                SELECT document_id, id, 'OCR', ocr_text
                FROM pages WHERE document_id = ? AND page_number = 2
                """,
                (scanned_id,),
            )
            conn.execute(
                """
                UPDATE documents
                SET ocr_pages = 1, indexing_status = 'COMPLETED', ocr_status = 'COMPLETED'
                WHERE id = ?
                """,
                (scanned_id,),
            )
            no_ocr_id = self.doc_ids["Naskah Tanpa OCR.pdf"]
            conn.execute(
                "UPDATE documents SET indexing_status = 'LIKELY_SCANNED' WHERE id = ?",
                (no_ocr_id,),
            )

    def _map_doc_ids(self) -> dict[str, int]:
        with self.db.connect() as conn:
            rows = conn.execute("SELECT id, relative_path FROM documents").fetchall()
        return {Path(str(r["relative_path"])).name: int(r["id"]) for r in rows}

    def test_01_open_valid_pdf_metadata_and_file_info(self) -> None:
        doc_id = self.doc_ids["Komunikasi Organisasi.pdf"]
        info = get_pdf_file_info(self.db, doc_id)
        self.assertTrue(info["file_exists_on_disk"])
        self.assertGreater(info["file_size"], 100)
        self.assertEqual(info["total_pages"], 3)
        self.assertTrue(info["has_searchable_text"])
        self.assertIsNone(info["error"])

    def test_02_pdf_byte_range_streaming_bounded_chunks(self) -> None:
        doc_id = self.doc_ids["Komunikasi Organisasi.pdf"]
        info = get_pdf_file_info(self.db, doc_id)
        part1 = read_pdf_byte_range(self.db, doc_id, 0, 64)
        raw1 = base64.b64decode(part1["data_base64"])
        self.assertTrue(raw1.startswith(b"%PDF-1.4"))
        self.assertEqual(part1["bytes_read"], 64)

        part_tail = read_pdf_byte_range(self.db, doc_id, info["file_size"] - 16, 64)
        raw_tail = base64.b64decode(part_tail["data_base64"])
        self.assertIn(b"%%EOF", raw_tail)

        with self.assertRaises(ValueError):
            read_pdf_byte_range(self.db, doc_id, 0, MAX_PDF_RANGE_BYTES + 1)

    def test_03_pdf_page_navigation_and_bounds(self) -> None:
        doc_id = self.doc_ids["Komunikasi Organisasi.pdf"]
        p2 = get_pdf_page_text(self.db, doc_id, 2)
        self.assertEqual(p2["page_number"], 2)
        self.assertIn("komunikasi organisasi efektif", p2["extracted_text"])

        out_of_range = get_pdf_page_text(self.db, doc_id, 999)
        self.assertEqual(out_of_range["extracted_text"], "")
        self.assertEqual(out_of_range["extraction_status"], "NO_TEXT")

    def test_04_open_pdf_from_search_result_to_matched_page(self) -> None:
        res = search_documents(self.db, SearchQuery(query='"komunikasi organisasi"'))
        self.assertEqual(res["status"], "ok")
        pdf_hit = next(
            it
            for it in res["items"]
            if Path(str(it["relative_path"])).name == "Komunikasi Organisasi.pdf"
        )
        self.assertEqual(pdf_hit["page_number"], 2)
        page_payload = get_pdf_page_text(self.db, pdf_hit["document_id"], pdf_hit["page_number"])
        self.assertIn("komunikasi organisasi", page_payload["extracted_text"].lower())

    def test_05_metadata_fallback_opens_pdf_at_page_one(self) -> None:
        res = search_documents(self.db, SearchQuery(query="Naskah Tanpa OCR"))
        self.assertGreaterEqual(res["total"], 1)
        fallback_hit = next(
            it
            for it in res["items"]
            if Path(str(it["relative_path"])).name == "Naskah Tanpa OCR.pdf"
        )
        self.assertTrue(fallback_hit["is_fallback_match"])
        default_page = fallback_hit["page_number"] or 1
        self.assertEqual(default_page, 1)

    def test_06_search_within_indexed_pdf_without_rerunning_ocr(self) -> None:
        doc_id = self.doc_ids["Komunikasi Organisasi.pdf"]
        with patch("ocr_engine.ocr_pdf_page", side_effect=AssertionError("OCR tidak boleh dipanggil")):
            res = search_within_pdf(self.db, doc_id, "komunikasi organisasi")
        self.assertTrue(res["searchable_available"])
        self.assertGreaterEqual(res["total_occurrences"], 1)
        self.assertEqual([m["page_number"] for m in res["matches"]], [2])

    def test_07_search_within_ocr_pdf_and_unocr_scanned_pdf_notice(self) -> None:
        ocr_doc_id = self.doc_ids["Prasasti Kedukan Bukit.pdf"]
        res_ocr = search_within_pdf(self.db, ocr_doc_id, "Pallawa")
        self.assertTrue(res_ocr["searchable_available"])
        self.assertEqual(res_ocr["matches"][0]["page_number"], 2)
        self.assertEqual(res_ocr["matches"][0]["source_type"], "OCR")

        no_ocr_id = self.doc_ids["Naskah Tanpa OCR.pdf"]
        res_none = search_within_pdf(self.db, no_ocr_id, "apapun")
        self.assertFalse(res_none["searchable_available"])
        self.assertIn("belum memiliki teks OCR", res_none["notice"])

    def test_08_open_corrupt_or_missing_pdf_gracefully(self) -> None:
        corrupt_id = self.doc_ids["Dokumen Rusak.pdf"]
        info_corrupt = get_pdf_file_info(self.db, corrupt_id)
        self.assertEqual(info_corrupt["indexing_status"], "FAILED")

        # Delete source PDF on disk while keeping record
        self.pdf_normal.unlink()
        normal_id = self.doc_ids["Komunikasi Organisasi.pdf"]
        info_missing = get_pdf_file_info(self.db, normal_id)
        self.assertFalse(info_missing["file_exists_on_disk"])
        self.assertEqual(info_missing["indexing_status"], "MISSING")
        with self.assertRaises(FileNotFoundError):
            read_pdf_byte_range(self.db, normal_id, 0, 64)

    def test_09_open_encrypted_drm_epub_blocked_cleanly(self) -> None:
        drm_id = self.doc_ids["Ebook Terenkripsi DRM.epub"]
        meta = get_epub_metadata_and_toc(self.db, drm_id)
        self.assertIn("DRM", meta["error"] or "")
        with self.assertRaises(PermissionError):
            get_epub_chapter_content(self.db, drm_id)

    def test_10_open_valid_epub_cover_and_hierarchical_toc(self) -> None:
        epub_id = self.doc_ids["Panduan EPUB Aman.epub"]
        meta = get_epub_metadata_and_toc(self.db, epub_id)
        self.assertTrue(meta["file_exists_on_disk"])
        self.assertIsNone(meta["error"])
        self.assertIsNotNone(meta["cover_data_url"])
        self.assertTrue(meta["cover_data_url"].startswith("data:image/png;base64,"))
        self.assertEqual(len(meta["chapters"]), 2)
        self.assertTrue(any(entry["depth"] == 1 for entry in meta["toc"]))
        self.assertTrue(any(entry["anchor_id"] == "sub1_1" for entry in meta["toc"]))

    def test_11_stream_single_epub_chapter_with_cfi_and_subchapter(self) -> None:
        epub_id = self.doc_ids["Panduan EPUB Aman.epub"]
        ch1 = get_epub_chapter_content(
            self.db, epub_id, section_identifier="OEBPS/Text/chapter_1.xhtml"
        )
        self.assertEqual(ch1["section_identifier"], "OEBPS/Text/chapter_1.xhtml")
        self.assertTrue(ch1["cfi_base"].startswith("epubcfi(/6/"))
        self.assertIn("<table>", ch1["html_content"])
        self.assertIn("<blockquote>", ch1["html_content"])
        self.assertIn("sub1_1", ch1["anchors"])
        # Must NOT contain chapter 2 HTML payload
        self.assertNotIn("Resolusi Anchor Internal", ch1["html_content"])

    def test_12_epub_chapter_prev_next_and_anchor_rewrites(self) -> None:
        epub_id = self.doc_ids["Panduan EPUB Aman.epub"]
        meta = get_epub_metadata_and_toc(self.db, epub_id)
        ch1 = get_epub_chapter_content(self.db, epub_id, chapter_id=meta["chapters"][0]["id"])
        self.assertIn('data-epub-href="OEBPS/Text/chapter_2.xhtml"', ch1["html_content"])
        self.assertIn('data-epub-anchor="sub2_1"', ch1["html_content"])

        ch2 = get_epub_chapter_content(self.db, epub_id, chapter_id=meta["chapters"][1]["id"])
        self.assertIn("id=\"sub2_1\"", ch2["html_content"])
        self.assertIn("DOMPurify", ch2["plain_text"])

    def test_13_epub_sanitizer_blocks_xss_and_external_links(self) -> None:
        epub_id = self.doc_ids["Panduan EPUB Aman.epub"]
        ch1 = get_epub_chapter_content(self.db, epub_id)
        html_out = ch1["html_content"]
        self.assertNotIn("<script", html_out.lower())
        self.assertNotIn("window.pwned", html_out)
        self.assertNotIn("<iframe", html_out.lower())
        self.assertNotIn("onerror", html_out.lower())
        self.assertNotIn("javascript:alert", html_out.lower())
        self.assertIn('data-external-blocked="true"', html_out)

        # Direct unit assertion on nested dangerous tags
        cleaned, _, _ = sanitize_epub_html_fragment(
            '<svg onload="alert(1)"><script>x()</script></svg><p onclick="bad()">Aman</p>'
        )
        self.assertEqual(cleaned, "<p>Aman</p>")

    def test_14_epub_resource_lazy_image_and_traversal_protection(self) -> None:
        epub_id = self.doc_ids["Panduan EPUB Aman.epub"]
        img_res = get_epub_resource(self.db, epub_id, "OEBPS/Images/cover.png")
        self.assertEqual(img_res["mime_type"], "image/png")
        self.assertEqual(base64.b64decode(img_res["data_base64"]), TINY_PNG_BYTES)

        svg_res = get_epub_resource(self.db, epub_id, "OEBPS/Images/diagram.svg")
        svg_text = base64.b64decode(svg_res["data_base64"]).decode("utf-8")
        self.assertNotIn("<script", svg_text.lower())
        self.assertNotIn("onclick", svg_text.lower())

        for bad_path in (
            "../../etc/passwd",
            "/OEBPS/Text/chapter_1.xhtml",
            "META-INF/container.xml",
            "https://evil.com/img.png",
        ):
            with self.assertRaises(ValueError):
                get_epub_resource(self.db, epub_id, bad_path)

    def test_15_epub_formatting_settings_global_per_doc_and_reset(self) -> None:
        epub_id = self.doc_ids["Panduan EPUB Aman.epub"]
        pdf_id = self.doc_ids["Komunikasi Organisasi.pdf"]

        save_reader_settings(
            self.db,
            {
                "theme": "sepia",
                "font_family": "mono",
                "font_size": 19,
                "line_height": 1.85,
                "page_margin": 64,
                "reading_width": "wide",
                "reading_mode": "paginated",
                "pdf_zoom_mode": "custom",
                "pdf_zoom_percent": 135,
                "pdf_view_mode": "scroll",
            },
        )
        save_reader_settings(
            self.db,
            {
                "theme": "dark",
                "font_family": "sans",
                "font_size": 22,
                "line_height": 2.0,
                "page_margin": 32,
                "reading_width": "narrow",
                "reading_mode": "scroll",
                "pdf_zoom_mode": "width",
                "pdf_zoom_percent": 100,
                "pdf_view_mode": "single",
            },
            document_id=epub_id,
        )

        # Verify override applies to EPUB while PDF inherits Global
        epub_cfg = get_reader_settings(self.db, epub_id)
        pdf_cfg = get_reader_settings(self.db, pdf_id)
        self.assertTrue(epub_cfg["has_override"])
        self.assertEqual(epub_cfg["effective"]["theme"], "dark")
        self.assertEqual(epub_cfg["effective"]["font_size"], 22)
        self.assertFalse(pdf_cfg["has_override"])
        self.assertEqual(pdf_cfg["effective"]["theme"], "sepia")
        self.assertEqual(pdf_cfg["effective"]["pdf_zoom_percent"], 135)

        reset_res = reset_document_reader_settings(self.db, epub_id)
        self.assertFalse(reset_res["has_override"])
        self.assertEqual(reset_res["effective"]["theme"], "sepia")

    def test_16_search_within_epub_across_chapters(self) -> None:
        epub_id = self.doc_ids["Panduan EPUB Aman.epub"]
        res = search_within_epub(self.db, epub_id, "DOMPurify")
        self.assertGreaterEqual(res["total_occurrences"], 1)
        self.assertEqual(len(res["matches"]), 1)
        self.assertEqual(res["matches"][0]["section_identifier"], "OEBPS/Text/chapter_2.xhtml")

    def test_17_bookmarks_crud_pdf_and_epub_persistence(self) -> None:
        pdf_id = self.doc_ids["Komunikasi Organisasi.pdf"]
        epub_id = self.doc_ids["Panduan EPUB Aman.epub"]
        bm_pdf = add_bookmark(self.db, pdf_id, label="Definisi Organisasi", page_number=2)
        bm_epub = add_bookmark(
            self.db,
            epub_id,
            label="Subbab 2.1",
            section_identifier="OEBPS/Text/chapter_2.xhtml",
            anchor_id="sub2_1",
            cfi_locator="epubcfi(/6/4!/4/2)",
            excerpt="Resolusi Anchor Internal",
        )
        # Simulate restart with fresh LibraryDatabase handle
        reopened = LibraryDatabase(self.db_path)
        all_bms = list_bookmarks(reopened)
        self.assertEqual(len(all_bms), 2)
        self.assertEqual(all_bms[0]["anchor_id"], "sub2_1")
        self.assertEqual(bm_epub["cfi_locator"], "epubcfi(/6/4!/4/2)")

        delete_bookmark(reopened, int(bm_pdf["id"]))
        self.assertEqual(len(list_bookmarks(reopened)), 1)

    def test_18_notes_create_edit_list_delete_persistence(self) -> None:
        epub_id = self.doc_ids["Panduan EPUB Aman.epub"]
        created = add_note(
            self.db,
            document_id=epub_id,
            note_text="Catatan awal EPUB",
            quoted_text="Pembaca EPUB lokal",
            section_identifier="OEBPS/Text/chapter_1.xhtml",
            anchor_id="p1",
            cfi_locator="epubcfi(/6/2!/4/3)",
        )
        updated = update_note(
            self.db,
            int(created["id"]),
            note_text="Catatan revisi lengkap",
            quoted_text="Kutipan diperbarui",
        )
        self.assertEqual(updated["note_text"], "Catatan revisi lengkap")
        self.assertEqual(updated["quoted_text"], "Kutipan diperbarui")

        reopened = LibraryDatabase(self.db_path)
        notes_list = list_notes(reopened, epub_id)
        self.assertEqual(len(notes_list), 1)
        self.assertEqual(notes_list[0]["anchor_id"], "p1")

        delete_note(reopened, int(created["id"]))
        self.assertEqual(list_notes(reopened, epub_id), [])

    def test_19_reading_history_and_resume_last_document(self) -> None:
        pdf_id = self.doc_ids["Komunikasi Organisasi.pdf"]
        epub_id = self.doc_ids["Panduan EPUB Aman.epub"]

        upsert_reading_history(self.db, pdf_id, last_page=3, scroll_position=0, progress_percent=100)
        upsert_reading_history(
            self.db,
            epub_id,
            last_section_identifier="OEBPS/Text/chapter_2.xhtml",
            last_anchor_id="sub2_1",
            last_cfi_locator="epubcfi(/6/4!/4/2)",
            last_chapter_title="Bab 2: Navigasi Anchor & Pencarian",
            last_excerpt="Konten bab kedua membahas isolasi DOMPurify",
            scroll_position=240.5,
            progress_percent=100,
        )

        reopened = LibraryDatabase(self.db_path)
        hist = get_reading_history(reopened)
        self.assertEqual(len(hist), 2)
        last_doc = get_last_opened_document(reopened)
        self.assertIsNotNone(last_doc)
        self.assertEqual(last_doc["document_id"], epub_id)
        self.assertEqual(last_doc["last_anchor_id"], "sub2_1")
        self.assertAlmostEqual(float(last_doc["scroll_position"]), 240.5, places=1)

    def test_20_schema_v5_idempotent_migration_from_v4(self) -> None:
        v4_db_path = self.root / "legacy_v4.db"
        with closing(sqlite3.connect(v4_db_path)) as conn:
            conn.executescript(
                """
                CREATE TABLE schema_version (
                    version INTEGER PRIMARY KEY, description TEXT NOT NULL,
                    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                INSERT INTO schema_version(version, description) VALUES (4, 'Phase 3 v4');
                CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE folders (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id INTEGER, folder_name TEXT NOT NULL,
                    relative_path TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE documents (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, folder_id INTEGER,
                    title TEXT NOT NULL, author TEXT, format TEXT NOT NULL,
                    relative_path TEXT NOT NULL UNIQUE, file_hash TEXT NOT NULL,
                    file_size INTEGER NOT NULL DEFAULT 0, total_pages INTEGER NOT NULL DEFAULT 0,
                    extracted_pages INTEGER NOT NULL DEFAULT 0, ocr_pages INTEGER NOT NULL DEFAULT 0,
                    failed_extract_pages INTEGER NOT NULL DEFAULT 0, failed_ocr_pages INTEGER NOT NULL DEFAULT 0,
                    pending_pages INTEGER NOT NULL DEFAULT 0, total_sections INTEGER NOT NULL DEFAULT 0,
                    indexing_status TEXT NOT NULL DEFAULT 'COMPLETED',
                    job_status TEXT NOT NULL DEFAULT 'COMPLETED',
                    ocr_status TEXT NOT NULL DEFAULT 'NOT_NEEDED',
                    ocr_config_hash TEXT NOT NULL DEFAULT '',
                    needs_review INTEGER NOT NULL DEFAULT 0, last_attempt_at TEXT,
                    indexing_message TEXT, is_duplicate INTEGER NOT NULL DEFAULT 0,
                    duplicate_of_path TEXT, is_missing INTEGER NOT NULL DEFAULT 0,
                    indexed_at TEXT, modified_at TEXT NOT NULL
                );
                CREATE TABLE chapters (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL,
                    parent_id INTEGER, title TEXT NOT NULL, subchapter_title TEXT,
                    section_order INTEGER NOT NULL DEFAULT 0, start_page INTEGER, end_page INTEGER,
                    section_identifier TEXT NOT NULL
                );
                CREATE TABLE pages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL, page_number INTEGER NOT NULL,
                    extracted_text TEXT NOT NULL DEFAULT '', ocr_text TEXT NOT NULL DEFAULT '',
                    extraction_status TEXT NOT NULL DEFAULT 'TEXT_OK',
                    ocr_status TEXT NOT NULL DEFAULT 'NONE',
                    is_ocr_candidate INTEGER NOT NULL DEFAULT 0, error_message TEXT
                );
                CREATE TABLE bookmarks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL, page_number INTEGER,
                    chapter_id INTEGER, label TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE notes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL, page_number INTEGER,
                    chapter_id INTEGER, quoted_text TEXT, note_text TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE reading_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL UNIQUE,
                    last_page INTEGER, last_chapter_id INTEGER, progress_percent REAL NOT NULL DEFAULT 0,
                    last_opened_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                INSERT INTO documents (title, format, relative_path, file_hash, modified_at)
                VALUES ('Dokumen Lama', 'PDF', 'Lama.pdf', 'hash-lama', '2026-01-01');
                INSERT INTO bookmarks (document_id, page_number, label) VALUES (1, 5, 'Bookmark Lama');
                """
            )
            conn.commit()
        migrated = LibraryDatabase(v4_db_path)
        migrated.initialize()
        migrated.initialize()  # Must be idempotent
        with migrated.connect() as conn:
            max_ver = conn.execute("SELECT MAX(version) FROM schema_version").fetchone()[0]
        self.assertEqual(max_ver, CURRENT_SCHEMA_VERSION)
        bms = list_bookmarks(migrated)
        self.assertEqual(len(bms), 1)
        self.assertEqual(bms[0]["label"], "Bookmark Lama")

    def test_21_large_pdf_memory_bounded_streaming(self) -> None:
        # 140 pages padded to ~1.6 MB PDF size
        padding = "X" * 10000
        pages_text = [f"Halaman {i + 1} {padding}" for i in range(140)]
        big_pdf = self.lib_dir / "Kuliah" / "Ensiklopedia Besar.pdf"
        big_pdf.write_bytes(create_minimal_pdf_bytes(pages_text))
        file_len = big_pdf.stat().st_size
        self.assertGreater(file_len, 1_400_000)

        with self.db.connect() as conn:
            folder_id = conn.execute("SELECT id FROM folders LIMIT 1").fetchone()["id"]
            cur = conn.execute(
                """
                INSERT INTO documents(folder_id, title, author, format, relative_path, file_hash,
                    file_size, total_pages, extracted_pages, indexing_status, job_status, modified_at)
                VALUES (?, ?, 'Anonim', 'PDF', ?, 'h-big', ?, 140, 140, 'COMPLETED', 'COMPLETED', '2026-01-01')
                """,
                (folder_id, "Ensiklopedia Besar", "Kuliah/Ensiklopedia Besar.pdf", file_len),
            )
            big_id = int(cur.lastrowid)

        tracemalloc.start()
        try:
            slice_res = read_pdf_byte_range(self.db, big_id, 1024 * 1024, 64 * 1024)
            _, peak_bytes = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()

        self.assertEqual(slice_res["bytes_read"], 64 * 1024)
        self.assertLess(peak_bytes, 600_000)

    def test_22_large_epub_single_chapter_memory_bounded(self) -> None:
        big_epub = self.lib_dir / "Buku" / "Kompendium 30 Bab.epub"
        chapters = [
            (f"Bab {i + 1}", f"Subbab {i + 1}.1", f"Materi bab {i + 1} " + ("uraian panjang " * 2500))
            for i in range(30)
        ]
        create_epub_file(big_epub, "Kompendium 30 Bab", "Tim Penulis", chapters)
        with patch.dict(sys.modules, {"fitz": _install_fake_fitz_module(self.page_map)}):
            self.indexer.index_folder(self.lib_dir)

        ids = self._map_doc_ids()
        big_epub_id = ids["Kompendium 30 Bab.epub"]
        ch15 = get_epub_chapter_content(
            self.db, big_epub_id, section_identifier="OEBPS/Text/chapter_15.xhtml"
        )
        self.assertIn("Materi bab 15", ch15["plain_text"])
        self.assertNotIn("Materi bab 1 ", ch15["plain_text"])
        self.assertLess(len(ch15["html_content"]), 120_000)

    def test_23_reader_path_confinement_blocks_outside_library_root(self) -> None:
        secret = self.root / "rahasia_luar_perpustakaan.pdf"
        secret.write_bytes(create_minimal_pdf_bytes(["Rahasia"]))
        with self.db.connect() as conn:
            folder_id = conn.execute("SELECT id FROM folders LIMIT 1").fetchone()["id"]
            cur = conn.execute(
                """
                INSERT INTO documents(folder_id, title, format, relative_path, file_hash, modified_at)
                VALUES (?, 'Traversal', 'PDF', '../rahasia_luar_perpustakaan.pdf', 'hash-bad', '2026-01-01')
                """,
                (folder_id,),
            )
            bad_id = int(cur.lastrowid)

        info = get_pdf_file_info(self.db, bad_id)
        self.assertFalse(info["file_exists_on_disk"])
        self.assertIn("di luar folder perpustakaan", info["error"] or "")
        with self.assertRaises(FileNotFoundError):
            read_pdf_byte_range(self.db, bad_id, 0, 128)

    def test_24_windows_cp1252_safe_json_stdio_dispatch_all_phase4_actions(self) -> None:
        manager = LibraryManager(self.db)
        epub_id = self.doc_ids["Panduan EPUB Aman.epub"]
        pdf_id = self.doc_ids["Komunikasi Organisasi.pdf"]

        commands = [
            {"action": "get_pdf_file_info", "document_id": pdf_id},
            {"action": "read_pdf_byte_range", "document_id": pdf_id, "offset": 0, "length": 32},
            {"action": "get_pdf_page_text", "document_id": pdf_id, "page_number": 2},
            {"action": "search_within_pdf", "document_id": pdf_id, "query": "komunikasi"},
            {"action": "get_epub_metadata_and_toc", "document_id": epub_id},
            {"action": "get_epub_chapter_content", "document_id": epub_id},
            {"action": "get_epub_resource", "document_id": epub_id, "resource_path": "OEBPS/Images/cover.png"},
            {"action": "search_within_epub", "document_id": epub_id, "query": "DOMPurify"},
            {"action": "add_bookmark", "document_id": pdf_id, "label": "Simbol — Panah → Unicode ✓", "page_number": 1},
            {"action": "list_bookmarks", "document_id": pdf_id},
            {"action": "add_note", "document_id": epub_id, "note_text": "Catatan “kutipan” Unicode — ✓", "quoted_text": "bebas pelacakan"},
            {"action": "list_notes", "document_id": epub_id},
            {"action": "upsert_reading_history", "document_id": pdf_id, "last_page": 2},
            {"action": "get_reading_history", "document_id": pdf_id},
            {"action": "get_last_opened_document"},
            {"action": "save_reader_settings", "settings": {"theme": "sepia"}},
            {"action": "get_reader_settings", "document_id": epub_id},
            {"action": "reset_document_reader_settings", "document_id": epub_id},
        ]

        for idx, cmd in enumerate(commands, start=1):
            cmd["requestId"] = f"req-{idx}"
            resp = handle_command(cmd, self.db, self.indexer, manager)
            self.assertTrue(resp["ok"], f"Command {cmd['action']} failed: {resp}")
            line = _serialize_json_line(resp)
            # Must encode cleanly in strict Windows cp1252 stdio without UnicodeEncodeError
            line.encode("cp1252")
            parsed = json.loads(line)
            self.assertEqual(parsed["requestId"], f"req-{idx}")

    def test_25_relocate_missing_document_restores_reader_access(self) -> None:
        doc_id = self.doc_ids["Komunikasi Organisasi.pdf"]
        moved_path = self.lib_dir / "Kuliah" / "Komunikasi Organisasi Pindah.pdf"
        self.pdf_normal.rename(moved_path)

        info_before = get_pdf_file_info(self.db, doc_id)
        self.assertFalse(info_before["file_exists_on_disk"])
        self.assertEqual(info_before["indexing_status"], "MISSING")

        manager = LibraryManager(self.db)
        relocated = manager.relocate_document_path(doc_id, str(moved_path))
        self.assertEqual(relocated["relative_path"], "Kuliah/Komunikasi Organisasi Pindah.pdf")

        info_after = get_pdf_file_info(self.db, doc_id)
        self.assertTrue(info_after["file_exists_on_disk"])
        chunk = read_pdf_byte_range(self.db, doc_id, 0, 32)
        self.assertEqual(chunk["bytes_read"], 32)

    def test_26_resolve_real_path_and_direct_pdf_epub_reader_actions(self) -> None:
        pdf_id = self.doc_ids["Komunikasi Organisasi.pdf"]
        epub_id = self.doc_ids["Panduan EPUB Aman.epub"]

        real_pdf = resolve_document_real_path(self.db, pdf_id)
        self.assertTrue(real_pdf["file_exists_on_disk"])
        self.assertEqual(Path(real_pdf["absolute_path"]).resolve(), self.pdf_normal.resolve())

        real_epub = resolve_document_real_path(self.db, epub_id)
        self.assertTrue(real_epub["file_exists_on_disk"])
        self.assertEqual(Path(real_epub["absolute_path"]).resolve(), self.epub_rich.resolve())

        # Direct PDF outside library root (as if opened directly from OS / Open With)
        outside_pdf = self.root / "Dokumen Lepas.pdf"
        outside_pdf.write_bytes(
            create_minimal_pdf_bytes(
                [
                    "Halaman satu membahas arsip lepas tanpa scan perpustakaan.",
                    "Halaman dua membahas kata kunci komunikasi langsung.",
                ]
            )
        )
        direct_page_map = {
            "Dokumen Lepas.pdf": [
                "Halaman satu membahas arsip lepas tanpa scan perpustakaan.",
                "Halaman dua membahas kata kunci komunikasi langsung.",
            ]
        }
        fake_fitz = _install_fake_fitz_module(direct_page_map)
        with patch.dict(sys.modules, {"fitz": fake_fitz}):
            direct_info = get_direct_pdf_file_info(str(outside_pdf))
            self.assertTrue(direct_info["file_exists_on_disk"])
            self.assertEqual(direct_info["total_pages"], 2)
            self.assertEqual(Path(direct_info["file_path"]).resolve(), outside_pdf.resolve())

            pdf_search = search_direct_pdf_text(str(outside_pdf), "komunikasi langsung")
            self.assertTrue(pdf_search["searchable_available"])
            self.assertEqual([m["page_number"] for m in pdf_search["matches"]], [2])

        byte_slice = read_direct_pdf_byte_range(str(outside_pdf), 0, 64)
        self.assertEqual(byte_slice["bytes_read"], 64)
        self.assertTrue(base64.b64decode(byte_slice["data_base64"]).startswith(b"%PDF-1.4"))

        # Direct EPUB outside library root
        outside_epub = _create_rich_epub(self.root / "Buku Lepas.epub")
        epub_meta = get_direct_epub_metadata_and_toc(str(outside_epub))
        self.assertTrue(epub_meta["file_exists_on_disk"])
        self.assertIsNone(epub_meta["error"])
        self.assertEqual(len(epub_meta["chapters"]), 2)
        self.assertTrue(epub_meta["cover_data_url"].startswith("data:image/png;base64,"))

        ch2 = get_direct_epub_chapter_content(
            str(outside_epub), section_identifier="OEBPS/Text/chapter_2.xhtml"
        )
        self.assertIn("DOMPurify", ch2["plain_text"])
        self.assertNotIn("<script", ch2["html_content"].lower())

        img = get_direct_epub_resource(str(outside_epub), "OEBPS/Images/cover.png")
        self.assertEqual(base64.b64decode(img["data_base64"]), TINY_PNG_BYTES)

        epub_search = search_direct_epub_text(str(outside_epub), "DOMPurify")
        self.assertGreaterEqual(epub_search["total_occurrences"], 1)
        self.assertEqual(epub_search["matches"][0]["section_identifier"], "OEBPS/Text/chapter_2.xhtml")

    def test_27_direct_reader_validation_blocks_wrong_ext_and_json_rpc_dispatch(self) -> None:
        outside_pdf = self.root / "Berkas Langsung.pdf"
        outside_pdf.write_bytes(create_minimal_pdf_bytes(["Konten langsung uji RPC."]))
        outside_epub = _create_rich_epub(self.root / "Buku Langsung.epub")

        wrong_ext = self.root / "bukan_pdf.txt"
        wrong_ext.write_text("bukan pdf", encoding="utf-8")
        with self.assertRaises(ValueError):
            get_direct_pdf_file_info(str(wrong_ext))
        with self.assertRaises(ValueError):
            get_direct_epub_metadata_and_toc(str(outside_pdf))

        manager = LibraryManager(self.db)
        pdf_id = self.doc_ids["Komunikasi Organisasi.pdf"]
        fake_fitz = _install_fake_fitz_module(
            {"Berkas Langsung.pdf": ["Konten langsung uji RPC."]}
        )

        rpc_cmds = [
            {"action": "resolve_document_real_path", "document_id": pdf_id},
            {"action": "get_direct_pdf_file_info", "file_path": str(outside_pdf)},
            {"action": "read_direct_pdf_byte_range", "file_path": str(outside_pdf), "offset": 0, "length": 32},
            {"action": "search_direct_pdf_text", "file_path": str(outside_pdf), "query": "langsung"},
            {"action": "get_direct_epub_metadata_and_toc", "file_path": str(outside_epub)},
            {"action": "get_direct_epub_chapter_content", "file_path": str(outside_epub)},
            {
                "action": "get_direct_epub_resource",
                "file_path": str(outside_epub),
                "resource_path": "OEBPS/Images/cover.png",
            },
            {"action": "search_direct_epub_text", "file_path": str(outside_epub), "query": "DOMPurify"},
        ]

        with patch.dict(sys.modules, {"fitz": fake_fitz}):
            for idx, cmd in enumerate(rpc_cmds, start=1):
                cmd["requestId"] = f"direct-req-{idx}"
                resp = handle_command(cmd, self.db, self.indexer, manager)
                self.assertTrue(resp["ok"], f"Direct RPC {cmd['action']} failed: {resp}")
                line = _serialize_json_line(resp)
                line.encode("cp1252")
                parsed = json.loads(line)
                self.assertEqual(parsed["requestId"], f"direct-req-{idx}")


if __name__ == "__main__":
    unittest.main()
