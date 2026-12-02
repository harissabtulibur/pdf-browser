"""Offline bundled Tesseract OCR engine for Universal Offline Library (Windows & Desktop)."""
from __future__ import annotations

import hashlib
import io
import logging
import os
import subprocess
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path

from database import LibraryDatabase

logger = logging.getLogger("uol.ocr_engine")

ALLOWED_OCR_LANGUAGES = ("ind", "eng", "ind+eng")
ALLOWED_OCR_DPI = (200, 300)
OCR_READY_NOTICE = "OCR siap digunakan — Bahasa Indonesia dan Inggris."


@dataclass(slots=True)
class OcrSettings:
    enabled: bool = True
    language: str = "ind+eng"
    dpi: int = 200
    parallel_workers: int = 1
    auto_ocr: bool = True
    retry_failed_ocr: bool = True
    max_memory_mb: int = 1024

    def normalized(self) -> "OcrSettings":
        lang = self.language if self.language in ALLOWED_OCR_LANGUAGES else "ind+eng"
        dpi = self.dpi if self.dpi in ALLOWED_OCR_DPI else 200
        workers = max(1, min(4, int(self.parallel_workers)))
        max_mem = max(256, min(4096, int(self.max_memory_mb)))
        return OcrSettings(
            enabled=bool(self.enabled),
            language=lang,
            dpi=dpi,
            parallel_workers=workers,
            auto_ocr=bool(self.auto_ocr),
            retry_failed_ocr=bool(self.retry_failed_ocr),
            max_memory_mb=max_mem,
        )

    def config_hash(self) -> str:
        norm = self.normalized()
        raw = f"{int(norm.enabled)}:{norm.language}:{norm.dpi}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


@dataclass(slots=True)
class OcrCapabilities:
    tesseract_installed: bool
    tesseract_path: str | None
    installed_languages: list[str] = field(default_factory=list)
    has_ind: bool = False
    has_eng: bool = False
    missing_languages: list[str] = field(default_factory=list)
    ready: bool = False
    notice: str = ""
    install_instructions: list[str] = field(default_factory=list)
    tesseract_version: str | None = None
    tessdata_dir: str | None = None
    dll_dir: str | None = None
    has_osd: bool = False
    bundled: bool = False
    source: str = "missing"
    executable_ok: bool = True
    error_details: list[str] = field(default_factory=list)


@dataclass(slots=True)
class OcrBundlePaths:
    executable: Path | None
    ocr_dir: Path | None
    dll_dir: Path | None
    tessdata_dir: Path | None
    source: str  # "override" | "bundled" | "missing"


def load_ocr_settings(db: LibraryDatabase) -> OcrSettings:
    return OcrSettings(
        enabled=db.get_setting("ocr_enabled", "1") == "1",
        language=db.get_setting("ocr_language", "ind+eng"),
        dpi=int(db.get_setting("ocr_dpi", "200") or "200"),
        parallel_workers=int(db.get_setting("ocr_parallel_workers", "1") or "1"),
        auto_ocr=db.get_setting("ocr_auto", "1") == "1",
        retry_failed_ocr=db.get_setting("ocr_retry_failed", "1") == "1",
        max_memory_mb=int(db.get_setting("ocr_max_memory_mb", "1024") or "1024"),
    ).normalized()


def save_ocr_settings(db: LibraryDatabase, payload: dict) -> OcrSettings:
    current = load_ocr_settings(db)
    updated = OcrSettings(
        enabled=payload.get("enabled", current.enabled),
        language=str(payload.get("language", current.language)),
        dpi=int(payload.get("dpi", current.dpi)),
        parallel_workers=int(payload.get("parallel_workers", current.parallel_workers)),
        auto_ocr=payload.get("auto_ocr", current.auto_ocr),
        retry_failed_ocr=payload.get("retry_failed_ocr", current.retry_failed_ocr),
        max_memory_mb=int(payload.get("max_memory_mb", current.max_memory_mb)),
    ).normalized()

    db.set_setting("ocr_enabled", "1" if updated.enabled else "0")
    db.set_setting("ocr_language", updated.language)
    db.set_setting("ocr_dpi", str(updated.dpi))
    db.set_setting("ocr_parallel_workers", str(updated.parallel_workers))
    db.set_setting("ocr_auto", "1" if updated.auto_ocr else "0")
    db.set_setting("ocr_retry_failed", "1" if updated.retry_failed_ocr else "0")
    db.set_setting("ocr_max_memory_mb", str(updated.max_memory_mb))
    return updated


