"""Automated Phase 5 tests: Folder & Streaming ZIP Export/Import, Validation, Staging, Merge, Rollback, and FTS5 Rebuild."""
from __future__ import annotations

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

from database import LibraryDatabase
from exporter import ExportCancelledError, export_library_package
from generator import create_epub_file
from importer import (
    ImportCancelledError,
    execute_library_import,
    validate_library_package,
)
from indexer import LibraryIndexer
from library_manager import LibraryManager
from main import handle_command
from reader_service import add_bookmark, add_note, list_bookmarks, list_notes, upsert_reading_history
from search import SearchQuery, record_search_history, search_documents


class Phase5ExportImportTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp_dir.name)
        self.src_lib = self.root / "SourceLibrary"
        self.src_lib.mkdir()
        self.db_path = self.root / "active_library.db"
        self.db = LibraryDatabase(self.db_path)
        self.db.initialize()
        self._populate_sample_source_library()

    def tearDown(self) -> None:
        self.tmp_dir.cleanup()

    def _populate_sample_source_library(self) -> None:
        create_epub_file(
            self.src_lib / "Kuliah UT" / "Semester 1" / "Komunikasi_Organisasi.epub",
            title="Komunikasi Organisasi",
            author="Dr. Santoso",
            chapters=[
                (
                    "Bab 1: Dasar",
                    "1.1 Struktur",
                    "Komunikasi organisasi mengoordinasikan tujuan tim lintas unit kerja secara efektif.",
                )
            ],
        )
        create_epub_file(
            self.src_lib / "Sejarah" / "Sejarah_Nusantara.epub",
            title="Sejarah Nusantara",
            author="Prof. Kartodirdjo",
            chapters=[
                (
                    "Bab 1: Maritim",
                    None,
                    "Jalur rempah kepulauan Nusantara menghubungkan pelabuhan dagang kuno.",
                )
            ],
        )
        indexer = LibraryIndexer(self.db)
        indexer.index_folder(self.src_lib)

        docs = LibraryManager(self.db).get_documents()
        self.doc_map = {d["relative_path"]: d["id"] for d in docs}
        kom_id = self.doc_map["Kuliah UT/Semester 1/Komunikasi_Organisasi.epub"]
        add_bookmark(
            self.db,
            document_id=kom_id,
            label="Bab Penting Komunikasi",
            section_identifier="Text/chapter_1.xhtml",
            excerpt="Komunikasi organisasi mengoordinasikan tujuan tim",
        )
        add_note(
            self.db,
            document_id=kom_id,
            note_text="Ringkasan materi ujian modul satu.",
            quoted_text="mengoordinasikan tujuan tim",
            section_identifier="Text/chapter_1.xhtml",
        )
        upsert_reading_history(
            self.db,
            document_id=kom_id,
            last_section_identifier="Text/chapter_1.xhtml",
            last_chapter_title="Bab 1: Dasar",
            progress_percent=65.0,
        )
        record_search_history(self.db, "komunikasi organisasi", 1)

    def test_01_export_to_folder_structure_manifest_and_wal_free_db(self) -> None:
        export_dir = self.root / "Exports"
        pkg_path = export_library_package(self.db, self.src_lib, export_dir, export_format="folder")

        self.assertEqual(pkg_path.name, "UniversalOfflineLibrary_Export")
        self.assertTrue((pkg_path / "library.db").is_file())
        self.assertFalse((pkg_path / "library.db-wal").exists())
        self.assertTrue((pkg_path / "library_info.json").is_file())
        self.assertTrue((pkg_path / "manifest.json").is_file())
        self.assertTrue((pkg_path / "images").is_dir())
        self.assertTrue((pkg_path / "thumbnails").is_dir())
        self.assertTrue(
            (pkg_path / "documents" / "Kuliah UT" / "Semester 1" / "Komunikasi_Organisasi.epub").is_file()
        )
        self.assertTrue((pkg_path / "documents" / "Sejarah" / "Sejarah_Nusantara.epub").is_file())

        info = json.loads((pkg_path / "library_info.json").read_text(encoding="utf-8"))
        manifest = json.loads((pkg_path / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(info["document_count"], 2)
        self.assertEqual(info["epub_count"], 2)
        self.assertEqual(info["pdf_count"], 0)
        self.assertTrue(info["compatibility"]["android_compatible"])
        self.assertTrue(info["compatibility"]["uses_relative_paths"])
        self.assertEqual(len(manifest["files"]), 2)
        for entry in manifest["files"]:
            self.assertNotIn(":\\", entry["relative_path"])
            self.assertNotIn("\\", entry["relative_path"])

        # Exported DB must strip Windows-specific active_library_root
        with closing(sqlite3.connect(pkg_path / "library.db")) as conn:
            row = conn.execute(
                "SELECT value FROM settings WHERE key='active_library_root'"
            ).fetchone()
            self.assertEqual(row[0], "")

    def test_02_export_to_streaming_zip_and_validate(self) -> None:
        export_dir = self.root / "ZipExports"
        progress_events = []
        zip_path = export_library_package(
            self.db,
            self.src_lib,
            export_dir,
            export_format="zip",
            progress_callback=lambda p: progress_events.append((p.state, p.progress_percent)),
        )
        self.assertTrue(zip_path.is_file())
        self.assertTrue(zipfile.is_zipfile(zip_path))
        self.assertTrue(any(pct == 100 and state == "completed" for state, pct in progress_events))

        with zipfile.ZipFile(zip_path, "r") as zf:
            names = set(zf.namelist())
            self.assertIn("UniversalOfflineLibrary_Export/library.db", names)
            self.assertIn("UniversalOfflineLibrary_Export/library_info.json", names)
            self.assertIn("UniversalOfflineLibrary_Export/manifest.json", names)
            self.assertIn(
                "UniversalOfflineLibrary_Export/documents/Kuliah UT/Semester 1/Komunikasi_Organisasi.epub",
                names,
            )

        report = validate_library_package(zip_path)
        self.assertTrue(report.is_valid)
        self.assertEqual(report.source_type, "zip")
        self.assertEqual(report.total_manifest_files, 2)
        self.assertEqual(report.epub_count, 2)
        self.assertEqual(report.verified_files, 2)
        self.assertTrue(report.db_valid)
        self.assertTrue(report.fts5_compatible)

    def test_03_selective_subfolder_export(self) -> None:
        export_dir = self.root / "SelectiveExport"
        pkg_path = export_library_package(
            self.db,
            self.src_lib,
            export_dir,
            export_format="folder",
            folder_prefix="Sejarah",
        )
        manifest = json.loads((pkg_path / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(len(manifest["files"]), 1)
        self.assertEqual(manifest["files"][0]["relative_path"], "Sejarah/Sejarah_Nusantara.epub")
        self.assertTrue((pkg_path / "documents" / "Sejarah" / "Sejarah_Nusantara.epub").is_file())
        self.assertFalse(
            (pkg_path / "documents" / "Kuliah UT" / "Semester 1" / "Komunikasi_Organisasi.epub").exists()
        )

        with closing(sqlite3.connect(pkg_path / "library.db")) as conn:
            doc_cnt = conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0]
            self.assertEqual(doc_cnt, 1)

    def test_04_import_folder_as_new_library_preserves_data_and_fts5(self) -> None:
        export_dir = self.root / "Exports"
        pkg_path = export_library_package(self.db, self.src_lib, export_dir, export_format="folder")

        target_db_path = self.root / "TargetDevice" / "library.db"
        target_db = LibraryDatabase(target_db_path)
        target_db.initialize()
        target_docs_dir = self.root / "TargetDevice" / "Docs"

        res = execute_library_import(
            target_db,
            pkg_path,
            mode="new_library",
            target_documents_dir=target_docs_dir,
        )
        self.assertEqual(res.state, "completed")
        self.assertEqual(res.imported_documents, 2)
        self.assertTrue(
            (target_docs_dir / "Kuliah UT" / "Semester 1" / "Komunikasi_Organisasi.epub").is_file()
        )
        self.assertEqual(target_db.get_setting("active_library_root"), str(target_docs_dir.resolve()))

        hits = search_documents(target_db, SearchQuery(query='"jalur rempah"'))
        self.assertEqual(hits["total"], 1)
        self.assertEqual(len(list_bookmarks(target_db)), 1)
        self.assertEqual(len(list_notes(target_db)), 1)

    def test_05_import_zip_as_new_library(self) -> None:
        zip_path = export_library_package(self.db, self.src_lib, self.root / "Zips", export_format="zip")

        target_db = LibraryDatabase(self.root / "NewPc" / "library.db")
        target_db.initialize()
        target_docs = self.root / "NewPc" / "LibraryFiles"

        res = execute_library_import(
            target_db,
            zip_path,
            mode="new_library",
            target_documents_dir=target_docs,
        )
        self.assertEqual(res.state, "completed")
        self.assertEqual(res.imported_documents, 2)
        self.assertTrue((target_docs / "Sejarah" / "Sejarah_Nusantara.epub").is_file())
        self.assertEqual(search_documents(target_db, SearchQuery(query="komunikasi"))["total"], 1)

    def test_06_import_merge_handles_duplicates_conflicts_and_preserves_existing(self) -> None:
        # Export incoming package containing 2 books (one will be exact duplicate, one will have same path but different content, plus a brand-new book)
        incoming_src = self.root / "IncomingSource"
        incoming_src.mkdir()
        # 1. Exact duplicate of Sejarah_Nusantara.epub
        dup_file = incoming_src / "Sejarah" / "Sejarah_Nusantara.epub"
        dup_file.parent.mkdir(parents=True)
        dup_file.write_bytes(
            (self.src_lib / "Sejarah" / "Sejarah_Nusantara.epub").read_bytes()
        )
        # 2. Same relative path as Komunikasi_Organisasi.epub, but DIFFERENT bytes (conflict!)
        create_epub_file(
            incoming_src / "Kuliah UT" / "Semester 1" / "Komunikasi_Organisasi.epub",
            title="Komunikasi Organisasi Edisi Kedua",
            author="Dr. Santoso",
            chapters=[("Bab 1", None, "Materi tambahan edisi kedua yang berbeda konten.")],
        )
        # 3. Completely new book
        create_epub_file(
            incoming_src / "Teknologi" / "SQLite_Panduan.epub",
            title="Panduan SQLite FTS5",
            author="Budi",
            chapters=[("Bab 1", None, "Tokenisasi unicode61 mempermudah pencarian teks panjang.")],
        )

        inc_db = LibraryDatabase(self.root / "incoming.db")
        inc_db.initialize()
        LibraryIndexer(inc_db).index_folder(incoming_src)
        inc_docs = {d["relative_path"]: d["id"] for d in LibraryManager(inc_db).get_documents()}
        add_bookmark(
            inc_db,
            document_id=inc_docs["Teknologi/SQLite_Panduan.epub"],
            label="Bookmark SQLite",
            section_identifier="Text/chapter_1.xhtml",
        )
        inc_zip = export_library_package(inc_db, incoming_src, self.root / "IncomingZip", export_format="zip")

        # Validate against active self.db first: should detect duplicate
        val_report = validate_library_package(inc_zip, active_db=self.db)
        self.assertTrue(val_report.is_valid)
        self.assertGreaterEqual(val_report.duplicate_count, 1)

        # Merge into self.db
        merge_res = execute_library_import(
            self.db,
            inc_zip,
            mode="merge",
            target_documents_dir=self.src_lib,
        )
        self.assertEqual(merge_res.state, "completed")
        self.assertEqual(merge_res.skipped_duplicates, 1)
        self.assertEqual(merge_res.renamed_conflicts, 1)
        self.assertEqual(merge_res.imported_documents, 2)

        all_docs = LibraryManager(self.db).get_documents()
        self.assertEqual(len(all_docs), 4)
        self.assertTrue((self.src_lib / "Teknologi" / "SQLite_Panduan.epub").is_file())
        self.assertTrue(
            (self.src_lib / "Kuliah UT" / "Semester 1" / "Komunikasi_Organisasi (import-1).epub").is_file()
        )
        # Original file content untouched & FTS5 searchable for both old and new docs
        self.assertEqual(search_documents(self.db, SearchQuery(query="unicode61"))["total"], 1)
        self.assertEqual(search_documents(self.db, SearchQuery(query='"edisi kedua"'))["total"], 1)
        self.assertEqual(search_documents(self.db, SearchQuery(query='"jalur rempah"'))["total"], 1)
        self.assertEqual(len(list_bookmarks(self.db)), 2)

    def test_07_reject_corrupt_zip_and_missing_components(self) -> None:
        bad_zip = self.root / "bukan_zip.zip"
        bad_zip.write_bytes(b"NOT_A_VALID_ZIP_HEADER_0000")
        report_bad = validate_library_package(bad_zip)
        self.assertFalse(report_bad.is_valid)
        self.assertGreater(len(report_bad.errors), 0)

        incomplete_dir = self.root / "IncompletePkg"
        incomplete_dir.mkdir()
        (incomplete_dir / "manifest.json").write_text('{"files": []}', encoding="utf-8")
        report_inc = validate_library_package(incomplete_dir)
        self.assertFalse(report_inc.is_valid)
        self.assertTrue(any("library.db" in e for e in report_inc.errors))

    def test_08_reject_corrupt_db_and_protect_active_db(self) -> None:
        pkg = export_library_package(self.db, self.src_lib, self.root / "Exports", export_format="folder")
        # Corrupt library.db inside exported package
        (pkg / "library.db").write_bytes(b"CORRUPT_SQLITE_BYTES")

        val = validate_library_package(pkg)
        self.assertFalse(val.is_valid)
        self.assertFalse(val.db_valid)

        before_count = len(LibraryManager(self.db).get_documents())
        with self.assertRaises(ValueError):
            execute_library_import(
                self.db,
                pkg,
                mode="new_library",
                target_documents_dir=self.root / "TargetShouldNotActivate",
            )
        # Active DB must stay completely intact!
        after_count = len(LibraryManager(self.db).get_documents())
        self.assertEqual(before_count, after_count)
        self.assertEqual(search_documents(self.db, SearchQuery(query="komunikasi"))["total"], 1)

    def test_09_detect_missing_doc_and_hash_mismatch(self) -> None:
        pkg = export_library_package(self.db, self.src_lib, self.root / "Exports", export_format="folder")
        # Tamper one file (hash mismatch) and delete another (missing)
        kom_file = pkg / "documents" / "Kuliah UT" / "Semester 1" / "Komunikasi_Organisasi.epub"
        kom_file.write_bytes(kom_file.read_bytes() + b"TAMPERED")
        (pkg / "documents" / "Sejarah" / "Sejarah_Nusantara.epub").unlink()

        val = validate_library_package(pkg, verify_hashes=True)
        self.assertFalse(val.is_valid)
        self.assertEqual(val.missing_files, ["Sejarah/Sejarah_Nusantara.epub"])
        self.assertEqual(val.hash_mismatches, ["Kuliah UT/Semester 1/Komunikasi_Organisasi.epub"])
        self.assertEqual(val.corrupt_files, ["Kuliah UT/Semester 1/Komunikasi_Organisasi.epub"])

    def test_10_block_path_traversal_in_manifest_and_zip(self) -> None:
        pkg = export_library_package(self.db, self.src_lib, self.root / "Exports", export_format="folder")
        manifest_path = pkg / "manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["files"].append(
            {
                "document_id": 999,
                "title": "Evil",
                "format": "PDF",
                "relative_path": "../../outside.pdf",
                "file_hash": "deadbeef",
                "file_size": 10,
            }
        )
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

        report = validate_library_package(pkg)
        self.assertFalse(report.is_valid)
        self.assertTrue(any("path traversal" in e.lower() for e in report.errors))

        # Also test Zip-Slip entry directly inside ZIP
        evil_zip = self.root / "evil.zip"
        with zipfile.ZipFile(evil_zip, "w") as zf:
            zf.writestr("../../evil.txt", "bad")
        zip_report = validate_library_package(evil_zip)
        self.assertFalse(zip_report.is_valid)
        self.assertTrue(any("path traversal" in e.lower() for e in zip_report.errors))

    def test_11_cancel_import_and_rollback_leaves_active_library_untouched(self) -> None:
        pkg = export_library_package(self.db, self.src_lib, self.root / "Exports", export_format="folder")
        cancel_res = execute_library_import(self.db, pkg, mode="cancel")
        self.assertEqual(cancel_res.state, "cancelled")

        # Cancel mid-flight during apply
        target_docs = self.root / "AbortedTarget"
        call_count = 0

        def cancel_after_two() -> bool:
            nonlocal call_count
            call_count += 1
            return call_count > 3

        with self.assertRaises(ImportCancelledError):
            execute_library_import(
                self.db,
                pkg,
                mode="new_library",
                target_documents_dir=target_docs,
                cancel_check=cancel_after_two,
            )

        # Active DB untouched & partial target files rolled back
        self.assertEqual(len(LibraryManager(self.db).get_documents()), 2)
        self.assertFalse((target_docs / "Sejarah" / "Sejarah_Nusantara.epub").exists())

    def test_12_failed_or_cancelled_export_cleans_up_temp_artifacts(self) -> None:
        export_dir = self.root / "CancelledExport"
        calls = 0

        def cancel_mid_zip() -> bool:
            nonlocal calls
            calls += 1
            return calls > 2

        with self.assertRaises(ExportCancelledError):
            export_library_package(
                self.db,
                self.src_lib,
                export_dir,
                export_format="zip",
                cancel_check=cancel_mid_zip,
            )
        # Neither final ZIP nor leftover .tmp should remain
        self.assertFalse((export_dir / "UniversalOfflineLibrary_Export.zip").exists())
        leftover_tmps = list(export_dir.glob("*.tmp")) if export_dir.exists() else []
        self.assertEqual(leftover_tmps, [])

    def test_13_large_library_nested_streaming_export_and_import(self) -> None:
        big_src = self.root / "BigLib"
        big_src.mkdir()
        for i in range(45):
            sub = f"Kategori_{i % 5}/Sub_{i % 3}"
            create_epub_file(
                big_src / sub / f"Dokumen_{i:02d}.epub",
                title=f"Dokumen Koleksi {i}",
                author=f"Penulis {i % 4}",
                chapters=[("Bab 1", None, f"Konten unik nomor {i} tentang arsip digital offline.")],
            )
        big_db = LibraryDatabase(self.root / "big.db")
        big_db.initialize()
        LibraryIndexer(big_db).index_folder(big_src)

        big_zip = export_library_package(big_db, big_src, self.root / "BigZipOut", export_format="zip")
        self.assertTrue(big_zip.is_file())

        dest_db = LibraryDatabase(self.root / "BigDest" / "library.db")
        dest_db.initialize()
        dest_docs = self.root / "BigDest" / "Docs"
        res = execute_library_import(
            dest_db,
            big_zip,
            mode="new_library",
            target_documents_dir=dest_docs,
        )
        self.assertEqual(res.state, "completed")
        self.assertEqual(res.imported_documents, 45)
        self.assertEqual(search_documents(dest_db, SearchQuery(query='"nomor 44"'))["total"], 1)

    def test_14_fts5_out_of_sync_rebuilds_safely_without_losing_user_data(self) -> None:
        pkg = export_library_package(self.db, self.src_lib, self.root / "FtsPkg", export_format="folder")
        # Simulate FTS5 shadow index clearing / incompatibility
        with closing(sqlite3.connect(pkg / "library.db")) as conn:
            conn.execute("INSERT INTO content_chunks_fts(content_chunks_fts) VALUES('delete-all');")
            conn.commit()
        # Update db_sha256 in library_info.json to simulate valid package from another engine needing FTS rebuild
        info_path = pkg / "library_info.json"
        info = json.loads(info_path.read_text(encoding="utf-8"))
        from scanner import compute_sha256

        info["db_sha256"] = compute_sha256(pkg / "library.db")
        info_path.write_text(json.dumps(info), encoding="utf-8")

        report = validate_library_package(pkg)
        self.assertTrue(report.is_valid)
        self.assertTrue(report.fts5_needs_rebuild)

        dest_db = LibraryDatabase(self.root / "FtsDest" / "library.db")
        dest_db.initialize()
        res = execute_library_import(
            dest_db,
            pkg,
            mode="new_library",
            target_documents_dir=self.root / "FtsDest" / "Docs",
        )
        self.assertTrue(res.fts5_rebuilt)
        self.assertEqual(search_documents(dest_db, SearchQuery(query="komunikasi"))["total"], 1)
        self.assertEqual(len(list_bookmarks(dest_db)), 1)
        self.assertEqual(len(list_notes(dest_db)), 1)

    def test_15_rpc_commands_for_export_import_and_fts_rebuild(self) -> None:
        indexer = LibraryIndexer(self.db)
        manager = LibraryManager(self.db)
        out_dir = self.root / "RpcExports"

        exp_resp = handle_command(
            {
                "action": "export_library",
                "export_target_dir": str(out_dir),
                "export_format": "zip",
                "requestId": 10,
            },
            self.db,
            indexer,
            manager,
        )
        self.assertTrue(exp_resp["ok"])
        zip_file = exp_resp["data"]["export_path"]
        self.assertTrue(Path(zip_file).is_file())

        val_resp = handle_command(
            {"action": "validate_import", "package_path": zip_file, "requestId": 11},
            self.db,
            indexer,
            manager,
        )
        self.assertTrue(val_resp["ok"])
        self.assertTrue(val_resp["data"]["is_valid"])
        self.assertEqual(val_resp["data"]["duplicate_count"], 2)

        fts_resp = handle_command(
            {"action": "rebuild_fts_index", "requestId": 12},
            self.db,
            indexer,
            manager,
        )
        self.assertTrue(fts_resp["ok"])
        self.assertTrue(fts_resp["data"]["rebuilt"])


if __name__ == "__main__":
    unittest.main()
