"""Package validator and safe importer with path-traversal protection."""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

from database import CURRENT_SCHEMA_VERSION
from scanner import compute_sha256


@dataclass(slots=True)
class ImportValidationReport:
    is_valid: bool
    package_format_version: str | None
    schema_version: int | None
    total_manifest_files: int
    verified_files: int
    missing_files: list[str] = field(default_factory=list)
    hash_mismatches: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)


def _is_safe_relative_path(rel_path: str) -> bool:
    candidate = Path(rel_path)
    if candidate.is_absolute():
        return False
    return ".." not in candidate.parts


def validate_library_package(package_dir: str | Path, verify_hashes: bool = True) -> ImportValidationReport:
    root = Path(package_dir)
    errors: list[str] = []

    db_file = root / "library.db"
    info_file = root / "library_info.json"
    manifest_file = root / "manifest.json"
    docs_dir = root / "documents"

    for required, label in (
        (db_file, "library.db"),
        (info_file, "library_info.json"),
        (manifest_file, "manifest.json"),
        (docs_dir, "documents/"),
    ):
        if not required.exists():
            errors.append(f"Komponen paket tidak ditemukan: {label}")

    if errors:
        return ImportValidationReport(
            is_valid=False,
            package_format_version=None,
            schema_version=None,
            total_manifest_files=0,
            verified_files=0,
            errors=errors,
        )

    info = json.loads(info_file.read_text(encoding="utf-8"))
    manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
    schema_ver = int(info.get("schema_version", 0))
    if schema_ver > CURRENT_SCHEMA_VERSION:
        errors.append(
            f"Versi database paket ({schema_ver}) lebih baru daripada aplikasi ({CURRENT_SCHEMA_VERSION})."
        )

    files = manifest.get("files", [])
    missing: list[str] = []
    mismatches: list[str] = []
    verified = 0

    for entry in files:
        rel_path = str(entry.get("relative_path", ""))
        if not _is_safe_relative_path(rel_path):
            errors.append(f"Path tidak aman terdeteksi (path traversal): {rel_path}")
            continue
        target = (docs_dir / rel_path).resolve()
        if not str(target).startswith(str(docs_dir.resolve())):
            errors.append(f"Path di luar direktori documents/: {rel_path}")
            continue
        if not target.exists():
            missing.append(rel_path)
            continue
        if verify_hashes and compute_sha256(target) != entry.get("file_hash"):
            mismatches.append(rel_path)
            continue
        verified += 1

    is_valid = len(errors) == 0 and len(missing) == 0 and len(mismatches) == 0
    return ImportValidationReport(
        is_valid=is_valid,
        package_format_version=str(info.get("package_format_version")),
        schema_version=schema_ver,
        total_manifest_files=len(files),
        verified_files=verified,
        missing_files=missing,
        hash_mismatches=mismatches,
        errors=errors,
    )