def _candidate_exe_names() -> tuple[str, ...]:
    if sys.platform == "win32":
        return ("tesseract.exe",)
    return ("tesseract.exe", "tesseract")


def _candidate_bundled_ocr_dirs() -> list[Path]:
    """Return candidate bundled OCR directories derived strictly from app installation layout."""
    dirs: list[Path] = []
    seen: set[str] = set()

    def _add(p: Path | None) -> None:
        if p is None:
            return
        try:
            key = str(p.resolve(strict=False))
        except Exception:
            key = str(p)
        if key not in seen:
            seen.add(key)
            dirs.append(p)

    env_ocr_dir = os.environ.get("UOL_OCR_DIR", "").strip()
    if env_ocr_dir:
        _add(Path(env_ocr_dir))

    env_resources_dir = os.environ.get("UOL_RESOURCES_DIR", "").strip()
    if env_resources_dir:
        _add(Path(env_resources_dir) / "ocr")

    # Packaged Windows layout:
    # <InstallDir>/resources/backend/uol-backend.exe  ->  <InstallDir>/resources/ocr/
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        _add(exe_dir.parent / "ocr")
        _add(exe_dir / "ocr")
        _add(exe_dir.parent.parent / "resources" / "ocr")
        _add(exe_dir / "tesseract")

    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        mp = Path(meipass)
        _add(mp / "ocr")
        _add(mp / "tesseract")

    # Development / source repository layout (<repo>/resources/ocr)
    repo_root = Path(__file__).resolve().parent.parent
    _add(repo_root / "resources" / "ocr")

    return dirs


def _resolve_tessdata_dir(ocr_dir: Path) -> Path | None:
    tess_env = os.environ.get("UOL_TESSDATA_DIR", "").strip()
    if tess_env:
        env_path = Path(tess_env)
        if env_path.is_dir():
            return env_path.resolve()
    fallback = ocr_dir / "tessdata"
    return fallback.resolve() if fallback.is_dir() else None


def resolve_ocr_bundle_paths(tesseract_cmd: str | None = None) -> OcrBundlePaths:
    """Resolve bundled OCR executable, DLL directory, and tessdata directory without global PATH."""
    if tesseract_cmd:
        cand = Path(tesseract_cmd)
        if cand.is_file():
            resolved_exe = cand.resolve()
            ocr_dir = resolved_exe.parent
            dll_dir = ocr_dir / "dll"
            tess_dir = _resolve_tessdata_dir(ocr_dir)
            return OcrBundlePaths(
                executable=resolved_exe,
                ocr_dir=ocr_dir,
                dll_dir=dll_dir.resolve() if dll_dir.is_dir() else None,
                tessdata_dir=tess_dir,
                source="override",
            )
        return OcrBundlePaths(
            executable=None,
            ocr_dir=cand.parent if cand.parent else None,
            dll_dir=None,
            tessdata_dir=None,
            source="missing",
        )

    exe_names = _candidate_exe_names()
    for ocr_dir in _candidate_bundled_ocr_dirs():
        for exe_name in exe_names:
            cand = ocr_dir / exe_name
            if cand.is_file():
                resolved_exe = cand.resolve()
                resolved_ocr_dir = resolved_exe.parent
                dll_dir = resolved_ocr_dir / "dll"
                tess_dir = _resolve_tessdata_dir(resolved_ocr_dir)
                return OcrBundlePaths(
                    executable=resolved_exe,
                    ocr_dir=resolved_ocr_dir,
                    dll_dir=dll_dir.resolve() if dll_dir.is_dir() else None,
                    tessdata_dir=tess_dir,
                    source="bundled",
                )

    # Check if an ocr_dir exists even if executable is missing (helpful for partial/broken bundle error diagnostics)
    first_existing_dir = next((d for d in _candidate_bundled_ocr_dirs() if d.is_dir()), None)
    if first_existing_dir is not None:
        resolved_first = first_existing_dir.resolve()
        dll_dir = resolved_first / "dll"
        tess_dir = _resolve_tessdata_dir(resolved_first)
        return OcrBundlePaths(
            executable=None,
            ocr_dir=resolved_first,
            dll_dir=dll_dir.resolve() if dll_dir.is_dir() else None,
            tessdata_dir=tess_dir,
            source="missing",
        )

    return OcrBundlePaths(
        executable=None,
        ocr_dir=None,
        dll_dir=None,
        tessdata_dir=None,
        source="missing",
    )


