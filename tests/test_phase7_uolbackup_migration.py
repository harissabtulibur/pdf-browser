"""Automated Phase 7 tests: .uolbackup 3-scope export, validation, migration, merge, security, and rollback."""
from __future__ import annotations

import gc
import json
import sqlite3
import sys
import tempfile
import unittest
import zipfile
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

TESTS_DIR = Path(__file__).resolve().parent
ROOT_DIR = TESTS_DIR.parent
sys.path.insert(0, str(ROOT_DIR / "backend"))
sys.path.insert(0, str(TESTS_DIR / "fixtures"))

from database import LibraryDatabase  # noqa: E402
from exporter import export_library_package  # noqa: E402
from generator import create_epub_file, create_minimal_pdf_bytes  # noqa: E402
from importer import (  # noqa: E402
    ImportCancelledError,
    execute_library_import,
    validate_library_package,
)
from indexer import LibraryIndexer  # noqa: E402
from library_manager import LibraryManager  # noqa: E402
from main import handle_command  # noqa: E402
from reader_service import add_bookmark, add_note, list_bookmarks, list_notes, upsert_reading_history  # noqa: E402
from search import SearchQuery, record_search_history, search_documents  # noqa: E402


class Phase7UolBackupMigrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp_dir.name)
        self.src_lib = self.root / "WindowsLibrary"
        self.src_lib.mkdir(parents=True)
        self.db_path = self.root / "windows_library.db"
        self.db = LibraryDatabase(self.db_path)
        self.db.initialize()
        self._populate_windows_library()

    def tearDown(self) -> None:
        gc.collect()
        self.tmp_dir.cleanup()

    def _populate_windows_library(self) -> None:
        create_epub_file(
            self.src_lib / "Hukum" / "Tata Negara" / "Hukum_Tata_Negara.epub",
            title="Hukum Tata Negara",
            author="Prof. Asshiddiqie",
            chapters=[
                (
                    "Bab 1: Konstitusi",
                    "1.1 Kedaulatan",
                    "Kedaulatan rakyat dan supremasi konstitusi menjadi fondasi negara hukum modern.",
                )
            ],
        )
        # Create a small PDF that will hold Windows OCR text and indexing diagnostics
        scanned_pdf = self.src_lib / "Arsip" / "Naskah_Scan.pdf"
        scanned_pdf.parent.mkdir(parents=True, exist_ok=True)
        scanned_pdf.write_bytes(create_minimal_pdf_bytes(["", ""]))

        broken_pdf = self.src_lib / "Arsip" / "Rusak.pdf"
        broken_pdf.write_bytes(b"%PDF-1.4\n%%BROKEN_DATA\n")

        indexer = LibraryIndexer(self.db)
        indexer.index_folder(self.src_lib)

        docs = {d["relative_path"]: d for d in LibraryManager(self.db).get_documents()}
        epub_id = docs["Hukum/Tata Negara/Hukum_Tata_Negara.epub"]["id"]
        pdf_id = docs["Arsip/Naskah_Scan.pdf"]["id"]
        broken_id = docs["Arsip/Rusak.pdf"]["id"]

        # Simulate completed Windows OCR on Arsip/Naskah_Scan.pdf and an error log on Arsip/Rusak.pdf
        with self.db.connect() as conn:
            conn.execute(
                """
                INSERT INTO pages (document_id, page_number, extracted_text, ocr_text, extraction_status, ocr_status, is_ocr_candidate)
                VALUES (?, 1, '', 'Proklamasi kemerdekaan dan arsip sejarah nasional halaman satu.', 'NO_TEXT', 'COMPLETED', 1)
                ON CONFLICT(document_id, page_number) DO UPDATE SET
                    ocr_text = excluded.ocr_text,
                    ocr_status = 'COMPLETED'
                """,
                (pdf_id,),
            )
            page_row = conn.execute(
                "SELECT id FROM pages WHERE document_id = ? AND page_number = 1",
                (pdf_id,),
            ).fetchone()
            page_id = int(page_row["id"])
            conn.execute(
                """
                UPDATE documents
                SET ocr_pages = 1, ocr_status = 'COMPLETED', indexing_status = 'COMPLETED'
                WHERE id = ?
                """,
                (pdf_id,),
            )
            conn.execute(
                """
                INSERT INTO content_chunks (document_id, page_id, source_type, chunk_text, start_offset, end_offset)
                VALUES (?, ?, 'OCR', 'Proklamasi kemerdekaan dan arsip sejarah nasional halaman satu.', 0, 62)
                """,
                (pdf_id, page_id),
            )
            conn.execute(
                """
                UPDATE documents
                SET indexing_status = 'FAILED', ocr_status = 'FAILED'
                WHERE id = ?
                """,
                (broken_id,),
            )
            conn.execute(
                """
                INSERT INTO indexing_errors (document_id, error_type, error_message)
                VALUES (?, 'CORRUPT_PDF', 'Header PDF tidak lengkap saat diindeks di Windows.')
                """,
                (broken_id,),
            )
            conn.commit()
        self.db.rebuild_fts_indexes()

        add_bookmark(
            self.db,
            document_id=epub_id,
            label="Pasal Penting",
            section_identifier="Text/chapter_1.xhtml",
            excerpt="supremasi konstitusi",
        )
        add_bookmark(
            self.db,
            document_id=pdf_id,
            page_number=1,
            label="Halaman OCR Proklamasi",
        )
        add_note(
            self.db,
            document_id=pdf_id,
            page_number=1,
            note_text="Sudah di-OCR lengkap di Windows.",
            quoted_text="arsip sejarah nasional",
        )
        upsert_reading_history(
            self.db,
            document_id=epub_id,
            last_section_identifier="Text/chapter_1.xhtml",
            last_chapter_title="Bab 1: Konstitusi",
            progress_percent=72.5,
        )
        record_search_history(self.db, "supremasi konstitusi", 1)

    def test_01_export_uolbackup_full_contains_header_metadata_wal_free_db_and_files(self) -> None:
        out_dir = self.root / "ExportsFull"
        backup_path = export_library_package(
            self.db,
            self.src_lib,
            out_dir,
            export_format="uolbackup",
            export_scope="full",
        )
        self.assertEqual(backup_path.suffix, ".uolbackup")
        self.assertTrue(backup_path.is_file())
        self.assertTrue(zipfile.is_zipfile(backup_path))

        with zipfile.ZipFile(backup_path, "r") as zf:
            names = set(zf.namelist())
            self.assertIn("UniversalOfflineLibrary_Export/uolbackup_header.json", names)
            self.assertIn("UniversalOfflineLibrary_Export/library_info.json", names)
            self.assertIn("UniversalOfflineLibrary_Export/manifest.json", names)
            self.assertIn("UniversalOfflineLibrary_Export/library.db", names)
            self.assertFalse(any(n.endswith("library.db-wal") for n in names))
            self.assertIn(
                "UniversalOfflineLibrary_Export/documents/Hukum/Tata Negara/Hukum_Tata_Negara.epub",
                names,
            )
            self.assertIn(
                "UniversalOfflineLibrary_Export/documents/Arsip/Naskah_Scan.pdf",
                names,
            )

            header = json.loads(zf.read("UniversalOfflineLibrary_Export/uolbackup_header.json"))
            info = json.loads(zf.read("UniversalOfflineLibrary_Export/library_info.json"))
            manifest = json.loads(zf.read("UniversalOfflineLibrary_Export/manifest.json"))

            self.assertEqual(header["magic"], "UOLBACKUP")
            self.assertEqual(header["export_scope"], "full")
            self.assertTrue(header["includes_files"])
            self.assertTrue(header["includes_ocr_and_index"])
            self.assertEqual(header["source_platform"], "windows")
            self.assertGreaterEqual(info["ocr_pages_count"], 1)
            self.assertGreaterEqual(info["folder_count"], 2)
            self.assertGreaterEqual(info["failed_document_count"], 1)
            self.assertTrue(any(f["relative_path"] == "Hukum/Tata Negara" for f in manifest["folders"]))

        report = validate_library_package(backup_path)
        self.assertTrue(report.is_valid)
        self.assertEqual(report.source_type, "uolbackup")
        self.assertEqual(report.export_scope, "full")
        self.assertTrue(report.includes_files)
        self.assertTrue(report.includes_ocr_and_index)
        self.assertGreaterEqual(report.ocr_pages_count, 1)
        self.assertTrue(report.db_valid)
        self.assertTrue(report.fts5_compatible)

    def test_02_export_and_import_db_ocr_index_scope_without_document_binaries(self) -> None:
        out_dir = self.root / "ExportsDbOcr"
        backup_path = export_library_package(
            self.db,
            "",
            out_dir,
            export_format="uolbackup",
            export_scope="db_ocr_index",
        )
        with zipfile.ZipFile(backup_path, "r") as zf:
            names = set(zf.namelist())
            self.assertIn("UniversalOfflineLibrary_Export/uolbackup_header.json", names)
            self.assertIn("UniversalOfflineLibrary_Export/library.db", names)
            self.assertFalse(any("/documents/" in n and not n.endswith("/documents/") for n in names))
            header = json.loads(zf.read("UniversalOfflineLibrary_Export/uolbackup_header.json"))
            self.assertEqual(header["export_scope"], "db_ocr_index")
            self.assertFalse(header["includes_files"])
            self.assertTrue(header["includes_ocr_and_index"])

        report = validate_library_package(backup_path)
        self.assertTrue(report.is_valid, msg=f"Validation errors: {report.errors}")
        self.assertEqual(report.export_scope, "db_ocr_index")
        self.assertFalse(report.includes_files)
        self.assertTrue(report.includes_ocr_and_index)
        self.assertEqual(report.missing_files, [])

        # Import into clean target DB without pre-copying binaries -> marked is_missing=1, OCR/search/notes preserved
        android_db = LibraryDatabase(self.root / "AndroidSim" / "library.db")
        android_db.initialize()
        android_docs = self.root / "AndroidSim" / "Docs"

        res = execute_library_import(
            android_db,
            backup_path,
            mode="new_library",
            target_documents_dir=android_docs,
        )
        self.assertEqual(res.state, "completed")
        self.assertEqual(res.imported_documents, 3)

        # Windows OCR text & FTS5 search still find both EPUB and OCR'd PDF even while binaries are unlinked (is_missing=1)
        ocr_hits = search_documents(
            android_db,
            SearchQuery(query='"arsip sejarah nasional"', include_missing=True),
        )
        self.assertEqual(ocr_hits["total"], 1)
        self.assertEqual(ocr_hits["items"][0]["page_number"], 1)

        epub_hits = search_documents(
            android_db,
            SearchQuery(query='"supremasi konstitusi"', include_missing=True),
        )
        self.assertEqual(epub_hits["total"], 1)

        self.assertEqual(len(list_bookmarks(android_db)), 2)
        self.assertEqual(len(list_notes(android_db)), 1)

        with android_db.connect() as conn:
            active_root = conn.execute(
                "SELECT value FROM settings WHERE key='active_library_root'"
            ).fetchone()["value"]
            self.assertEqual(active_root, str(android_docs.resolve()))
            missing_rows = conn.execute(
                "SELECT COUNT(*) AS c FROM documents WHERE is_missing = 1"
            ).fetchone()["c"]
            self.assertEqual(missing_rows, 3)
            err_rows = conn.execute(
                "SELECT COUNT(*) AS c FROM indexing_errors WHERE error_message = 'Header PDF tidak lengkap saat diindeks di Windows.'"
            ).fetchone()["c"]
            self.assertEqual(err_rows, 1)

    def test_03_export_and_import_db_only_scope_trims_text_but_preserves_metadata_and_annotations(self) -> None:
        out_dir = self.root / "ExportsDbOnly"
        backup_path = export_library_package(
            self.db,
            "",
            out_dir,
            export_format="uolbackup",
            export_scope="db_only",
        )
        with zipfile.ZipFile(backup_path, "r") as zf:
            names = set(zf.namelist())
            self.assertFalse(any("/documents/" in n and not n.endswith("/documents/") for n in names))
            header = json.loads(zf.read("UniversalOfflineLibrary_Export/uolbackup_header.json"))
            self.assertEqual(header["export_scope"], "db_only")
            self.assertFalse(header["includes_files"])
            self.assertFalse(header["includes_ocr_and_index"])

        report = validate_library_package(backup_path)
        self.assertTrue(report.is_valid, msg=f"Validation errors: {report.errors}")
        self.assertEqual(report.export_scope, "db_only")
        self.assertFalse(report.includes_files)
        self.assertFalse(report.includes_ocr_and_index)

        target_db = LibraryDatabase(self.root / "TargetDbOnly" / "library.db")
        target_db.initialize()
        res = execute_library_import(
            target_db,
            backup_path,
            mode="new_library",
            target_documents_dir=self.root / "TargetDbOnly" / "Docs",
        )
        self.assertEqual(res.state, "completed")
        self.assertEqual(res.imported_documents, 3)
        self.assertEqual(len(list_bookmarks(target_db)), 2)
        self.assertEqual(len(list_notes(target_db)), 1)

        with target_db.connect() as conn:
            chunks_cnt = conn.execute("SELECT COUNT(*) AS c FROM content_chunks").fetchone()["c"]
            non_empty_ocr = conn.execute(
                "SELECT COUNT(*) AS c FROM pages WHERE TRIM(ocr_text) != '' OR TRIM(extracted_text) != ''"
            ).fetchone()["c"]
            self.assertEqual(chunks_cnt, 0)
            self.assertEqual(non_empty_ocr, 0)
            # Metadata & folder structure & reading history remain intact
            folder_cnt = conn.execute("SELECT COUNT(*) AS c FROM folders").fetchone()["c"]
            hist_cnt = conn.execute("SELECT COUNT(*) AS c FROM reading_history").fetchone()["c"]
            self.assertGreaterEqual(folder_cnt, 2)
            self.assertEqual(hist_cnt, 1)

    def test_04_reject_invalid_uolbackup_magic_and_db_hash_tampering(self) -> None:
        backup_path = export_library_package(
            self.db,
            self.src_lib,
            self.root / "SecurityExports",
            export_format="uolbackup",
            export_scope="full",
        )

        # Case A: invalid uolbackup_header.json magic
        bad_magic_pkg = self.root / "bad_magic.uolbackup"
        with zipfile.ZipFile(backup_path, "r") as src_zf, zipfile.ZipFile(bad_magic_pkg, "w") as dst_zf:
            for item in src_zf.infolist():
                data = src_zf.read(item.filename)
                if item.filename.endswith("uolbackup_header.json"):
                    obj = json.loads(data.decode("utf-8"))
                    obj["magic"] = "TAMPERED_MAGIC"
                    data = json.dumps(obj).encode("utf-8")
                dst_zf.writestr(item, data)

        rep_magic = validate_library_package(bad_magic_pkg)
        self.assertFalse(rep_magic.is_valid)
        self.assertTrue(any("magic" in err.lower() for err in rep_magic.errors))

        # Case B: library.db hash mismatch against library_info.json
        bad_db_hash_pkg = self.root / "bad_db_hash.uolbackup"
        with zipfile.ZipFile(backup_path, "r") as src_zf, zipfile.ZipFile(bad_db_hash_pkg, "w") as dst_zf:
            for item in src_zf.infolist():
                data = src_zf.read(item.filename)
                if item.filename.endswith("library_info.json"):
                    obj = json.loads(data.decode("utf-8"))
                    obj["db_sha256"] = "0" * 64
                    data = json.dumps(obj).encode("utf-8")
                dst_zf.writestr(item, data)

        rep_hash = validate_library_package(bad_db_hash_pkg)
        self.assertFalse(rep_hash.is_valid)
        self.assertTrue(any("sha-256" in err.lower() for err in rep_hash.errors))

    def test_05_merge_and_cancel_rollback_preserve_existing_library_and_ocr(self) -> None:
        # Target already has an existing book
        existing_docs_dir = self.root / "ExistingDevice" / "Docs"
        create_epub_file(
            existing_docs_dir / "Sains" / "Fisika_Dasar.epub",
            title="Fisika Dasar",
            author="Dr. Wijaya",
            chapters=[("Bab 1", None, "Hukum termodinamika mengatur perpindahan energi kalor.")],
        )
        device_db = LibraryDatabase(self.root / "ExistingDevice" / "library.db")
        device_db.initialize()
        LibraryIndexer(device_db).index_folder(existing_docs_dir)

        backup_path = export_library_package(
            self.db,
            self.src_lib,
            self.root / "MergePkg",
            export_format="uolbackup",
            export_scope="full",
        )

        # Verify mid-flight cancellation restores existing device DB untouched
        calls = 0

        def abort_midway() -> bool:
            nonlocal calls
            calls += 1
            return calls > 3

        with self.assertRaises(ImportCancelledError):
            execute_library_import(
                device_db,
                backup_path,
                mode="new_library",
                target_documents_dir=self.root / "ExistingDevice" / "CancelledOut",
                cancel_check=abort_midway,
            )
        self.assertEqual(len(LibraryManager(device_db).get_documents()), 1)
        self.assertEqual(search_documents(device_db, SearchQuery(query="termodinamika"))["total"], 1)

        # Now run real merge: both existing Fisika_Dasar and Windows OCR + EPUB + annotations must coexist
        merge_res = execute_library_import(
            device_db,
            backup_path,
            mode="merge",
            target_documents_dir=existing_docs_dir,
        )
        self.assertEqual(merge_res.state, "completed")
        self.assertEqual(len(LibraryManager(device_db).get_documents()), 4)
        self.assertEqual(search_documents(device_db, SearchQuery(query="termodinamika"))["total"], 1)
        self.assertEqual(search_documents(device_db, SearchQuery(query='"arsip sejarah nasional"'))["total"], 1)
        self.assertEqual(search_documents(device_db, SearchQuery(query='"supremasi konstitusi"'))["total"], 1)
        self.assertEqual(len(list_bookmarks(device_db)), 2)
        self.assertEqual(len(list_notes(device_db)), 1)

    def test_06_rpc_export_uolbackup_with_scope_and_validate(self) -> None:
        indexer = LibraryIndexer(self.db)
        manager = LibraryManager(self.db)
        out_dir = self.root / "RpcUolBackup"

        exp_resp = handle_command(
            {
                "action": "export_library",
                "export_target_dir": str(out_dir),
                "export_format": "uolbackup",
                "export_scope": "db_ocr_index",
                "requestId": 701,
            },
            self.db,
            indexer,
            manager,
        )
        self.assertTrue(exp_resp["ok"])
        pkg_file = Path(exp_resp["data"]["export_path"])
        self.assertTrue(pkg_file.is_file())
        self.assertEqual(pkg_file.suffix, ".uolbackup")

        val_resp = handle_command(
            {"action": "validate_import", "package_path": str(pkg_file), "requestId": 702},
            self.db,
            indexer,
            manager,
        )
        self.assertTrue(val_resp["ok"])
        self.assertTrue(val_resp["data"]["is_valid"])
        self.assertEqual(val_resp["data"]["export_scope"], "db_ocr_index")
        self.assertFalse(val_resp["data"]["includes_files"])
        self.assertTrue(val_resp["data"]["includes_ocr_and_index"])

    def test_07_reopen_detects_missing_and_checkpoints_wal(self) -> None:
        target_rel = "Arsip/Naskah_Scan.pdf"
        with self.db.connect() as conn:
            conn.execute(
                "UPDATE documents SET is_missing = 1, indexing_status = 'MISSING' WHERE relative_path = ?",
                (target_rel,),
            )

        self.db.checkpoint_wal("TRUNCATE")

        # Reopen database fresh (simulating app close & reopen)
        reopened_db = LibraryDatabase(self.db.db_path)
        ver = reopened_db.initialize()
        self.assertGreaterEqual(ver, 6)

        reopened_mgr = LibraryManager(reopened_db)
        reopened_idx = LibraryIndexer(reopened_db)

        default_docs = reopened_mgr.get_documents()
        self.assertEqual(len(default_docs), 2)

        all_docs_resp = handle_command(
            {"action": "get_documents", "include_missing": True, "requestId": 703},
            reopened_db,
            reopened_idx,
            reopened_mgr,
        )
        self.assertTrue(all_docs_resp["ok"])
        self.assertEqual(len(all_docs_resp["data"]), 3)
        missing_entries = [d for d in all_docs_resp["data"] if d.get("is_missing") == 1]
        self.assertEqual(len(missing_entries), 1)
        self.assertEqual(missing_entries[0]["relative_path"], target_rel)

    def test_08_main_handles_windows_invalid_stdio_oserror_cleanly(self) -> None:
        import errno
        import io
        import main as main_mod

        class FailingFlushStdout(io.StringIO):
            def flush(self) -> None:
                raise OSError(errno.EINVAL, "Invalid argument")

        fake_stdin = io.StringIO('{"action": "ping", "requestId": 1}\n')
        fake_stdout = FailingFlushStdout()
        with (
            patch.object(sys, "argv", ["main.py", "--db", str(self.db_path)]),
            patch.object(sys, "stdin", fake_stdin),
            patch.object(sys, "stdout", fake_stdout),
        ):
            main_mod.main()

        # Also verify None stdin exits cleanly (PyInstaller --noconsole launched standalone)
        with (
            patch.object(sys, "argv", ["main.py", "--db", str(self.db_path)]),
            patch.object(sys, "stdin", None),
        ):
            main_mod.main()

    def test_09_export_db_ocr_index_reports_db_bytes_and_includes_missing_docs(self) -> None:
        with self.db.connect() as conn:
            conn.execute("UPDATE documents SET is_missing = 1")

        snapshots = []
        backup_path = export_library_package(
            self.db,
            "",
            self.root / "DbOnlyMissingDocs",
            export_format="uolbackup",
            export_scope="db_ocr_index",
            progress_callback=lambda snap: snapshots.append((snap.total_bytes, snap.bytes_written, snap.processed_files)),
        )
        self.assertTrue(backup_path.is_file())
        self.assertGreater(backup_path.stat().st_size, 0)
        self.assertTrue(snapshots)
        last_total, last_written, last_processed = snapshots[-1]
        self.assertEqual(last_processed, 3)
        self.assertGreater(last_total, 0)
        self.assertGreater(last_written, 0)

        with zipfile.ZipFile(backup_path, "r") as zf:
            info = json.loads(zf.read("UniversalOfflineLibrary_Export/library_info.json"))
            self.assertEqual(info["document_count"], 3)
            self.assertGreater(info["database_size_bytes"], 0)
            self.assertGreater(info["catalog_documents_bytes"], 0)

    def test_10_export_direct_sqlite_db_for_instant_android_mount(self) -> None:
        # Inject a Windows backslash relative_path to confirm exporter normalizes it to POSIX '/'
        with self.db.connect() as conn:
            conn.execute(
                "UPDATE documents SET relative_path = 'Arsip\\Naskah_Scan.pdf' WHERE relative_path = 'Arsip/Naskah_Scan.pdf'"
            )
            conn.commit()

        out_file = self.root / "DirectAndroid" / "UniversalOfflineLibrary_Android.db"
        indexer = LibraryIndexer(self.db)
        manager = LibraryManager(self.db)
        resp = handle_command(
            {
                "action": "export_library",
                "zip_file_path": str(out_file),
                "export_format": "sqlite_db",
                "export_scope": "db_ocr_index",
                "requestId": 710,
            },
            self.db,
            indexer,
            manager,
        )
        self.assertTrue(resp["ok"], msg=resp)
        exported_path = Path(resp["data"]["export_path"])
        self.assertEqual(exported_path, out_file)
        self.assertTrue(exported_path.is_file())
        self.assertGreater(exported_path.stat().st_size, 4096)
        self.assertFalse(Path(str(exported_path) + "-wal").exists())

        with closing(sqlite3.connect(str(exported_path))) as conn:
            conn.row_factory = sqlite3.Row
            docs = conn.execute("SELECT relative_path FROM documents").fetchall()
            self.assertEqual(len(docs), 3)
            self.assertFalse(any("\\" in r["relative_path"] for r in docs))
            active_root = conn.execute(
                "SELECT value FROM settings WHERE key = 'active_library_root'"
            ).fetchone()["value"]
            self.assertEqual(active_root, "")
            fts_hits = conn.execute(
                "SELECT COUNT(*) AS c FROM content_chunks_fts WHERE content_chunks_fts MATCH 'proklamasi'"
            ).fetchone()["c"]
            self.assertGreaterEqual(fts_hits, 1)


if __name__ == "__main__":
    unittest.main()
