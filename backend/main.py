"""CLI / JSON-RPC stdio entrypoint for Electron <-> Python desktop backend communication."""
from __future__ import annotations

import argparse
import json
import logging
import sys
from dataclasses import asdict
from pathlib import Path

from database import CURRENT_SCHEMA_VERSION, LibraryDatabase
from exporter import export_library_package
from importer import validate_library_package
from indexer import LibraryIndexer
from library_manager import LibraryManager
from ocr_engine import (
    capabilities_to_dict,
    detect_tesseract_capabilities,
    load_ocr_settings,
    save_ocr_settings,
)
from scanner import scan_and_diff
from search import (
    SearchQuery,
    clear_search_history,
    delete_search_history_item,
    get_search_history,
    record_search_history,
    search_documents,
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


_configure_utf8_stdio()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    stream=sys.stderr,
)


def handle_command(
    payload: dict,
    db: LibraryDatabase,
    indexer: LibraryIndexer,
    manager: LibraryManager,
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
        return ok(asdict(indexer.request_resume()))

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
        src_root = payload.get("source_documents_root")
        target_dir = payload.get("export_target_dir")
        if not isinstance(src_root, str) or not isinstance(target_dir, str):
            return err("Parameter source_documents_root dan export_target_dir wajib diisi.")
        out_dir = export_library_package(db, src_root, target_dir)
        return ok({"export_path": str(out_dir)})

    if action == "validate_import":
        pkg_dir = payload.get("package_dir")
        if not isinstance(pkg_dir, str):
            return err("Parameter package_dir wajib diisi.")
        report = validate_library_package(pkg_dir)
        return ok(asdict(report))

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

    return err(f"Aksi tidak dikenal: {action}")


def main() -> None:
    _configure_utf8_stdio()
    parser = argparse.ArgumentParser(description="Universal Offline Library Backend")
    parser.add_argument("--db", default="library.db", help="Path to SQLite library.db")
    args = parser.parse_args()

    db = LibraryDatabase(Path(args.db))
    db.initialize()
    indexer = LibraryIndexer(db)
    manager = LibraryManager(db)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            request = json.loads(line)
            if not isinstance(request, dict):
                raise ValueError("Payload harus berupa objek JSON.")
            req_id = request.get("requestId")
            response = handle_command(request, db, indexer, manager)
        except Exception as exc:
            response = {"ok": False, "requestId": req_id, "error": str(exc)}
        sys.stdout.write(_serialize_json_line(response) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
