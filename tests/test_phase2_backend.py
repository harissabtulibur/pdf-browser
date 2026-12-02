"""Automated Phase 2 unit tests covering PDF/EPUB parsing, scanner diffs, resume, migrations, and FTS5."""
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

from database import LibraryDatabase
from epub_parser import extract_epub
from generator import create_corrupted_file, create_epub_file, create_minimal_pdf_bytes
from indexer import LibraryIndexer, chunk_text
from library_manager import LibraryManager
from main import handle_command
from models.schemas import IndexingStatus
from pdf_parser import extract_pdf
from scanner import scan_and_diff, scan_library_folder
from search import SearchQuery, search_documents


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

        corrupt_pdf = create_corrupted_file(self.lib_dir / "Rusak.pdf")

        fake_fitz = _install_fake_fitz_module(
            {
                "Komunikasi.pdf": ["Komunikasi organisasi adalah fondasi koordinasi tim."],
                "Kosong.pdf": [],
                "Scan.pdf": ["", ""],
                "Campuran.pdf": ["Halaman satu memuat teks ilmiah yang lengkap dan terbaca.", ""],
            }
        )
        with patch.dict(sys.modules, {"fitz": fake_fitz}):
            r_text = extract_pdf(text_pdf)
            r_empty = extract_pdf(empty_pdf)
            r_scan = extract_pdf(scanned_pdf)
            r_mixed = extract_pdf(mixed_pdf)
            r_corrupt = extract_pdf(corrupt_pdf)

        self.assertEqual(r_text.status, IndexingStatus.TEXT_AVAILABLE)
        self.assertEqual(r_text.extracted_pages, 1)
        self.assertEqual(r_empty.status, IndexingStatus.ERROR)
        self.assertEqual(r_scan.status, IndexingStatus.LIKELY_SCANNED)
        self.assertEqual(r_mixed.status, IndexingStatus.MIXED_CONTENT)
        self.assertEqual(r_mixed.pages[0].extraction_status, "TEXT_OK")
        self.assertEqual(r_mixed.pages[1].extraction_status, "NO_TEXT")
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
        # Ensure identical content bytes for duplicate hash test
        f2.write_bytes(f1.read_bytes())

        indexer = LibraryIndexer(self.db)
        progress = indexer.index_folder(self.lib_dir)
        self.assertEqual(progress.total_files, 2)
        self.assertEqual(progress.duplicate_count, 1)

        # Modify f1 and delete f2 -> verify diff detection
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

        # Simulate sudden interruption leaving Buku2.epub in QUEUED state
        with self.db.connect() as conn:
            conn.execute(
                "UPDATE documents SET job_status = 'QUEUED' WHERE relative_path = 'Buku2.epub'"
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

    def test_v1_to_v2_database_migration_preserves_existing_data(self) -> None:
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
        self.assertEqual(new_ver, 2)
        with upgraded_db.connect() as c:
            doc = c.execute("SELECT title, job_status, is_duplicate FROM documents WHERE relative_path='Lama.pdf'").fetchone()
            self.assertEqual(doc["title"], "Dokumen Lama")
            self.assertEqual(doc["job_status"], "COMPLETED")
            self.assertEqual(doc["is_duplicate"], 0)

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


if __name__ == "__main__":
    unittest.main()
