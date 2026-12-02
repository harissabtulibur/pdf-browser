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

PACKAGE_FORMAT_VERSION = "1.0.0"
APP_VERSION = "1.0.0"
CHUNK_SIZE = 256 * 1024  # 256 KB streaming chunks for low RAM usage
ARCHIVE_ROOT_NAME = "UniversalOfflineLibrary_Export"


class ExportCancelledError(RuntimeError):
    """Raised when an active export job is cancelled by the user."""


@dataclass(slots=True)
class ExportProgress:
    state: str = "idle"  # idle | running | completed | cancelled | error
    phase: str = "idle"  # idle | preparing_db | copying | packaging_zip | finalizing | completed
    export_format: str = "folder"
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
    cancel_check: Callable[[], bool] | None = None,
    on_bytes: Callable[[int], None] | None = None,
) -> tuple[str, int]:
    """Stream a file from disk into a ZipFile archive in bounded chunks with SHA-256 verification."""
    stat = src_file.stat()
    zinfo = zipfile.ZipInfo.from_file(src_file, arcname=arcname)
    zinfo.compress_type = zipfile.ZIP_DEFLATED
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
) -> dict[str, Any]:
    """Create a standalone WAL-free portable library.db with optional folder pruning and FTS5 check."""
    source_db.backup_to(dest_db_path, journal_mode="DELETE")

    conn = sqlite3.connect(str(dest_db_path), timeout=30.0)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys = ON;")

        # Strip Windows-specific absolute active_library_root so destination device resolves via relative paths
        conn.execute(
            """
            INSERT INTO settings (key, value, updated_at)
            VALUES ('active_library_root', '', datetime('now'))
            ON CONFLICT(key) DO UPDATE SET value = '', updated_at = datetime('now')
            """
        )

        if folder_prefix and exported_doc_ids is not None:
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

            # Remove document-scoped reader_settings whose documents were pruned (ON DELETE CASCADE already helps)
            conn.execute("DELETE FROM reader_settings WHERE scope != 'global' AND document_id IS NULL")

        # Rebuild FTS5 indexes cleanly so snapshots are guaranteed in-sync & Android-ready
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

        conn.commit()
        conn.execute("PRAGMA journal_mode = DELETE;")
        conn.execute("VACUUM;")
        conn.commit()

        return {
            "schema_version": schema_ver,
            "content_fts_count": content_fts_count,
            "metadata_fts_count": meta_fts_count,
        }
    finally:
        conn.close()


