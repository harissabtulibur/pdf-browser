"""Automated Phase 2 & Addendum tests: PDF/EPUB parsing, offline Tesseract OCR, two-queue indexing, errors, and two-layer search."""
from __future__ import annotations

import sqlite3
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

TESTS_DIR = Path(__file__).resolve().parent
ROOT_DIR = TESTS_DIR.parent
sys.path.insert(0, str(ROOT_DIR / "backend"))
sys.path.insert(0, str(TESTS_DIR / "fixtures"))

from database import CURRENT_SCHEMA_VERSION, LibraryDatabase
from epub_parser import extract_epub
from generator import create_corrupted_file, create_epub_file, create_minimal_pdf_bytes
from indexer import LibraryIndexer, chunk_text
from library_manager import LibraryManager
from main import handle_command
from models.schemas import IndexingStatus
from ocr_engine import detect_tesseract_capabilities
from pdf_parser import extract_pdf
from scanner import scan_and_diff
from search import FALLBACK_NOTICE_UNINDEXED, SearchQuery, search_documents


def _install_fake_fitz_module(page_map: dict[str, list[str]], encrypted: set[str] | None = None):
    """Lightweight test double for PyMuPDF (fitz) when fitz is not installed in the sandbox."""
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
            self.metadata = {"title": Path(path).stem, "author": "Penulis Uji"}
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


