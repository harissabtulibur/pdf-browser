"""Package validator and safe staged importer (Folder & ZIP) with rollback protection."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import stat
import tempfile
import threading
import time
import zipfile
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Callable

from database import CURRENT_SCHEMA_VERSION, LibraryDatabase
from scanner import compute_sha256

CHUNK_SIZE = 256 * 1024
MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 64 * 1024 * 1024 * 1024  # 64 GiB safety guard
REQUIRED_DB_TABLES = {
    "schema_version",
    "folders",
    "documents",
    "chapters",
    "pages",
    "content_chunks",
    "bookmarks",
    "notes",
    "reading_history",
    "settings",
}


class ImportCancelledError(RuntimeError):
    """Raised when an active import job is cancelled by the user."""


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
    source_type: str = "folder"  # folder | zip | uolbackup
    source_path: str = ""
    exported_at: str | None = None
    export_scope: str = "full"  # full | db_ocr_index | db_only
    includes_files: bool = True
    includes_ocr_and_index: bool = True
    ocr_pages_count: int = 0
    text_pages_count: int = 0
    pdf_count: int = 0
    epub_count: int = 0
    corrupt_files: list[str] = field(default_factory=list)
    duplicate_count: int = 0
    duplicate_files: list[str] = field(default_factory=list)
    new_count: int = 0
    estimated_size_bytes: int = 0
    db_valid: bool = False
    fts5_compatible: bool = False
    fts5_needs_rebuild: bool = False
    warnings: list[str] = field(default_factory=list)
    compatibility_notes: list[str] = field(default_factory=list)


@dataclass(slots=True)
class ImportProgress:
    state: str = "idle"  # idle | validating | staging | verifying_db | applying | completed | cancelled | error
    mode: str = "new_library"  # new_library | merge
    total_files: int = 0
    processed_files: int = 0
    imported_documents: int = 0
    skipped_duplicates: int = 0
    renamed_conflicts: int = 0
    current_file: str = ""
    progress_percent: int = 0
    elapsed_seconds: float = 0.0
    target_documents_dir: str = ""
    backup_db_path: str = ""
    fts5_rebuilt: bool = False
    error: str | None = None
    warnings: list[str] = field(default_factory=list)


def _is_safe_relative_path(rel_path: str) -> bool:
    raw = str(rel_path or "").strip()
    if not raw:
        return False
    if raw.startswith("/") or raw.startswith("\\"):
        return False
    if len(raw) >= 2 and raw[1] == ":":
        return False
    normalized = raw.replace("\\", "/")
    parts = [p for p in normalized.split("/") if p]
    if not parts:
        return False
    return all(part not in (".", "..") for part in parts)


def _normalize_zip_entry_name(name: str) -> str:
    return name.replace("\\", "/").lstrip("/")


def _detect_zip_root_prefix(names: list[str]) -> str:
    """Detect whether ZIP entries live under UniversalOfflineLibrary_Export/ or at archive root."""
    clean_names = [_normalize_zip_entry_name(n) for n in names if n and not n.endswith("/")]
    for candidate in clean_names:
        if candidate == "library.db" or candidate == "manifest.json":
            return ""
    top_dirs = {c.split("/", 1)[0] for c in clean_names if "/" in c}
    if len(top_dirs) == 1:
        only_top = next(iter(top_dirs))
        if f"{only_top}/manifest.json" in clean_names or f"{only_top}/library.db" in clean_names:
            return f"{only_top}/"
    return "UniversalOfflineLibrary_Export/" if any(
        c.startswith("UniversalOfflineLibrary_Export/") for c in clean_names
    ) else ""


def _resolve_folder_package_root(package_dir: Path) -> Path:
    if (package_dir / "manifest.json").exists() or (package_dir / "library.db").exists():
        return package_dir
    nested = package_dir / "UniversalOfflineLibrary_Export"
    if nested.is_dir():
        return nested
    return package_dir


def _inspect_sqlite_db(
    db_file: Path,
    expected_db_sha256: str | None = None,
) -> dict[str, Any]:
    """Validate SQLite integrity, core tables, schema version, and FTS5 status on an isolated file."""
    result: dict[str, Any] = {
        "db_valid": False,
        "schema_version": None,
        "fts5_compatible": False,
        "fts5_needs_rebuild": False,
        "doc_count": 0,
        "ocr_pages_count": 0,
        "text_pages_count": 0,
        "errors": [],
        "warnings": [],
    }
    if not db_file.is_file() or db_file.stat().st_size == 0:
        result["errors"].append("Berkas library.db kosong atau tidak ditemukan.")
        return result

    if expected_db_sha256:
        actual_db_sha = compute_sha256(db_file)
        if actual_db_sha != expected_db_sha256:
            result["errors"].append(
                "Hash SHA-256 library.db tidak cocok dengan library_info.json (kemungkinan rusak/dimodifikasi)."
            )
            return result

    try:
        conn = sqlite3.connect(str(db_file), timeout=10.0)
        conn.row_factory = sqlite3.Row
    except sqlite3.Error as exc:
        result["errors"].append(f"Gagal membuka library.db sebagai SQLite: {exc}")
        return result

    try:
        qc = conn.execute("PRAGMA quick_check(1);").fetchone()
        if not qc or str(qc[0]).lower() != "ok":
            result["errors"].append("Pemeriksaan integritas SQLite (PRAGMA quick_check) gagal.")
            return result

        tables = {
            str(r["name"])
            for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        missing_tables = sorted(REQUIRED_DB_TABLES - tables)
        if missing_tables:
            result["errors"].append(
                f"Struktur tabel library.db tidak lengkap: {', '.join(missing_tables)}."
            )
            return result

        ver_row = conn.execute("SELECT COALESCE(MAX(version), 0) AS ver FROM schema_version").fetchone()
        schema_ver = int(ver_row["ver"]) if ver_row else 0
        result["schema_version"] = schema_ver
        if schema_ver <= 0:
            result["errors"].append("Tabel schema_version pada paket tidak valid.")
            return result
        if schema_ver > CURRENT_SCHEMA_VERSION:
            result["errors"].append(
                f"Versi database paket (v{schema_ver}) lebih baru daripada aplikasi (v{CURRENT_SCHEMA_VERSION})."
            )
            return result

        result["doc_count"] = int(conn.execute("SELECT COUNT(*) AS c FROM documents").fetchone()["c"])
        result["ocr_pages_count"] = int(
            conn.execute(
                "SELECT COUNT(*) AS c FROM pages WHERE ocr_status IN ('DONE', 'COMPLETED') OR TRIM(ocr_text) != ''"
            ).fetchone()["c"]
        )
        result["text_pages_count"] = int(
            conn.execute("SELECT COUNT(*) AS c FROM pages WHERE TRIM(extracted_text) != ''").fetchone()["c"]
        )
        result["db_valid"] = True

        # Check FTS5 compatibility & sync
        has_content_fts = "content_chunks_fts" in tables
        has_meta_fts = "documents_metadata_fts" in tables
        if has_content_fts and has_meta_fts:
            try:
                chunk_cnt = int(conn.execute("SELECT COUNT(*) AS c FROM content_chunks").fetchone()["c"])
                if "content_chunks_fts_docsize" in tables:
                    fts_cnt = int(
                        conn.execute("SELECT COUNT(*) AS c FROM content_chunks_fts_docsize").fetchone()["c"]
                    )
                else:
                    fts_cnt = int(conn.execute("SELECT COUNT(*) AS c FROM content_chunks_fts").fetchone()["c"])

                doc_cnt = int(conn.execute("SELECT COUNT(*) AS c FROM documents").fetchone()["c"])
                if "documents_metadata_fts_docsize" in tables:
                    meta_fts_cnt = int(
                        conn.execute("SELECT COUNT(*) AS c FROM documents_metadata_fts_docsize").fetchone()["c"]
                    )
                else:
                    meta_fts_cnt = int(
                        conn.execute("SELECT COUNT(*) AS c FROM documents_metadata_fts").fetchone()["c"]
                    )

                conn.execute("INSERT INTO content_chunks_fts(content_chunks_fts) VALUES('integrity-check');")
                conn.execute("INSERT INTO documents_metadata_fts(documents_metadata_fts) VALUES('integrity-check');")
                result["fts5_compatible"] = True
                if chunk_cnt != fts_cnt or doc_cnt != meta_fts_cnt:
                    result["fts5_needs_rebuild"] = True
                    result["warnings"].append(
                        "Indeks FTS5 tidak sinkron dan akan dibangun ulang otomatis secara aman saat impor."
                    )
            except sqlite3.Error:
                result["fts5_compatible"] = False
                result["fts5_needs_rebuild"] = True
                result["warnings"].append(
                    "Indeks FTS5 perlu dibangun ulang setelah impor (metadata dan catatan tetap aman)."
                )
        else:
            result["fts5_compatible"] = False
            result["fts5_needs_rebuild"] = True
            result["warnings"].append(
                "Paket menggunakan skema lama tanpa tabel FTS5 lengkap; indeks pencarian akan dibangun ulang."
            )
    except sqlite3.Error as exc:
        result["errors"].append(f"Berkas library.db rusak atau tidak dapat dibaca: {exc}")
    finally:
        conn.close()

    return result


def _check_duplicates_against_active(
    active_db: LibraryDatabase | None,
    manifest_files: list[dict[str, Any]],
) -> tuple[list[str], int]:
    if active_db is None or not active_db.db_path.exists():
        return [], len(manifest_files)
    try:
        with active_db.connect() as conn:
            rows = conn.execute("SELECT file_hash, relative_path FROM documents").fetchall()
    except sqlite3.Error:
        return [], len(manifest_files)

    existing_hashes = {str(r["file_hash"]) for r in rows if r["file_hash"]}
    existing_paths = {str(r["relative_path"]) for r in rows if r["relative_path"]}

    duplicates: list[str] = []
    new_count = 0
    for entry in manifest_files:
        rel = str(entry.get("relative_path", ""))
        fhash = str(entry.get("file_hash", ""))
        if (fhash and fhash in existing_hashes) or (rel and rel in existing_paths):
            duplicates.append(rel)
        else:
            new_count += 1
    return duplicates, new_count


def _validate_zip_package(
    zip_path: Path,
    verify_hashes: bool,
    active_db: LibraryDatabase | None,
) -> ImportValidationReport:
    errors: list[str] = []
    warnings: list[str] = []
    compat_notes: list[str] = []

    source_type_label = "uolbackup" if zip_path.suffix.lower() == ".uolbackup" else "zip"

    if not zipfile.is_zipfile(zip_path):
        return ImportValidationReport(
            is_valid=False,
            package_format_version=None,
            schema_version=None,
            total_manifest_files=0,
            verified_files=0,
            errors=["Berkas yang dipilih bukan arsip ZIP / .uolbackup yang valid."],
            source_type=source_type_label,
            source_path=str(zip_path),
            estimated_size_bytes=zip_path.stat().st_size if zip_path.exists() else 0,
        )

    try:
        with zipfile.ZipFile(zip_path, mode="r") as zf:
            infos = zf.infolist()
            total_uncompressed = 0
            entry_map: dict[str, zipfile.ZipInfo] = {}

            for info in infos:
                norm_name = _normalize_zip_entry_name(info.filename)
                if not norm_name:
                    continue
                if not _is_safe_relative_path(norm_name.rstrip("/")):
                    errors.append(f"Path tidak aman di dalam arsip (path traversal): {info.filename}")
                    continue
                # Reject symlinks inside ZIP (POSIX mode in upper 16 bits of external_attr)
                unix_mode = (info.external_attr >> 16) & 0o170000
                if unix_mode == stat.S_IFLNK:
                    errors.append(f"Symbolic link di dalam arsip ditolak demi keamanan: {info.filename}")
                    continue
                total_uncompressed += max(0, info.file_size)
                if total_uncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES:
                    errors.append("Ukuran total ekstraksi arsip melebihi batas keamanan maksimum.")
                    break
                entry_map[norm_name] = info

            if errors:
                return ImportValidationReport(
                    is_valid=False,
                    package_format_version=None,
                    schema_version=None,
                    total_manifest_files=0,
                    verified_files=0,
                    errors=errors,
                    source_type=source_type_label,
                    source_path=str(zip_path),
                    estimated_size_bytes=total_uncompressed,
                )

            prefix = _detect_zip_root_prefix(list(entry_map.keys()))
            db_entry_name = f"{prefix}library.db"
            info_entry_name = f"{prefix}library_info.json"
            manifest_entry_name = f"{prefix}manifest.json"
            header_entry_name = f"{prefix}uolbackup_header.json"
            docs_prefix = f"{prefix}documents/"

            for req_name, label in (
                (db_entry_name, "library.db"),
                (info_entry_name, "library_info.json"),
                (manifest_entry_name, "manifest.json"),
            ):
                if req_name not in entry_map:
                    errors.append(f"Komponen paket tidak ditemukan di dalam arsip: {label}")

            if errors:
                return ImportValidationReport(
                    is_valid=False,
                    package_format_version=None,
                    schema_version=None,
                    total_manifest_files=0,
                    verified_files=0,
                    errors=errors,
                    source_type=source_type_label,
                    source_path=str(zip_path),
                    estimated_size_bytes=total_uncompressed,
                )

            try:
                info_json = json.loads(zf.read(entry_map[info_entry_name]).decode("utf-8"))
                manifest_json = json.loads(zf.read(entry_map[manifest_entry_name]).decode("utf-8"))
                header_json = (
                    json.loads(zf.read(entry_map[header_entry_name]).decode("utf-8"))
                    if header_entry_name in entry_map
                    else {}
                )
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                return ImportValidationReport(
                    is_valid=False,
                    package_format_version=None,
                    schema_version=None,
                    total_manifest_files=0,
                    verified_files=0,
                    errors=[f"Gagal membaca metadata JSON paket: {exc}"],
                    source_type=source_type_label,
                    source_path=str(zip_path),
                    estimated_size_bytes=total_uncompressed,
                )

            if header_json and str(header_json.get("magic") or "") != "UOLBACKUP":
                errors.append("Header uolbackup_header.json tidak valid (magic mismatch).")

            export_scope = str(
                header_json.get("export_scope")
                or info_json.get("export_scope")
                or manifest_json.get("export_scope")
                or "full"
            ).lower()
            includes_files = bool(
                info_json.get("includes_files", header_json.get("includes_files", export_scope == "full"))
            )
            includes_ocr_and_index = bool(
                info_json.get(
                    "includes_ocr_and_index",
                    header_json.get("includes_ocr_and_index", export_scope != "db_only"),
                )
            )

            has_docs_dir = any(
                k == docs_prefix or k == docs_prefix.rstrip("/") or k.startswith(docs_prefix)
                for k in entry_map
            )
            if includes_files and not has_docs_dir:
                errors.append("Komponen paket tidak ditemukan di dalam arsip: documents/")

            if errors:
                return ImportValidationReport(
                    is_valid=False,
                    package_format_version=None,
                    schema_version=None,
                    total_manifest_files=0,
                    verified_files=0,
                    errors=errors,
                    source_type=source_type_label,
                    source_path=str(zip_path),
                    export_scope=export_scope,
                    includes_files=includes_files,
                    includes_ocr_and_index=includes_ocr_and_index,
                    estimated_size_bytes=total_uncompressed,
                )

            schema_ver = int(info_json.get("schema_version", 0) or 0)
            pkg_ver = str(info_json.get("package_format_version") or "")
            exported_at = info_json.get("exported_at")
            if schema_ver > CURRENT_SCHEMA_VERSION:
                errors.append(
                    f"Versi database paket ({schema_ver}) lebih baru daripada aplikasi ({CURRENT_SCHEMA_VERSION})."
                )

            # Inspect library.db in an isolated temporary file
            with tempfile.TemporaryDirectory(prefix="uol_val_db_") as tmp_dir:
                tmp_db = Path(tmp_dir) / "library.db"
                with zf.open(entry_map[db_entry_name], "r") as src_h, tmp_db.open("wb") as dst_h:
                    shutil.copyfileobj(src_h, dst_h, length=CHUNK_SIZE)
                db_check = _inspect_sqlite_db(tmp_db, expected_db_sha256=info_json.get("db_sha256"))
                errors.extend(db_check["errors"])
                warnings.extend(db_check["warnings"])

            files_list = manifest_json.get("files", [])
            if not isinstance(files_list, list):
                errors.append("Format manifest.json tidak valid: 'files' harus berupa array.")
                files_list = []

            missing: list[str] = []
            mismatches: list[str] = []
            verified = 0
            pdf_count = 0
            epub_count = 0

            for entry in files_list:
                rel_path = str(entry.get("relative_path", "")).replace("\\", "/")
                fmt = str(entry.get("format", "")).upper()
                if fmt == "PDF" or rel_path.lower().endswith(".pdf"):
                    pdf_count += 1
                elif fmt == "EPUB" or rel_path.lower().endswith(".epub"):
                    epub_count += 1

                if not _is_safe_relative_path(rel_path):
                    errors.append(f"Path tidak aman terdeteksi (path traversal): {rel_path}")
                    continue

                if not includes_files:
                    verified += 1
                    continue

                zip_member_key = f"{docs_prefix}{rel_path}"
                member_info = entry_map.get(zip_member_key)
                if member_info is None:
                    missing.append(rel_path)
                    continue

                if verify_hashes and entry.get("file_hash"):
                    digest = hashlib.sha256()
                    try:
                        with zf.open(member_info, "r") as member_stream:
                            while chunk := member_stream.read(CHUNK_SIZE):
                                digest.update(chunk)
                    except (zipfile.BadZipFile, RuntimeError, OSError):
                        mismatches.append(rel_path)
                        continue
                    if digest.hexdigest() != entry.get("file_hash"):
                        mismatches.append(rel_path)
                        continue

                verified += 1

            dups, new_cnt = _check_duplicates_against_active(active_db, files_list)
            if export_scope == "db_only":
                compat_notes.append(
                    "Paket Database & Metadata Saja: tidak menyertakan file PDF/EPUB maupun indeks teks/OCR."
                )
            elif export_scope == "db_ocr_index":
                compat_notes.append(
                    "Paket Database + Indeks + Hasil OCR: siap dicari tanpa menyertakan file PDF/EPUB fisik."
                )
            if db_check["fts5_compatible"]:
                compat_notes.append("SQLite FTS5 kompatibel dan siap digunakan langsung.")
            else:
                compat_notes.append("Indeks FTS5 akan dibangun ulang otomatis saat impor.")
            if db_check["schema_version"] is not None and db_check["schema_version"] < CURRENT_SCHEMA_VERSION:
                compat_notes.append(
                    f"Database skema v{db_check['schema_version']} akan dimigrasi aman ke v{CURRENT_SCHEMA_VERSION}."
                )

            ocr_pages_cnt = int(info_json.get("ocr_pages_count", db_check["ocr_pages_count"]) or 0)
            text_pages_cnt = int(info_json.get("text_pages_count", db_check["text_pages_count"]) or 0)

            is_valid = len(errors) == 0 and len(missing) == 0 and len(mismatches) == 0
            return ImportValidationReport(
                is_valid=is_valid,
                package_format_version=pkg_ver or None,
                schema_version=schema_ver,
                total_manifest_files=len(files_list),
                verified_files=verified,
                missing_files=missing,
                hash_mismatches=mismatches,
                corrupt_files=list(mismatches),
                errors=errors,
                source_type=source_type_label,
                source_path=str(zip_path),
                exported_at=str(exported_at) if exported_at else None,
                export_scope=export_scope,
                includes_files=includes_files,
                includes_ocr_and_index=includes_ocr_and_index,
                ocr_pages_count=ocr_pages_cnt,
                text_pages_count=text_pages_cnt,
                pdf_count=pdf_count,
                epub_count=epub_count,
                duplicate_count=len(dups),
                duplicate_files=dups,
                new_count=new_cnt,
                estimated_size_bytes=total_uncompressed,
                db_valid=db_check["db_valid"],
                fts5_compatible=db_check["fts5_compatible"],
                fts5_needs_rebuild=db_check["fts5_needs_rebuild"],
                warnings=warnings,
                compatibility_notes=compat_notes,
            )
    except zipfile.BadZipFile as exc:
        return ImportValidationReport(
            is_valid=False,
            package_format_version=None,
            schema_version=None,
            total_manifest_files=0,
            verified_files=0,
            errors=[f"Arsip ZIP / .uolbackup rusak atau tidak dapat dibaca: {exc}"],
            source_type=source_type_label,
            source_path=str(zip_path),
            estimated_size_bytes=zip_path.stat().st_size if zip_path.exists() else 0,
        )


def validate_library_package(
    package_dir: str | Path,
    verify_hashes: bool = True,
    active_db: LibraryDatabase | None = None,
) -> ImportValidationReport:
    """Validate either a folder export (or its parent) OR a ZIP / .uolbackup package completely."""
    candidate = Path(package_dir)
    if candidate.is_file() and candidate.suffix.lower() in (".zip", ".uolbackup"):
        return _validate_zip_package(candidate, verify_hashes=verify_hashes, active_db=active_db)

    if not candidate.exists():
        return ImportValidationReport(
            is_valid=False,
            package_format_version=None,
            schema_version=None,
            total_manifest_files=0,
            verified_files=0,
            errors=[f"Lokasi paket tidak ditemukan: {candidate}"],
            source_type="folder",
            source_path=str(candidate),
        )

    root = _resolve_folder_package_root(candidate)
    errors: list[str] = []
    warnings: list[str] = []
    compat_notes: list[str] = []

    db_file = root / "library.db"
    info_file = root / "library_info.json"
    manifest_file = root / "manifest.json"
    header_file = root / "uolbackup_header.json"
    docs_dir = root / "documents"

    for required, label in (
        (db_file, "library.db"),
        (info_file, "library_info.json"),
        (manifest_file, "manifest.json"),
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
            source_type="folder",
            source_path=str(root),
        )

    try:
        info = json.loads(info_file.read_text(encoding="utf-8"))
        manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
        header = (
            json.loads(header_file.read_text(encoding="utf-8"))
            if header_file.is_file()
            else {}
        )
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        return ImportValidationReport(
            is_valid=False,
            package_format_version=None,
            schema_version=None,
            total_manifest_files=0,
            verified_files=0,
            errors=[f"Gagal membaca file JSON paket: {exc}"],
            source_type="folder",
            source_path=str(root),
        )

    export_scope = str(
        header.get("export_scope")
        or info.get("export_scope")
        or manifest.get("export_scope")
        or "full"
    ).lower()
    includes_files = bool(
        info.get("includes_files", header.get("includes_files", export_scope == "full"))
    )
    includes_ocr_and_index = bool(
        info.get("includes_ocr_and_index", header.get("includes_ocr_and_index", export_scope != "db_only"))
    )

    if includes_files and not docs_dir.exists():
        errors.append("Komponen paket tidak ditemukan: documents/")

    schema_ver = int(info.get("schema_version", 0) or 0)
    if schema_ver > CURRENT_SCHEMA_VERSION:
        errors.append(
            f"Versi database paket ({schema_ver}) lebih baru daripada aplikasi ({CURRENT_SCHEMA_VERSION})."
        )

    db_check = _inspect_sqlite_db(db_file, expected_db_sha256=info.get("db_sha256"))
    errors.extend(db_check["errors"])
    warnings.extend(db_check["warnings"])

    files = manifest.get("files", [])
    if not isinstance(files, list):
        errors.append("Format manifest.json tidak valid: 'files' harus berupa daftar.")
        files = []

    missing: list[str] = []
    mismatches: list[str] = []
    verified = 0
    pdf_count = 0
    epub_count = 0
    total_size = db_file.stat().st_size if db_file.is_file() else 0
    docs_root_resolved = docs_dir.resolve() if docs_dir.exists() else docs_dir

    for entry in files:
        rel_path = str(entry.get("relative_path", "")).replace("\\", "/")
        fmt = str(entry.get("format", "")).upper()
        if fmt == "PDF" or rel_path.lower().endswith(".pdf"):
            pdf_count += 1
        elif fmt == "EPUB" or rel_path.lower().endswith(".epub"):
            epub_count += 1

        if not _is_safe_relative_path(rel_path):
            errors.append(f"Path tidak aman terdeteksi (path traversal): {rel_path}")
            continue

        if not includes_files:
            verified += 1
            continue

        raw_target = docs_dir / Path(rel_path)
        if raw_target.is_symlink():
            errors.append(f"Symbolic link tidak diizinkan pada paket impor: {rel_path}")
            continue
        target = raw_target.resolve()
        try:
            target.relative_to(docs_root_resolved)
        except ValueError:
            errors.append(f"Path di luar direktori documents/: {rel_path}")
            continue
        if not target.exists() or not target.is_file():
            missing.append(rel_path)
            continue

        total_size += target.stat().st_size
        if verify_hashes and entry.get("file_hash") and compute_sha256(target) != entry.get("file_hash"):
            mismatches.append(rel_path)
            continue
        verified += 1

    dups, new_cnt = _check_duplicates_against_active(active_db, files)
    if export_scope == "db_only":
        compat_notes.append("Paket Database & Metadata Saja: tidak menyertakan file PDF/EPUB maupun indeks teks/OCR.")
    elif export_scope == "db_ocr_index":
        compat_notes.append("Paket Database + Indeks + Hasil OCR: siap dicari tanpa file PDF/EPUB fisik.")
    if db_check["fts5_compatible"]:
        compat_notes.append("SQLite FTS5 kompatibel dan siap digunakan langsung.")
    else:
        compat_notes.append("Indeks FTS5 akan dibangun ulang otomatis saat impor.")
    if db_check["schema_version"] is not None and db_check["schema_version"] < CURRENT_SCHEMA_VERSION:
        compat_notes.append(
            f"Database skema v{db_check['schema_version']} akan dimigrasi aman ke v{CURRENT_SCHEMA_VERSION}."
        )

    is_valid = len(errors) == 0 and len(missing) == 0 and len(mismatches) == 0
    return ImportValidationReport(
        is_valid=is_valid,
        package_format_version=str(info.get("package_format_version")),
        schema_version=schema_ver,
        total_manifest_files=len(files),
        verified_files=verified,
        missing_files=missing,
        hash_mismatches=mismatches,
        corrupt_files=list(mismatches),
        errors=errors,
        source_type="folder",
        source_path=str(root),
        exported_at=str(info.get("exported_at")) if info.get("exported_at") else None,
        export_scope=export_scope,
        includes_files=includes_files,
        includes_ocr_and_index=includes_ocr_and_index,
        ocr_pages_count=int(info.get("ocr_pages_count", db_check["ocr_pages_count"]) or 0),
        text_pages_count=int(info.get("text_pages_count", db_check["text_pages_count"]) or 0),
        pdf_count=pdf_count,
        epub_count=epub_count,
        duplicate_count=len(dups),
        duplicate_files=dups,
        new_count=new_cnt,
        estimated_size_bytes=total_size,
        db_valid=db_check["db_valid"],
        fts5_compatible=db_check["fts5_compatible"],
        fts5_needs_rebuild=db_check["fts5_needs_rebuild"],
        warnings=warnings,
        compatibility_notes=compat_notes,
    )


def _stage_package_to_dir(
    package_path: Path,
    staging_dir: Path,
    *,
    cancel_check: Callable[[], bool] | None = None,
) -> Path:
    """Copy folder package or stream-extract ZIP / .uolbackup package into isolated staging folder."""
    staged_pkg = staging_dir / "package"
    staged_pkg.mkdir(parents=True, exist_ok=True)

    if package_path.is_file() and package_path.suffix.lower() in (".zip", ".uolbackup"):
        with zipfile.ZipFile(package_path, mode="r") as zf:
            names = [info.filename for info in zf.infolist()]
            prefix = _detect_zip_root_prefix(names)
            for info in zf.infolist():
                if cancel_check and cancel_check():
                    raise ImportCancelledError("Proses impor dibatalkan saat mengekstrak arsip paket.")
                norm_name = _normalize_zip_entry_name(info.filename)
                if not norm_name or info.is_dir() or norm_name.endswith("/"):
                    continue
                if prefix and norm_name.startswith(prefix):
                    rel_inside = norm_name[len(prefix) :]
                else:
                    rel_inside = norm_name
                if not rel_inside or not _is_safe_relative_path(rel_inside):
                    raise ValueError(f"Path ZIP tidak aman ditolak saat staging: {info.filename}")
                out_file = staged_pkg / Path(rel_inside)
                out_file.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info, "r") as src_h, out_file.open("wb") as dst_h:
                    while chunk := src_h.read(CHUNK_SIZE):
                        if cancel_check and cancel_check():
                            raise ImportCancelledError("Proses impor dibatalkan saat mengekstrak arsip.")
                        dst_h.write(chunk)
        return staged_pkg

    src_root = _resolve_folder_package_root(package_path)
    for rel_item in ("library.db", "library_info.json", "manifest.json", "uolbackup_header.json"):
        src_f = src_root / rel_item
        if src_f.is_file():
            shutil.copy2(src_f, staged_pkg / rel_item)

    src_docs = src_root / "documents"
    dst_docs = staged_pkg / "documents"
    dst_docs.mkdir(parents=True, exist_ok=True)
    if src_docs.is_dir():
        for dirpath, _dirnames, filenames in os.walk(src_docs, followlinks=False):
            cur_dir = Path(dirpath)
            for fname in filenames:
                if cancel_check and cancel_check():
                    raise ImportCancelledError("Proses impor dibatalkan saat menyalin ke staging.")
                src_doc = cur_dir / fname
                if src_doc.is_symlink():
                    raise ValueError(f"Symbolic link tidak diizinkan: {src_doc}")
                rel_doc = src_doc.relative_to(src_docs)
                out_doc = dst_docs / rel_doc
                out_doc.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src_doc, out_doc)
    return staged_pkg


def _ensure_folder_hierarchy(conn: sqlite3.Connection, folder_rel_path: str) -> int | None:
    norm = folder_rel_path.replace("\\", "/").strip("/")
    if not norm:
        return None
    parent_id: int | None = None
    acc: list[str] = []
    for part in [p for p in norm.split("/") if p]:
        acc.append(part)
        cur_rel = "/".join(acc)
        existing = conn.execute(
            "SELECT id FROM folders WHERE relative_path = ?", (cur_rel,)
        ).fetchone()
        if existing:
            parent_id = int(existing["id"])
        else:
            cur = conn.execute(
                "INSERT INTO folders (parent_id, folder_name, relative_path) VALUES (?, ?, ?)",
                (parent_id, part, cur_rel),
            )
            parent_id = int(cur.lastrowid)
    return parent_id


def _unique_relative_path(conn: sqlite3.Connection, dest_root: Path, desired_rel: str) -> str:
    rel_obj = Path(desired_rel)
    stem = rel_obj.stem
    suffix = rel_obj.suffix
    parent = rel_obj.parent.as_posix()
    existing = {
        str(r["relative_path"])
        for r in conn.execute("SELECT relative_path FROM documents").fetchall()
    }
    counter = 1
    while True:
        candidate_name = f"{stem} (import-{counter}){suffix}"
        candidate_rel = f"{parent}/{candidate_name}" if parent and parent != "." else candidate_name
        if candidate_rel not in existing and not (dest_root / Path(candidate_rel)).exists():
            return candidate_rel
        counter += 1


def _copy_doc_file_safe(
    src_file: Path,
    dest_file: Path,
    created_files: list[Path],
) -> None:
    dest_file.parent.mkdir(parents=True, exist_ok=True)
    existed_before = dest_file.exists()
    shutil.copy2(src_file, dest_file)
    if not existed_before:
        created_files.append(dest_file)


def _rollback_created_files(created_files: list[Path]) -> None:
    for path in reversed(created_files):
        try:
            if path.is_file():
                path.unlink()
        except OSError:
            pass


def _merge_staged_into_db_copy(
    staged_db_path: Path,
    staged_docs_dir: Path,
    active_db_copy_path: Path,
    target_docs_dir: Path,
    created_files: list[Path],
    progress: ImportProgress,
    *,
    cancel_check: Callable[[], bool] | None = None,
    on_step: Callable[[], None] | None = None,
) -> None:
    """Merge documents, metadata, pages, chapters, chunks, bookmarks, notes, and history into a copy of active DB."""
    src_conn = sqlite3.connect(str(staged_db_path), timeout=30.0)
    src_conn.row_factory = sqlite3.Row
    dst_conn = sqlite3.connect(str(active_db_copy_path), timeout=30.0)
    dst_conn.row_factory = sqlite3.Row

    try:
        dst_conn.execute("PRAGMA foreign_keys = ON;")

        existing_hash_rows = dst_conn.execute(
            "SELECT id, file_hash, relative_path FROM documents"
        ).fetchall()
        hash_to_doc_id: dict[str, int] = {
            str(r["file_hash"]): int(r["id"]) for r in existing_hash_rows if r["file_hash"]
        }
        existing_rel_paths: set[str] = {str(r["relative_path"]) for r in existing_hash_rows}

        src_docs = src_conn.execute(
            """
            SELECT d.*, COALESCE(f.relative_path, '') AS folder_rel_path
            FROM documents d
            LEFT JOIN folders f ON f.id = d.folder_id
            ORDER BY d.id ASC
            """
        ).fetchall()

        doc_id_map: dict[int, int] = {}
        chapter_id_map: dict[int, int] = {}

        for src_doc in src_docs:
            if cancel_check and cancel_check():
                raise ImportCancelledError("Proses penggabungan perpustakaan dibatalkan.")

            src_doc_id = int(src_doc["id"])
            rel_path = str(src_doc["relative_path"]).replace("\\", "/")
            file_hash = str(src_doc["file_hash"] or "")
            progress.current_file = rel_path
            if on_step:
                on_step()

            if file_hash and file_hash in hash_to_doc_id:
                target_doc_id = hash_to_doc_id[file_hash]
                doc_id_map[src_doc_id] = target_doc_id
                progress.skipped_duplicates += 1
                progress.processed_files += 1
                if on_step:
                    on_step()
                continue

            final_rel_path = rel_path
            dest_file = target_docs_dir / Path(final_rel_path)
            if final_rel_path in existing_rel_paths or dest_file.exists():
                final_rel_path = _unique_relative_path(dst_conn, target_docs_dir, final_rel_path)
                dest_file = target_docs_dir / Path(final_rel_path)
                progress.renamed_conflicts += 1

            staged_src_file = staged_docs_dir / Path(rel_path)
            doc_is_missing = 1 if bool(src_doc["is_missing"]) else 0
            if staged_src_file.is_file() and not doc_is_missing:
                _copy_doc_file_safe(staged_src_file, dest_file, created_files)
                doc_is_missing = 0
            elif not staged_src_file.is_file():
                doc_is_missing = 0 if dest_file.is_file() else 1

            folder_rel = str(Path(final_rel_path).parent).replace("\\", "/")
            if folder_rel == ".":
                folder_rel = ""
            folder_id = _ensure_folder_hierarchy(dst_conn, folder_rel)

            cur = dst_conn.execute(
                """
                INSERT INTO documents (
                    folder_id, title, author, format, relative_path, file_hash, file_size,
                    total_pages, extracted_pages, ocr_pages, failed_extract_pages, failed_ocr_pages,
                    pending_pages, total_sections, indexing_status, job_status, ocr_status,
                    ocr_config_hash, needs_review, last_attempt_at, indexing_message,
                    is_duplicate, duplicate_of_path, is_missing, indexed_at, modified_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    folder_id,
                    src_doc["title"],
                    src_doc["author"],
                    src_doc["format"],
                    final_rel_path,
                    file_hash,
                    src_doc["file_size"],
                    src_doc["total_pages"],
                    src_doc["extracted_pages"],
                    src_doc["ocr_pages"],
                    src_doc["failed_extract_pages"],
                    src_doc["failed_ocr_pages"],
                    src_doc["pending_pages"],
                    src_doc["total_sections"],
                    src_doc["indexing_status"],
                    src_doc["job_status"],
                    src_doc["ocr_status"],
                    src_doc["ocr_config_hash"],
                    src_doc["needs_review"],
                    src_doc["last_attempt_at"],
                    src_doc["indexing_message"],
                    src_doc["is_duplicate"],
                    src_doc["duplicate_of_path"],
                    doc_is_missing,
                    src_doc["indexed_at"],
                    src_doc["modified_at"],
                ),
            )
            new_doc_id = int(cur.lastrowid)
            doc_id_map[src_doc_id] = new_doc_id
            existing_rel_paths.add(final_rel_path)
            if file_hash:
                hash_to_doc_id[file_hash] = new_doc_id

            # Pages
            page_id_map: dict[int, int] = {}
            for pg in src_conn.execute(
                "SELECT * FROM pages WHERE document_id = ? ORDER BY page_number ASC", (src_doc_id,)
            ).fetchall():
                p_cur = dst_conn.execute(
                    """
                    INSERT INTO pages (
                        document_id, page_number, extracted_text, ocr_text,
                        extraction_status, ocr_status, is_ocr_candidate, error_message
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        new_doc_id,
                        pg["page_number"],
                        pg["extracted_text"],
                        pg["ocr_text"],
                        pg["extraction_status"],
                        pg["ocr_status"],
                        pg["is_ocr_candidate"],
                        pg["error_message"],
                    ),
                )
                page_id_map[int(pg["id"])] = int(p_cur.lastrowid)

            # Chapters (preserve ordering & parent hierarchy if any)
            src_chapters = src_conn.execute(
                "SELECT * FROM chapters WHERE document_id = ? ORDER BY section_order ASC, id ASC",
                (src_doc_id,),
            ).fetchall()
            for ch in src_chapters:
                parent_new = chapter_id_map.get(int(ch["parent_id"])) if ch["parent_id"] else None
                c_cur = dst_conn.execute(
                    """
                    INSERT INTO chapters (
                        document_id, parent_id, title, subchapter_title, section_order,
                        start_page, end_page, section_identifier
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        new_doc_id,
                        parent_new,
                        ch["title"],
                        ch["subchapter_title"],
                        ch["section_order"],
                        ch["start_page"],
                        ch["end_page"],
                        ch["section_identifier"],
                    ),
                )
                chapter_id_map[int(ch["id"])] = int(c_cur.lastrowid)

            # Content chunks (triggers populate content_chunks_fts automatically)
            for chunk in src_conn.execute(
                "SELECT * FROM content_chunks WHERE document_id = ? ORDER BY id ASC", (src_doc_id,)
            ).fetchall():
                mapped_page = page_id_map.get(int(chunk["page_id"])) if chunk["page_id"] else None
                mapped_ch = chapter_id_map.get(int(chunk["chapter_id"])) if chunk["chapter_id"] else None
                dst_conn.execute(
                    """
                    INSERT INTO content_chunks (
                        document_id, page_id, chapter_id, source_type, chunk_text, start_offset, end_offset
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        new_doc_id,
                        mapped_page,
                        mapped_ch,
                        chunk["source_type"],
                        chunk["chunk_text"],
                        chunk["start_offset"],
                        chunk["end_offset"],
                    ),
                )

            # OCR jobs & indexing errors
            for job in src_conn.execute(
                "SELECT * FROM ocr_jobs WHERE document_id = ?", (src_doc_id,)
            ).fetchall():
                mapped_page = page_id_map.get(int(job["page_id"]))
                if mapped_page:
                    dst_conn.execute(
                        """
                        INSERT OR IGNORE INTO ocr_jobs (
                            document_id, page_id, language, status, error_message, started_at, completed_at
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            new_doc_id,
                            mapped_page,
                            job["language"],
                            job["status"],
                            job["error_message"],
                            job["started_at"],
                            job["completed_at"],
                        ),
                    )

            for err_row in src_conn.execute(
                "SELECT * FROM indexing_errors WHERE document_id = ?", (src_doc_id,)
            ).fetchall():
                mapped_page = page_id_map.get(int(err_row["page_id"])) if err_row["page_id"] else None
                dst_conn.execute(
                    """
                    INSERT INTO indexing_errors (document_id, page_id, error_type, error_message, created_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (
                        new_doc_id,
                        mapped_page,
                        err_row["error_type"],
                        err_row["error_message"],
                        err_row["created_at"],
                    ),
                )

            progress.imported_documents += 1
            progress.processed_files += 1
            if on_step:
                on_step()

        # Merge bookmarks cleanly (avoid exact duplicates for merged docs)
        for bm in src_conn.execute("SELECT * FROM bookmarks ORDER BY id ASC").fetchall():
            target_doc = doc_id_map.get(int(bm["document_id"]))
            if not target_doc:
                continue
            target_ch = chapter_id_map.get(int(bm["chapter_id"])) if bm["chapter_id"] else None
            exists_bm = dst_conn.execute(
                """
                SELECT id FROM bookmarks
                WHERE document_id = ?
                  AND COALESCE(page_number, -1) = COALESCE(?, -1)
                  AND COALESCE(section_identifier, '') = COALESCE(?, '')
                  AND label = ?
                """,
                (target_doc, bm["page_number"], bm["section_identifier"], bm["label"]),
            ).fetchone()
            if not exists_bm:
                dst_conn.execute(
                    """
                    INSERT INTO bookmarks (
                        document_id, page_number, chapter_id, section_identifier,
                        anchor_id, cfi_locator, excerpt, label, created_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        target_doc,
                        bm["page_number"],
                        target_ch,
                        bm["section_identifier"],
                        bm["anchor_id"],
                        bm["cfi_locator"],
                        bm["excerpt"],
                        bm["label"],
                        bm["created_at"],
                    ),
                )

        # Merge notes
        for nt in src_conn.execute("SELECT * FROM notes ORDER BY id ASC").fetchall():
            target_doc = doc_id_map.get(int(nt["document_id"]))
            if not target_doc:
                continue
            target_ch = chapter_id_map.get(int(nt["chapter_id"])) if nt["chapter_id"] else None
            exists_nt = dst_conn.execute(
                """
                SELECT id FROM notes
                WHERE document_id = ?
                  AND COALESCE(page_number, -1) = COALESCE(?, -1)
                  AND COALESCE(section_identifier, '') = COALESCE(?, '')
                  AND note_text = ?
                """,
                (target_doc, nt["page_number"], nt["section_identifier"], nt["note_text"]),
            ).fetchone()
            if not exists_nt:
                dst_conn.execute(
                    """
                    INSERT INTO notes (
                        document_id, page_number, chapter_id, section_identifier,
                        anchor_id, cfi_locator, quoted_text, note_text, highlight_color,
                        created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        target_doc,
                        nt["page_number"],
                        target_ch,
                        nt["section_identifier"],
                        nt["anchor_id"],
                        nt["cfi_locator"],
                        nt["quoted_text"],
                        nt["note_text"],
                        nt["highlight_color"],
                        nt["created_at"],
                        nt["updated_at"],
                    ),
                )

        # Merge reading history
        for rh in src_conn.execute("SELECT * FROM reading_history ORDER BY id ASC").fetchall():
            target_doc = doc_id_map.get(int(rh["document_id"]))
            if not target_doc:
                continue
            target_ch = chapter_id_map.get(int(rh["last_chapter_id"])) if rh["last_chapter_id"] else None
            dst_conn.execute(
                """
                INSERT INTO reading_history (
                    document_id, last_page, last_chapter_id, last_section_identifier,
                    last_anchor_id, last_cfi_locator, last_chapter_title, last_excerpt,
                    scroll_position, progress_percent, last_opened_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(document_id) DO UPDATE SET
                    last_page = CASE WHEN excluded.last_opened_at > reading_history.last_opened_at THEN excluded.last_page ELSE reading_history.last_page END,
                    last_chapter_id = CASE WHEN excluded.last_opened_at > reading_history.last_opened_at THEN excluded.last_chapter_id ELSE reading_history.last_chapter_id END,
                    last_section_identifier = CASE WHEN excluded.last_opened_at > reading_history.last_opened_at THEN excluded.last_section_identifier ELSE reading_history.last_section_identifier END,
                    last_anchor_id = CASE WHEN excluded.last_opened_at > reading_history.last_opened_at THEN excluded.last_anchor_id ELSE reading_history.last_anchor_id END,
                    last_cfi_locator = CASE WHEN excluded.last_opened_at > reading_history.last_opened_at THEN excluded.last_cfi_locator ELSE reading_history.last_cfi_locator END,
                    last_chapter_title = CASE WHEN excluded.last_opened_at > reading_history.last_opened_at THEN excluded.last_chapter_title ELSE reading_history.last_chapter_title END,
                    last_excerpt = CASE WHEN excluded.last_opened_at > reading_history.last_opened_at THEN excluded.last_excerpt ELSE reading_history.last_excerpt END,
                    scroll_position = CASE WHEN excluded.last_opened_at > reading_history.last_opened_at THEN excluded.scroll_position ELSE reading_history.scroll_position END,
                    progress_percent = MAX(reading_history.progress_percent, excluded.progress_percent),
                    last_opened_at = MAX(reading_history.last_opened_at, excluded.last_opened_at)
                """,
                (
                    target_doc,
                    rh["last_page"],
                    target_ch,
                    rh["last_section_identifier"],
                    rh["last_anchor_id"],
                    rh["last_cfi_locator"],
                    rh["last_chapter_title"],
                    rh["last_excerpt"],
                    rh["scroll_position"],
                    rh["progress_percent"],
                    rh["last_opened_at"],
                ),
            )

        # Merge search history
        for sh in src_conn.execute("SELECT * FROM search_history ORDER BY id ASC").fetchall():
            dst_conn.execute(
                """
                INSERT INTO search_history (
                    query_text, normalized_query, result_count, search_count, last_searched_at
                )
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(normalized_query) DO UPDATE SET
                    search_count = search_history.search_count + excluded.search_count,
                    result_count = excluded.result_count,
                    last_searched_at = MAX(search_history.last_searched_at, excluded.last_searched_at)
                """,
                (
                    sh["query_text"],
                    sh["normalized_query"],
                    sh["result_count"],
                    sh["search_count"],
                    sh["last_searched_at"],
                ),
            )

        dst_conn.commit()
    finally:
        src_conn.close()
        dst_conn.close()


def execute_library_import(
    active_db: LibraryDatabase,
    package_path: str | Path,
    *,
    mode: str = "new_library",  # new_library | merge | cancel
    target_documents_dir: str | Path | None = None,
    verify_hashes: bool = True,
    cancel_check: Callable[[], bool] | None = None,
    progress_callback: Callable[[ImportProgress], None] | None = None,
) -> ImportProgress:
    """Safely stage, validate, and apply a library export package without risking the active library."""
    chosen_mode = mode.lower().strip()
    if chosen_mode == "cancel":
        prog = ImportProgress(state="cancelled", mode="cancel")
        if progress_callback:
            progress_callback(prog)
        return prog
    if chosen_mode not in ("new_library", "merge"):
        raise ValueError(f"Mode impor tidak dikenal: {mode}")

    pkg = Path(package_path)
    started = time.monotonic()
    prog = ImportProgress(state="validating", mode=chosen_mode)

    def emit(pct_override: int | None = None) -> None:
        prog.elapsed_seconds = round(time.monotonic() - started, 2)
        if pct_override is not None:
            prog.progress_percent = pct_override
        elif prog.total_files > 0:
            prog.progress_percent = min(98, 25 + round((prog.processed_files / prog.total_files) * 70))
        if progress_callback:
            progress_callback(prog)

    emit(5)

    # Resolve target documents folder cleanly
    if chosen_mode == "merge":
        existing_root = active_db.get_setting("active_library_root", "")
        dest_root_str = str(target_documents_dir or existing_root or "").strip()
    else:
        dest_root_str = str(target_documents_dir or "").strip()

    if not dest_root_str:
        raise ValueError("Folder tujuan penyimpanan dokumen perpustakaan wajib dipilih.")

    dest_docs_root = Path(dest_root_str).resolve()
    dest_docs_root.mkdir(parents=True, exist_ok=True)
    prog.target_documents_dir = str(dest_docs_root)

    # Step 1: Validate package BEFORE touching staging or active database
    report = validate_library_package(pkg, verify_hashes=verify_hashes, active_db=active_db)
    prog.total_files = report.total_manifest_files
    prog.warnings = list(report.warnings)
    if not report.is_valid:
        details = "; ".join(
            report.errors
            + [f"File hilang: {m}" for m in report.missing_files[:5]]
            + [f"Hash tidak cocok: {c}" for c in report.hash_mismatches[:5]]
        )
        raise ValueError(f"Validasi paket gagal: {details}")

    if cancel_check and cancel_check():
        raise ImportCancelledError("Impor dibatalkan sebelum tahap staging.")

    created_files: list[Path] = []
    backup_path = active_db.db_path.parent / f"{active_db.db_path.name}.bak.{int(time.time())}"
    had_existing_db = active_db.db_path.exists()

    with tempfile.TemporaryDirectory(prefix="uol_import_stage_") as tmp_dir:
        tmp_path = Path(tmp_dir)
        prog.state = "staging"
        emit(15)

        staged_pkg = _stage_package_to_dir(pkg, tmp_path, cancel_check=cancel_check)

        # Re-validate inside staging directory to guarantee no TOCTOU or incomplete extraction
        staged_report = validate_library_package(staged_pkg, verify_hashes=verify_hashes, active_db=None)
        if not staged_report.is_valid:
            raise ValueError(
                "Validasi paket di folder staging gagal: " + "; ".join(staged_report.errors)
            )

        prog.state = "verifying_db"
        emit(25)

        staged_db_path = staged_pkg / "library.db"
        staged_docs_dir = staged_pkg / "documents"
        staged_lib_db = LibraryDatabase(staged_db_path, schema_dir=active_db.schema_dir)
        staged_lib_db.initialize()

        # Verify / rebuild FTS5 safely on staged DB without altering metadata or annotations
        if staged_report.fts5_needs_rebuild:
            staged_lib_db.rebuild_fts_indexes()
            prog.fts5_rebuilt = True
        else:
            # Verify FTS5 shadow docsize sync & integrity
            needs_fts = False
            try:
                with staged_lib_db.connect() as s_conn:
                    chunks_cnt = int(s_conn.execute("SELECT COUNT(*) AS c FROM content_chunks").fetchone()["c"])
                    fts_cnt = int(
                        s_conn.execute("SELECT COUNT(*) AS c FROM content_chunks_fts_docsize").fetchone()["c"]
                    )
                    s_conn.execute("INSERT INTO content_chunks_fts(content_chunks_fts) VALUES('integrity-check');")
                    if chunks_cnt != fts_cnt:
                        needs_fts = True
            except sqlite3.Error:
                needs_fts = True
            if needs_fts:
                staged_lib_db.rebuild_fts_indexes()
                prog.fts5_rebuilt = True

        if cancel_check and cancel_check():
            raise ImportCancelledError("Impor dibatalkan setelah verifikasi staging.")

        # Backup active database before applying changes
        if had_existing_db:
            active_db.backup_to(backup_path, journal_mode="DELETE")
            prog.backup_db_path = str(backup_path)

        prog.state = "applying"
        emit(30)

        try:
            if chosen_mode == "new_library":
                with staged_lib_db.connect() as s_conn:
                    doc_rows = s_conn.execute(
                        "SELECT id, relative_path, is_missing FROM documents ORDER BY id ASC"
                    ).fetchall()
                    for drow in doc_rows:
                        if cancel_check and cancel_check():
                            raise ImportCancelledError("Impor dibatalkan saat menyalin dokumen.")
                        rel = str(drow["relative_path"]).replace("\\", "/")
                        prog.current_file = rel
                        emit()
                        dest_doc = dest_docs_root / Path(rel)
                        src_f = staged_docs_dir / Path(rel)
                        if not bool(drow["is_missing"]) and src_f.is_file():
                            _copy_doc_file_safe(src_f, dest_doc, created_files)
                        elif not staged_report.includes_files and not dest_doc.is_file():
                            s_conn.execute(
                                "UPDATE documents SET is_missing = 1 WHERE id = ?",
                                (int(drow["id"]),),
                            )
                        prog.imported_documents += 1
                        prog.processed_files += 1
                        emit()

                    s_conn.execute(
                        """
                        INSERT INTO settings (key, value, updated_at)
                        VALUES ('active_library_root', ?, datetime('now'))
                        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
                        """,
                        (str(dest_docs_root),),
                    )
                    s_conn.commit()

                active_db.restore_from(staged_db_path)
            else:
                # Safe atomic merge into a staging copy of active_db
                merged_db_path = tmp_path / "merged_active.db"
                active_db.backup_to(merged_db_path, journal_mode="DELETE")
                _merge_staged_into_db_copy(
                    staged_db_path=staged_db_path,
                    staged_docs_dir=staged_docs_dir,
                    active_db_copy_path=merged_db_path,
                    target_docs_dir=dest_docs_root,
                    created_files=created_files,
                    progress=prog,
                    cancel_check=cancel_check,
                    on_step=lambda: emit(),
                )
                merged_db_mgr = LibraryDatabase(merged_db_path, schema_dir=active_db.schema_dir)
                merged_db_mgr.rebuild_fts_indexes()
                merged_db_mgr.set_setting("active_library_root", str(dest_docs_root))
                active_db.restore_from(merged_db_path)

            prog.state = "completed"
            prog.current_file = ""
            prog.progress_percent = 100
            prog.elapsed_seconds = round(time.monotonic() - started, 2)
            if progress_callback:
                progress_callback(prog)
            return prog
        except Exception as exc:
            _rollback_created_files(created_files)
            if had_existing_db and backup_path.is_file():
                try:
                    active_db.restore_from(backup_path)
                except Exception:
                    pass
            prog.state = "cancelled" if isinstance(exc, ImportCancelledError) else "error"
            prog.error = str(exc)
            if progress_callback:
                progress_callback(prog)
            raise


class LibraryImporter:
    """Async background coordinator for staged imports with progress & cancellation."""

    def __init__(self, db: LibraryDatabase) -> None:
        self.db = db
        self._lock = threading.Lock()
        self._cancel_requested = False
        self._thread: threading.Thread | None = None
        self._progress = ImportProgress()

    def get_progress(self) -> ImportProgress:
        with self._lock:
            return ImportProgress(**asdict(self._progress))

    def request_cancel(self) -> ImportProgress:
        with self._lock:
            self._cancel_requested = True
            return ImportProgress(**asdict(self._progress))

    def start_async(
        self,
        package_path: str | Path,
        *,
        mode: str = "new_library",
        target_documents_dir: str | Path | None = None,
        verify_hashes: bool = True,
    ) -> ImportProgress:
        if mode.lower().strip() == "cancel":
            with self._lock:
                self._cancel_requested = True
                self._progress = ImportProgress(state="cancelled", mode="cancel")
                return ImportProgress(**asdict(self._progress))

        with self._lock:
            if self._thread and self._thread.is_alive():
                return ImportProgress(**asdict(self._progress))
            self._cancel_requested = False
            self._progress = ImportProgress(state="validating", mode=mode)

        def on_progress(snap: ImportProgress) -> None:
            with self._lock:
                self._progress = ImportProgress(**asdict(snap))

        def is_cancelled() -> bool:
            with self._lock:
                return self._cancel_requested

        def runner() -> None:
            try:
                execute_library_import(
                    self.db,
                    package_path,
                    mode=mode,
                    target_documents_dir=target_documents_dir,
                    verify_hashes=verify_hashes,
                    cancel_check=is_cancelled,
                    progress_callback=on_progress,
                )
            except ImportCancelledError as exc:
                with self._lock:
                    self._progress.state = "cancelled"
                    self._progress.error = str(exc)
            except Exception as exc:
                with self._lock:
                    self._progress.state = "error"
                    self._progress.error = str(exc)

        self._thread = threading.Thread(target=runner, name="uol-importer", daemon=True)
        self._thread.start()
        return self.get_progress()
