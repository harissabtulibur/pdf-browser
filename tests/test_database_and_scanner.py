"""Unit tests for SQLite FTS5 schema, chunking, scanner safety, and import validation."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))

from database import CURRENT_SCHEMA_VERSION, LibraryDatabase
from importer import validate_library_package
from indexer import chunk_text
from scanner import compute_sha256, scan_library_folder


class DatabaseAndScannerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self.tmp_dir.name)

    def tearDown(self) -> None:
        self.tmp_dir.cleanup()

    def test_database_initializes_and_syncs_fts5(self) -> None:
        db_path = self.tmp_path / "library.db"
        db = LibraryDatabase(db_path)
        version = db.initialize()
        self.assertEqual(version, CURRENT_SCHEMA_VERSION)

        with db.connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO documents (title, format, relative_path, file_hash, file_size, modified_at)
                VALUES ('Komunikasi Organisasi', 'PDF', 'Kuliah UT/Semester 3/Komunikasi Organisasi.pdf', 'abc123', 1024, '2026-01-01T00:00:00Z')
                """
            )
            doc_id = cur.lastrowid
            conn.execute(
                """
                INSERT INTO content_chunks (document_id, chunk_text, start_offset, end_offset)
                VALUES (?, 'komunikasi organisasi merupakan proses penyampaian informasi dalam struktur kerja', 0, 80)
                """,
                (doc_id,),
            )
            rows = conn.execute(
                "SELECT rowid FROM content_chunks_fts WHERE content_chunks_fts MATCH '\"komunikasi organisasi\"'"
            ).fetchall()
            self.assertEqual(len(rows), 1)

    def test_chunk_text_respects_boundaries(self) -> None:
        text = " ".join(["dokumen"] * 300)
        chunks = chunk_text(text, max_chars=250)
        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(len(c[2]) <= 250 for c in chunks))

    def test_scanner_skips_unsupported_extensions(self) -> None:
        nested = self.tmp_path / "Kuliah UT" / "Semester 1"
        nested.mkdir(parents=True)
        pdf_file = nested / "Komunikasi Dasar.pdf"
        pdf_file.write_bytes(b"%PDF-1.4 sample")
        (nested / "notes.txt").write_text("ignore me", encoding="utf-8")

        found = list(scan_library_folder(self.tmp_path))
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0].relative_path, "Kuliah UT/Semester 1/Komunikasi Dasar.pdf")
        self.assertEqual(found[0].folder_relative_path, "Kuliah UT/Semester 1")

    def test_importer_blocks_path_traversal(self) -> None:
        pkg = self.tmp_path / "UniversalOfflineLibrary_Export"
        (pkg / "documents").mkdir(parents=True)
        db = LibraryDatabase(pkg / "library.db")
        db.initialize()
        (pkg / "library_info.json").write_text(
            json.dumps({"package_format_version": "1.0.0", "schema_version": 2}),
            encoding="utf-8",
        )
        (pkg / "manifest.json").write_text(
            json.dumps({"files": [{"relative_path": "../secret.pdf", "file_hash": "deadbeef"}]}),
            encoding="utf-8",
        )

        report = validate_library_package(pkg)
        self.assertFalse(report.is_valid)
        self.assertTrue(any("path traversal" in err.lower() for err in report.errors))
        self.assertTrue(bool(compute_sha256(pkg / "library_info.json")))


if __name__ == "__main__":
    unittest.main()
