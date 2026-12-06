"""Automated Phase 3 test suite: 20 scenarios for offline FTS5 search, fallback, filters, pagination, navigation & scale."""
from __future__ import annotations

import io
import json
import sqlite3
import sys
import tempfile
import time
import types
import unittest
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
from ocr_engine import OcrCapabilities
from search import (
    FALLBACK_NOTICE_UNINDEXED,
    SearchQuery,
    clear_search_history,
    delete_search_history_item,
    get_search_history,
    record_search_history,
    search_documents,
    search_multi_database,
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
            self.metadata = {"title": Path(path).stem, "author": "Dr. Budi Santoso"}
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


class Phase3SearchTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp_dir.name)
        self.lib_dir = self.root / "Koleksi"
        self.lib_dir.mkdir()
        self.db_path = self.root / "library_test.db"
        self.db = LibraryDatabase(self.db_path)
        self.db.initialize()
        self._seed_standard_collection()

    def tearDown(self) -> None:
        self.tmp_dir.cleanup()

    def _seed_standard_collection(self) -> None:
        # 1. PDF normal multi-page
        pdf_a = self.lib_dir / "Kuliah" / "Komunikasi Organisasi.pdf"
        pdf_a.parent.mkdir(parents=True)
        pdf_a.write_bytes(
            create_minimal_pdf_bytes(
                [
                    "Halaman pengantar mengenai struktur kepemimpinan.",
                    "Komunikasi organisasi adalah proses penyampaian informasi terstruktur dalam tim kerja.",
                    "Evaluasi efektivitas komunikasi organisasi dan koordinasi lintas divisi.",
                ]
            )
        )
        # 2. PDF scan (OCR success)
        pdf_scan = self.lib_dir / "Sejarah" / "Prasasti Kedukan Bukit.pdf"
        pdf_scan.parent.mkdir(parents=True)
        pdf_scan.write_bytes(create_minimal_pdf_bytes(["", ""]))

        # 3. PDF scan where OCR failed (for metadata fallback test)
        pdf_fail_ocr = self.lib_dir / "Sejarah" / "Sejarah_Kerajaan_Nusantara.pdf"
        pdf_fail_ocr.write_bytes(create_minimal_pdf_bytes([""]))

        # 4. PDF corrupt
        create_corrupted_file(self.lib_dir / "Arsip" / "Laporan Keuangan Rusak.pdf")

        # 5. EPUB multi-chapter & subchapter
        create_epub_file(
            self.lib_dir / "Teknologi" / "Jaringan Komputer.epub",
            title="Arsitektur Jaringan Modern",
            author="Onno Pratama",
            chapters=[
                ("Bab 1: Protokol Dasar", "1.1 Handshaking TCP", "Mekanisme handshaking TCP menjamin pengiriman paket andal."),
                ("Bab 2: Keamanan Siber", "2.1 Enkripsi TLS", "Sertifikat digital dan pertukaran kunci lokal offline."),
            ],
        )

        # 6. EPUB second author & folder
        create_epub_file(
            self.lib_dir / "Kuliah" / "Manajemen Pengetahuan.epub",
            title="Manajemen Pengetahuan Organisasi",
            author="Siti Aminah",
            chapters=[
                ("Bab 1: Konsep", None, "Pengelolaan pengetahuan organisasi berbasis arsip digital."),
            ],
        )

        fake_fitz = _install_fake_fitz_module(
            {
                "Komunikasi Organisasi.pdf": [
                    "Halaman pengantar mengenai struktur kepemimpinan.",
                    "Komunikasi organisasi adalah proses penyampaian informasi terstruktur dalam tim kerja.",
                    "Evaluasi efektivitas komunikasi organisasi dan koordinasi lintas divisi.",
                ],
                "Prasasti Kedukan Bukit.pdf": ["", ""],
                "Sejarah_Kerajaan_Nusantara.pdf": [""],
            }
        )

        fake_cap = OcrCapabilities(
            tesseract_installed=True,
            tesseract_path="tesseract",
            installed_languages=["ind", "eng"],
            has_ind=True,
            has_eng=True,
            missing_languages=[],
            ready=True,
            notice="OK",
        )

        def fake_ocr(pdf_path, page_number: int, language: str = "ind+eng", dpi: int = 200, tesseract_cmd=None) -> str:
            name = Path(pdf_path).name
            if name == "Prasasti Kedukan Bukit.pdf":
                return f"Halaman {page_number}: prasasti kedukan bukit peninggalan kerajaan sriwijaya."
            if name == "Sejarah_Kerajaan_Nusantara.pdf":
                raise RuntimeError("Halaman buram gagal OCR")
            return ""

        with (
            patch.dict(sys.modules, {"fitz": fake_fitz}),
            patch("indexer.detect_tesseract_capabilities", return_value=fake_cap),
            patch("indexer.ocr_pdf_page", side_effect=fake_ocr),
        ):
            LibraryIndexer(self.db).index_folder(self.lib_dir)

    def test_01_single_word_search(self) -> None:
        res = search_documents(self.db, SearchQuery(query="enkripsi"))
        self.assertEqual(res["status"], "ok")
        self.assertGreaterEqual(res["total"], 1)
        self.assertEqual(res["items"][0]["format"], "EPUB")

    def test_02_multi_word_and_combined_search(self) -> None:
        res = search_documents(self.db, SearchQuery(query="handshaking andal"))
        self.assertGreaterEqual(res["total"], 1)
        self.assertIn("handshaking", res["items"][0]["snippet_text"].lower())

        mixed = search_documents(self.db, SearchQuery(query='"komunikasi organisasi" lintas'))
        self.assertEqual(mixed["total"], 1)
        self.assertEqual(mixed["items"][0]["page_number"], 3)

    def test_03_phrase_search(self) -> None:
        res = search_documents(self.db, SearchQuery(query='"komunikasi organisasi"'))
        self.assertEqual(res["total"], 2)
        self.assertTrue(all(item["match_type"] == "CONTENT" for item in res["items"]))

    def test_04_pdf_content_search(self) -> None:
        res = search_documents(self.db, SearchQuery(query="kepemimpinan"))
        self.assertEqual(res["total"], 1)
        self.assertEqual(res["items"][0]["format"], "PDF")
        self.assertEqual(res["items"][0]["match_type"], "CONTENT")
        self.assertEqual(res["items"][0]["page_number"], 1)

    def test_05_pdf_ocr_content_search(self) -> None:
        res = search_documents(self.db, SearchQuery(query='"kedukan bukit"'))
        self.assertEqual(res["total"], 2)
        self.assertTrue(all(item["match_type"] == "OCR" for item in res["items"]))
        self.assertEqual(res["ocr_match_count"], 2)

    def test_06_epub_chapter_and_subchapter_search(self) -> None:
        res_body = search_documents(self.db, SearchQuery(query='"pertukaran kunci"'))
        self.assertEqual(res_body["total"], 1)
        self.assertEqual(res_body["items"][0]["chapter_title"], "Bab 2: Keamanan Siber")

        res_sub = search_documents(self.db, SearchQuery(query='"Enkripsi TLS"'))
        self.assertGreaterEqual(res_sub["total"], 1)
        self.assertEqual(res_sub["items"][0]["subchapter_title"], "2.1 Enkripsi TLS")

    def test_07_title_search(self) -> None:
        res = search_documents(self.db, SearchQuery(query='"Laporan Keuangan Rusak"'))
        self.assertEqual(res["total"], 1)
        self.assertEqual(res["items"][0]["match_type"], "TITLE")
        self.assertTrue(res["items"][0]["is_fallback_match"])

    def test_08_filename_search_including_underscores(self) -> None:
        res = search_documents(self.db, SearchQuery(query="Sejarah_Kerajaan_Nusantara"))
        self.assertEqual(res["total"], 1)
        self.assertEqual(res["items"][0]["file_name"], "Sejarah_Kerajaan_Nusantara.pdf")
        self.assertIn(res["items"][0]["match_type"], ("TITLE", "METADATA"))

    def test_09_metadata_fallback_on_failed_ocr_with_exact_notice(self) -> None:
        res = search_documents(self.db, SearchQuery(query="kerajaan nusantara"))
        self.assertEqual(res["total"], 1)
        item = res["items"][0]
        self.assertEqual(item["file_name"], "Sejarah_Kerajaan_Nusantara.pdf")
        self.assertTrue(item["is_fallback_match"])
        self.assertEqual(item["fallback_notice"], FALLBACK_NOTICE_UNINDEXED)
        self.assertEqual(item["match_type"], "TITLE")
        self.assertNotIn("halaman 1:", item["snippet_text"].lower())

    def test_10_filter_pdf_and_epub(self) -> None:
        res_pdf = search_documents(self.db, SearchQuery(query="organisasi", format_filter="PDF"))
        self.assertTrue(res_pdf["total"] >= 1)
        self.assertTrue(all(x["format"] == "PDF" for x in res_pdf["items"]))

        res_epub = search_documents(self.db, SearchQuery(query="organisasi", format_filter="EPUB"))
        self.assertTrue(res_epub["total"] >= 1)
        self.assertTrue(all(x["format"] == "EPUB" for x in res_epub["items"]))

    def test_11_filter_folder_author_and_index_state(self) -> None:
        res_folder = search_documents(
            self.db, SearchQuery(query="organisasi", folder_prefix="Kuliah")
        )
        self.assertGreaterEqual(res_folder["total"], 2)
        self.assertTrue(all(x["folder_path"].startswith("Kuliah") for x in res_folder["items"]))

        res_author = search_documents(
            self.db, SearchQuery(query="organisasi", author_filter="Siti Aminah")
        )
        self.assertEqual(res_author["total"], 1)
        self.assertEqual(res_author["items"][0]["author"], "Siti Aminah")

        res_ocr = search_documents(
            self.db, SearchQuery(query="sriwijaya", index_filter="ocr")
        )
        self.assertGreaterEqual(res_ocr["total"], 1)

        res_failed = search_documents(
            self.db, SearchQuery(query="kerajaan", index_filter="failed")
        )
        self.assertEqual(res_failed["total"], 1)
        self.assertEqual(res_failed["items"][0]["file_name"], "Sejarah_Kerajaan_Nusantara.pdf")

    def test_12_pagination_limit_offset_has_more(self) -> None:
        p1 = search_documents(self.db, SearchQuery(query="organisasi", limit=2, offset=0))
        p2 = search_documents(self.db, SearchQuery(query="organisasi", limit=2, offset=2))
        self.assertEqual(len(p1["items"]), 2)
        self.assertTrue(p1["has_more"])
        self.assertGreaterEqual(p1["total"], 3)
        self.assertGreaterEqual(len(p2["items"]), 1)
        ids_1 = {(x["document_id"], x.get("page_number"), x.get("chapter_id")) for x in p1["items"]}
        ids_2 = {(x["document_id"], x.get("page_number"), x.get("chapter_id")) for x in p2["items"]}
        self.assertTrue(ids_1.isdisjoint(ids_2))

    def test_13_ranking_and_sorting_modes(self) -> None:
        # Content & OCR must rank strictly above Metadata fallback
        res_rel = search_documents(self.db, SearchQuery(query="sriwijaya", sort_by="relevance"))
        self.assertGreaterEqual(res_rel["total"], 1)
        for item in res_rel["items"]:
            if not item["is_fallback_match"]:
                self.assertGreater(item["rank_score"], 90.0)

        # Extracted TEXT preference over OCR for equal content match
        with self.db.connect() as conn:
            conn.execute(
                """
                INSERT INTO documents (title, format, relative_path, file_hash, indexing_status, modified_at)
                VALUES ('Teks Biasa', 'PDF', 'Kuliah/Teks_Biasa.pdf', 'h1', 'COMPLETED', '2026-01-01T00:00:00Z')
                """
            )
            doc_txt_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
            conn.execute(
                "INSERT INTO content_chunks (document_id, source_type, chunk_text) VALUES (?, 'TEXT', 'arsip unik bersama untuk uji ranking')",
                (doc_txt_id,),
            )
            conn.execute(
                """
                INSERT INTO documents (title, format, relative_path, file_hash, indexing_status, ocr_pages, modified_at)
                VALUES ('Teks OCR', 'PDF', 'Kuliah/Teks_OCR.pdf', 'h2', 'COMPLETED', 1, '2026-01-01T00:00:00Z')
                """
            )
            doc_ocr_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
            conn.execute(
                "INSERT INTO content_chunks (document_id, source_type, chunk_text) VALUES (?, 'OCR', 'arsip unik bersama untuk uji ranking')",
                (doc_ocr_id,),
            )

        ranked = search_documents(self.db, SearchQuery(query='"arsip unik bersama"'))
        self.assertEqual(ranked["total"], 2)
        self.assertEqual(ranked["items"][0]["match_type"], "CONTENT")
        self.assertEqual(ranked["items"][1]["match_type"], "OCR")

        asc = search_documents(self.db, SearchQuery(query="organisasi", sort_by="title_asc"))
        titles_asc = [x["title"].lower() for x in asc["items"]]
        self.assertEqual(titles_asc, sorted(titles_asc))

        desc = search_documents(self.db, SearchQuery(query="organisasi", sort_by="title_desc"))
        titles_desc = [x["title"].lower() for x in desc["items"]]
        self.assertEqual(titles_desc, sorted(titles_desc, reverse=True))

        fmt = search_documents(self.db, SearchQuery(query="organisasi", sort_by="format"))
        fmts = [x["format"] for x in fmt["items"]]
        self.assertEqual(fmts, sorted(fmts))

    def test_14_snippet_and_matched_terms_without_raw_html(self) -> None:
        res = search_documents(self.db, SearchQuery(query="penyampaian informasi"))
        item = res["items"][0]
        self.assertNotIn("<mark>", item["snippet_text"])
        self.assertIn("penyampaian", [t.lower() for t in item["matched_terms"]])

    def test_15_pdf_page_navigation_metadata(self) -> None:
        res = search_documents(self.db, SearchQuery(query="lintas divisi"))
        self.assertEqual(res["total"], 1)
        item = res["items"][0]
        self.assertEqual(item["format"], "PDF")
        self.assertEqual(item["page_number"], 3)
        self.assertGreaterEqual(item["end_offset"], item["start_offset"])

    def test_16_epub_chapter_navigation_has_no_fake_pages(self) -> None:
        res = search_documents(self.db, SearchQuery(query="handshaking"))
        self.assertEqual(res["total"], 1)
        item = res["items"][0]
        self.assertEqual(item["format"], "EPUB")
        self.assertIsNone(item["page_number"])
        self.assertIsNotNone(item["chapter_id"])
        self.assertTrue(bool(item["section_identifier"]))

    def test_17_missing_document_detection_and_relocation(self) -> None:
        manager = LibraryManager(self.db)
        target_pdf = self.lib_dir / "Kuliah" / "Komunikasi Organisasi.pdf"
        moved_pdf = self.lib_dir / "Arsip" / "Komunikasi Organisasi.pdf"
        moved_pdf.parent.mkdir(parents=True, exist_ok=True)
        target_pdf.rename(moved_pdf)

        docs = manager.get_documents()
        target_doc = next(d for d in docs if d["file_name"] == "Komunikasi Organisasi.pdf")
        details = manager.get_document_details(target_doc["id"])
        self.assertIsNotNone(details)
        self.assertFalse(details["file_exists_on_disk"])
        self.assertEqual(details["indexing_status"], "MISSING")

        # Default search excludes MISSING unless include_missing or status_filter='MISSING'
        res_hidden = search_documents(self.db, SearchQuery(query="kepemimpinan"))
        self.assertEqual(res_hidden["total"], 0)
        res_shown = search_documents(
            self.db, SearchQuery(query="kepemimpinan", include_missing=True)
        )
        self.assertEqual(res_shown["total"], 1)
        self.assertTrue(res_shown["items"][0]["is_missing"])

        # Relocate document to moved_pdf and reindex
        relocated = manager.relocate_document_path(target_doc["id"], str(moved_pdf))
        self.assertEqual(relocated["relative_path"], "Arsip/Komunikasi Organisasi.pdf")
        fake_fitz = _install_fake_fitz_module(
            {
                "Komunikasi Organisasi.pdf": [
                    "Halaman pengantar mengenai struktur kepemimpinan.",
                ]
            }
        )
        with patch.dict(sys.modules, {"fitz": fake_fitz}):
            LibraryIndexer(self.db).reindex_document(target_doc["id"], run_ocr=False)

        res_restored = search_documents(self.db, SearchQuery(query="kepemimpinan"))
        self.assertEqual(res_restored["total"], 1)
        self.assertFalse(res_restored["items"][0]["is_missing"])

    def test_18_special_characters_safe_sanitization(self) -> None:
        for weird in [
            "komunikasi:organisasi",
            "TCP (handshaking)?*",
            "??? *** ---",
            "foo/bar\\baz [2026]",
            "'; DROP TABLE documents; --",
        ]:
            res = search_documents(self.db, SearchQuery(query=weird))
            self.assertIn(res["status"], ("ok", "no_results"))

    def test_19_empty_too_short_and_empty_library_states(self) -> None:
        empty_res = search_documents(self.db, SearchQuery(query="   "))
        self.assertEqual(empty_res["status"], "empty_query")

        short_res = search_documents(self.db, SearchQuery(query="a"))
        self.assertEqual(short_res["status"], "too_short")
        self.assertTrue(short_res["too_short"])

        fresh_db = LibraryDatabase(self.root / "empty_only.db")
        fresh_db.initialize()
        lib_empty_res = search_documents(fresh_db, SearchQuery(query="komunikasi"))
        self.assertEqual(lib_empty_res["status"], "empty_library")

    def test_20_large_600_document_collection_and_search_history(self) -> None:
        # Bulk insert 600 indexed documents cleanly inside one transaction to verify scale & speed
        with self.db.connect() as conn:
            for i in range(600):
                cur = conn.execute(
                    """
                    INSERT INTO documents (title, author, format, relative_path, file_hash, indexing_status, modified_at)
                    VALUES (?, ?, 'PDF', ?, ?, 'COMPLETED', '2026-02-01T00:00:00Z')
                    """,
                    (
                        f"Dokumen Skala Besar {i}",
                        f"Penulis {i % 15}",
                        f"KoleksiBesar/Doc_{i}.pdf",
                        f"hash_{i}",
                    ),
                )
                doc_id = cur.lastrowid
                marker = " targetskalabesar " if i % 20 == 0 else " "
                conn.execute(
                    "INSERT INTO content_chunks (document_id, source_type, chunk_text) VALUES (?, 'TEXT', ?)",
                    (doc_id, f"Paragraf ilmiah nomor {i}{marker}untuk pengujian performa FTS5."),
                )

        t0 = time.monotonic()
        res = search_documents(self.db, SearchQuery(query="targetskalabesar", limit=20, offset=0))
        elapsed = time.monotonic() - t0
        self.assertEqual(res["total"], 30)
        self.assertEqual(len(res["items"]), 20)
        self.assertTrue(res["has_more"])
        self.assertLess(elapsed, 1.5)

        # Verify v4 search_history CRUD + RPC handler
        indexer = LibraryIndexer(self.db)
        manager = LibraryManager(self.db)
        saved = record_search_history(self.db, "targetskalabesar", res["total"])
        self.assertIsNotNone(saved)
        hist = get_search_history(self.db)
        self.assertEqual(len(hist), 1)
        self.assertEqual(hist[0]["query_text"], "targetskalabesar")

        rpc_hist = handle_command({"action": "get_search_history", "requestId": 1}, self.db, indexer, manager)
        self.assertTrue(rpc_hist["ok"])
        self.assertEqual(len(rpc_hist["data"]), 1)

        delete_search_history_item(self.db, hist[0]["id"])
        self.assertEqual(len(get_search_history(self.db)), 0)
        record_search_history(self.db, "komunikasi", 2)
        clear_search_history(self.db)
        self.assertEqual(len(get_search_history(self.db)), 0)

        # Verify v3 -> v4 non-destructive migration keeps documents intact
        v3_path = self.root / "v3_existing.db"
        v3_db = LibraryDatabase(v3_path)
        v3_db.initialize()
        with v3_db.connect() as c:
            c.execute("DROP TABLE IF EXISTS search_history;")
            c.execute("DELETE FROM schema_version WHERE version = 4;")
            c.execute(
                "INSERT INTO documents (title, format, relative_path, file_hash, modified_at) VALUES ('Data V3', 'EPUB', 'V3.epub', 'hv3', '2026-01-01T00:00:00Z')"
            )
        ver = v3_db.initialize()
        self.assertEqual(ver, CURRENT_SCHEMA_VERSION)
        with v3_db.connect() as c:
            row = c.execute("SELECT title FROM documents WHERE relative_path = 'V3.epub'").fetchone()
            self.assertEqual(row["title"], "Data V3")
            sh_exists = c.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='search_history'"
            ).fetchone()
            self.assertIsNotNone(sh_exists)

    def test_21_windows_cp1252_json_stdio_and_database_reset(self) -> None:
        # 1. Verify _serialize_json_line never triggers cp1252 UnicodeEncodeError on \x96 or Unicode
        tricky_payload = {
            "ok": True,
            "requestId": 99,
            "data": {
                "snippet": "Bab I \x96 Pengantar Arsip \u2013 Dokumen Uji \u2713",
                "title": "Buku Sejarah \x96 Nusantara",
            },
        }
        serialized = _serialize_json_line(tricky_payload)
        cp1252_buffer = io.BytesIO()
        cp1252_writer = io.TextIOWrapper(cp1252_buffer, encoding="cp1252", errors="strict")
        cp1252_writer.write(serialized + "\n")
        cp1252_writer.flush()
        decoded_json = json.loads(cp1252_buffer.getvalue().decode("cp1252").strip())
        self.assertEqual(decoded_json["data"]["snippet"], tricky_payload["data"]["snippet"])
        self.assertEqual(decoded_json["data"]["title"], tricky_payload["data"]["title"])

        # 2. Verify reset_database wipes all indexed rows/FTS/history without deleting files on disk
        indexer = LibraryIndexer(self.db)
        manager = LibraryManager(self.db)
        record_search_history(self.db, "komunikasi", 2)

        sample_pdf = self.lib_dir / "Kuliah" / "Komunikasi Organisasi.pdf"
        self.assertTrue(sample_pdf.is_file())

        opt_res = handle_command({"action": "optimize_database", "requestId": 2}, self.db, indexer, manager)
        self.assertTrue(opt_res["ok"])
        self.assertTrue(opt_res["data"]["optimized"])

        reset_res = handle_command({"action": "reset_database", "requestId": 3}, self.db, indexer, manager)
        self.assertTrue(reset_res["ok"])
        self.assertTrue(reset_res["data"]["reset"])
        self.assertEqual(reset_res["data"]["schema_version"], CURRENT_SCHEMA_VERSION)

        # Original files on disk must still exist untouched
        self.assertTrue(sample_pdf.is_file())
        self.assertTrue((self.lib_dir / "Teknologi" / "Jaringan Komputer.epub").is_file())

        # Database must be cleanly empty with schema v4 ready for immediate re-testing
        stats = manager.get_library_statistics()
        self.assertEqual(stats["total_documents"], 0)
        self.assertEqual(stats["total_folders"], 0)
        self.assertEqual(stats["active_library_root"], "")
        self.assertEqual(len(get_search_history(self.db)), 0)

        empty_search = search_documents(self.db, SearchQuery(query="komunikasi"))
        self.assertEqual(empty_search["status"], "empty_library")

        # Re-index existing untouched folder cleanly right after reset
        fake_fitz = _install_fake_fitz_module(
            {
                "Komunikasi Organisasi.pdf": [
                    "Halaman pengantar mengenai struktur kepemimpinan.",
                    "Komunikasi organisasi adalah proses penyampaian informasi terstruktur dalam tim kerja.",
                    "Evaluasi efektivitas komunikasi organisasi dan koordinasi lintas divisi.",
                ],
                "Prasasti Kedukan Bukit.pdf": ["", ""],
                "Sejarah_Kerajaan_Nusantara.pdf": [""],
            }
        )
        fake_cap = OcrCapabilities(
            tesseract_installed=True,
            tesseract_path="tesseract",
            installed_languages=["ind", "eng"],
            has_ind=True,
            has_eng=True,
            missing_languages=[],
            ready=True,
            notice="OK",
        )
        with (
            patch.dict(sys.modules, {"fitz": fake_fitz}),
            patch("indexer.detect_tesseract_capabilities", return_value=fake_cap),
            patch("indexer.ocr_pdf_page", return_value="Teks hasil OCR uji ulang."),
        ):
            indexer.index_folder(self.lib_dir)

        reindexed_search = search_documents(self.db, SearchQuery(query='"komunikasi organisasi"'))
        self.assertEqual(reindexed_search["status"], "ok")
        self.assertEqual(reindexed_search["total"], 2)

    def test_21_multi_database_search(self) -> None:
        lib2 = self.root / "Koleksi_Hukum"
        lib2.mkdir()
        pdf2 = lib2 / "Perdata" / "Hukum Kontrak.pdf"
        pdf2.parent.mkdir(parents=True)
        pdf2.write_bytes(
            create_minimal_pdf_bytes(
                [
                    "Asas kebebasan berkontrak dalam komunikasi organisasi hukum bisnis modern.",
                ]
            )
        )
        db2_path = self.root / "library_hukum.db"
        db2 = LibraryDatabase(db2_path)
        db2.initialize()
        fake_fitz = _install_fake_fitz_module(
            {
                "Hukum Kontrak.pdf": [
                    "Asas kebebasan berkontrak dalam komunikasi organisasi hukum bisnis modern."
                ]
            }
        )
        with patch.dict(sys.modules, {"fitz": fake_fitz}):
            LibraryIndexer(db2).index_folder(lib2)

        corrupt_db = self.root / "corrupt.db"
        corrupt_db.write_bytes(b"not a sqlite file")

        profiles = [
            {"id": "default", "name": "Database Utama", "db_path": str(self.db_path), "is_active": True},
            {"id": "db_hukum", "name": "Koleksi Hukum", "db_path": str(db2_path), "is_active": False},
            {"id": "db_corrupt", "name": "Rusak", "db_path": str(corrupt_db), "is_active": False},
        ]

        res = search_multi_database(
            self.db,
            SearchQuery(query='"komunikasi organisasi"'),
            profiles,
        )
        self.assertEqual(res["status"], "ok")
        self.assertGreaterEqual(res["searched_database_count"], 2)
        db_ids = {item["database_id"] for item in res["items"]}
        self.assertIn("default", db_ids)
        self.assertIn("db_hukum", db_ids)
        self.assertEqual(res["total"], 3)

        # Also test RPC dispatch when active DB is empty while secondary DB has matching documents
        empty_db_path = self.root / "empty_active.db"
        empty_db = LibraryDatabase(empty_db_path)
        empty_db.initialize()
        indexer = LibraryIndexer(empty_db)
        manager = LibraryManager(empty_db)
        rpc_res = handle_command(
            {
                "action": "search_multi_db",
                "requestId": 99,
                "query": "kebebasan berkontrak",
                "profiles": [
                    {"id": "empty_active", "name": "Kosong", "db_path": str(empty_db_path), "is_active": True},
                    {"id": "db_hukum", "name": "Koleksi Hukum", "db_path": str(db2_path), "is_active": False},
                ],
            },
            empty_db,
            indexer,
            manager,
        )
        self.assertTrue(rpc_res["ok"])
        self.assertEqual(rpc_res["data"]["status"], "ok")
        self.assertEqual(rpc_res["data"]["items"][0]["database_id"], "db_hukum")
        self.assertEqual(rpc_res["data"]["items"][0]["database_name"], "Koleksi Hukum")


if __name__ == "__main__":
    unittest.main()
