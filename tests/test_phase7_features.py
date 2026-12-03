"""Automated tests for Phase 7: external PDF path integrity, OCR per-page checkpointing, recovery, and cancel safety."""
from __future__ import annotations

import hashlib
import sqlite3
import sys
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from unittest.mock import patch

TESTS_DIR = Path(__file__).resolve().parent
ROOT_DIR = TESTS_DIR.parent
sys.path.insert(0, str(ROOT_DIR / "backend"))
sys.path.insert(0, str(TESTS_DIR / "fixtures"))

from database import CURRENT_SCHEMA_VERSION, LibraryDatabase  # noqa: E402
from generator import create_minimal_pdf_bytes  # noqa: E402
from indexer import LibraryIndexer  # noqa: E402
from library_manager import LibraryManager  # noqa: E402
from main import handle_command  # noqa: E402
from reader_service import add_bookmark, add_note, upsert_reading_history  # noqa: E402
from search import SearchQuery, search_documents  # noqa: E402


def _make_fake_fitz_and_pil(page_texts: list[str] | None = None, page_count: int = 3):
    pages_data = page_texts if page_texts is not None else [""] * page_count
    fake_fitz = types.ModuleType("fitz")

    class FakePixmap:
        width = 8
        height = 8
        samples = b"\xff" * (8 * 8 * 3)

    class FakePage:
        def __init__(self, text: str) -> None:
            self._text = text

        def get_text(self, mode: str = "text") -> str:
            return self._text

        def get_pixmap(self, dpi: int = 200, alpha: bool = False) -> FakePixmap:
            return FakePixmap()

    class FakeDoc:
        def __init__(self, path: str) -> None:
            self.needs_pass = False
            self.metadata = {"title": Path(path).stem, "author": "Uji Checkpoint"}
            self._pages = list(pages_data)

        def __len__(self) -> int:
            return len(self._pages)

        def load_page(self, idx: int) -> FakePage:
            return FakePage(self._pages[idx])

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

    fake_fitz.open = lambda p: FakeDoc(str(p))

    fake_pil = types.ModuleType("PIL")
    fake_pil_image = types.ModuleType("PIL.Image")
    fake_pil_ops = types.ModuleType("PIL.ImageOps")

    class FakeImageObj:
        def save(self, buf, format="PNG"):
            buf.write(b"\x89PNG\r\n\x1a\nFAKEPNG")

        def close(self):
            pass

    fake_pil_image.frombytes = lambda mode, size, data: FakeImageObj()
    fake_pil_ops.grayscale = lambda img: FakeImageObj()
    fake_pil.Image = fake_pil_image
    fake_pil.ImageOps = fake_pil_ops

    return {
        "fitz": fake_fitz,
        "PIL": fake_pil,
        "PIL.Image": fake_pil_image,
        "PIL.ImageOps": fake_pil_ops,
    }


