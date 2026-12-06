"""CLI / JSON-RPC stdio entrypoint for Electron <-> Python desktop backend communication."""
from __future__ import annotations

import argparse
import json
import logging
import sys
from dataclasses import asdict
from pathlib import Path

from database import CURRENT_SCHEMA_VERSION, LibraryDatabase
from exporter import LibraryExporter, export_library_package
from importer import LibraryImporter, execute_library_import, validate_library_package
from indexer import LibraryIndexer
from library_manager import LibraryManager
from ocr_engine import (
    capabilities_to_dict,
    detect_tesseract_capabilities,
    load_ocr_settings,
    save_ocr_settings,
)
from reader_service import (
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
    save_reader_settings,
    search_direct_epub_text,
    search_direct_pdf_text,
    search_within_epub,
    search_within_pdf,
    update_note,
    upsert_reading_history,
)
from scanner import scan_and_diff
from search import (
    SearchQuery,
    clear_search_history,
    delete_search_history_item,
    get_search_history,
    record_search_history,
    search_documents,
    search_multi_database,
)

def _configure_utf8_stdio() -> None:
    """Force UTF-8 with replacement on stdin/stdout/stderr to prevent Windows cp1252 crashes."""
    for stream_name in ("stdin", "stdout", "stderr"):
        stream = getattr(sys, stream_name, None)
        if stream is not None and hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


def _serialize_json_line(payload: dict) -> str:
    """Serialize RPC response as pure ASCII JSON so Windows cp1252 pipes never raise UnicodeEncodeError."""
    try:
        return json.dumps(payload, ensure_ascii=True)
    except UnicodeEncodeError:
        safe_err = str(payload.get("error") or "Kesalahan serialisasi respons.").encode(
            "utf-8", errors="replace"
        ).decode("utf-8")
        return json.dumps(
            {"ok": False, "requestId": payload.get("requestId"), "error": safe_err},
            ensure_ascii=True,
        )


class _SafeStreamHandler(logging.StreamHandler):
    """StreamHandler that ignores broken/invalid stdio handles on Windows --noconsole builds."""

    def emit(self, record: logging.LogRecord) -> None:
        if self.stream is None or getattr(self.stream, "closed", False):
            return
        try:
            super().emit(record)
        except (BrokenPipeError, OSError, ValueError):
            pass

    def flush(self) -> None:
        if self.stream is None or getattr(self.stream, "closed", False):
            return
        try:
            super().flush()
        except (BrokenPipeError, OSError, ValueError):
            pass


def _safe_write_stdout_line(text: str) -> bool:
    """Write and flush a JSON-RPC line to stdout without crashing on closed/invalid Windows pipes."""
    out = sys.stdout
    if out is None or getattr(out, "closed", False):
        return False
    try:
        out.write(text + "\n")
        out.flush()
        return True
    except (BrokenPipeError, OSError, ValueError):
        return False


_configure_utf8_stdio()
logging.raiseExceptions = False

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    handlers=[_SafeStreamHandler(sys.stderr)] if sys.stderr is not None else [logging.NullHandler()],
)


