"""CLI / JSON-RPC stdio entrypoint for Electron <-> Python desktop backend communication."""
from __future__ import annotations

import argparse
import json
import logging
import sys
from dataclasses import asdict
from pathlib import Path

from database import LibraryDatabase
from exporter import export_library_package
from importer import validate_library_package
from indexer import LibraryIndexer
from library_manager import LibraryManager
from scanner import scan_and_diff
from search import SearchQuery, search_documents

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
        return ok({"engine": "uol-python-backend", "schema_version": 2})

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

    if action == "search":
        result = search_documents(
            db,
            SearchQuery(
                query=str(payload.get("query", "")),
                format_filter=payload.get("format"),
                status_filter=payload.get("status"),
                folder_prefix=payload.get("folder"),
                sort_by=str(payload.get("sort_by", "relevance")),
                limit=int(payload.get("limit", 25)),
                offset=int(payload.get("offset", 0)),
            ),
        )
        return ok(result)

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

    return err(f"Aksi tidak dikenal: {action}")


def main() -> None:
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
        sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
