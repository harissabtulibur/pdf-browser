"""Automated tests for bundled Tesseract OCR discovery, offline execution, spaces in paths, and FTS5 integration."""
from __future__ import annotations

import json
import os
import shutil
import socket
import stat
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

TESTS_DIR = Path(__file__).resolve().parent
ROOT_DIR = TESTS_DIR.parent
sys.path.insert(0, str(ROOT_DIR / "backend"))
sys.path.insert(0, str(TESTS_DIR / "fixtures"))

import ocr_engine  # noqa: E402
from database import LibraryDatabase  # noqa: E402
from generator import create_minimal_pdf_bytes  # noqa: E402
from indexer import LibraryIndexer  # noqa: E402
from library_manager import LibraryManager  # noqa: E402
from main import handle_command  # noqa: E402
from ocr_engine import (  # noqa: E402
    OCR_READY_NOTICE,
    detect_tesseract_capabilities,
    find_tesseract_executable,
    ocr_pdf_page,
    resolve_ocr_bundle_paths,
)
from search import SearchQuery, search_documents  # noqa: E402


def _create_fake_bundled_ocr_dir(
    ocr_dir: Path,
    *,
    with_ind: bool = True,
    with_eng: bool = True,
    with_osd: bool = True,
    with_dll: bool = True,
    require_dll_in_path: bool = True,
    require_tessdata_dir: bool = True,
) -> Path:
    """Create a realistic bundled resources/ocr layout with an executable shim."""
    ocr_dir.mkdir(parents=True, exist_ok=True)
    dll_dir = ocr_dir / "dll"
    tessdata_dir = ocr_dir / "tessdata"
    if with_dll:
        dll_dir.mkdir(parents=True, exist_ok=True)
        (dll_dir / "libtesseract-5.dll").write_bytes(b"MZ_FAKE_DLL_TESSERACT")
        (dll_dir / "liblept-5.dll").write_bytes(b"MZ_FAKE_DLL_LEPTONICA")
    tessdata_dir.mkdir(parents=True, exist_ok=True)

    langs: list[str] = []
    if with_ind:
        (tessdata_dir / "ind.traineddata").write_bytes(b"TESSDATA_FAST_IND" * 128)
        langs.append("ind")
    if with_eng:
        (tessdata_dir / "eng.traineddata").write_bytes(b"TESSDATA_FAST_ENG" * 128)
        langs.append("eng")
    if with_osd:
        (tessdata_dir / "osd.traineddata").write_bytes(b"TESSDATA_FAST_OSD" * 128)
        langs.append("osd")

    script_body = f'''import os, sys
from pathlib import Path

args = sys.argv[1:]
req_dll = {require_dll_in_path!r}
req_tess = {require_tessdata_dir!r}
expected_dll = str(Path(__file__).resolve().parent / "dll")
expected_tess = str(Path(__file__).resolve().parent / "tessdata")

if req_dll and expected_dll not in os.environ.get("PATH", ""):
    sys.stderr.write("Missing bundled dll dir in PATH\\n")
    sys.exit(2)

tess_dir_arg = None
if "--tessdata-dir" in args:
    idx = args.index("--tessdata-dir")
    if idx + 1 < len(args):
        tess_dir_arg = args[idx + 1]

if req_tess:
    if os.environ.get("TESSDATA_PREFIX") != expected_tess:
        sys.stderr.write(f"TESSDATA_PREFIX mismatch: {{os.environ.get('TESSDATA_PREFIX')}}\\n")
        sys.exit(3)
    if ("--list-langs" in args or "stdin" in args) and tess_dir_arg != expected_tess:
        sys.stderr.write(f"--tessdata-dir mismatch: {{tess_dir_arg}}\\n")
        sys.exit(4)

active_tess = Path(tess_dir_arg or os.environ.get("TESSDATA_PREFIX") or expected_tess)
available = sorted(p.stem for p in active_tess.glob("*.traineddata") if p.stat().st_size > 0)

if "--version" in args:
    sys.stdout.write("tesseract v5.5.0.20241111\\n leptonica-1.85.0\\n")
    sys.exit(0)

if "--list-langs" in args:
    sys.stdout.write(f"List of available languages in {{active_tess}} ({{len(available)}}):\\n")
    for l in available:
        sys.stdout.write(l + "\\n")
    sys.exit(0)

if "stdin" in args:
    _raw = sys.stdin.buffer.read()
    lang = "eng"
    if "-l" in args:
        lidx = args.index("-l")
        if lidx + 1 < len(args):
            lang = args[lidx + 1]
    for part in lang.split("+"):
        if part not in available:
            sys.stderr.write(f"Error opening data file {{part}}.traineddata\\n")
            sys.exit(1)
    log_file = os.environ.get("UOL_SHIM_LOG")
    if log_file:
        with open(log_file, "a", encoding="utf-8") as fh:
            fh.write(json_line := ("LANG=" + lang + "|TESS=" + str(active_tess) + "\\n"))
    if lang == "ind":
        sys.stdout.write("Arsip Proklamasi Kemerdekaan Indonesia teks hasil OCR lokal.")
    elif lang == "eng":
        sys.stdout.write("Archive of offline English technical manual OCR output.")
    else:
        sys.stdout.write("Dokumen dwi-bahasa Indonesian and English offline OCR text.")
    sys.exit(0)
'''

    if sys.platform == "win32":
        py_script = ocr_dir / "_tesseract_shim.py"
        py_script.write_text(script_body, encoding="utf-8")
        exe_path = ocr_dir / "tesseract.cmd"
        exe_path.write_text(f'@echo off\r\n"{sys.executable}" "{py_script}" %*\r\n', encoding="utf-8")
        return exe_path

    exe_path = ocr_dir / "tesseract"
    exe_path.write_text(f"#!{sys.executable}\n{script_body}", encoding="utf-8")
    exe_path.chmod(exe_path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return exe_path


def _install_fake_fitz_and_pil():
    """Provide deterministic fake fitz and PIL modules for headless sandbox OCR pipeline tests."""
    fake_fitz = types.ModuleType("fitz")

    class FakePixmap:
        width = 8
        height = 8
        samples = b"\xff" * (8 * 8 * 3)

    class FakePage:
        def __init__(self, text: str) -> None:
            self._text = text

        def get_text(self, mode: str = "text") -> str:
            return self._text

        def get_pixmap(self, dpi: int = 200, alpha: bool = False) -> FakePixmap:
            return FakePixmap()

    class FakeDoc:
        def __init__(self, path: str) -> None:
            self.needs_pass = False
            self.metadata = {"title": Path(path).stem, "author": "Uji OCR"}
            self._pages = [""]

        def __len__(self) -> int:
            return len(self._pages)

        def load_page(self, idx: int) -> FakePage:
            return FakePage(self._pages[idx])

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

    fake_fitz.open = lambda p: FakeDoc(str(p))

    fake_pil = types.ModuleType("PIL")
    fake_pil_image = types.ModuleType("PIL.Image")
    fake_pil_ops = types.ModuleType("PIL.ImageOps")

    class FakeImageObj:
        def save(self, buf, format="PNG"):
            buf.write(b"\x89PNG\r\n\x1a\nFAKEPNGDATA")

        def close(self):
            pass

    fake_pil_image.frombytes = lambda mode, size, data: FakeImageObj()
    fake_pil_ops.grayscale = lambda img: FakeImageObj()
    fake_pil.Image = fake_pil_image
    fake_pil.ImageOps = fake_pil_ops

    return {
        "fitz": fake_fitz,
        "PIL": fake_pil,
        "PIL.Image": fake_pil_image,
        "PIL.ImageOps": fake_pil_ops,
    }


class OcrBundlingTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp_dir.name)
        self.db_path = self.root / "library.db"
        self.db = LibraryDatabase(self.db_path)
        self.db.initialize()

    def tearDown(self) -> None:
        self.tmp_dir.cleanup()

    def test_01_ocr_available_in_installed_app_layout_without_env_override(self) -> None:
        install_root = self.root / "InstalledApp"
        backend_exe = install_root / "resources" / "backend" / "uol-backend.exe"
        backend_exe.parent.mkdir(parents=True)
        backend_exe.write_bytes(b"FAKE_FROZEN_BACKEND")

        ocr_dir = install_root / "resources" / "ocr"
        ocr_dir.mkdir(parents=True)
        (ocr_dir / "dll").mkdir()
        (ocr_dir / "dll" / "libtesseract-5.dll").write_bytes(b"DLL")
        (ocr_dir / "tessdata").mkdir()
        (ocr_dir / "tessdata" / "ind.traineddata").write_bytes(b"IND" * 100)
        (ocr_dir / "tessdata" / "eng.traineddata").write_bytes(b"ENG" * 100)
        (ocr_dir / "tessdata" / "osd.traineddata").write_bytes(b"OSD" * 100)
        win_exe = ocr_dir / "tesseract.exe"
        win_exe.write_bytes(b"EXE")

        clean_env = {k: v for k, v in os.environ.items() if k not in ("UOL_OCR_DIR", "UOL_RESOURCES_DIR", "UOL_TESSDATA_DIR")}
        with (
            patch.dict(os.environ, clean_env, clear=True),
            patch.object(sys, "frozen", True, create=True),
            patch.object(sys, "executable", str(backend_exe)),
            patch("ocr_engine._candidate_exe_names", return_value=("tesseract.exe",)),
        ):
            bundle = resolve_ocr_bundle_paths()
            self.assertEqual(bundle.source, "bundled")
            self.assertEqual(bundle.executable, win_exe.resolve())
            self.assertEqual(bundle.dll_dir, (ocr_dir / "dll").resolve())
            self.assertEqual(bundle.tessdata_dir, (ocr_dir / "tessdata").resolve())

    def test_02_bundled_tesseract_executes_from_application_folder(self) -> None:
        ocr_dir = self.root / "resources" / "ocr"
        shim_exe = _create_fake_bundled_ocr_dir(ocr_dir)

        with patch.dict(os.environ, {"UOL_OCR_DIR": str(ocr_dir), "UOL_TESSDATA_DIR": str(ocr_dir / "tessdata")}):
            cap = detect_tesseract_capabilities("ind+eng", tesseract_cmd=str(shim_exe))

        self.assertTrue(cap.tesseract_installed)
        self.assertTrue(cap.executable_ok)
        self.assertTrue(cap.ready)
        self.assertEqual(cap.tesseract_version, "5.5.0.20241111")
        self.assertEqual(cap.notice, OCR_READY_NOTICE)

    def test_03_indonesian_language_available_and_missing_reports_clearly(self) -> None:
        ocr_ok = self.root / "ocr_ok"
        shim_ok = _create_fake_bundled_ocr_dir(ocr_ok, with_ind=True, with_eng=True)
        with patch.dict(os.environ, {"UOL_OCR_DIR": str(ocr_ok), "UOL_TESSDATA_DIR": str(ocr_ok / "tessdata")}):
            cap_ok = detect_tesseract_capabilities("ind+eng", tesseract_cmd=str(shim_ok))
        self.assertTrue(cap_ok.has_ind)
        self.assertIn("ind", cap_ok.installed_languages)

        ocr_missing_ind = self.root / "ocr_no_ind"
        shim_no_ind = _create_fake_bundled_ocr_dir(ocr_missing_ind, with_ind=False, with_eng=True)
        with patch.dict(
            os.environ,
            {"UOL_OCR_DIR": str(ocr_missing_ind), "UOL_TESSDATA_DIR": str(ocr_missing_ind / "tessdata")},
        ):
            cap_bad = detect_tesseract_capabilities("ind+eng", tesseract_cmd=str(shim_no_ind))
        self.assertFalse(cap_bad.has_ind)
        self.assertFalse(cap_bad.ready)
        self.assertIn("ind", cap_bad.missing_languages)
        # Never instruct users to download UB-Mannheim Tesseract separately
        joined = " ".join(cap_bad.install_instructions).lower()
        self.assertNotIn("ub-mannheim", joined)

    def test_04_english_and_osd_languages_available(self) -> None:
        ocr_dir = self.root / "resources" / "ocr"
        shim_exe = _create_fake_bundled_ocr_dir(ocr_dir, with_ind=True, with_eng=True, with_osd=True)
        with patch.dict(os.environ, {"UOL_OCR_DIR": str(ocr_dir), "UOL_TESSDATA_DIR": str(ocr_dir / "tessdata")}):
            cap = detect_tesseract_capabilities("ind+eng", tesseract_cmd=str(shim_exe))

        self.assertTrue(cap.has_eng)
        self.assertTrue(cap.has_osd)
        self.assertIn("eng", cap.installed_languages)
        self.assertIn("osd", cap.installed_languages)

    def test_05_ocr_indonesian_scanned_pdf(self) -> None:
        ocr_dir = self.root / "resources" / "ocr"
        shim_exe = _create_fake_bundled_ocr_dir(ocr_dir)
        pdf_path = self.root / "ScanIndonesia.pdf"
        pdf_path.write_bytes(create_minimal_pdf_bytes([""]))

        fake_mods = _install_fake_fitz_and_pil()
        with (
            patch.dict(sys.modules, fake_mods),
            patch.dict(os.environ, {"UOL_OCR_DIR": str(ocr_dir), "UOL_TESSDATA_DIR": str(ocr_dir / "tessdata")}),
        ):
            text = ocr_pdf_page(pdf_path, 1, language="ind", dpi=200, tesseract_cmd=str(shim_exe))

        self.assertIn("Proklamasi Kemerdekaan Indonesia", text)

    def test_06_ocr_english_scanned_pdf(self) -> None:
        ocr_dir = self.root / "resources" / "ocr"
        shim_exe = _create_fake_bundled_ocr_dir(ocr_dir)
        pdf_path = self.root / "ScanEnglish.pdf"
        pdf_path.write_bytes(create_minimal_pdf_bytes([""]))

        fake_mods = _install_fake_fitz_and_pil()
        with (
            patch.dict(sys.modules, fake_mods),
            patch.dict(os.environ, {"UOL_OCR_DIR": str(ocr_dir), "UOL_TESSDATA_DIR": str(ocr_dir / "tessdata")}),
        ):
            text = ocr_pdf_page(pdf_path, 1, language="eng", dpi=200, tesseract_cmd=str(shim_exe))

        self.assertIn("English technical manual", text)

    def test_07_ocr_works_completely_offline_without_network(self) -> None:
        ocr_dir = self.root / "resources" / "ocr"
        shim_exe = _create_fake_bundled_ocr_dir(ocr_dir)
        pdf_path = self.root / "OfflineScan.pdf"
        pdf_path.write_bytes(create_minimal_pdf_bytes([""]))
        fake_mods = _install_fake_fitz_and_pil()

        def _deny_network(*args, **kwargs):
            raise OSError("Network access is disabled in offline mode")

        with (
            patch("socket.socket", side_effect=_deny_network),
            patch("socket.create_connection", side_effect=_deny_network),
            patch.dict(sys.modules, fake_mods),
            patch.dict(os.environ, {"UOL_OCR_DIR": str(ocr_dir), "UOL_TESSDATA_DIR": str(ocr_dir / "tessdata")}),
        ):
            cap = detect_tesseract_capabilities("ind+eng", tesseract_cmd=str(shim_exe))
            self.assertTrue(cap.ready)
            text = ocr_pdf_page(pdf_path, 1, language="ind+eng", dpi=200, tesseract_cmd=str(shim_exe))
            self.assertIn("Indonesian and English", text)

    def test_08_ocr_works_when_no_global_tesseract_and_path_is_empty(self) -> None:
        ocr_dir = self.root / "app_bundle" / "resources" / "ocr"
        shim_exe = _create_fake_bundled_ocr_dir(ocr_dir)

        # Ensure global PATH lookup is never relied on and empty PATH still works via UOL_OCR_DIR
        clean_env = {
            "PATH": "",
            "UOL_OCR_DIR": str(ocr_dir),
            "UOL_TESSDATA_DIR": str(ocr_dir / "tessdata"),
        }
        with (
            patch.dict(os.environ, clean_env, clear=True),
            patch("shutil.which", return_value=None),
            patch("ocr_engine._candidate_exe_names", return_value=("tesseract.cmd", "tesseract")),
        ):
            found = find_tesseract_executable()
            self.assertEqual(Path(found).resolve(), shim_exe.resolve())
            cap = detect_tesseract_capabilities("ind+eng")
            self.assertTrue(cap.ready)
            self.assertTrue(cap.bundled)

    def test_09_ocr_works_when_install_path_contains_spaces(self) -> None:
        spaced_ocr_dir = self.root / "Program Files (x64)" / "Universal Offline Library" / "resources" / "ocr"
        shim_exe = _create_fake_bundled_ocr_dir(
            spaced_ocr_dir,
            require_dll_in_path=True,
            require_tessdata_dir=True,
        )
        log_file = self.root / "shim_log.txt"
        pdf_path = self.root / "Folder Dengan Spasi" / "Dokumen Scan.pdf"
        pdf_path.parent.mkdir(parents=True)
        pdf_path.write_bytes(create_minimal_pdf_bytes([""]))
        fake_mods = _install_fake_fitz_and_pil()

        with (
            patch.dict(sys.modules, fake_mods),
            patch.dict(
                os.environ,
                {
                    "UOL_OCR_DIR": str(spaced_ocr_dir),
                    "UOL_TESSDATA_DIR": str(spaced_ocr_dir / "tessdata"),
                    "UOL_SHIM_LOG": str(log_file),
                },
            ),
        ):
            cap = detect_tesseract_capabilities("ind+eng", tesseract_cmd=str(shim_exe))
            self.assertTrue(cap.ready)
            self.assertIn("Program Files (x64)", cap.tesseract_path or "")
            self.assertIn("Universal Offline Library", cap.tessdata_dir or "")
            txt = ocr_pdf_page(pdf_path, 1, language="ind+eng", tesseract_cmd=str(shim_exe))
            self.assertIn("offline OCR text", txt)

        log_contents = log_file.read_text(encoding="utf-8")
        self.assertIn("Universal Offline Library", log_contents)

    def test_10_ocr_results_indexed_searchable_in_fts5_without_rerunning_ocr(self) -> None:
        ocr_dir = self.root / "resources" / "ocr"
        shim_exe = _create_fake_bundled_ocr_dir(ocr_dir)
        lib_dir = self.root / "Koleksi"
        lib_dir.mkdir()
        scan_pdf = lib_dir / "Naskah Scan.pdf"
        scan_pdf.write_bytes(create_minimal_pdf_bytes([""]))
        fake_mods = _install_fake_fitz_and_pil()

        with (
            patch.dict(sys.modules, fake_mods),
            patch.dict(os.environ, {"UOL_OCR_DIR": str(ocr_dir), "UOL_TESSDATA_DIR": str(ocr_dir / "tessdata")}),
        ):
            indexer = LibraryIndexer(self.db, tesseract_cmd=str(shim_exe))
            progress = indexer.index_folder(lib_dir)
            self.assertEqual(progress.state, "completed")
            self.assertEqual(progress.ocr_succeeded_pages, 1)

            # Verify pause/resume state transitions on OCR queue
            indexer.progress.state = "running"
            paused = indexer.request_pause()
            self.assertEqual(paused.state, "paused")
            resumed = indexer.request_resume()
            self.assertEqual(resumed.state, "running")

            # Verify get_ocr_capabilities RPC returns ready status
            cap_resp = handle_command(
                {"action": "get_ocr_capabilities", "requestId": 1},
                self.db,
                indexer,
                LibraryManager(self.db),
            )
            self.assertTrue(cap_resp["ok"])
            self.assertTrue(cap_resp["data"]["ready"])
            self.assertEqual(cap_resp["data"]["notice"], OCR_READY_NOTICE)

        # Verify searching MUST NOT invoke OCR again
        with patch("ocr_engine.ocr_pdf_page", side_effect=AssertionError("OCR tidak boleh dipanggil saat pencarian")):
            res = search_documents(self.db, SearchQuery(query='"dwi-bahasa"'))
            self.assertEqual(res["total"], 1)
            self.assertEqual(res["items"][0]["match_type"], "OCR")
            self.assertGreaterEqual(res["ocr_match_count"], 1)

    def test_11_real_windows_bundled_tesseract_if_present(self) -> None:
        """Runs real Tesseract OCR on rendered Indonesian & English PNG-PDFs when resources/ocr/tesseract.exe exists (e.g., Windows CI)."""
        real_exe = ROOT_DIR / "resources" / "ocr" / ("tesseract.exe" if sys.platform == "win32" else "tesseract")
        if not real_exe.is_file():
            self.skipTest("Bundel biner Tesseract belum disiapkan di lingkungan sandbox ini.")

        import fitz  # type: ignore
        from PIL import Image, ImageDraw  # type: ignore

        def _make_scanned_pdf(target: Path, text: str) -> None:
            img = Image.new("RGB", (900, 220), "white")
            draw = ImageDraw.Draw(img)
            draw.text((40, 70), text, fill="black")
            img_path = target.with_suffix(".png")
            img.save(img_path)
            doc = fitz.open()
            page = doc.new_page(width=900, height=220)
            page.insert_image(fitz.Rect(0, 0, 900, 220), filename=str(img_path))
            doc.save(str(target))
            doc.close()

        # Copy bundle into an installation directory containing spaces
        spaced_ocr = self.root / "Program Files" / "Universal Offline Library" / "resources" / "ocr"
        shutil.copytree(ROOT_DIR / "resources" / "ocr", spaced_ocr)

        with patch.dict(
            os.environ,
            {
                "PATH": "",
                "UOL_OCR_DIR": str(spaced_ocr),
                "UOL_TESSDATA_DIR": str(spaced_ocr / "tessdata"),
            },
            clear=False,
        ):
            cap = detect_tesseract_capabilities("ind+eng")
            self.assertTrue(cap.ready, cap.notice)
            self.assertTrue(cap.has_ind)
            self.assertTrue(cap.has_eng)

            lib_dir = self.root / "ScanLib"
            lib_dir.mkdir()
            id_pdf = lib_dir / "IndonesiaScan.pdf"
            en_pdf = lib_dir / "EnglishScan.pdf"
            _make_scanned_pdf(id_pdf, "PERPUSTAKAAN DIGITAL OFFLINE")
            _make_scanned_pdf(en_pdf, "UNIVERSAL OFFLINE LIBRARY")

            indexer = LibraryIndexer(self.db)
            prog = indexer.index_folder(lib_dir)
            self.assertEqual(prog.state, "completed")
            self.assertGreaterEqual(prog.ocr_succeeded_pages, 2)

            res_id = search_documents(self.db, SearchQuery(query="PERPUSTAKAAN"))
            res_en = search_documents(self.db, SearchQuery(query="UNIVERSAL"))
            self.assertGreaterEqual(res_id["total"], 1)
            self.assertGreaterEqual(res_en["total"], 1)


if __name__ == "__main__":
    unittest.main()