def handle_command(
    payload: dict,
    db: LibraryDatabase,
    indexer: LibraryIndexer,
    manager: LibraryManager,
    exporter: LibraryExporter | None = None,
    importer: LibraryImporter | None = None,
) -> dict:
    action = payload.get("action")
    request_id = payload.get("requestId")

    def ok(data: object) -> dict:
        return {"ok": True, "requestId": request_id, "data": data}

    def err(message: str) -> dict:
        return {"ok": False, "requestId": request_id, "error": message}

    if action == "ping":
        return ok({"engine": "uol-python-backend", "schema_version": CURRENT_SCHEMA_VERSION})

    if action == "scan_folder":
        folder_path = payload.get("folder_path")
        if not isinstance(folder_path, str) or not folder_path.strip():
            return err("Parameter folder_path wajib diisi.")
        diff = scan_and_diff(folder_path, db)
        return ok(
            {
                "root_folder": diff.root_folder,
                "total_files": diff.total_files,
                "total_pdf": diff.total_pdf,
                "total_epub": diff.total_epub,
                "new_count": len(diff.new_files),
                "changed_count": len(diff.changed_files),
                "unchanged_count": len(diff.unchanged_files),
                "duplicate_count": len(diff.duplicate_files),
                "missing_count": len(diff.missing_paths),
                "skipped_symlinks": diff.skipped_symlinks,
            }
        )

    if action == "get_documents":
        docs = manager.get_documents(
            format_filter=payload.get("format"),
            status_filter=payload.get("status"),
            folder_prefix=payload.get("folder"),
            limit=int(payload.get("limit", 1000)),
            offset=int(payload.get("offset", 0)),
            include_missing=bool(payload.get("include_missing", False)),
        )
        return ok(docs)

    if action == "get_document_details":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        details = manager.get_document_details(int(doc_id))
        if details is None:
            return err(f"Dokumen ID {doc_id} tidak ditemukan.")
        return ok(details)

    if action == "start_indexing":
        folder_path = payload.get("folder_path") or db.get_setting("active_library_root", "")
        if not isinstance(folder_path, str) or not folder_path.strip():
            return err("Pilih folder koleksi terlebih dahulu sebelum memulai indexing.")
        progress = indexer.start_async(folder_path)
        return ok(asdict(progress))

    if action == "pause_indexing":
        return ok(asdict(indexer.request_pause()))

    if action == "resume_indexing":
        return ok(asdict(indexer.request_resume()))

    if action == "cancel_indexing":
        return ok(asdict(indexer.request_cancel()))

    if action == "retry_failed":
        folder_path = payload.get("folder_path")
        return ok(asdict(indexer.retry_failed_async(folder_path)))

    if action == "get_indexing_progress":
        return ok(asdict(indexer.get_progress()))

    if action == "get_unindexed_documents":
        return ok(manager.get_unindexed_documents())

    if action == "get_library_statistics":
        return ok(manager.get_library_statistics())

    if action == "get_ocr_capabilities":
        ocr_settings = load_ocr_settings(db)
        cap = detect_tesseract_capabilities(
            requested_language=ocr_settings.language,
            tesseract_cmd=indexer.tesseract_cmd,
        )
        return ok(capabilities_to_dict(cap))

    if action == "get_ocr_settings":
        return ok(asdict(load_ocr_settings(db)))

    if action == "update_ocr_settings":
        updated = save_ocr_settings(db, payload.get("settings") or payload)
        return ok(asdict(updated))

    if action == "start_ocr":
        doc_id = payload.get("document_id")
        progress = indexer.start_ocr_async(
            document_id=int(doc_id) if doc_id is not None else None,
            retry_failed=bool(payload.get("retry_failed", False)),
        )
        return ok(asdict(progress))

    if action == "pause_ocr":
        return ok(asdict(indexer.request_pause()))

    if action == "resume_ocr":
        doc_id = payload.get("document_id")
        progress = indexer.resume_ocr_async(
            document_id=int(doc_id) if doc_id is not None else None,
            retry_failed=bool(payload.get("retry_failed", False)),
        )
        return ok(asdict(progress))

    if action == "cancel_ocr":
        return ok(asdict(indexer.request_cancel()))

    if action == "retry_ocr":
        doc_id = payload.get("document_id")
        progress = indexer.start_ocr_async(
            document_id=int(doc_id) if doc_id is not None else None,
            retry_failed=True,
        )
        return ok(asdict(progress))

    if action == "reindex_document":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        result = indexer.reindex_document(int(doc_id), run_ocr=bool(payload.get("run_ocr", True)))
        return ok(result)

    if action == "get_document_errors":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        return ok(manager.get_document_errors(int(doc_id)))

    if action == "mark_needs_review":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        return ok(manager.mark_needs_review(int(doc_id), bool(payload.get("needs_review", True))))

    if action == "get_validation_report":
        return ok(manager.get_validation_report())

    if action == "export_unindexed_csv":
        return ok({"csv": manager.export_unindexed_csv_text()})

    if action == "search":
        result = search_documents(
            db,
            SearchQuery(
                query=str(payload.get("query", "")),
                format_filter=payload.get("format"),
                status_filter=payload.get("status"),
                index_filter=payload.get("index_filter"),
                folder_prefix=payload.get("folder"),
                author_filter=payload.get("author"),
                sort_by=str(payload.get("sort_by", "relevance")),
                include_missing=bool(payload.get("include_missing", False)),
                limit=int(payload.get("limit", 20)),
                offset=int(payload.get("offset", 0)),
            ),
        )
        return ok(result)

    if action == "search_multi_db":
        raw_profiles = payload.get("profiles")
        profiles = [p for p in raw_profiles if isinstance(p, dict)] if isinstance(raw_profiles, list) else []
        result = search_multi_database(
            db,
            SearchQuery(
                query=str(payload.get("query", "")),
                format_filter=payload.get("format"),
                status_filter=payload.get("status"),
                index_filter=payload.get("index_filter"),
                folder_prefix=payload.get("folder"),
                author_filter=payload.get("author"),
                sort_by=str(payload.get("sort_by", "relevance")),
                include_missing=bool(payload.get("include_missing", False)),
                limit=int(payload.get("limit", 20)),
                offset=int(payload.get("offset", 0)),
            ),
            profiles,
        )
        return ok(result)

    if action == "get_search_facets":
        return ok(manager.get_search_facets())

    if action == "get_search_history":
        return ok(get_search_history(db, limit=int(payload.get("limit", 15))))

    if action == "record_search_history":
        saved = record_search_history(
            db,
            query=str(payload.get("query", "")),
            result_count=int(payload.get("result_count", 0)),
        )
        return ok(saved)

    if action == "delete_search_history_item":
        history_id = payload.get("history_id")
        if history_id is None:
            return err("Parameter history_id wajib diisi.")
        return ok(delete_search_history_item(db, int(history_id)))

    if action == "clear_search_history":
        return ok(clear_search_history(db))

    if action == "relocate_document":
        doc_id = payload.get("document_id")
        new_file_path = payload.get("new_file_path")
        if doc_id is None or not isinstance(new_file_path, str) or not new_file_path.strip():
            return err("Parameter document_id dan new_file_path wajib diisi.")
        relocated = manager.relocate_document_path(int(doc_id), new_file_path)
        indexer.reindex_document(int(doc_id), run_ocr=bool(payload.get("run_ocr", True)))
        return ok(relocated)

    if action == "export_library":
        src_root = str(payload.get("source_documents_root") or db.get_setting("active_library_root", "")).strip()
        target_dir = payload.get("export_target_dir") or ""
        zip_path = payload.get("zip_file_path")
        export_format = str(payload.get("export_format", "folder")).lower()
        export_scope = str(payload.get("export_scope", "full")).lower()
        folder_prefix = str(payload.get("folder_prefix", "") or "")
        if export_scope == "full" and export_format != "sqlite_db" and not src_root:
            return err("Folder koleksi sumber belum ditentukan.")
        if export_format == "folder" and (not isinstance(target_dir, str) or not target_dir.strip()):
            return err("Parameter export_target_dir wajib diisi untuk format folder.")
        if export_format in ("zip", "uolbackup", "sqlite_db") and not (
            (isinstance(zip_path, str) and zip_path.strip())
            or (isinstance(target_dir, str) and target_dir.strip())
        ):
            return err("Lokasi berkas paket ekspor tujuan wajib dipilih.")
        resolved_target_dir = target_dir if isinstance(target_dir, str) and target_dir.strip() else str(Path(str(zip_path)).parent)
        out_path = export_library_package(
            db,
            src_root,
            resolved_target_dir,
            export_format=export_format,
            export_scope=export_scope,
            folder_prefix=folder_prefix,
            zip_file_path=zip_path,
        )
        return ok({"export_path": str(out_path), "export_format": export_format, "export_scope": export_scope})

    if action == "start_export_async":
        active_exporter = exporter or LibraryExporter(db)
        src_root = str(payload.get("source_documents_root") or db.get_setting("active_library_root", "")).strip()
        target_dir = payload.get("export_target_dir") or ""
        zip_path = payload.get("zip_file_path")
        export_format = str(payload.get("export_format", "folder")).lower()
        export_scope = str(payload.get("export_scope", "full")).lower()
        folder_prefix = str(payload.get("folder_prefix", "") or "")
        if export_scope == "full" and export_format != "sqlite_db" and not src_root:
            return err("Folder koleksi sumber belum ditentukan.")
        resolved_target_dir = (
            target_dir
            if isinstance(target_dir, str) and target_dir.strip()
            else (str(Path(str(zip_path)).parent) if zip_path else "")
        )
        if not resolved_target_dir:
            return err("Lokasi tujuan ekspor wajib dipilih.")
        prog = active_exporter.start_async(
            src_root,
            resolved_target_dir,
            export_format=export_format,
            export_scope=export_scope,
            folder_prefix=folder_prefix,
            zip_file_path=zip_path,
        )
        return ok(asdict(prog))

    if action == "get_export_progress":
        active_exporter = exporter or LibraryExporter(db)
        return ok(asdict(active_exporter.get_progress()))

    if action == "cancel_export":
        active_exporter = exporter or LibraryExporter(db)
        return ok(asdict(active_exporter.request_cancel()))

    if action == "validate_import":
        pkg_path = payload.get("package_path") or payload.get("package_dir")
        if not isinstance(pkg_path, str) or not pkg_path.strip():
            return err("Parameter package_path atau package_dir wajib diisi.")
        report = validate_library_package(
            pkg_path,
            verify_hashes=bool(payload.get("verify_hashes", True)),
            active_db=db,
        )
        return ok(asdict(report))

    if action == "execute_import":
        pkg_path = payload.get("package_path") or payload.get("package_dir")
        if not isinstance(pkg_path, str) or not pkg_path.strip():
            return err("Parameter package_path wajib diisi.")
        mode = str(payload.get("mode", "new_library"))
        target_docs = payload.get("target_documents_dir")
        prog = execute_library_import(
            db,
            pkg_path,
            mode=mode,
            target_documents_dir=target_docs,
            verify_hashes=bool(payload.get("verify_hashes", True)),
        )
        return ok(asdict(prog))

    if action == "start_import_async":
        active_importer = importer or LibraryImporter(db)
        pkg_path = payload.get("package_path") or payload.get("package_dir")
        if not isinstance(pkg_path, str) or not pkg_path.strip():
            return err("Parameter package_path wajib diisi.")
        mode = str(payload.get("mode", "new_library"))
        target_docs = payload.get("target_documents_dir")
        prog = active_importer.start_async(
            pkg_path,
            mode=mode,
            target_documents_dir=target_docs,
            verify_hashes=bool(payload.get("verify_hashes", True)),
        )
        return ok(asdict(prog))

    if action == "get_import_progress":
        active_importer = importer or LibraryImporter(db)
        return ok(asdict(active_importer.get_progress()))

    if action == "cancel_import":
        active_importer = importer or LibraryImporter(db)
        return ok(asdict(active_importer.request_cancel()))

    if action == "rebuild_fts_index":
        counts = db.rebuild_fts_indexes()
        return ok({"rebuilt": True, **counts})

    if action == "reset_database":
        if not indexer.stop_and_reset(timeout_seconds=5.0):
            return err(
                "Proses indexing atau OCR masih berhenti. Silakan tunggu beberapa detik lalu coba lagi."
            )
        schema_ver = db.reset_database()
        return ok({"reset": True, "schema_version": schema_ver})

    if action == "optimize_database":
        db.optimize()
        return ok({"optimized": True})

    # ---------------- Phase 4: PDF & EPUB Reader ----------------
    if action == "get_pdf_file_info":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        return ok(get_pdf_file_info(db, int(doc_id)))

    if action == "read_pdf_byte_range":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        return ok(
            read_pdf_byte_range(
                db,
                int(doc_id),
                int(payload.get("offset", 0)),
                int(payload.get("length", 262144)),
            )
        )

    if action == "get_pdf_page_text":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        return ok(get_pdf_page_text(db, int(doc_id), int(payload.get("page_number", 1))))

    if action == "search_within_pdf":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        return ok(search_within_pdf(db, int(doc_id), str(payload.get("query", ""))))

    if action == "get_epub_metadata_and_toc":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        return ok(get_epub_metadata_and_toc(db, int(doc_id)))

    if action == "get_epub_chapter_content":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        ch_id = payload.get("chapter_id")
        return ok(
            get_epub_chapter_content(
                db,
                int(doc_id),
                chapter_id=int(ch_id) if ch_id is not None else None,
                section_identifier=payload.get("section_identifier"),
            )
        )

    if action == "get_epub_resource":
        doc_id = payload.get("document_id")
        res_path = payload.get("resource_path")
        if doc_id is None or not isinstance(res_path, str):
            return err("Parameter document_id dan resource_path wajib diisi.")
        return ok(get_epub_resource(db, int(doc_id), res_path))

    if action == "search_within_epub":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        return ok(search_within_epub(db, int(doc_id), str(payload.get("query", ""))))

    if action == "list_bookmarks":
        doc_id = payload.get("document_id")
        return ok(list_bookmarks(db, int(doc_id) if doc_id is not None else None))

    if action == "add_bookmark":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        page_num = payload.get("page_number")
        ch_id = payload.get("chapter_id")
        return ok(
            add_bookmark(
                db,
                document_id=int(doc_id),
                label=str(payload.get("label", "")),
                page_number=int(page_num) if page_num is not None else None,
                chapter_id=int(ch_id) if ch_id is not None else None,
                section_identifier=payload.get("section_identifier"),
                anchor_id=payload.get("anchor_id"),
                cfi_locator=payload.get("cfi_locator"),
                excerpt=payload.get("excerpt"),
            )
        )

    if action == "delete_bookmark":
        bm_id = payload.get("bookmark_id")
        if bm_id is None:
            return err("Parameter bookmark_id wajib diisi.")
        return ok(delete_bookmark(db, int(bm_id)))

    if action == "list_notes":
        doc_id = payload.get("document_id")
        return ok(list_notes(db, int(doc_id) if doc_id is not None else None))

    if action == "add_note":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        page_num = payload.get("page_number")
        ch_id = payload.get("chapter_id")
        return ok(
            add_note(
                db,
                document_id=int(doc_id),
                note_text=str(payload.get("note_text", "")),
                quoted_text=str(payload.get("quoted_text", "")),
                page_number=int(page_num) if page_num is not None else None,
                chapter_id=int(ch_id) if ch_id is not None else None,
                section_identifier=payload.get("section_identifier"),
                anchor_id=payload.get("anchor_id"),
                cfi_locator=payload.get("cfi_locator"),
                highlight_color=str(payload.get("highlight_color", "amber")),
            )
        )

    if action == "update_note":
        note_id = payload.get("note_id")
        if note_id is None:
            return err("Parameter note_id wajib diisi.")
        return ok(
            update_note(
                db,
                note_id=int(note_id),
                note_text=str(payload.get("note_text", "")),
                quoted_text=payload.get("quoted_text"),
            )
        )

    if action == "delete_note":
        note_id = payload.get("note_id")
        if note_id is None:
            return err("Parameter note_id wajib diisi.")
        return ok(delete_note(db, int(note_id)))

    if action == "get_reading_history":
        doc_id = payload.get("document_id")
        return ok(get_reading_history(db, int(doc_id) if doc_id is not None else None))

    if action == "upsert_reading_history":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        last_page = payload.get("last_page")
        last_ch_id = payload.get("last_chapter_id")
        prog = payload.get("progress_percent")
        return ok(
            upsert_reading_history(
                db,
                document_id=int(doc_id),
                last_page=int(last_page) if last_page is not None else None,
                last_chapter_id=int(last_ch_id) if last_ch_id is not None else None,
                last_section_identifier=payload.get("last_section_identifier"),
                last_anchor_id=payload.get("last_anchor_id"),
                last_cfi_locator=payload.get("last_cfi_locator"),
                last_chapter_title=payload.get("last_chapter_title"),
                last_excerpt=payload.get("last_excerpt"),
                scroll_position=float(payload.get("scroll_position", 0.0)),
                progress_percent=float(prog) if prog is not None else None,
            )
        )

    if action == "get_last_opened_document":
        return ok(get_last_opened_document(db))

    if action == "get_reader_settings":
        doc_id = payload.get("document_id")
        return ok(get_reader_settings(db, int(doc_id) if doc_id is not None else None))

    if action == "save_reader_settings":
        doc_id = payload.get("document_id")
        cfg = payload.get("settings") or payload
        return ok(
            save_reader_settings(
                db,
                cfg if isinstance(cfg, dict) else {},
                document_id=int(doc_id) if doc_id is not None else None,
            )
        )

    if action == "reset_document_reader_settings":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        return ok(reset_document_reader_settings(db, int(doc_id)))

    if action == "resolve_document_real_path":
        doc_id = payload.get("document_id")
        if doc_id is None:
            return err("Parameter document_id wajib diisi.")
        return ok(resolve_document_real_path(db, int(doc_id)))

    if action == "get_direct_pdf_file_info":
        file_path = payload.get("file_path")
        if not isinstance(file_path, str) or not file_path.strip():
            return err("Parameter file_path wajib diisi.")
        return ok(get_direct_pdf_file_info(file_path))

    if action == "read_direct_pdf_byte_range":
        file_path = payload.get("file_path")
        if not isinstance(file_path, str) or not file_path.strip():
            return err("Parameter file_path wajib diisi.")
        return ok(
            read_direct_pdf_byte_range(
                file_path,
                int(payload.get("offset", 0)),
                int(payload.get("length", 262144)),
            )
        )

    if action == "search_direct_pdf_text":
        file_path = payload.get("file_path")
        if not isinstance(file_path, str) or not file_path.strip():
            return err("Parameter file_path wajib diisi.")
        return ok(search_direct_pdf_text(file_path, str(payload.get("query", ""))))

    if action == "get_direct_epub_metadata_and_toc":
        file_path = payload.get("file_path")
        if not isinstance(file_path, str) or not file_path.strip():
            return err("Parameter file_path wajib diisi.")
        return ok(get_direct_epub_metadata_and_toc(file_path))

    if action == "get_direct_epub_chapter_content":
        file_path = payload.get("file_path")
        if not isinstance(file_path, str) or not file_path.strip():
            return err("Parameter file_path wajib diisi.")
        ch_id = payload.get("chapter_id")
        return ok(
            get_direct_epub_chapter_content(
                file_path,
                chapter_id=int(ch_id) if ch_id is not None else None,
                section_identifier=payload.get("section_identifier"),
            )
        )

    if action == "get_direct_epub_resource":
        file_path = payload.get("file_path")
        res_path = payload.get("resource_path")
        if not isinstance(file_path, str) or not file_path.strip() or not isinstance(res_path, str):
            return err("Parameter file_path dan resource_path wajib diisi.")
        return ok(get_direct_epub_resource(file_path, res_path))

    if action == "search_direct_epub_text":
        file_path = payload.get("file_path")
        if not isinstance(file_path, str) or not file_path.strip():
            return err("Parameter file_path wajib diisi.")
        return ok(search_direct_epub_text(file_path, str(payload.get("query", ""))))

    return err(f"Aksi tidak dikenal: {action}")