def find_tesseract_executable(tesseract_cmd: str | None = None) -> str | None:
    """Locate bundled Tesseract executable from application directory without relying on global PATH."""
    bundle = resolve_ocr_bundle_paths(tesseract_cmd)
    if bundle.executable is not None and bundle.executable.is_file():
        return str(bundle.executable)
    return None


def _windows_system_root() -> str:
    sys_root = os.environ.get("SystemRoot") or os.environ.get("WINDIR")
    if sys_root:
        return sys_root
    if sys.platform == "win32":
        try:
            import ctypes

            buf = ctypes.create_unicode_buffer(260)
            length = ctypes.windll.kernel32.GetWindowsDirectoryW(buf, len(buf))
            if length:
                return buf.value
        except Exception:
            pass
    return r"C:\Windows"


def _build_ocr_subprocess_env(bundle: OcrBundlePaths) -> dict[str, str]:
    """Build isolated subprocess environment with TESSDATA_PREFIX and bundled dll/ search paths."""
    env = os.environ.copy()
    path_parts: list[str] = []
    if bundle.dll_dir is not None and bundle.dll_dir.is_dir():
        path_parts.append(str(bundle.dll_dir))
    if bundle.ocr_dir is not None and bundle.ocr_dir.is_dir():
        path_parts.append(str(bundle.ocr_dir))

    existing_path = env.get("PATH", "")
    if path_parts:
        env["PATH"] = (
            os.pathsep.join(path_parts) + (os.pathsep + existing_path if existing_path else "")
        )

    if bundle.tessdata_dir is not None and bundle.tessdata_dir.is_dir():
        env["TESSDATA_PREFIX"] = str(bundle.tessdata_dir)

    if sys.platform == "win32":
        sys_root = next(
            (v for k, v in env.items() if k.upper() == "SYSTEMROOT" and v),
            "",
        )
        if not sys_root:
            sys_root = _windows_system_root()
            env["SystemRoot"] = sys_root
        if not any(k.upper() == "COMSPEC" and v for k, v in env.items()):
            comspec_cand = Path(sys_root) / "System32" / "cmd.exe"
            if comspec_cand.is_file():
                env["ComSpec"] = str(comspec_cand)

    return env


def _run_ocr_subprocess(
    cmd: list[str],
    *,
    env: dict[str, str],
    creation_flags: int,
    timeout: int,
    text: bool = False,
    input_bytes: bytes | None = None,
) -> subprocess.CompletedProcess:
    """Run bundled OCR executable, wrapping Windows .cmd/.bat shims via ComSpec safely."""
    if sys.platform == "win32" and cmd and Path(cmd[0]).suffix.lower() in (".cmd", ".bat"):
        comspec = next(
            (v for k, v in env.items() if k.upper() == "COMSPEC" and v),
            "",
        ) or os.path.join(_windows_system_root(), "System32", "cmd.exe")
        inner_cmd = subprocess.list2cmdline(cmd)
        cmd_line = f'"{comspec}" /d /s /c "{inner_cmd}"'
        return subprocess.run(
            cmd_line,
            executable=comspec,
            input=input_bytes,
            capture_output=True,
            text=text,
            timeout=timeout,
            shell=False,
            check=False,
            env=env,
            creationflags=creation_flags,
        )

    return subprocess.run(
        cmd,
        input=input_bytes,
        capture_output=True,
        text=text,
        timeout=timeout,
        shell=False,
        check=False,
        env=env,
        creationflags=creation_flags,
    )


def _subprocess_creation_flags() -> int:
    if sys.platform == "win32":
        return int(getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000))
    return 0