class Phase2BackendTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp_dir.name)
        self.lib_dir = self.root / "MyLibrary"
        self.lib_dir.mkdir()
        self.db_path = self.root / "library.db"
        self.db = LibraryDatabase(self.db_path)
        self.db.initialize()

    def tearDown(self) -> None:
        self.tmp_dir.cleanup()

    def test_pdf_classifications_text_empty_scanned_mixed_and_corrupt(self) -> None:
        text_pdf = self.lib_dir / "Kuliah UT" / "Semester 1" / "Komunikasi.pdf"
        text_pdf.parent.mkdir(parents=True)
        text_pdf.write_bytes(create_minimal_pdf_bytes(["Komunikasi organisasi adalah fondasi koordinasi tim."]))

        empty_pdf = self.lib_dir / "Kosong.pdf"
        empty_pdf.write_bytes(create_minimal_pdf_bytes([]))

        scanned_pdf = self.lib_dir / "Scan.pdf"
        scanned_pdf.write_bytes(create_minimal_pdf_bytes(["", ""]))

        mixed_pdf = self.lib_dir / "Campuran.pdf"
        mixed_pdf.write_bytes(
            create_minimal_pdf_bytes(["Halaman satu memuat teks ilmiah yang lengkap dan terbaca.", ""])
        )

        low_text_pdf = self.lib_dir / "Diagram.pdf"
        low_text_pdf.write_bytes(create_minimal_pdf_bytes(["Gbr 1"]))

        corrupt_pdf = create_corrupted_file(self.lib_dir / "Rusak.pdf")

        fake_fitz = _install_fake_fitz_module(
            {
                "Komunikasi.pdf": ["Komunikasi organisasi adalah fondasi koordinasi tim."],
                "Kosong.pdf": [],
                "Scan.pdf": ["", ""],
                "Campuran.pdf": ["Halaman satu memuat teks ilmiah yang lengkap dan terbaca.", ""],
                "Diagram.pdf": ["Gbr 1"],
            }
        )
        with patch.dict(sys.modules, {"fitz": fake_fitz}):
            r_text = extract_pdf(text_pdf)
            r_empty = extract_pdf(empty_pdf)
            r_scan = extract_pdf(scanned_pdf)
            r_mixed = extract_pdf(mixed_pdf)
            r_low = extract_pdf(low_text_pdf)
            r_corrupt = extract_pdf(corrupt_pdf)

        self.assertEqual(r_text.status, IndexingStatus.TEXT_AVAILABLE)
        self.assertEqual(r_text.ocr_candidate_pages, 0)
        self.assertEqual(r_empty.status, IndexingStatus.ERROR)
        self.assertEqual(r_scan.status, IndexingStatus.LIKELY_SCANNED)
        self.assertEqual(r_scan.ocr_candidate_pages, 2)
        self.assertEqual(r_mixed.status, IndexingStatus.MIXED_CONTENT)
        self.assertEqual(r_mixed.pages[0].extraction_status, "TEXT_OK")
        self.assertFalse(r_mixed.pages[0].is_ocr_candidate)
        self.assertEqual(r_mixed.pages[1].extraction_status, "NO_TEXT")
        self.assertTrue(r_mixed.pages[1].is_ocr_candidate)
        self.assertEqual(r_low.pages[0].extraction_status, "LOW_TEXT")
        self.assertTrue(r_low.pages[0].is_ocr_candidate)
        self.assertEqual(r_corrupt.status, IndexingStatus.ERROR)

    def test_epub_simple_multichapter_and_corrupt(self) -> None:
        simple_epub = create_epub_file(
            self.lib_dir / "Sederhana.epub",
            title="Buku Sederhana",
            author="Penulis A",
            chapters=[("Bab 1: Pendahuluan", None, "Isi paragraf pertama buku sederhana.")],
        )
        multi_epub = create_epub_file(
            self.lib_dir / "Teknologi" / "Linux.epub",
            title="Linux Dasar",
            author="Rizky",
            chapters=[
                ("Bab 1: Berkas", "1.1 Izin Akses", "Pemahaman chmod dan chown di sistem operasi Linux."),
                ("Bab 2: Memori", "2.1 Hemat RAM", "Pengelolaan proses batch agar hemat memori."),
            ],
        )
        corrupt_epub = create_corrupted_file(self.lib_dir / "Rusak.epub")

        r_simple = extract_epub(simple_epub)
        r_multi = extract_epub(multi_epub)
        r_corrupt = extract_epub(corrupt_epub)

        self.assertEqual(r_simple.status, IndexingStatus.TEXT_AVAILABLE)
        self.assertEqual(r_simple.total_sections, 1)
        self.assertEqual(r_multi.status, IndexingStatus.TEXT_AVAILABLE)
        self.assertEqual(r_multi.total_sections, 2)
        self.assertEqual(r_multi.chapters[0].subchapter_title, "1.1 Izin Akses")
        self.assertEqual(r_corrupt.status, IndexingStatus.ERROR)

    def test_all_eight_document_types_ocr_and_six_search_cases(self) -> None:
        # 1. PDF teks normal
        normal_pdf = self.lib_dir / "Akademik" / "Pengantar Sosiologi.pdf"
        normal_pdf.parent.mkdir(parents=True)
        normal_pdf.write_bytes(
            create_minimal_pdf_bytes(["Sosiologi mempelajari struktur interaksi masyarakat modern."])
        )
        # 2. PDF scan penuh
        scan_pdf = self.lib_dir / "ArsipSejarah" / "Naskah Sriwijaya Scan.pdf"
        scan_pdf.parent.mkdir(parents=True)
        scan_pdf.write_bytes(create_minimal_pdf_bytes(["", ""]))
        # 3. PDF campuran (halaman 1 teks normal, halaman 2 scan)
        mixed_pdf = self.lib_dir / "Akademik" / "Jurnal Campuran.pdf"
        mixed_pdf.write_bytes(
            create_minimal_pdf_bytes(["Metode kuantitatif eksperimen laboratorium fisika.", ""])
        )
        # 4. PDF gambar + sedikit teks
        low_pdf = self.lib_dir / "Akademik" / "Diagram Arsitektur.pdf"
        low_pdf.write_bytes(create_minimal_pdf_bytes(["Gambar 1"]))
        # 5. PDF rusak
        create_corrupted_file(self.lib_dir / "Referensi" / "Laporan Rusak.pdf")
        # 6. PDF terproteksi password
        locked_pdf = self.lib_dir / "Keamanan" / "Audit Rahasia.pdf"
        locked_pdf.parent.mkdir(parents=True)
        locked_pdf.write_bytes(create_minimal_pdf_bytes(["Terkunci"]))
        # 7. EPUB normal
        create_epub_file(
            self.lib_dir / "Teknologi" / "Jaringan.epub",
            title="Protokol Jaringan",
            author="Onno Pratama",
            chapters=[("Bab 1", None, "Handshaking TCP menjamin keandalan transmisi paket.")],
        )
        # 8. EPUB rusak
        create_corrupted_file(self.lib_dir / "Teknologi" / "Epub Rusak.epub")

        fake_fitz = _install_fake_fitz_module(
            {
                "Pengantar Sosiologi.pdf": ["Sosiologi mempelajari struktur interaksi masyarakat modern."],
                "Naskah Sriwijaya Scan.pdf": ["", ""],
                "Jurnal Campuran.pdf": ["Metode kuantitatif eksperimen laboratorium fisika.", ""],
                "Diagram Arsitektur.pdf": ["Gambar 1"],
                "Audit Rahasia.pdf": ["Terkunci"],
            },
            encrypted={"Audit Rahasia.pdf"},
        )

        from ocr_engine import OcrCapabilities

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

        ocr_calls: list[tuple[str, int]] = []

        def fake_ocr_page(pdf_path, page_number: int, language: str = "ind+eng", dpi: int = 200, tesseract_cmd=None) -> str:
            name = Path(pdf_path).name
            ocr_calls.append((name, page_number))
            if name == "Naskah Sriwijaya Scan.pdf":
                return f"Halaman {page_number} prasasti kedukan bukit kerajaan sriwijaya."
            if name == "Jurnal Campuran.pdf":
                # Simulate OCR failure on page 2 to verify PARTIAL status
                raise RuntimeError("Resolusi gambar halaman lampiran terlalu rendah")
            if name == "Diagram Arsitektur.pdf":
                return "Topologi replikasi database terdistribusi hemat memori."
            return ""

        with (
            patch.dict(sys.modules, {"fitz": fake_fitz}),
            patch("indexer.detect_tesseract_capabilities", return_value=fake_cap),
            patch("indexer.ocr_pdf_page", side_effect=fake_ocr_page),
        ):
            indexer = LibraryIndexer(self.db)
            indexer.index_folder(self.lib_dir)

        # Normal text PDF page MUST NOT trigger OCR
        self.assertFalse(any(name == "Pengantar Sosiologi.pdf" for name, _ in ocr_calls))
        # Mixed PDF page 1 MUST NOT trigger OCR, only page 2
        self.assertIn(("Jurnal Campuran.pdf", 2), ocr_calls)
        self.assertNotIn(("Jurnal Campuran.pdf", 1), ocr_calls)

        manager = LibraryManager(self.db)
        docs_by_name = {d["file_name"]: d for d in manager.get_documents()}

        self.assertEqual(docs_by_name["Pengantar Sosiologi.pdf"]["indexing_status"], "COMPLETED")
        self.assertEqual(docs_by_name["Naskah Sriwijaya Scan.pdf"]["indexing_status"], "COMPLETED")
        self.assertEqual(docs_by_name["Naskah Sriwijaya Scan.pdf"]["ocr_pages"], 2)
        self.assertEqual(docs_by_name["Jurnal Campuran.pdf"]["indexing_status"], "PARTIAL")
        self.assertEqual(docs_by_name["Jurnal Campuran.pdf"]["failed_ocr_pages"], 1)
        self.assertEqual(docs_by_name["Diagram Arsitektur.pdf"]["indexing_status"], "COMPLETED")
        self.assertEqual(docs_by_name["Diagram Arsitektur.pdf"]["ocr_pages"], 1)
        self.assertEqual(docs_by_name["Laporan Rusak.pdf"]["indexing_status"], "FAILED")
        self.assertEqual(docs_by_name["Audit Rahasia.pdf"]["indexing_status"], "PROTECTED")
        self.assertEqual(docs_by_name["Jaringan.epub"]["indexing_status"], "COMPLETED")
        self.assertEqual(docs_by_name["Epub Rusak.epub"]["indexing_status"], "FAILED")

        # Verify 10-metric validation report & CSV export
        report = manager.get_validation_report()
        self.assertEqual(report["total_documents"], 8)
        self.assertEqual(report["indexed_fully"], 4)
        self.assertEqual(report["partial_documents"], 1)
        self.assertEqual(report["failed_documents"], 2)
        self.assertEqual(report["protected_documents"], 1)
        self.assertTrue(report["fts_in_sync"])

        csv_out = manager.export_unindexed_csv_text()
        self.assertIn("Jurnal Campuran.pdf", csv_out)
        self.assertIn("Laporan Rusak.pdf", csv_out)

        # 6 Search Cases
        # 1. Normal text content search
        res_content = search_documents(self.db, SearchQuery(query="sosiologi"))
        self.assertEqual(res_content["total"], 1)
        self.assertEqual(res_content["items"][0]["match_type"], "CONTENT")
        self.assertFalse(res_content["items"][0]["is_fallback_match"])

        # 2. OCR content search
        res_ocr = search_documents(self.db, SearchQuery(query='"kedukan bukit"'))
        self.assertEqual(res_ocr["total"], 2)
        self.assertEqual(res_ocr["items"][0]["match_type"], "OCR")
        self.assertFalse(res_ocr["items"][0]["is_fallback_match"])

        # 3. Title search on failed/corrupt/protected document
        res_title = search_documents(self.db, SearchQuery(query='"Laporan Rusak"'))
        self.assertEqual(res_title["total"], 1)
        self.assertEqual(res_title["items"][0]["match_type"], "TITLE")
        self.assertTrue(res_title["items"][0]["is_fallback_match"])
        self.assertEqual(res_title["items"][0]["fallback_notice"], FALLBACK_NOTICE_UNINDEXED)

        # 4. Folder name metadata search on failed document
        res_folder = search_documents(self.db, SearchQuery(query="Keamanan"))
        self.assertGreaterEqual(res_folder["total"], 1)
        self.assertTrue(any(i["match_type"] == "METADATA" and i["is_fallback_match"] for i in res_folder["items"]))

        # 5. Author metadata search (EPUB normal where author matches)
        res_author = search_documents(self.db, SearchQuery(query='"Onno Pratama"'))
        self.assertEqual(res_author["total"], 1)
        self.assertEqual(res_author["items"][0]["match_type"], "METADATA")

        # 6. No match anywhere
        res_empty = search_documents(self.db, SearchQuery(query="katakuncixyz999"))
        self.assertEqual(res_empty["total"], 0)

    def test_tesseract_missing_and_ocr_resume(self) -> None:
        with patch("ocr_engine.find_tesseract_executable", return_value=None):
            cap = detect_tesseract_capabilities("ind+eng")
            self.assertFalse(cap.tesseract_installed)
            self.assertFalse(cap.ready)
            self.assertIn("Tesseract", cap.notice)

        scan_pdf = self.lib_dir / "Sejarah Indonesia Scan.pdf"
        scan_pdf.write_bytes(create_minimal_pdf_bytes(["", ""]))
        fake_fitz = _install_fake_fitz_module({"Sejarah Indonesia Scan.pdf": ["", ""]})

        # First run: Tesseract missing -> stays OCR_PENDING and searchable via Title fallback
        with (
            patch.dict(sys.modules, {"fitz": fake_fitz}),
            patch("ocr_engine.find_tesseract_executable", return_value=None),
        ):
            indexer = LibraryIndexer(self.db)
            indexer.index_folder(self.lib_dir)

        docs = LibraryManager(self.db).get_documents()
        self.assertEqual(docs[0]["indexing_status"], "OCR_PENDING")
        self.assertEqual(docs[0]["ocr_status"], "TESSERACT_MISSING")

        fallback = search_documents(self.db, SearchQuery(query='"Sejarah Indonesia"'))
        self.assertEqual(fallback["total"], 1)
        self.assertEqual(fallback["items"][0]["fallback_notice"], FALLBACK_NOTICE_UNINDEXED)

        # Second run: Tesseract now available -> OCR queue resumes & completes
        from ocr_engine import OcrCapabilities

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
            patch("indexer.ocr_pdf_page", return_value="Teks hasil pemulihan OCR offline."),
        ):
            indexer = LibraryIndexer(self.db)
            indexer.process_ocr_queue()

        docs_after = LibraryManager(self.db).get_documents()
        self.assertEqual(docs_after[0]["indexing_status"], "COMPLETED")
        self.assertEqual(docs_after[0]["ocr_pages"], 2)
        res_ocr = search_documents(self.db, SearchQuery(query="pemulihan"))
        self.assertEqual(res_ocr["total"], 2)
        self.assertTrue(all(item["match_type"] == "OCR" for item in res_ocr["items"]))

    def test_scanner_nested_folders_duplicates_changed_and_missing(self) -> None:
        f1 = create_epub_file(
            self.lib_dir / "Kuliah UT" / "Semester 1" / "ModulA.epub",
            "Modul A",
            "Dosen",
            [("Bab 1", None, "Materi semester satu.")],
        )
        f2 = create_epub_file(
            self.lib_dir / "Arsip" / "Salinan_ModulA.epub",
            "Modul A",
            "Dosen",
            [("Bab 1", None, "Materi semester satu.")],
        )
        f2.write_bytes(f1.read_bytes())

        indexer = LibraryIndexer(self.db)
        progress = indexer.index_folder(self.lib_dir)
        self.assertEqual(progress.total_files, 2)
        self.assertEqual(progress.duplicate_count, 1)

        create_epub_file(
            f1,
            "Modul A Revisi",
            "Dosen",
            [("Bab 1", None, "Materi semester satu edisi revisi terbaru.")],
        )
        f2.unlink()

        diff = scan_and_diff(self.lib_dir, self.db)
        self.assertEqual(len(diff.changed_files), 1)
        self.assertEqual(len(diff.missing_paths), 1)

        indexer.index_folder(self.lib_dir)
        search_res = search_documents(self.db, SearchQuery(query='"revisi terbaru"'))
        self.assertEqual(search_res["total"], 1)

    def test_resume_indexing_preserves_completed_and_finishes_queued(self) -> None:
        create_epub_file(
            self.lib_dir / "Buku1.epub",
            "Buku Satu",
            "Penulis",
            [("Bab 1", None, "Kata kunci pertama untuk indeks.")],
        )
        create_epub_file(
            self.lib_dir / "Buku2.epub",
            "Buku Dua",
            "Penulis",
            [("Bab 1", None, "Kata kunci kedua untuk pemulihan antrean.")],
        )

        indexer = LibraryIndexer(self.db)
        indexer.index_folder(self.lib_dir)

        with self.db.connect() as conn:
            conn.execute(
                "UPDATE documents SET job_status = 'QUEUED', indexing_status = 'QUEUED' WHERE relative_path = 'Buku2.epub'"
            )

        resumed = indexer.index_folder(self.lib_dir, resume_only=True)
        self.assertEqual(resumed.skipped, 1)
        self.assertEqual(resumed.state, "completed")

        res = search_documents(self.db, SearchQuery(query="pemulihan"))
        self.assertEqual(res["total"], 1)

    def test_chunk_offsets_and_fts5_trigger_sync(self) -> None:
        text = "Pertama kedua ketiga keempat kelima keenam ketujuh kedelapan kesembilan kesepuluh."
        chunks = chunk_text(text, max_chars=30)
        self.assertGreater(len(chunks), 1)
        for start, end, snippet in chunks:
            self.assertEqual(text[start:end], snippet)

        create_epub_file(
            self.lib_dir / "SyncTest.epub",
            "Sync FTS5",
            "Penguji",
            [("Bab 1", None, "frasauniksatuduatiga berada di dalam dokumen ini.")],
        )
        LibraryIndexer(self.db).index_folder(self.lib_dir)
        self.assertEqual(search_documents(self.db, SearchQuery(query="frasauniksatuduatiga"))["total"], 1)

        with self.db.connect() as conn:
            conn.execute("DELETE FROM documents WHERE relative_path = 'SyncTest.epub'")
        self.assertEqual(search_documents(self.db, SearchQuery(query="frasauniksatuduatiga"))["total"], 0)

    def test_v1_to_v3_database_migration_preserves_existing_data(self) -> None:
        v1_db_path = self.root / "v1_legacy.db"
        conn = sqlite3.connect(v1_db_path)
        conn.executescript(
            """
            CREATE TABLE schema_version (version INTEGER PRIMARY KEY, description TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (datetime('now')));
            CREATE TABLE folders (id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id INTEGER, folder_name TEXT NOT NULL, relative_path TEXT NOT NULL UNIQUE);
            CREATE TABLE documents (
                id INTEGER PRIMARY KEY AUTOINCREMENT, folder_id INTEGER, title TEXT NOT NULL, author TEXT,
                format TEXT NOT NULL, relative_path TEXT NOT NULL UNIQUE, file_hash TEXT NOT NULL,
                file_size INTEGER NOT NULL DEFAULT 0, total_pages INTEGER NOT NULL DEFAULT 0,
                extracted_pages INTEGER NOT NULL DEFAULT 0, total_sections INTEGER NOT NULL DEFAULT 0,
                indexing_status TEXT NOT NULL DEFAULT 'TEXT_AVAILABLE', indexing_message TEXT,
                is_missing INTEGER NOT NULL DEFAULT 0, indexed_at TEXT, modified_at TEXT NOT NULL
            );
            CREATE TABLE chapters (id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL, parent_id INTEGER, title TEXT NOT NULL, section_order INTEGER NOT NULL DEFAULT 0, start_page INTEGER, end_page INTEGER, section_identifier TEXT NOT NULL);
            CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
            INSERT INTO schema_version (version, description) VALUES (1, 'v1');
            INSERT INTO documents (title, format, relative_path, file_hash, modified_at) VALUES ('Dokumen Lama', 'PDF', 'Lama.pdf', 'hash1', '2025-01-01T00:00:00Z');
            """
        )
        conn.commit()
        conn.close()

        upgraded_db = LibraryDatabase(v1_db_path)
        new_ver = upgraded_db.initialize()
        self.assertEqual(new_ver, CURRENT_SCHEMA_VERSION)
        with upgraded_db.connect() as c:
            doc = c.execute(
                "SELECT title, job_status, ocr_status, is_duplicate FROM documents WHERE relative_path='Lama.pdf'"
            ).fetchone()
            self.assertEqual(doc["title"], "Dokumen Lama")
            self.assertEqual(doc["job_status"], "COMPLETED")
            self.assertEqual(doc["ocr_status"], "NOT_NEEDED")
            self.assertEqual(doc["is_duplicate"], 0)
            # Metadata FTS5 backfilled
            meta_hits = c.execute(
                "SELECT rowid FROM documents_metadata_fts WHERE documents_metadata_fts MATCH 'Lama'"
            ).fetchall()
            self.assertEqual(len(meta_hits), 1)

    def test_rpc_handle_command_operations(self) -> None:
        create_epub_file(
            self.lib_dir / "RpcDoc.epub",
            "RPC Uji",
            "Sistem",
            [("Bab 1", None, "Pengujian antarmuka JSON-RPC backend.")],
        )
        indexer = LibraryIndexer(self.db)
        manager = LibraryManager(self.db)

        scan_resp = handle_command(
            {"action": "scan_folder", "folder_path": str(self.lib_dir), "requestId": 1},
            self.db,
            indexer,
            manager,
        )
        self.assertTrue(scan_resp["ok"])
        self.assertEqual(scan_resp["data"]["total_epub"], 1)

        indexer.index_folder(self.lib_dir)
        docs_resp = handle_command({"action": "get_documents", "requestId": 2}, self.db, indexer, manager)
        self.assertTrue(docs_resp["ok"])
        self.assertEqual(len(docs_resp["data"]), 1)
        doc_id = docs_resp["data"][0]["id"]

        details_resp = handle_command(
            {"action": "get_document_details", "document_id": doc_id, "requestId": 3},
            self.db,
            indexer,
            manager,
        )
        self.assertTrue(details_resp["ok"])
        self.assertEqual(len(details_resp["data"]["chapters"]), 1)

        report_resp = handle_command(
            {"action": "get_validation_report", "requestId": 4}, self.db, indexer, manager
        )
        self.assertTrue(report_resp["ok"])
        self.assertEqual(report_resp["data"]["indexed_fully"], 1)

        cfg_resp = handle_command(
            {
                "action": "update_ocr_settings",
                "settings": {"dpi": 300, "language": "ind"},
                "requestId": 5,
            },
            self.db,
            indexer,
            manager,
        )
        self.assertTrue(cfg_resp["ok"])
        self.assertEqual(cfg_resp["data"]["dpi"], 300)
        self.assertEqual(cfg_resp["data"]["language"], "ind")


if __name__ == "__main__":
    unittest.main()
