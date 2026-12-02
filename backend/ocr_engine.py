"""Offline local Tesseract OCR engine for Universal Offline Library (Windows & Desktop)."""
from __future__ import annotations

import hashlib
import io
import logging
import os
import shutil
import subprocess
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path

from database import LibraryDatabase

logger = logging.getLogger("uol.ocr_engine")

ALLOWED_OCR_LANGUAGES = ("ind", "eng", "ind+eng")
ALLOWED_OCR_DPI = (200, 300)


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


def find_tesseract_executable(tesseract_cmd: str | None = None) -> str | None:
    """Locate local Tesseract binary offline without touching network resources."""
    if tesseract_cmd:
        cand = Path(tesseract_cmd)
        if cand.is_file():
            return str(cand)

    which_path = shutil.which("tesseract")
    if which_path:
        return which_path

    candidates: list[Path] = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "tesseract" / "tesseract.exe")
    if getattr(sys, "frozen", False):
        candidates.append(Path(sys.executable).resolve().parent / "tesseract" / "tesseract.exe")

    local_app_data = os.environ.get("LOCALAPPDATA", "")
    candidates.extend(
        [
            Path(r"C:\Program Files\Tesseract-OCR\tesseract.exe"),
            Path(r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe"),
        ]
    )
    if local_app_data:
        candidates.append(Path(local_app_data) / "Programs" / "Tesseract-OCR" / "tesseract.exe")

    for cand in candidates:
        if cand.is_file():
            return str(cand)
    return None


def _build_install_instructions(missing_binary: bool, missing_langs: list[str]) -> list[str]:
    steps: list[str] = []
    if missing_binary:
        steps.append(
            "1. Unduh installer offline Tesseract OCR untuk Windows (UB-Mannheim Tesseract 5.x) saat perangkat terhubung internet, lalu jalankan instalasi lokal."
        )
        steps.append(
            "2. Saat instalasi, centang komponen bahasa 'Indonesian (ind)' dan 'English (eng)' pada bagian Additional language data."
        )
        steps.append(
            "3. Pastikan folder instalasi (misalnya C:\\Program Files\\Tesseract-OCR) terdaftar di PATH atau berada di lokasi bawaan Windows, lalu mulai ulang aplikasi."
        )
    elif missing_langs:
        steps.append(
            f"1. Paket bahasa Tesseract belum lengkap (kurang: {', '.join(missing_langs)})."
        )
        steps.append(
            "2. Salin berkas ind.traineddata dan eng.traineddata ke folder tessdata (misalnya C:\\Program Files\\Tesseract-OCR\\tessdata\\)."
        )
        steps.append(
            "3. Setelah berkas .traineddata tersedia secara lokal, klik 'Coba OCR Ulang' tanpa memerlukan internet."
        )
    return steps


def detect_tesseract_capabilities(
    requested_language: str = "ind+eng",
    tesseract_cmd: str | None = None,
) -> OcrCapabilities:
    """Detect whether local Tesseract OCR and requested language packs (ind/eng) are available."""
    exe = find_tesseract_executable(tesseract_cmd)
    if not exe:
        return OcrCapabilities(
            tesseract_installed=False,
            tesseract_path=None,
            installed_languages=[],
            has_ind=False,
            has_eng=False,
            missing_languages=["ind", "eng"],
            ready=False,
            notice=(
                "Tesseract OCR belum terpasang pada komputer ini. "
                "Dokumen scan tetap disimpan dan dapat dicari lewat judul atau metadata, "
                "namun OCR isi halaman membutuhkan pemasangan Tesseract lokal (tidak menggunakan layanan cloud)."
            ),
            install_instructions=_build_install_instructions(True, ["ind", "eng"]),
        )

    try:
        proc = subprocess.run(
            [exe, "--list-langs"],
            capture_output=True,
            text=True,
            timeout=10,
            shell=False,
            check=False,
        )
        combined = f"{proc.stdout}\n{proc.stderr}"
        langs = []
        for line in combined.splitlines():
            tok = line.strip()
            if not tok or tok.lower().startswith("list of available languages"):
                continue
            langs.append(tok)
    except Exception as exc:
        logger.warning("Gagal memeriksa daftar bahasa Tesseract (%s): %s", exe, exc)
        return OcrCapabilities(
            tesseract_installed=False,
            tesseract_path=exe,
            installed_languages=[],
            has_ind=False,
            has_eng=False,
            missing_languages=["ind", "eng"],
            ready=False,
            notice=f"Tesseract ditemukan di {exe}, tetapi gagal dijalankan: {exc}",
            install_instructions=_build_install_instructions(True, ["ind", "eng"]),
        )

    lang_set = set(langs)
    has_ind = "ind" in lang_set
    has_eng = "eng" in lang_set
    required = [part for part in requested_language.split("+") if part in ("ind", "eng")] or ["ind", "eng"]
    missing_langs = [lang for lang in required if lang not in lang_set]
    ready = len(missing_langs) == 0

    if ready:
        notice = f"Tesseract OCR lokal siap digunakan (bahasa tersedia: {', '.join(sorted(lang_set))})."
    else:
        notice = (
            f"Tesseract OCR terpasang, tetapi paket bahasa berikut belum tersedia: {', '.join(missing_langs)}. "
            "Pasang berkas traineddata lokal agar OCR berjalan offline."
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
        install_instructions=_build_install_instructions(False, missing_langs),
    )


def resolve_effective_language(requested_language: str, capabilities: OcrCapabilities) -> str | None:
    """Return usable Tesseract language code from installed packs, or None if unusable."""
    if not capabilities.tesseract_installed:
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
    """Render a single PDF page with PyMuPDF and run local Tesseract OCR with strict RAM cleanup."""
    if language not in ALLOWED_OCR_LANGUAGES:
        # Allow single fallback if only ind or eng was resolved
        if not all(part in ("ind", "eng") for part in language.split("+") if part):
            raise ValueError(f"Kode bahasa OCR tidak valid: {language}")
    safe_dpi = max(150, min(300, int(dpi)))

    exe = find_tesseract_executable(tesseract_cmd)
    if not exe:
        raise RuntimeError("Tesseract OCR tidak ditemukan pada sistem lokal.")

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

        try:
            import pytesseract  # type: ignore

            pytesseract.pytesseract.tesseract_cmd = exe
            text = pytesseract.image_to_string(gray, lang=language, config=f"--dpi {safe_dpi}")
            return (text or "").strip()
        except ImportError:
            buf = io.BytesIO()
            gray.save(buf, format="PNG")
            proc = subprocess.run(
                [exe, "stdin", "stdout", "-l", language, "--dpi", str(safe_dpi)],
                input=buf.getvalue(),
                capture_output=True,
                timeout=60,
                shell=False,
                check=False,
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