def _build_bundle_repair_instructions(
    missing_binary: bool,
    missing_langs: list[str],
    bundle: OcrBundlePaths,
) -> list[str]:
    steps: list[str] = []
    if missing_binary:
        steps.append(
            "1. Komponen OCR internal (resources/ocr/tesseract.exe) tidak ditemukan atau gagal dijalankan."
        )
        steps.append(
            "2. Anda tidak perlu mengunduh Tesseract secara terpisah; jalankan ulang installer resmi Universal Offline Library (mode Repair/Install) untuk memulihkan direktori resources/ocr."
        )
    elif missing_langs:
        tess_loc = str(bundle.tessdata_dir or "resources/ocr/tessdata")
        steps.append(
            f"1. Data bahasa OCR terbundel belum lengkap atau rusak pada {tess_loc} (kurang: {', '.join(missing_langs)})."
        )
        steps.append(
            "2. Jalankan ulang installer resmi Universal Offline Library untuk memulihkan berkas .traineddata terbundel tanpa koneksi internet tambahan."
        )
    return steps


def _parse_tesseract_version(version_output: str) -> str | None:
    for line in version_output.splitlines():
        tok = line.strip()
        if not tok:
            continue
        if tok.lower().startswith("tesseract"):
            parts = tok.split()
            if len(parts) >= 2:
                return parts[1].lstrip("v")
            return tok
    return None


