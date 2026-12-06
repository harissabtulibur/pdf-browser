"""Portable library package exporter (Folder & Streaming ZIP, Windows -> Windows / Android)."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import tempfile
import threading
import time
import uuid
import zipfile
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from database import CURRENT_SCHEMA_VERSION, LibraryDatabase
from scanner import compute_sha256, is_safe_subpath

PACKAGE_FORMAT_VERSION = "2.0.0"
APP_VERSION = "1.8.0"
CHUNK_SIZE = 256 * 1024  # 256 KB streaming chunks for low RAM usage
ARCHIVE_ROOT_NAME = "UniversalOfflineLibrary_Export"
VALID_EXPORT_SCOPES = ("full", "db_ocr_index", "db_only")


class ExportCancelledError(RuntimeError):
    """Raised when an active export job is cancelled by the user."""


@dataclass(slots=True)
class ExportProgress:
    state: str = "idle"  # idle | running | completed | cancelled | error
    phase: str = "idle"  # idle | preparing_db | copying | packaging_zip | finalizing | completed
    export_format: str = "folder"
    export_scope: str = "full"
    folder_prefix: str = ""
    total_files: int = 0
    processed_files: int = 0
    pdf_count: int = 0
    epub_count: int = 0
    total_bytes: int = 0
    bytes_written: int = 0
    current_file: str = ""
    progress_percent: int = 0
    elapsed_seconds: float = 0.0
    export_path: str = ""
    missing_source_files: list[str] = field(default_factory=list)
    error: str | None = None


def _normalize_rel_posix(raw_path: str) -> str:
    cleaned = str(raw_path or "").replace("\\", "/").strip().strip("/")
    return cleaned


def _is_safe_relative_posix(rel_path: str) -> bool:
    if not rel_path:
        return False
    if rel_path.startswith("/") or (len(rel_path) >= 2 and rel_path[1] == ":"):
        return False
    parts = [p for p in rel_path.split("/") if p]
    return bool(parts) and all(part not in (".", "..") for part in parts)


def _copy_file_streaming_with_hash(
    src_file: Path,
    dest_file: Path,
    *,
    cancel_check: Callable[[], bool] | None = None,
    on_bytes: Callable[[int], None] | None = None,
) -> tuple[str, int]:
    """Copy a file in bounded chunks while computing SHA-256 and reporting progress."""
    dest_file.parent.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256()
    written = 0
    with src_file.open("rb") as src_h, dest_file.open("wb") as dst_h:
        while True:
            if cancel_check and cancel_check():
                raise ExportCancelledError("Proses ekspor dibatalkan oleh pengguna.")
            chunk = src_h.read(CHUNK_SIZE)
            if not chunk:
                break
            dst_h.write(chunk)
            digest.update(chunk)
            written += len(chunk)
            if on_bytes:
                on_bytes(len(chunk))
    shutil.copystat(src_file, dest_file, follow_symlinks=False)
    return digest.hexdigest(), written


def _write_file_to_zip_streaming(
    zf: zipfile.ZipFile,
    src_file: Path,
    arcname: str,
    *,
    compress_type: int = zipfile.ZIP_DEFLATED,
    cancel_check: Callable[[], bool] | None = None,
    on_bytes: Callable[[int], None] | None = None,
) -> tuple[str, int]:
    """Stream a file from disk into a ZipFile archive in bounded chunks with SHA-256 verification."""
    stat = src_file.stat()
    try:
        zinfo = zipfile.ZipInfo.from_file(src_file, arcname=arcname)
    except ValueError:
        zinfo = zipfile.ZipInfo(arcname)
    if zinfo.date_time < (1980, 1, 1, 0, 0, 0):
        zinfo.date_time = (1980, 1, 1, 0, 0, 0)
    zinfo.compress_type = compress_type
    digest = hashlib.sha256()
    written = 0
    with src_file.open("rb") as src_h, zf.open(zinfo, mode="w") as zip_entry:
        while True:
            if cancel_check and cancel_check():
                raise ExportCancelledError("Proses ekspor ZIP dibatalkan oleh pengguna.")
            chunk = src_h.read(CHUNK_SIZE)
            if not chunk:
                break
            zip_entry.write(chunk)
            digest.update(chunk)
            written += len(chunk)
            if on_bytes:
                on_bytes(len(chunk))
    _ = stat  # preserved via ZipInfo.from_file timestamp
    return digest.hexdigest(), written


def _prepare_portable_snapshot_db(
    source_db: LibraryDatabase,
    dest_db_path: Path,
    exported_doc_ids: list[int] | None,
    folder_prefix: str,
    *,
    export_scope: str = "full",
    cancel_check: Callable[[], bool] | None = None,
    step_callback: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """Create a standalone WAL-free portable library.db with optional folder pruning, scope trimming, and FTS5 check."""
    if cancel_check and cancel_check():
        raise ExportCancelledError("Proses ekspor dibatalkan.")
    if step_callback:
        step_callback("Menyalin snapshot library.db...")
    source_db.backup_to(dest_db_path, journal_mode="DELETE")

    if cancel_check and cancel_check():
        raise ExportCancelledError("Proses ekspor dibatalkan.")

    conn = sqlite3.connect(str(dest_db_path), timeout=30.0)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA synchronous = OFF;")
        conn.execute("PRAGMA temp_store = MEMORY;")

        # Strip Windows-specific absolute active_library_root so destination device resolves via relative paths
        conn.execute(
            """
            INSERT INTO settings (key, value, updated_at)
            VALUES ('active_library_root', '', datetime('now'))
            ON CONFLICT(key) DO UPDATE SET value = '', updated_at = datetime('now')
            """
        )

        did_prune = False
        if folder_prefix and exported_doc_ids is not None:
            did_prune = True
            if step_callback:
                step_callback("Menyesuaikan cakupan folder di database...")
            if exported_doc_ids:
                placeholders = ",".join("?" for _ in exported_doc_ids)
                conn.execute(
                    f"DELETE FROM documents WHERE id NOT IN ({placeholders})",
                    exported_doc_ids,
                )
            else:
                conn.execute("DELETE FROM documents")

            # Remove folders outside exported documents & their ancestors
            kept_folder_ids = {
                int(r["folder_id"])
                for r in conn.execute(
                    "SELECT DISTINCT folder_id FROM documents WHERE folder_id IS NOT NULL"
                ).fetchall()
            }
            all_folders = {
                int(r["id"]): (int(r["parent_id"]) if r["parent_id"] is not None else None)
                for r in conn.execute("SELECT id, parent_id FROM folders").fetchall()
            }
            ancestors_to_keep = set(kept_folder_ids)
            for fid in list(kept_folder_ids):
                cur = all_folders.get(fid)
                while cur is not None and cur not in ancestors_to_keep:
                    ancestors_to_keep.add(cur)
                    cur = all_folders.get(cur)

            if ancestors_to_keep:
                f_placeholders = ",".join("?" for _ in ancestors_to_keep)
                conn.execute(
                    f"DELETE FROM folders WHERE id NOT IN ({f_placeholders})",
                    list(ancestors_to_keep),
                )
            else:
                conn.execute("DELETE FROM folders")

            conn.execute("DELETE FROM reader_settings WHERE scope != 'global' AND document_id IS NULL")

        # Scope 1 ("db_only"): keep database, document metadata, folders, chapters, bookmarks, notes, history, settings;
        # strip heavy full-text chunks & raw OCR/extracted page text to minimize size while keeping indexing statuses.
        if export_scope == "db_only":
            did_prune = True
            if step_callback:
                step_callback("Meringkas teks indeks untuk cakupan db_only...")
            conn.execute("DELETE FROM content_chunks;")
            conn.execute("UPDATE pages SET extracted_text = '', ocr_text = '';")

        if cancel_check and cancel_check():
            raise ExportCancelledError("Proses ekspor dibatalkan.")

        rel_fixed = conn.execute(
            "UPDATE documents SET relative_path = replace(relative_path, '\\', '/') WHERE instr(relative_path, '\\') > 0"
        ).rowcount
        folder_fixed = conn.execute(
            "UPDATE folders SET relative_path = replace(relative_path, '\\', '/') WHERE instr(relative_path, '\\') > 0"
        ).rowcount
        if rel_fixed or folder_fixed:
            did_prune = True

        # Rebuild FTS5 indexes only if modified or out-of-sync (avoids minutes of redundant rebuild on huge DBs)
        if step_callback:
            step_callback("Memverifikasi indeks pencarian FTS5...")
        needs_fts_rebuild = did_prune
        if not needs_fts_rebuild:
            try:
                chunk_cnt = int(conn.execute("SELECT COUNT(*) AS c FROM content_chunks").fetchone()["c"])
                doc_cnt = int(conn.execute("SELECT COUNT(*) AS c FROM documents").fetchone()["c"])
                fts_cnt = int(
                    conn.execute("SELECT COUNT(*) AS c FROM content_chunks_fts_docsize").fetchone()["c"]
                )
                meta_fts_cnt = int(
                    conn.execute("SELECT COUNT(*) AS c FROM documents_metadata_fts_docsize").fetchone()["c"]
                )
                if chunk_cnt != fts_cnt or doc_cnt != meta_fts_cnt:
                    needs_fts_rebuild = True
                else:
                    conn.execute("INSERT INTO content_chunks_fts(content_chunks_fts) VALUES('integrity-check');")
                    conn.execute("INSERT INTO documents_metadata_fts(documents_metadata_fts) VALUES('integrity-check');")
            except sqlite3.Error:
                needs_fts_rebuild = True

        if needs_fts_rebuild:
            if step_callback:
                step_callback("Membangun ulang indeks FTS5...")
            conn.execute("INSERT INTO content_chunks_fts(content_chunks_fts) VALUES('rebuild');")
            conn.execute("INSERT INTO documents_metadata_fts(documents_metadata_fts) VALUES('rebuild');")

        content_fts_count = int(
            conn.execute("SELECT COUNT(*) AS c FROM content_chunks_fts").fetchone()["c"]
        )
        meta_fts_count = int(
            conn.execute("SELECT COUNT(*) AS c FROM documents_metadata_fts").fetchone()["c"]
        )
        schema_row = conn.execute("SELECT COALESCE(MAX(version), 0) AS ver FROM schema_version").fetchone()
        schema_ver = int(schema_row["ver"]) if schema_row else CURRENT_SCHEMA_VERSION

        # Gather migration & verification stats for header/library_info/manifest
        ocr_pages_count = int(
            conn.execute(
                "SELECT COUNT(*) AS c FROM pages WHERE ocr_status IN ('DONE', 'COMPLETED') OR TRIM(ocr_text) != ''"
            ).fetchone()["c"]
        )
        text_pages_count = int(
            conn.execute(
                "SELECT COUNT(*) AS c FROM pages WHERE TRIM(extracted_text) != ''"
            ).fetchone()["c"]
        )
        bookmark_count = int(conn.execute("SELECT COUNT(*) AS c FROM bookmarks").fetchone()["c"])
        note_count = int(conn.execute("SELECT COUNT(*) AS c FROM notes").fetchone()["c"])
        history_count = int(conn.execute("SELECT COUNT(*) AS c FROM reading_history").fetchone()["c"])
        folder_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT id, parent_id, folder_name, relative_path FROM folders ORDER BY relative_path ASC"
            ).fetchall()
        ]
        failed_doc_count = int(
            conn.execute(
                "SELECT COUNT(*) AS c FROM documents WHERE indexing_status IN ('FAILED', 'ERROR')"
            ).fetchone()["c"]
        )

        conn.commit()
        conn.execute("PRAGMA journal_mode = DELETE;")
        freelist_row = conn.execute("PRAGMA freelist_count;").fetchone()
        freelist_pages = int(freelist_row[0]) if freelist_row else 0
        if did_prune or freelist_pages > 256:
            if step_callback:
                step_callback("Memadatkan snapshot database (VACUUM)...")
            conn.execute("VACUUM;")
        conn.commit()

        return {
            "schema_version": schema_ver,
            "content_fts_count": content_fts_count,
            "metadata_fts_count": meta_fts_count,
            "ocr_pages_count": ocr_pages_count,
            "text_pages_count": text_pages_count,
            "bookmark_count": bookmark_count,
            "note_count": note_count,
            "history_count": history_count,
            "folder_count": len(folder_rows),
            "folders": folder_rows,
            "failed_document_count": failed_doc_count,
        }
    finally:
        conn.close()


def _select_export_rows(
    db: LibraryDatabase,
    folder_prefix: str = "",
    *,
    include_missing: bool = False,
) -> list[dict[str, Any]]:
    norm_prefix = _normalize_rel_posix(folder_prefix)
    missing_clause = "" if include_missing else "d.is_missing = 0 AND "
    missing_only_where = "" if include_missing else "WHERE d.is_missing = 0"
    with db.connect() as conn:
        if norm_prefix:
            rows = conn.execute(
                f"""
                SELECT d.id, d.title, COALESCE(d.author, 'Tidak Diketahui') AS author,
                       d.format, d.relative_path, COALESCE(f.relative_path, '') AS folder_path,
                       d.file_hash, d.file_size, d.indexing_status, d.ocr_status,
                       d.total_pages, d.extracted_pages, d.ocr_pages
                FROM documents d
                LEFT JOIN folders f ON f.id = d.folder_id
                WHERE {missing_clause}(
                    COALESCE(f.relative_path, '') = ?
                    OR COALESCE(f.relative_path, '') LIKE ?
                    OR d.relative_path LIKE ?
                  )
                ORDER BY d.relative_path ASC
                """,
                (norm_prefix, f"{norm_prefix}/%", f"{norm_prefix}/%"),
            ).fetchall()
        else:
            rows = conn.execute(
                f"""
                SELECT d.id, d.title, COALESCE(d.author, 'Tidak Diketahui') AS author,
                       d.format, d.relative_path, COALESCE(f.relative_path, '') AS folder_path,
                       d.file_hash, d.file_size, d.indexing_status, d.ocr_status,
                       d.total_pages, d.extracted_pages, d.ocr_pages
                FROM documents d
                LEFT JOIN folders f ON f.id = d.folder_id
                {missing_only_where}
                ORDER BY d.relative_path ASC
                """
            ).fetchall()
        return [dict(r) for r in rows]


def _build_metadata_documents(
    *,
    export_format: str,
    export_scope: str,
    folder_prefix: str,
    schema_version: int,
    exported_at: str,
    manifest_entries: list[dict[str, Any]],
    missing_sources: list[str],
    db_sha256: str,
    db_size_bytes: int,
    db_meta: dict[str, Any],
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    pdf_count = sum(1 for item in manifest_entries if item["format"] == "PDF")
    epub_count = sum(1 for item in manifest_entries if item["format"] == "EPUB")
    includes_files = export_scope == "full"
    includes_ocr_and_index = export_scope in ("full", "db_ocr_index")
    catalog_doc_bytes = sum(int(item["file_size"]) for item in manifest_entries)
    total_doc_bytes = catalog_doc_bytes if includes_files else 0

    uolbackup_header = {
        "magic": "UOLBACKUP",
        "format_version": PACKAGE_FORMAT_VERSION,
        "app_name": "UNIVERSAL OFFLINE LIBRARY",
        "app_version": APP_VERSION,
        "export_format": export_format,
        "export_scope": export_scope,
        "includes_files": includes_files,
        "includes_ocr_and_index": includes_ocr_and_index,
        "schema_version": schema_version,
        "db_sha256": db_sha256,
        "exported_at": exported_at,
        "source_platform": "windows",
        "android_compatible": True,
    }

    library_info = {
        "app_name": "UNIVERSAL OFFLINE LIBRARY",
        "app_version": APP_VERSION,
        "package_format_version": PACKAGE_FORMAT_VERSION,
        "schema_version": schema_version,
        "exported_at": exported_at,
        "export_format": export_format,
        "export_scope": export_scope,
        "includes_files": includes_files,
        "includes_ocr_and_index": includes_ocr_and_index,
        "folder_prefix": folder_prefix,
        "document_count": len(manifest_entries),
        "pdf_count": pdf_count,
        "epub_count": epub_count,
        "missing_source_count": len(missing_sources),
        "ocr_pages_count": db_meta.get("ocr_pages_count", 0),
        "text_pages_count": db_meta.get("text_pages_count", 0),
        "bookmark_count": db_meta.get("bookmark_count", 0),
        "note_count": db_meta.get("note_count", 0),
        "history_count": db_meta.get("history_count", 0),
        "folder_count": db_meta.get("folder_count", 0),
        "failed_document_count": db_meta.get("failed_document_count", 0),
        "total_documents_bytes": total_doc_bytes,
        "catalog_documents_bytes": catalog_doc_bytes,
        "database_size_bytes": db_size_bytes,
        "estimated_package_bytes": total_doc_bytes + db_size_bytes,
        "db_sha256": db_sha256,
        "compatibility": {
            "min_schema_version": 1,
            "target_schema_version": CURRENT_SCHEMA_VERSION,
            "fts5_included": includes_ocr_and_index,
            "fts5_tokenizer": "unicode61 remove_diacritics 2",
            "fts5_content_rows": db_meta.get("content_fts_count", 0),
            "fts5_metadata_rows": db_meta.get("metadata_fts_count", 0),
            "fts5_rebuild_supported": True,
            "android_compatible": True,
            "uses_relative_paths": True,
        },
    }
    manifest = {
        "package_format_version": PACKAGE_FORMAT_VERSION,
        "schema_version": schema_version,
        "exported_at": exported_at,
        "export_scope": export_scope,
        "includes_files": includes_files,
        "includes_ocr_and_index": includes_ocr_and_index,
        "folder_prefix": folder_prefix,
        "summary": {
            "total_documents": len(manifest_entries),
            "pdf_count": pdf_count,
            "epub_count": epub_count,
            "missing_source_count": len(missing_sources),
            "ocr_pages_count": db_meta.get("ocr_pages_count", 0),
            "text_pages_count": db_meta.get("text_pages_count", 0),
            "total_documents_bytes": total_doc_bytes,
        },
        "folders": db_meta.get("folders", []),
        "files": manifest_entries,
        "missing_sources": missing_sources,
    }
    return uolbackup_header, library_info, manifest


def _row_to_manifest_entry(
    row: dict[str, Any],
    *,
    rel_posix: str,
    file_hash: str,
    file_size: int,
    included_in_package: bool,
) -> dict[str, Any]:
    return {
        "document_id": row["id"],
        "title": row["title"],
        "author": row["author"],
        "format": row["format"],
        "file_name": rel_posix.rsplit("/", 1)[-1] if "/" in rel_posix else rel_posix,
        "relative_path": rel_posix,
        "folder_path": _normalize_rel_posix(str(row["folder_path"] or "")),
        "file_hash": file_hash,
        "file_size": file_size,
        "total_pages": int(row.get("total_pages") or 0),
        "extracted_pages": int(row.get("extracted_pages") or 0),
        "ocr_pages": int(row.get("ocr_pages") or 0),
        "indexing_status": row["indexing_status"],
        "ocr_status": row.get("ocr_status") or "NOT_NEEDED",
        "included_in_package": included_in_package,
        "status": "OK" if included_in_package else "METADATA_ONLY",
        "fts5_indexed": row["indexing_status"]
        in ("COMPLETED", "TEXT_AVAILABLE", "PARTIAL", "MIXED_CONTENT"),
    }


def export_library_package(
    db: LibraryDatabase,
    source_documents_root: str | Path,
    export_target_dir: str | Path,
    *,
    export_format: str = "folder",
    export_scope: str = "full",
    folder_prefix: str = "",
    zip_file_path: str | Path | None = None,
    cancel_check: Callable[[], bool] | None = None,
    progress_callback: Callable[[ExportProgress], None] | None = None,
) -> Path:
    """Export library DB, metadata, user annotations, FTS5/OCR indexes, and optional original files.

    - export_format="folder": creates <export_target_dir>/UniversalOfflineLibrary_Export/
    - export_format="zip": creates <zip_file_path> or <export_target_dir>/UniversalOfflineLibrary_Export.zip
    - export_format="uolbackup": creates <zip_file_path> or <export_target_dir>/UniversalOfflineLibrary_Backup.uolbackup
    - export_format="sqlite_db": creates a ready-to-mount WAL-free SQLite file <zip_file_path> or <export_target_dir>/UniversalOfflineLibrary_Android.db
    - export_scope="full" | "db_ocr_index" | "db_only"
    """
    fmt = export_format.lower().strip()
    if fmt not in ("folder", "zip", "uolbackup", "sqlite_db"):
        raise ValueError(f"Format ekspor tidak didukung: {export_format}")

    scope = export_scope.lower().strip()
    if scope not in VALID_EXPORT_SCOPES:
        raise ValueError(f"Cakupan ekspor tidak didukung: {export_scope}")

    if fmt == "sqlite_db" and scope == "full":
        scope = "db_ocr_index"

    includes_files = scope == "full" and fmt != "sqlite_db"
    src_root_str = str(source_documents_root or "").strip()
    if not src_root_str:
        src_root_str = db.get_setting("active_library_root", "")

    src_root: Path | None = Path(src_root_str) if src_root_str else None
    if includes_files:
        if not src_root_str:
            raise ValueError("Folder koleksi dokumen sumber belum ditentukan.")
        if not src_root or not src_root.is_dir():
            raise NotADirectoryError(f"Folder koleksi dokumen sumber tidak ditemukan: {src_root}")

    norm_prefix = _normalize_rel_posix(folder_prefix)
    started = time.monotonic()
    rows = _select_export_rows(db, norm_prefix, include_missing=not includes_files)

    # Pre-scan source files (when includes_files=True) or use DB rows directly (db_only / db_ocr_index / sqlite_db)
    valid_sources: list[tuple[dict[str, Any], Path | None, str, int]] = []
    missing_sources: list[str] = []
    total_bytes = 0
    for row in rows:
        rel_posix = _normalize_rel_posix(str(row["relative_path"]))
        if not _is_safe_relative_posix(rel_posix):
            missing_sources.append(rel_posix or str(row["relative_path"]))
            continue
        if includes_files and src_root is not None:
            src_file = src_root / Path(rel_posix)
            if not src_file.is_file() or not is_safe_subpath(src_root, src_file):
                missing_sources.append(rel_posix)
                continue
            fsize = src_file.stat().st_size
            total_bytes += fsize
            valid_sources.append((row, src_file, rel_posix, fsize))
        else:
            fsize = int(row.get("file_size") or 0)
            valid_sources.append((row, None, rel_posix, fsize))

    prog = ExportProgress(
        state="running",
        phase="preparing_db",
        export_format=fmt,
        export_scope=scope,
        folder_prefix=norm_prefix,
        total_files=len(valid_sources),
        processed_files=0,
        pdf_count=sum(1 for r, *_ in valid_sources if r["format"] == "PDF"),
        epub_count=sum(1 for r, *_ in valid_sources if r["format"] == "EPUB"),
        total_bytes=total_bytes,
        bytes_written=0,
        missing_source_files=list(missing_sources),
    )

    last_emit_ts = 0.0

    def emit(force: bool = True) -> None:
        nonlocal last_emit_ts
        now = time.monotonic()
        if not force and (now - last_emit_ts) < 0.25:
            return
        last_emit_ts = now
        prog.elapsed_seconds = round(now - started, 2)
        if prog.total_bytes > 0:
            prog.progress_percent = min(99, round((prog.bytes_written / prog.total_bytes) * 100))
        elif prog.total_files > 0:
            prog.progress_percent = min(99, round((prog.processed_files / prog.total_files) * 100))
        else:
            prog.progress_percent = 50
        if progress_callback:
            progress_callback(prog)

    def update_step(step_label: str) -> None:
        prog.current_file = step_label
        emit(force=True)

    emit(force=True)

    # Direct ready-to-mount SQLite .db export path (zero ZIP compression for instant Android open)
    if fmt == "sqlite_db":
        if zip_file_path is not None:
            final_db_path = Path(zip_file_path)
            target_parent = final_db_path.parent
        else:
            target_parent = Path(export_target_dir)
            final_db_path = target_parent / "UniversalOfflineLibrary_Android.db"
        target_parent.mkdir(parents=True, exist_ok=True)
        temp_db_path = target_parent / f".{final_db_path.name}.{uuid.uuid4().hex}.tmp"
        try:
            if cancel_check and cancel_check():
                raise ExportCancelledError("Proses ekspor dibatalkan sebelum dimulai.")

            exported_ids = [int(r["id"]) for r, *_ in valid_sources]
            _prepare_portable_snapshot_db(
                db,
                temp_db_path,
                exported_ids,
                norm_prefix,
                export_scope=scope,
                cancel_check=cancel_check,
                step_callback=update_step,
            )
            if cancel_check and cancel_check():
                raise ExportCancelledError("Proses ekspor dibatalkan saat finalisasi.")

            db_size = temp_db_path.stat().st_size
            prog.total_bytes = db_size
            prog.bytes_written = db_size
            prog.processed_files = len(valid_sources)
            prog.phase = "finalizing"
            prog.current_file = final_db_path.name
            emit(force=True)

            os.replace(temp_db_path, final_db_path)
            prog.state = "completed"
            prog.phase = "completed"
            prog.current_file = ""
            prog.progress_percent = 100
            prog.export_path = str(final_db_path)
            prog.elapsed_seconds = round(time.monotonic() - started, 2)
            if progress_callback:
                progress_callback(prog)
            return final_db_path
        except Exception as exc:
            if temp_db_path.exists():
                try:
                    temp_db_path.unlink()
                except OSError:
                    pass
            prog.state = "cancelled" if isinstance(exc, ExportCancelledError) else "error"
            prog.error = str(exc)
            if progress_callback:
                progress_callback(prog)
            raise

    # Archive export path (.zip or .uolbackup)
    if fmt in ("zip", "uolbackup"):
        default_archive_name = (
            "UniversalOfflineLibrary_Backup.uolbackup"
            if fmt == "uolbackup"
            else f"{ARCHIVE_ROOT_NAME}.zip"
        )
        if zip_file_path is not None:
            final_zip_path = Path(zip_file_path)
            target_parent = final_zip_path.parent
        else:
            target_parent = Path(export_target_dir)
            final_zip_path = target_parent / default_archive_name
        target_parent.mkdir(parents=True, exist_ok=True)
        temp_zip_path = target_parent / f".{final_zip_path.name}.{uuid.uuid4().hex}.tmp"
        staging_dir = Path(tempfile.mkdtemp(prefix="uol_export_stage_"))
        try:
            if cancel_check and cancel_check():
                raise ExportCancelledError("Proses ekspor dibatalkan sebelum dimulai.")

            staged_db = staging_dir / "library.db"
            exported_ids = [int(r["id"]) for r, *_ in valid_sources]
            db_meta = _prepare_portable_snapshot_db(
                db,
                staged_db,
                exported_ids,
                norm_prefix,
                export_scope=scope,
                cancel_check=cancel_check,
                step_callback=update_step,
            )
            update_step("Menghitung SHA-256 database...")
            db_sha256 = compute_sha256(staged_db)
            db_size = staged_db.stat().st_size
            if not includes_files:
                prog.total_bytes = db_size

            prog.phase = "packaging_zip"
            prog.current_file = "library.db"
            emit(force=True)

            manifest_entries: list[dict[str, Any]] = []
            with zipfile.ZipFile(
                temp_zip_path,
                mode="w",
                compression=zipfile.ZIP_DEFLATED,
                compresslevel=1,
                allowZip64=True,
            ) as zf:
                for sub_dir in ("documents", "images", "thumbnails"):
                    zf.writestr(f"{ARCHIVE_ROOT_NAME}/{sub_dir}/", b"")

                def on_db_bytes(delta: int) -> None:
                    if not includes_files:
                        prog.bytes_written += delta
                    emit(force=False)

                _write_file_to_zip_streaming(
                    zf,
                    staged_db,
                    f"{ARCHIVE_ROOT_NAME}/library.db",
                    compress_type=zipfile.ZIP_DEFLATED,
                    cancel_check=cancel_check,
                    on_bytes=on_db_bytes,
                )

                for row, src_file, rel_posix, fsize in valid_sources:
                    prog.current_file = rel_posix
                    emit(force=True)

                    if includes_files and src_file is not None:
                        def on_bytes(delta: int) -> None:
                            prog.bytes_written += delta
                            emit(force=False)

                        # PDF & EPUB are already zlib-compressed containers; storing avoids CPU bottleneck on multi-GB libraries
                        actual_hash, actual_size = _write_file_to_zip_streaming(
                            zf,
                            src_file,
                            f"{ARCHIVE_ROOT_NAME}/documents/{rel_posix}",
                            compress_type=zipfile.ZIP_STORED,
                            cancel_check=cancel_check,
                            on_bytes=on_bytes,
                        )
                        manifest_entries.append(
                            _row_to_manifest_entry(
                                row,
                                rel_posix=rel_posix,
                                file_hash=actual_hash,
                                file_size=actual_size,
                                included_in_package=True,
                            )
                        )
                    else:
                        manifest_entries.append(
                            _row_to_manifest_entry(
                                row,
                                rel_posix=rel_posix,
                                file_hash=str(row.get("file_hash") or ""),
                                file_size=fsize,
                                included_in_package=False,
                            )
                        )

                    prog.processed_files += 1
                    emit(force=True)

                exported_at = datetime.now(timezone.utc).isoformat()
                header_doc, library_info, manifest = _build_metadata_documents(
                    export_format=fmt,
                    export_scope=scope,
                    folder_prefix=norm_prefix,
                    schema_version=db_meta["schema_version"],
                    exported_at=exported_at,
                    manifest_entries=manifest_entries,
                    missing_sources=missing_sources,
                    db_sha256=db_sha256,
                    db_size_bytes=db_size,
                    db_meta=db_meta,
                )
                zf.writestr(
                    f"{ARCHIVE_ROOT_NAME}/uolbackup_header.json",
                    json.dumps(header_doc, indent=2, ensure_ascii=False),
                )
                zf.writestr(
                    f"{ARCHIVE_ROOT_NAME}/library_info.json",
                    json.dumps(library_info, indent=2, ensure_ascii=False),
                )
                zf.writestr(
                    f"{ARCHIVE_ROOT_NAME}/manifest.json",
                    json.dumps(manifest, indent=2, ensure_ascii=False),
                )

            if cancel_check and cancel_check():
                raise ExportCancelledError("Proses ekspor dibatalkan saat finalisasi.")

            prog.phase = "finalizing"
            emit()
            os.replace(temp_zip_path, final_zip_path)
            prog.state = "completed"
            prog.phase = "completed"
            prog.current_file = ""
            prog.progress_percent = 100
            prog.export_path = str(final_zip_path)
            prog.elapsed_seconds = round(time.monotonic() - started, 2)
            if progress_callback:
                progress_callback(prog)
            return final_zip_path
        except Exception as exc:
            if temp_zip_path.exists():
                try:
                    temp_zip_path.unlink()
                except OSError:
                    pass
            prog.state = "cancelled" if isinstance(exc, ExportCancelledError) else "error"
            prog.error = str(exc)
            if progress_callback:
                progress_callback(prog)
            raise
        finally:
            shutil.rmtree(staging_dir, ignore_errors=True)

    # Folder export path with atomic temp staging inside target directory
    target_base = Path(export_target_dir)
    target_base.mkdir(parents=True, exist_ok=True)
    final_package_dir = target_base / ARCHIVE_ROOT_NAME
    staging_package_dir = target_base / f".{ARCHIVE_ROOT_NAME}_tmp_{uuid.uuid4().hex}"

    try:
        staging_package_dir.mkdir(parents=True, exist_ok=True)
        (staging_package_dir / "documents").mkdir(parents=True, exist_ok=True)
        (staging_package_dir / "images").mkdir(parents=True, exist_ok=True)
        (staging_package_dir / "thumbnails").mkdir(parents=True, exist_ok=True)

        if cancel_check and cancel_check():
            raise ExportCancelledError("Proses ekspor dibatalkan sebelum dimulai.")

        staged_db = staging_package_dir / "library.db"
        exported_ids = [int(r["id"]) for r, *_ in valid_sources]
        db_meta = _prepare_portable_snapshot_db(
            db,
            staged_db,
            exported_ids,
            norm_prefix,
            export_scope=scope,
            cancel_check=cancel_check,
            step_callback=update_step,
        )
        update_step("Menghitung SHA-256 database...")
        db_sha256 = compute_sha256(staged_db)
        db_size = staged_db.stat().st_size
        if not includes_files:
            prog.total_bytes = db_size
            prog.bytes_written = db_size

        prog.phase = "copying"
        prog.current_file = ""
        emit(force=True)

        manifest_entries = []
        docs_dir = staging_package_dir / "documents"
        for row, src_file, rel_posix, fsize in valid_sources:
            prog.current_file = rel_posix
            emit(force=True)

            if includes_files and src_file is not None:
                dest_file = docs_dir / Path(rel_posix)

                def on_bytes(delta: int) -> None:
                    prog.bytes_written += delta
                    emit(force=False)

                actual_hash, actual_size = _copy_file_streaming_with_hash(
                    src_file,
                    dest_file,
                    cancel_check=cancel_check,
                    on_bytes=on_bytes,
                )
                manifest_entries.append(
                    _row_to_manifest_entry(
                        row,
                        rel_posix=rel_posix,
                        file_hash=actual_hash,
                        file_size=actual_size,
                        included_in_package=True,
                    )
                )
            else:
                manifest_entries.append(
                    _row_to_manifest_entry(
                        row,
                        rel_posix=rel_posix,
                        file_hash=str(row.get("file_hash") or ""),
                        file_size=fsize,
                        included_in_package=False,
                    )
                )

            prog.processed_files += 1
            emit(force=True)

        exported_at = datetime.now(timezone.utc).isoformat()
        header_doc, library_info, manifest = _build_metadata_documents(
            export_format="folder",
            export_scope=scope,
            folder_prefix=norm_prefix,
            schema_version=db_meta["schema_version"],
            exported_at=exported_at,
            manifest_entries=manifest_entries,
            missing_sources=missing_sources,
            db_sha256=db_sha256,
            db_size_bytes=db_size,
            db_meta=db_meta,
        )
        (staging_package_dir / "uolbackup_header.json").write_text(
            json.dumps(header_doc, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        (staging_package_dir / "library_info.json").write_text(
            json.dumps(library_info, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        (staging_package_dir / "manifest.json").write_text(
            json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8"
        )

        if cancel_check and cancel_check():
            raise ExportCancelledError("Proses ekspor dibatalkan saat finalisasi.")

        prog.phase = "finalizing"
        emit()

        backup_old_dir: Path | None = None
        if final_package_dir.exists():
            backup_old_dir = target_base / f".{ARCHIVE_ROOT_NAME}_old_{uuid.uuid4().hex}"
            os.replace(final_package_dir, backup_old_dir)
        try:
            os.replace(staging_package_dir, final_package_dir)
        except Exception:
            if backup_old_dir and backup_old_dir.exists() and not final_package_dir.exists():
                os.replace(backup_old_dir, final_package_dir)
            raise
        if backup_old_dir and backup_old_dir.exists():
            shutil.rmtree(backup_old_dir, ignore_errors=True)

        prog.state = "completed"
        prog.phase = "completed"
        prog.current_file = ""
        prog.progress_percent = 100
        prog.export_path = str(final_package_dir)
        prog.elapsed_seconds = round(time.monotonic() - started, 2)
        if progress_callback:
            progress_callback(prog)
        return final_package_dir
    except Exception as exc:
        if staging_package_dir.exists():
            shutil.rmtree(staging_package_dir, ignore_errors=True)
        prog.state = "cancelled" if isinstance(exc, ExportCancelledError) else "error"
        prog.error = str(exc)
        if progress_callback:
            progress_callback(prog)
        raise


class LibraryExporter:
    """Async background coordinator with cooperative cancellation and progress polling."""

    def __init__(self, db: LibraryDatabase) -> None:
        self.db = db
        self._lock = threading.Lock()
        self._cancel_requested = False
        self._thread: threading.Thread | None = None
        self._progress = ExportProgress()

    def get_progress(self) -> ExportProgress:
        with self._lock:
            return ExportProgress(**asdict(self._progress))

    def request_cancel(self) -> ExportProgress:
        with self._lock:
            self._cancel_requested = True
            return ExportProgress(**asdict(self._progress))

    def start_async(
        self,
        source_documents_root: str | Path,
        export_target_dir: str | Path,
        *,
        export_format: str = "folder",
        export_scope: str = "full",
        folder_prefix: str = "",
        zip_file_path: str | Path | None = None,
    ) -> ExportProgress:
        with self._lock:
            if self._thread and self._thread.is_alive():
                return ExportProgress(**asdict(self._progress))
            self._cancel_requested = False
            self._progress = ExportProgress(
                state="running",
                phase="preparing_db",
                export_format=export_format,
                export_scope=export_scope,
                folder_prefix=_normalize_rel_posix(folder_prefix),
            )

        def on_progress(snap: ExportProgress) -> None:
            with self._lock:
                self._progress = ExportProgress(**asdict(snap))

        def is_cancelled() -> bool:
            with self._lock:
                return self._cancel_requested

        def runner() -> None:
            try:
                export_library_package(
                    self.db,
                    source_documents_root,
                    export_target_dir,
                    export_format=export_format,
                    export_scope=export_scope,
                    folder_prefix=folder_prefix,
                    zip_file_path=zip_file_path,
                    cancel_check=is_cancelled,
                    progress_callback=on_progress,
                )
            except ExportCancelledError as exc:
                with self._lock:
                    self._progress.state = "cancelled"
                    self._progress.error = str(exc)
            except Exception as exc:
                with self._lock:
                    self._progress.state = "error"
                    self._progress.error = str(exc)

        self._thread = threading.Thread(target=runner, name="uol-exporter", daemon=True)
        self._thread.start()
        return self.get_progress()