def _select_export_rows(
    db: LibraryDatabase,
    folder_prefix: str = "",
) -> list[dict[str, Any]]:
    norm_prefix = _normalize_rel_posix(folder_prefix)
    with db.connect() as conn:
        if norm_prefix:
            rows = conn.execute(
                """
                SELECT d.id, d.title, COALESCE(d.author, 'Tidak Diketahui') AS author,
                       d.format, d.relative_path, COALESCE(f.relative_path, '') AS folder_path,
                       d.file_hash, d.file_size, d.indexing_status
                FROM documents d
                LEFT JOIN folders f ON f.id = d.folder_id
                WHERE d.is_missing = 0
                  AND (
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
                """
                SELECT d.id, d.title, COALESCE(d.author, 'Tidak Diketahui') AS author,
                       d.format, d.relative_path, COALESCE(f.relative_path, '') AS folder_path,
                       d.file_hash, d.file_size, d.indexing_status
                FROM documents d
                LEFT JOIN folders f ON f.id = d.folder_id
                WHERE d.is_missing = 0
                ORDER BY d.relative_path ASC
                """
            ).fetchall()
        return [dict(r) for r in rows]


def _build_metadata_documents(
    *,
    export_format: str,
    folder_prefix: str,
    schema_version: int,
    exported_at: str,
    manifest_entries: list[dict[str, Any]],
    missing_sources: list[str],
    db_sha256: str,
    db_size_bytes: int,
    fts_counts: dict[str, int],
) -> tuple[dict[str, Any], dict[str, Any]]:
    pdf_count = sum(1 for item in manifest_entries if item["format"] == "PDF")
    epub_count = sum(1 for item in manifest_entries if item["format"] == "EPUB")
    total_doc_bytes = sum(int(item["file_size"]) for item in manifest_entries)

    library_info = {
        "app_name": "UNIVERSAL OFFLINE LIBRARY",
        "app_version": APP_VERSION,
        "package_format_version": PACKAGE_FORMAT_VERSION,
        "schema_version": schema_version,
        "exported_at": exported_at,
        "export_format": export_format,
        "folder_prefix": folder_prefix,
        "document_count": len(manifest_entries),
        "pdf_count": pdf_count,
        "epub_count": epub_count,
        "missing_source_count": len(missing_sources),
        "total_documents_bytes": total_doc_bytes,
        "database_size_bytes": db_size_bytes,
        "estimated_package_bytes": total_doc_bytes + db_size_bytes,
        "db_sha256": db_sha256,
        "compatibility": {
            "min_schema_version": 1,
            "target_schema_version": CURRENT_SCHEMA_VERSION,
            "fts5_included": True,
            "fts5_tokenizer": "unicode61 remove_diacritics 2",
            "fts5_content_rows": fts_counts.get("content_fts_count", 0),
            "fts5_metadata_rows": fts_counts.get("metadata_fts_count", 0),
            "fts5_rebuild_supported": True,
            "android_compatible": True,
            "uses_relative_paths": True,
        },
    }
    manifest = {
        "package_format_version": PACKAGE_FORMAT_VERSION,
        "schema_version": schema_version,
        "exported_at": exported_at,
        "folder_prefix": folder_prefix,
        "summary": {
            "total_documents": len(manifest_entries),
            "pdf_count": pdf_count,
            "epub_count": epub_count,
            "missing_source_count": len(missing_sources),
            "total_documents_bytes": total_doc_bytes,
        },
        "files": manifest_entries,
        "missing_sources": missing_sources,
    }
    return library_info, manifest


def export_library_package(
    db: LibraryDatabase,
    source_documents_root: str | Path,
    export_target_dir: str | Path,
    *,
    export_format: str = "folder",
    folder_prefix: str = "",
    zip_file_path: str | Path | None = None,
    cancel_check: Callable[[], bool] | None = None,
    progress_callback: Callable[[ExportProgress], None] | None = None,
) -> Path:
    """Export library DB, metadata, user annotations, FTS5 indexes, and original files to folder or ZIP.

    - export_format="folder": creates <export_target_dir>/UniversalOfflineLibrary_Export/
    - export_format="zip": creates <zip_file_path> or <export_target_dir>/UniversalOfflineLibrary_Export.zip
    """
    fmt = export_format.lower().strip()
    if fmt not in ("folder", "zip"):
        raise ValueError(f"Format ekspor tidak didukung: {export_format}")

    src_root_str = str(source_documents_root or "").strip()
    if not src_root_str:
        src_root_str = db.get_setting("active_library_root", "")
    if not src_root_str:
        raise ValueError("Folder koleksi dokumen sumber belum ditentukan.")
    src_root = Path(src_root_str)
    if not src_root.is_dir():
        raise NotADirectoryError(f"Folder koleksi dokumen sumber tidak ditemukan: {src_root}")

    norm_prefix = _normalize_rel_posix(folder_prefix)
    started = time.monotonic()
    rows = _select_export_rows(db, norm_prefix)

    # Pre-scan source files for accurate totals
    valid_sources: list[tuple[dict[str, Any], Path, str, int]] = []
    missing_sources: list[str] = []
    total_bytes = 0
    for row in rows:
        rel_posix = _normalize_rel_posix(str(row["relative_path"]))
        if not _is_safe_relative_posix(rel_posix):
            missing_sources.append(rel_posix or str(row["relative_path"]))
            continue
        src_file = src_root / Path(rel_posix)
        if not src_file.is_file() or not is_safe_subpath(src_root, src_file):
            missing_sources.append(rel_posix)
            continue
        fsize = src_file.stat().st_size
        total_bytes += fsize
        valid_sources.append((row, src_file, rel_posix, fsize))

    prog = ExportProgress(
        state="running",
        phase="preparing_db",
        export_format=fmt,
        folder_prefix=norm_prefix,
        total_files=len(valid_sources),
        processed_files=0,
        pdf_count=sum(1 for r, *_ in valid_sources if r["format"] == "PDF"),
        epub_count=sum(1 for r, *_ in valid_sources if r["format"] == "EPUB"),
        total_bytes=total_bytes,
        bytes_written=0,
        missing_source_files=list(missing_sources),
    )

    def emit() -> None:
        prog.elapsed_seconds = round(time.monotonic() - started, 2)
        if prog.total_bytes > 0:
            prog.progress_percent = min(99, round((prog.bytes_written / prog.total_bytes) * 100))
        elif prog.total_files > 0:
            prog.progress_percent = min(99, round((prog.processed_files / prog.total_files) * 100))
        else:
            prog.progress_percent = 50
        if progress_callback:
            progress_callback(prog)

    emit()

    # Check destination writability upfront
    if fmt == "zip":
        if zip_file_path is not None:
            final_zip_path = Path(zip_file_path)
            target_parent = final_zip_path.parent
        else:
            target_parent = Path(export_target_dir)
            final_zip_path = target_parent / f"{ARCHIVE_ROOT_NAME}.zip"
        target_parent.mkdir(parents=True, exist_ok=True)
        temp_zip_path = target_parent / f".{final_zip_path.name}.{uuid.uuid4().hex}.tmp"
        staging_dir = Path(tempfile.mkdtemp(prefix="uol_export_stage_"))
        try:
            if cancel_check and cancel_check():
                raise ExportCancelledError("Proses ekspor dibatalkan sebelum dimulai.")

            staged_db = staging_dir / "library.db"
            exported_ids = [int(r["id"]) for r, *_ in valid_sources]
            db_meta = _prepare_portable_snapshot_db(db, staged_db, exported_ids, norm_prefix)
            db_sha256 = compute_sha256(staged_db)
            db_size = staged_db.stat().st_size

            prog.phase = "packaging_zip"
            emit()

            manifest_entries: list[dict[str, Any]] = []
            with zipfile.ZipFile(
                temp_zip_path,
                mode="w",
                compression=zipfile.ZIP_DEFLATED,
                compresslevel=6,
                allowZip64=True,
            ) as zf:
                # Create explicit directory markers for empty supporting directories
                for sub_dir in ("documents", "images", "thumbnails"):
                    zf.writestr(f"{ARCHIVE_ROOT_NAME}/{sub_dir}/", b"")

                zf.write(staged_db, arcname=f"{ARCHIVE_ROOT_NAME}/library.db")

                for row, src_file, rel_posix, _fsize in valid_sources:
                    prog.current_file = rel_posix
                    emit()

                    def on_bytes(delta: int) -> None:
                        prog.bytes_written += delta

                    actual_hash, actual_size = _write_file_to_zip_streaming(
                        zf,
                        src_file,
                        f"{ARCHIVE_ROOT_NAME}/documents/{rel_posix}",
                        cancel_check=cancel_check,
                        on_bytes=on_bytes,
                    )
                    prog.processed_files += 1
                    manifest_entries.append(
                        {
                            "document_id": row["id"],
                            "title": row["title"],
                            "author": row["author"],
                            "format": row["format"],
                            "relative_path": rel_posix,
                            "folder_path": _normalize_rel_posix(str(row["folder_path"] or "")),
                            "file_hash": actual_hash,
                            "file_size": actual_size,
                            "indexing_status": row["indexing_status"],
                            "status": "OK",
                            "fts5_indexed": row["indexing_status"]
                            in ("COMPLETED", "TEXT_AVAILABLE", "PARTIAL", "MIXED_CONTENT"),
                        }
                    )
                    emit()

                exported_at = datetime.now(timezone.utc).isoformat()
                library_info, manifest = _build_metadata_documents(
                    export_format="zip",
                    folder_prefix=norm_prefix,
                    schema_version=db_meta["schema_version"],
                    exported_at=exported_at,
                    manifest_entries=manifest_entries,
                    missing_sources=missing_sources,
                    db_sha256=db_sha256,
                    db_size_bytes=db_size,
                    fts_counts=db_meta,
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
        db_meta = _prepare_portable_snapshot_db(db, staged_db, exported_ids, norm_prefix)
        db_sha256 = compute_sha256(staged_db)
        db_size = staged_db.stat().st_size

        prog.phase = "copying"
        emit()

        manifest_entries = []
        docs_dir = staging_package_dir / "documents"
        for row, src_file, rel_posix, _fsize in valid_sources:
            prog.current_file = rel_posix
            emit()

            dest_file = docs_dir / Path(rel_posix)

            def on_bytes(delta: int) -> None:
                prog.bytes_written += delta

            actual_hash, actual_size = _copy_file_streaming_with_hash(
                src_file,
                dest_file,
                cancel_check=cancel_check,
                on_bytes=on_bytes,
            )
            prog.processed_files += 1
            manifest_entries.append(
                {
                    "document_id": row["id"],
                    "title": row["title"],
                    "author": row["author"],
                    "format": row["format"],
                    "relative_path": rel_posix,
                    "folder_path": _normalize_rel_posix(str(row["folder_path"] or "")),
                    "file_hash": actual_hash,
                    "file_size": actual_size,
                    "indexing_status": row["indexing_status"],
                    "status": "OK",
                    "fts5_indexed": row["indexing_status"]
                    in ("COMPLETED", "TEXT_AVAILABLE", "PARTIAL", "MIXED_CONTENT"),
                }
            )
            emit()

        exported_at = datetime.now(timezone.utc).isoformat()
        library_info, manifest = _build_metadata_documents(
            export_format="folder",
            folder_prefix=norm_prefix,
            schema_version=db_meta["schema_version"],
            exported_at=exported_at,
            manifest_entries=manifest_entries,
            missing_sources=missing_sources,
            db_sha256=db_sha256,
            db_size_bytes=db_size,
            fts_counts=db_meta,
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
