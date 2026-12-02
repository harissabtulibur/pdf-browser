"""Portable library package exporter (Windows -> Android transfer format)."""
from __future__ import annotations

import json
import shutil
from datetime import datetime, timezone
from pathlib import Path

from database import CURRENT_SCHEMA_VERSION, LibraryDatabase
from scanner import compute_sha256, is_safe_subpath

PACKAGE_FORMAT_VERSION = "1.0.0"


def export_library_package(
    db: LibraryDatabase,
    source_documents_root: str | Path,
    export_target_dir: str | Path,
) -> Path:
    """Create UniversalOfflineLibrary_Export/ with library.db, original docs, and manifest.json."""
    src_root = Path(source_documents_root)
    package_dir = Path(export_target_dir) / "UniversalOfflineLibrary_Export"
    docs_dir = package_dir / "documents"
    (package_dir / "images").mkdir(parents=True, exist_ok=True)
    (package_dir / "thumbnails").mkdir(parents=True, exist_ok=True)
    docs_dir.mkdir(parents=True, exist_ok=True)

    shutil.copy2(db.db_path, package_dir / "library.db")

    manifest_entries: list[dict[str, object]] = []
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT id, title, format, relative_path, file_hash, file_size FROM documents WHERE is_missing = 0"
        ).fetchall()

    for row in rows:
        rel_path = Path(row["relative_path"])
        src_file = src_root / rel_path
        if not src_file.exists() or not is_safe_subpath(src_root, src_file):
            continue
        dest_file = docs_dir / rel_path
        dest_file.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src_file, dest_file)
        manifest_entries.append(
            {
                "document_id": row["id"],
                "title": row["title"],
                "format": row["format"],
                "relative_path": row["relative_path"],
                "file_hash": row["file_hash"],
                "file_size": row["file_size"],
            }
        )

    exported_at = datetime.now(timezone.utc).isoformat()
    library_info = {
        "app_name": "UNIVERSAL OFFLINE LIBRARY",
        "package_format_version": PACKAGE_FORMAT_VERSION,
        "schema_version": CURRENT_SCHEMA_VERSION,
        "exported_at": exported_at,
        "document_count": len(manifest_entries),
        "db_sha256": compute_sha256(package_dir / "library.db"),
    }
    (package_dir / "library_info.json").write_text(
        json.dumps(library_info, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    (package_dir / "manifest.json").write_text(
        json.dumps({"files": manifest_entries}, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    return package_dir