def main() -> None:
    _configure_utf8_stdio()
    parser = argparse.ArgumentParser(description="Universal Offline Library Backend")
    parser.add_argument("--db", default="library.db", help="Path to SQLite library.db")
    args = parser.parse_args()

    db = LibraryDatabase(Path(args.db))
    db.initialize()
    indexer = LibraryIndexer(db)
    indexer.recover_interrupted_ocr_jobs()
    manager = LibraryManager(db)
    exporter = LibraryExporter(db)
    importer = LibraryImporter(db)

    try:
        if sys.stdin is None:
            return
        while True:
            try:
                raw_line = sys.stdin.readline()
            except (BrokenPipeError, OSError, ValueError):
                break
            if raw_line == "":
                break
            line = raw_line.strip()
            if not line:
                continue
            req_id = None
            should_exit = False
            try:
                request = json.loads(line)
                if not isinstance(request, dict):
                    raise ValueError("Payload harus berupa objek JSON.")
                req_id = request.get("requestId")
                if request.get("action") == "shutdown":
                    indexer.stop_and_reset(timeout_seconds=2.0)
                    db.checkpoint_wal("TRUNCATE")
                    response = {"ok": True, "requestId": req_id, "data": {"shutdown": True}}
                    should_exit = True
                else:
                    response = handle_command(request, db, indexer, manager, exporter, importer)
            except Exception as exc:
                response = {"ok": False, "requestId": req_id, "error": str(exc)}
            if not _safe_write_stdout_line(_serialize_json_line(response)):
                break
            if should_exit:
                break
    finally:
        try:
            indexer.stop_and_reset(timeout_seconds=1.5)
        except Exception:
            pass
        db.checkpoint_wal("TRUNCATE")


if __name__ == "__main__":
    main()
