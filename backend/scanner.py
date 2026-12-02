"""Recursive folder scanner with streaming SHA-256 hashing, symlink protection, and diff detection."""
from __future__ import annotations

import hashlib
import logging
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

from database import LibraryDatabase
from models.schemas import DocumentFormat, ScanDiffReport, ScannedFile

logger = logging.getLogger("uol.scanner")

SUPPORTED_EXTENSIONS = {
    ".pdf": DocumentFormat.PDF,
    ".epub": DocumentFormat.EPUB,
}


def compute_sha256(file_path: Path, chunk_size: int = 1024 * 1024) -> str:
    """Compute SHA-256 hash in streaming 1 MB chunks to keep RAM usage constant."""
    digest = hashlib.sha256()
    with file_path.open("rb") as handle:
        while chunk := handle.read(chunk_size):
            digest.update(chunk)
    return digest.hexdigest()


def is_safe_subpath(root: Path, target: Path) -> bool:
    """Prevent symlink/junction escapes or path traversal outside the selected folder."""
    try:
        if target.is_symlink():
            return False
        resolved_root = root.resolve(strict=True)
        resolved_target = target.resolve(strict=True)
        resolved_target.relative_to(resolved_root)
        return True
    except (OSError, ValueError):
        return False


def scan_library_folder(
    root_folder: str | Path,
    symlink_counter: list[int] | None = None,
) -> Iterator[ScannedFile]:
    """Recursively yield supported PDF and EPUB documents preserving nested folder paths."""
    root = Path(root_folder)
    if not root.exists() or not root.is_dir():
        raise NotADirectoryError(f"Folder perpustakaan tidak ditemukan: {root}")
    if root.is_symlink():
        raise PermissionError(f"Folder utama tidak boleh berupa symbolic link: {root}")

    seen_hashes: dict[str, str] = {}

    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        current_dir = Path(dirpath)
        # Filter out symlinked/junction directories explicitly
        safe_dirnames: list[str] = []
        for dname in sorted(dirnames):
            candidate_dir = current_dir / dname
            if candidate_dir.is_symlink() or not is_safe_subpath(root, candidate_dir):
                logger.warning("Melewati folder symlink/di luar batas: %s", candidate_dir)
                if symlink_counter is not None:
                    symlink_counter[0] += 1
                continue
            safe_dirnames.append(dname)
        dirnames[:] = safe_dirnames

        for filename in sorted(filenames):
            ext = Path(filename).suffix.lower()
            if ext not in SUPPORTED_EXTENSIONS:
                continue
            full_path = current_dir / filename
            if full_path.is_symlink() or not is_safe_subpath(root, full_path):
                logger.warning("Melewati file symlink/di luar batas: %s", full_path)
                if symlink_counter is not None:
                    symlink_counter[0] += 1
                continue

            try:
                stat = full_path.stat()
                rel_path = full_path.relative_to(root).as_posix()
                folder_rel = current_dir.relative_to(root).as_posix()
                if folder_rel == ".":
                    folder_rel = ""
                modified_iso = datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat()
                file_hash = compute_sha256(full_path)

                is_duplicate = file_hash in seen_hashes
                duplicate_of = seen_hashes.get(file_hash)
                if not is_duplicate:
                    seen_hashes[file_hash] = rel_path

                yield ScannedFile(
                    absolute_path=str(full_path),
                    relative_path=rel_path,
                    folder_relative_path=folder_rel,
                    file_name=filename,
                    format=SUPPORTED_EXTENSIONS[ext],
                    file_size=stat.st_size,
                    file_hash=file_hash,
                    modified_at=modified_iso,
                    is_duplicate=is_duplicate,
                    duplicate_of_path=duplicate_of,
                )
            except PermissionError:
                logger.warning("Izin ditolak saat membaca berkas: %s", full_path)
            except OSError as exc:
                logger.warning("Kesalahan sistem saat membaca %s: %s", full_path, exc)


def scan_and_diff(root_folder: str | Path, db: LibraryDatabase) -> ScanDiffReport:
    """Scan folder and classify files into new, changed, unchanged, duplicate, and missing."""
    symlink_counter = [0]
    scanned_files = list(scan_library_folder(root_folder, symlink_counter=symlink_counter))
    seen_paths = {item.relative_path for item in scanned_files}

    report = ScanDiffReport(
        root_folder=str(Path(root_folder).resolve()),
        total_files=len(scanned_files),
        total_pdf=sum(1 for f in scanned_files if f.format == DocumentFormat.PDF),
        total_epub=sum(1 for f in scanned_files if f.format == DocumentFormat.EPUB),
        skipped_symlinks=symlink_counter[0],
    )

    with db.connect() as conn:
        rows = conn.execute(
            """
            SELECT relative_path, file_hash, file_size, modified_at, indexing_status, job_status
            FROM documents
            WHERE is_missing = 0
            """
        ).fetchall()
        existing_by_path = {row["relative_path"]: dict(row) for row in rows}

    for item in scanned_files:
        if item.is_duplicate:
            report.duplicate_files.append(item)
        existing = existing_by_path.get(item.relative_path)
        if existing is None:
            report.new_files.append(item)
        elif (
            existing["file_hash"] != item.file_hash
            or existing["file_size"] != item.file_size
            or existing["job_status"] in ("QUEUED", "PROCESSING", "FAILED")
        ):
            report.changed_files.append(item)
        else:
            report.unchanged_files.append(item)

    for rel_path in existing_by_path:
        if rel_path not in seen_paths:
            report.missing_paths.append(rel_path)

    return report