def detect_tesseract_capabilities(
    requested_language: str = "ind+eng",
    tesseract_cmd: str | None = None,
) -> OcrCapabilities:
    """Detect bundled Tesseract binary, DLL execution health, version, and local language packs."""
    if find_tesseract_executable is not _ORIG_FIND_TESSERACT_EXECUTABLE:
        # Respect test patches on ocr_engine.find_tesseract_executable
        patched_exe = find_tesseract_executable(tesseract_cmd)
        if not patched_exe:
            bundle = OcrBundlePaths(None, None, None, None, "missing")
        else:
            bundle = resolve_ocr_bundle_paths(patched_exe)
            if bundle.executable is None:
                cand = Path(patched_exe)
                bundle = OcrBundlePaths(
                    executable=cand,
                    ocr_dir=cand.parent,
                    dll_dir=(cand.parent / "dll") if (cand.parent / "dll").is_dir() else None,
                    tessdata_dir=(cand.parent / "tessdata")
                    if (cand.parent / "tessdata").is_dir()
                    else None,
                    source="override",
                )
    else:
        bundle = resolve_ocr_bundle_paths(tesseract_cmd)

    if bundle.executable is None or not bundle.executable.is_file():
        return OcrCapabilities(
            tesseract_installed=False,
            tesseract_path=None,
            installed_languages=[],
            has_ind=False,
            has_eng=False,
            missing_languages=["ind", "eng"],
            ready=False,
            notice=(
                "Komponen Tesseract OCR terbundel (tesseract.exe) tidak ditemukan pada folder instalasi aplikasi. "
                "Dokumen scan tetap tersimpan aman dan dapat dicari melalui judul atau metadata; "
                "jalankan ulang installer resmi aplikasi untuk memulihkan modul OCR offline."
            ),
            install_instructions=_build_bundle_repair_instructions(True, ["ind", "eng"], bundle),
            tesseract_version=None,
            tessdata_dir=str(bundle.tessdata_dir) if bundle.tessdata_dir else None,
            dll_dir=str(bundle.dll_dir) if bundle.dll_dir else None,
            has_osd=False,
            bundled=False,
            source="missing",
            executable_ok=False,
            error_details=["Executable OCR terbundel tidak ditemukan di resources/ocr/."],
        )

    exe = str(bundle.executable)
    env = _build_ocr_subprocess_env(bundle)
    creation_flags = _subprocess_creation_flags()
    error_details: list[str] = []

    # 1. Verify executable launches and inspect version
    version_str: str | None = None
    try:
        ver_proc = _run_ocr_subprocess(
            [exe, "--version"],
            env=env,
            creation_flags=creation_flags,
            timeout=10,
            text=True,
        )
        if ver_proc.returncode != 0:
            stderr_msg = (ver_proc.stderr or ver_proc.stdout or "").strip()
            error_details.append(
                f"Tesseract mengembalikan kode keluar {ver_proc.returncode}: {stderr_msg or 'gagal eksekusi'}"
            )
        else:
            version_str = _parse_tesseract_version(f"{ver_proc.stdout}\n{ver_proc.stderr}")
    except Exception as exc:
        logger.warning("Gagal memeriksa versi Tesseract terbundel (%s): %s", exe, exc)
        return OcrCapabilities(
            tesseract_installed=False,
            tesseract_path=exe,
            installed_languages=[],
            has_ind=False,
            has_eng=False,
            missing_languages=["ind", "eng"],
            ready=False,
            notice=(
                f"Executable OCR terbundel ditemukan di {exe}, tetapi gagal dijalankan ({exc}). "
                "Periksa kelengkapan DLL di resources/ocr/dll/ atau jalankan ulang installer aplikasi."
            ),
            install_instructions=_build_bundle_repair_instructions(True, ["ind", "eng"], bundle),
            tesseract_version=None,
            tessdata_dir=str(bundle.tessdata_dir) if bundle.tessdata_dir else None,
            dll_dir=str(bundle.dll_dir) if bundle.dll_dir else None,
            has_osd=False,
            bundled=bundle.source == "bundled",
            source=bundle.source,
            executable_ok=False,
            error_details=[str(exc)],
        )

    # 2. Verify tessdata files directly and list available languages using --tessdata-dir
    cmd_list_langs = [exe]
    if bundle.tessdata_dir is not None and bundle.tessdata_dir.is_dir():
        cmd_list_langs.extend(["--tessdata-dir", str(bundle.tessdata_dir)])
    cmd_list_langs.append("--list-langs")

    try:
        proc = _run_ocr_subprocess(
            cmd_list_langs,
            env=env,
            creation_flags=creation_flags,
            timeout=10,
            text=True,
        )
        langs: list[str] = []
        if proc.returncode != 0:
            err_msg = (proc.stderr or proc.stdout or "").strip()
            error_details.append(
                err_msg or f"--list-langs keluar dengan kode {proc.returncode}"
            )
        else:
            combined = f"{proc.stdout}\n{proc.stderr}"
            for line in combined.splitlines():
                tok = line.strip()
                if not tok:
                    continue
                low = tok.lower()
                if low.startswith("list of available languages"):
                    continue
                if low.startswith("error ") or low.startswith("failed "):
                    error_details.append(tok)
                    continue
                langs.append(tok)
    except Exception as exc:
        logger.warning("Gagal memeriksa daftar bahasa Tesseract terbundel (%s): %s", exe, exc)
        return OcrCapabilities(
            tesseract_installed=False,
            tesseract_path=exe,
            installed_languages=[],
            has_ind=False,
            has_eng=False,
            missing_languages=["ind", "eng"],
            ready=False,
            notice=(
                f"Komponen OCR terbundel di {exe} gagal membaca daftar bahasa: {exc}. "
                "Jalankan ulang installer aplikasi untuk memulihkan berkas OCR."
            ),
            install_instructions=_build_bundle_repair_instructions(True, ["ind", "eng"], bundle),
            tesseract_version=version_str,
            tessdata_dir=str(bundle.tessdata_dir) if bundle.tessdata_dir else None,
            dll_dir=str(bundle.dll_dir) if bundle.dll_dir else None,
            has_osd=False,
            bundled=bundle.source == "bundled",
            source=bundle.source,
            executable_ok=False,
            error_details=[str(exc)],
        )

    lang_set = set(langs)
    # Also ensure non-empty traineddata files exist inside bundled tessdata_dir if tessdata_dir is present
    if bundle.tessdata_dir is not None and bundle.tessdata_dir.is_dir():
        for code in ("ind", "eng"):
            trained = bundle.tessdata_dir / f"{code}.traineddata"
            if code in lang_set and (not trained.is_file() or trained.stat().st_size <= 0):
                lang_set.discard(code)
                error_details.append(f"Berkas {code}.traineddata kosong atau rusak di {bundle.tessdata_dir}.")
        osd_file = bundle.tessdata_dir / "osd.traineddata"
        has_osd = "osd" in lang_set and osd_file.is_file() and osd_file.stat().st_size > 0
    else:
        has_osd = "osd" in lang_set

    has_ind = "ind" in lang_set
    has_eng = "eng" in lang_set
    executable_ok = len(error_details) == 0 or bool(lang_set)

    required = [part for part in requested_language.split("+") if part in ("ind", "eng")] or ["ind", "eng"]
    missing_langs = [lang for lang in required if lang not in lang_set]
    ready = executable_ok and len(missing_langs) == 0

    if ready and has_ind and has_eng:
        notice = OCR_READY_NOTICE
    elif ready:
        notice = f"OCR siap digunakan — Bahasa tersedia: {', '.join(sorted(lang_set))}."
    else:
        notice = (
            f"Komponen OCR terbundel ditemukan, tetapi bahasa berikut hilang atau rusak: "
            f"{', '.join(missing_langs or ['ind', 'eng'])}. "
            "Jalankan ulang installer resmi aplikasi untuk memulihkan berkas tessdata terbundel."
        )

    return OcrCapabilities(
        tesseract_installed=True,
        tesseract_path=exe,
        installed_languages=sorted(lang_set),
        has_ind=has_ind,
        has_eng=has_eng,
        missing_languages=missing_langs,
        ready=ready,
        notice=notice,
        install_instructions=[] if ready else _build_bundle_repair_instructions(False, missing_langs, bundle),
        tesseract_version=version_str,
        tessdata_dir=str(bundle.tessdata_dir) if bundle.tessdata_dir else None,
        dll_dir=str(bundle.dll_dir) if bundle.dll_dir else None,
        has_osd=has_osd,
        bundled=bundle.source == "bundled",
        source=bundle.source,
        executable_ok=executable_ok,
        error_details=error_details,
    )