def _sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Phase7FeaturesTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp_dir.name)
        self.db_path = self.root / "library.db"
        self.lib_dir = self.root / "Koleksi"
        self.lib_dir.mkdir(parents=True)

    def tearDown(self) -> None:
        self.tmp_dir.cleanup()

    def test_01_v5_to_v6_migration_preserves_user_data_and_allows_phase7_statuses(self) -> None:
        # Build a genuine pre-v6 (v5) database with old CHECK constraints on pages & ocr_jobs
        schema_sql = (ROOT_DIR / "database" / "schema.sql").read_text(encoding="utf-8")
        conn = sqlite3.connect(self.db_path)
        conn.executescript(schema_sql)
        conn.executescript(
            """
            PRAGMA foreign_keys = OFF;
            DROP TABLE ocr_jobs;
            DROP TABLE pages;
            CREATE TABLE pages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                page_number INTEGER NOT NULL,
                extracted_text TEXT NOT NULL DEFAULT '',
                ocr_text TEXT NOT NULL DEFAULT '',
                extraction_status TEXT NOT NULL CHECK (
                    extraction_status IN ('TEXT_OK', 'NO_TEXT', 'LOW_TEXT', 'ERROR')
                ),
                ocr_status TEXT NOT NULL CHECK (
                    ocr_status IN ('NONE', 'PENDING', 'DONE', 'FAILED', 'SKIPPED')
                ) DEFAULT 'NONE',
                is_ocr_candidate INTEGER NOT NULL DEFAULT 0,
                error_message TEXT,
                UNIQUE (document_id, page_number)
            );
            CREATE TABLE ocr_jobs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
                language TEXT NOT NULL DEFAULT 'ind+eng',
                status TEXT NOT NULL CHECK (
                    status IN ('PENDING', 'PROCESSING', 'DONE', 'FAILED', 'SKIPPED')
                ) DEFAULT 'PENDING',
                error_message TEXT,
                started_at TEXT,
                completed_at TEXT,
                UNIQUE (document_id, page_id)
            );
            DELETE FROM schema_version WHERE version >= 6;
            PRAGMA foreign_keys = ON;
            """
        )

        conn.execute(
            """
            INSERT INTO documents (
                id, title, author, format, relative_path, file_hash,
                file_size, total_pages, extracted_pages, ocr_pages, indexing_status,
                job_status, ocr_status, modified_at
            ) VALUES (
                1, 'Buku Lama', 'Penulis Uji', 'PDF', 'Buku Lama.pdf', 'abc123',
                2048, 2, 0, 1, 'COMPLETED', 'COMPLETED', 'COMPLETED', '2026-11-01T00:00:00Z'
            )
            """
        )
        conn.execute(
            """
            INSERT INTO pages (id, document_id, page_number, ocr_text, extraction_status, ocr_status, is_ocr_candidate)
            VALUES (10, 1, 1, 'Teks halaman lama', 'NO_TEXT', 'DONE', 1)
            """
        )
        conn.execute(
            "INSERT INTO ocr_jobs (id, document_id, page_id, language, status) VALUES (100, 1, 10, 'ind+eng', 'DONE')"
        )
        conn.execute(
            "INSERT INTO bookmarks (document_id, page_number, label) VALUES (1, 1, 'Penanda Penting')"
        )
        conn.execute(
            "INSERT INTO notes (document_id, page_number, note_text) VALUES (1, 1, 'Catatan pribadi penting')"
        )
        conn.execute(
            "INSERT INTO reading_history (document_id, last_page, progress_percent) VALUES (1, 1, 50.0)"
        )
        conn.commit()
        conn.close()

        db = LibraryDatabase(self.db_path)
        schema_ver = db.initialize()
        self.assertEqual(CURRENT_SCHEMA_VERSION, 6)
        self.assertEqual(schema_ver, 6)

        with db.connect() as verify:
            bm = verify.execute("SELECT label FROM bookmarks WHERE document_id = 1").fetchone()
            note = verify.execute("SELECT note_text FROM notes WHERE document_id = 1").fetchone()
            hist = verify.execute("SELECT last_page FROM reading_history WHERE document_id = 1").fetchone()
            page = verify.execute("SELECT ocr_status, ocr_text FROM pages WHERE id = 10").fetchone()
            self.assertEqual(bm["label"], "Penanda Penting")
            self.assertEqual(note["note_text"], "Catatan pribadi penting")
            self.assertEqual(hist["last_page"], 1)
            self.assertEqual(page["ocr_status"], "DONE")
            self.assertEqual(page["ocr_text"], "Teks halaman lama")

            # Verify new v6 statuses succeed cleanly under CHECK constraints
            verify.execute(
                "INSERT INTO pages (id, document_id, page_number, extraction_status, ocr_status) VALUES (11, 1, 2, 'NO_TEXT', 'CANCELLED')"
            )
            verify.execute(
                "INSERT INTO ocr_jobs (id, document_id, page_id, language, status) VALUES (101, 1, 11, 'ind+eng', 'PROCESSING')"
            )
            verify.execute("UPDATE pages SET ocr_status = 'COMPLETED' WHERE id = 11")

    def test_02_search_returns_exact_page_and_path_without_modifying_original_pdf(self) -> None:
        db = LibraryDatabase(self.db_path)
        db.initialize()

        pages = [
            "Halaman pertama memuat daftar isi umum.",
            "Halaman kedua membahas asas legalitas administrasi negara modern.",
            "Halaman ketiga penutup.",
        ]
        pdf_path = self.lib_dir / "Hukum Administrasi.pdf"
        pdf_path.write_bytes(create_minimal_pdf_bytes(pages))
        before_hash = _sha256_file(pdf_path)

        fake_mods = _make_fake_fitz_and_pil(page_texts=pages)
        with patch.dict(sys.modules, fake_mods):
            indexer = LibraryIndexer(db)
            prog = indexer.index_folder(self.lib_dir)
            self.assertEqual(prog.state, "completed")

        res = search_documents(db, SearchQuery(query='"asas legalitas"'))
        self.assertEqual(res["total"], 1)
        item = res["items"][0]
        self.assertEqual(item["page_number"], 2)
        self.assertEqual(item["match_type"], "CONTENT")
        self.assertTrue(item["file_exists_on_disk"])
        self.assertEqual(Path(item["absolute_path"]).resolve(), pdf_path.resolve())

        # Original PDF must remain byte-for-byte untouched
        self.assertEqual(_sha256_file(pdf_path), before_hash)

    def test_03_per_page_ocr_checkpoint_and_pause_resume_skips_completed_pages(self) -> None:
        db = LibraryDatabase(self.db_path)
        db.initialize()
        db.set_setting("ocr_auto", "0")
        db.set_setting("ocr_parallel_workers", "1")

        pdf_path = self.lib_dir / "Arsip Tiga Halaman.pdf"
        pdf_path.write_bytes(create_minimal_pdf_bytes(["", "", ""]))
        fake_mods = _make_fake_fitz_and_pil(page_count=3)

        called_pages: list[int] = []
        ready_cap = types.SimpleNamespace(
            tesseract_installed=True,
            executable_ok=True,
            installed_languages=["ind", "eng"],
            missing_languages=[],
            ready=True,
            notice="OK",
        )
        indexer = LibraryIndexer(db)

        with (
            patch.dict(sys.modules, fake_mods),
            patch("indexer.detect_tesseract_capabilities", return_value=ready_cap),
        ):
            indexer.index_folder(self.lib_dir)

            p1_persisted = threading.Event()

            def _ocr_page_text(path, page_num, **kwargs):
                called_pages.append(page_num)
                if page_num == 1:
                    return "Kata kunci unik halaman satu"
                return f"Konten OCR halaman {page_num}"

            def _on_prog(prog):
                if prog.ocr_processed_pages == 1 and not p1_persisted.is_set():
                    indexer.request_pause()
                    p1_persisted.set()

            with patch("indexer.ocr_pdf_page", side_effect=_ocr_page_text):
                t = threading.Thread(
                    target=lambda: indexer.process_ocr_queue(on_progress=_on_prog),
                    daemon=True,
                )
                t.start()
                self.assertTrue(p1_persisted.wait(timeout=3.0))
                indexer.request_cancel()
                t.join(timeout=3.0)

            with db.connect() as conn:
                p1 = conn.execute(
                    "SELECT ocr_status, ocr_text FROM pages WHERE page_number = 1"
                ).fetchone()
                self.assertEqual(p1["ocr_status"], "COMPLETED")
                self.assertIn("halaman satu", p1["ocr_text"])

            s1 = search_documents(db, SearchQuery(query='"halaman satu"'))
            self.assertEqual(s1["total"], 1)
            self.assertEqual(s1["items"][0]["page_number"], 1)
            self.assertEqual(s1["items"][0]["match_type"], "OCR")

            # Resume OCR -> page 1 MUST NOT be re-run; only remaining unfinished pages run
            with db.connect() as conn:
                incomplete_nums = [
                    int(r["page_number"])
                    for r in conn.execute(
                        "SELECT page_number FROM pages WHERE ocr_status != 'COMPLETED' ORDER BY page_number"
                    ).fetchall()
                ]

            called_pages.clear()
            indexer._cancel_requested = False
            indexer._pause_event.set()
            with patch(
                "indexer.ocr_pdf_page",
                side_effect=lambda path, page_num, **kw: called_pages.append(page_num)
                or f"Teks halaman {page_num}",
            ):
                indexer.process_ocr_queue()

            self.assertEqual(called_pages, incomplete_nums)
            self.assertNotIn(1, called_pages)
            with db.connect() as conn:
                statuses = [
                    r["ocr_status"]
                    for r in conn.execute("SELECT ocr_status FROM pages ORDER BY page_number").fetchall()
                ]
                self.assertEqual(statuses, ["COMPLETED", "COMPLETED", "COMPLETED"])

    def test_04_cancel_ocr_preserves_db_bookmarks_notes_history_and_completed_pages(self) -> None:
        db = LibraryDatabase(self.db_path)
        db.initialize()
        db.set_setting("ocr_auto", "0")
        db.set_setting("ocr_parallel_workers", "1")

        pdf_path = self.lib_dir / "Naskah Sejarah.pdf"
        pdf_path.write_bytes(create_minimal_pdf_bytes(["", "", ""]))
        fake_mods = _make_fake_fitz_and_pil(page_count=3)

        with patch.dict(sys.modules, fake_mods):
            indexer = LibraryIndexer(db)
            indexer.index_folder(self.lib_dir)

        with db.connect() as conn:
            doc_id = int(conn.execute("SELECT id FROM documents").fetchone()["id"])

        add_bookmark(db, document_id=doc_id, label="Bookmark Aman", page_number=1)
        add_note(db, document_id=doc_id, note_text="Catatan Aman", page_number=1, quoted_text="Kutipan")
        upsert_reading_history(db, document_id=doc_id, last_page=1, progress_percent=33.0)

        ready_cap = types.SimpleNamespace(
            tesseract_installed=True,
            executable_ok=True,
            installed_languages=["ind", "eng"],
            missing_languages=[],
            ready=True,
            notice="OK",
        )
        with (
            patch.dict(sys.modules, fake_mods),
            patch("indexer.detect_tesseract_capabilities", return_value=ready_cap),
        ):
            def _cancel_after_p1(path, page_num, **kw):
                if page_num == 2:
                    indexer.request_cancel()
                return f"Hasil OCR aman halaman {page_num}"

            with patch("indexer.ocr_pdf_page", side_effect=_cancel_after_p1):
                prog = indexer.process_ocr_queue()
                self.assertEqual(prog.state, "cancelled")

        with db.connect() as conn:
            p1 = conn.execute("SELECT ocr_status, ocr_text FROM pages WHERE page_number = 1").fetchone()
            p3 = conn.execute("SELECT ocr_status FROM pages WHERE page_number = 3").fetchone()
            bm_cnt = conn.execute("SELECT COUNT(*) FROM bookmarks WHERE document_id = ?", (doc_id,)).fetchone()[0]
            note_cnt = conn.execute("SELECT COUNT(*) FROM notes WHERE document_id = ?", (doc_id,)).fetchone()[0]
            hist = conn.execute("SELECT last_page FROM reading_history WHERE document_id = ?", (doc_id,)).fetchone()
            self.assertEqual(p1["ocr_status"], "COMPLETED")
            self.assertIn("aman halaman 1", p1["ocr_text"])
            self.assertEqual(p3["ocr_status"], "CANCELLED")
            self.assertEqual(bm_cnt, 1)
            self.assertEqual(note_cnt, 1)
            self.assertEqual(hist["last_page"], 1)

        # Verify cancel_ocr and resume_ocr RPC commands work cleanly
        mgr = LibraryManager(db)
        res_cancel = handle_command({"action": "cancel_ocr", "requestId": 10}, db, indexer, mgr)
        self.assertTrue(res_cancel["ok"])
        with patch.object(indexer, "resume_ocr_async", return_value=indexer.get_progress()) as mock_resume:
            res_resume = handle_command({"action": "resume_ocr", "requestId": 11}, db, indexer, mgr)
            self.assertTrue(res_resume["ok"])
            mock_resume.assert_called_once()

    def test_05_crash_recovery_resets_processing_rows_and_isolates_failing_doc(self) -> None:
        db = LibraryDatabase(self.db_path)
        db.initialize()
        db.set_setting("ocr_auto", "0")
        db.set_setting("ocr_parallel_workers", "1")

        bad_pdf = self.lib_dir / "Dokumen Bermasalah.pdf"
        good_pdf = self.lib_dir / "Dokumen Normal.pdf"
        bad_pdf.write_bytes(create_minimal_pdf_bytes([""]))
        good_pdf.write_bytes(create_minimal_pdf_bytes([""]))
        fake_mods = _make_fake_fitz_and_pil(page_count=1)

        with patch.dict(sys.modules, fake_mods):
            indexer = LibraryIndexer(db)
            indexer.index_folder(self.lib_dir)

        # Simulate crash leaving rows stuck in PROCESSING
        with db.connect() as conn:
            conn.execute("UPDATE ocr_jobs SET status = 'PROCESSING'")
            conn.execute("UPDATE pages SET ocr_status = 'PROCESSING'")

        recovered = indexer.recover_interrupted_ocr_jobs()
        self.assertEqual(recovered["recovered_jobs"], 2)
        self.assertEqual(recovered["recovered_pages"], 2)

        with db.connect() as conn:
            statuses = [r["status"] for r in conn.execute("SELECT status FROM ocr_jobs").fetchall()]
            self.assertEqual(statuses, ["PENDING", "PENDING"])

        ready_cap = types.SimpleNamespace(
            tesseract_installed=True,
            executable_ok=True,
            installed_languages=["ind", "eng"],
            missing_languages=[],
            ready=True,
            notice="OK",
        )
        with (
            patch.dict(sys.modules, fake_mods),
            patch("indexer.detect_tesseract_capabilities", return_value=ready_cap),
        ):
            def _selective_ocr(path, page_num, **kw):
                if "Bermasalah" in str(path):
                    raise RuntimeError("Halaman gambar rusak total")
                return "Arsip terisolasi berhasil diproses offline"

            with patch("indexer.ocr_pdf_page", side_effect=_selective_ocr):
                indexer.process_ocr_queue()

        # Verify good_pdf succeeded and is searchable even though bad_pdf failed
        res = search_documents(db, SearchQuery(query="terisolasi"))
        self.assertEqual(res["total"], 1)
        self.assertEqual(res["items"][0]["file_name"], "Dokumen Normal.pdf")


if __name__ == "__main__":
    unittest.main()