_ORIG_FIND_TESSERACT_EXECUTABLE = find_tesseract_executable


def resolve_effective_language(requested_language: str, capabilities: OcrCapabilities) -> str | None:
    """Return usable Tesseract language code from installed packs, or None if unusable."""
    if not capabilities.tesseract_installed or not capabilities.executable_ok:
        return None
    parts = [p for p in requested_language.split("+") if p in capabilities.installed_languages]
    if not parts:
        return None
    return "+".join(parts)


def ocr_pdf_page(
    pdf_path: str | Path,
    page_number: int,
    language: str = "ind+eng",
    dpi: int = 200,
    tesseract_cmd: str | None = None,
) -> str:
    """Render a single PDF page with PyMuPDF and run bundled offline Tesseract OCR."""
    if language not in ALLOWED_OCR_LANGUAGES:
        if not all(part in ("ind", "eng") for part in language.split("+") if part):
            raise ValueError(f"Kode bahasa OCR tidak valid: {language}")
    safe_dpi = max(150, min(300, int(dpi)))

    if find_tesseract_executable is not _ORIG_FIND_TESSERACT_EXECUTABLE:
        exe_str = find_tesseract_executable(tesseract_cmd)
        bundle = resolve_ocr_bundle_paths(exe_str) if exe_str else OcrBundlePaths(None, None, None, None, "missing")
    else:
        bundle = resolve_ocr_bundle_paths(tesseract_cmd)

    if bundle.executable is None or not bundle.executable.is_file():
        raise RuntimeError(
            "Komponen Tesseract OCR terbundel tidak ditemukan pada direktori aplikasi."
        )
    exe = str(bundle.executable)
    env = _build_ocr_subprocess_env(bundle)
    creation_flags = _subprocess_creation_flags()

    import fitz  # PyMuPDF
    from PIL import Image, ImageOps

    pix = None
    img = None
    gray = None
    buf = None
    try:
        with fitz.open(str(pdf_path)) as doc:
            idx = page_number - 1
            if idx < 0 or idx >= len(doc):
                raise IndexError(f"Nomor halaman {page_number} di luar batas dokumen.")
            page = doc.load_page(idx)
            pix = page.get_pixmap(dpi=safe_dpi, alpha=False)
            img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            pix = None  # release native pixmap RAM immediately

        gray = ImageOps.grayscale(img)
        img.close()
        img = None

        buf = io.BytesIO()
        gray.save(buf, format="PNG")
        cmd = [exe, "stdin", "stdout"]
        if bundle.tessdata_dir is not None and bundle.tessdata_dir.is_dir():
            cmd.extend(["--tessdata-dir", str(bundle.tessdata_dir)])
        cmd.extend(["-l", language, "--dpi", str(safe_dpi)])

        proc = _run_ocr_subprocess(
            cmd,
            env=env,
            creation_flags=creation_flags,
            timeout=60,
            text=False,
            input_bytes=buf.getvalue(),
        )
        if proc.returncode != 0:
            stderr_txt = proc.stderr.decode("utf-8", errors="replace").strip()
            raise RuntimeError(f"Tesseract gagal (kode {proc.returncode}): {stderr_txt}")
        return proc.stdout.decode("utf-8", errors="replace").strip()
    finally:
        if buf is not None:
            buf.close()
        if gray is not None:
            gray.close()
        if img is not None:
            img.close()
        pix = None


def capabilities_to_dict(cap: OcrCapabilities) -> dict:
    return asdict(cap)
