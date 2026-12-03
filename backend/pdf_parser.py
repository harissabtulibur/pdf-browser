"""PDF text extraction and OCR candidate classification using PyMuPDF."""
from __future__ import annotations

import gc
import logging
import traceback
from dataclasses import dataclass
from pathlib import Path

from models.schemas import IndexingStatus, PageExtractionResult

logger = logging.getLogger("uol.pdf_parser")


def _release_exception_frames(exc: BaseException) -> None:
    """Clear inner traceback frames so failed fitz.open() releases Win32 file handles immediately."""
    seen: set[int] = set()
    stack: list[BaseException | None] = [exc]
    while stack:
        cur = stack.pop()
        if cur is None or id(cur) in seen:
            continue
        seen.add(id(cur))
        tb = cur.__traceback__
        if tb is not None:
            target_tb = tb.tb_next if cur is exc else tb
            if target_tb is not None:
                try:
                    traceback.clear_frames(target_tb)
                except Exception:
                    pass
        stack.append(cur.__cause__)
        stack.append(cur.__context__)


@dataclass(slots=True)
class PdfExtractionReport:
    title: str
    author: str | None
    total_pages: int
    extracted_pages: int
    ocr_candidate_pages: int
    failed_pages: int
    status: IndexingStatus
    message: str
    pages: list[PageExtractionResult]


def extract_pdf(file_path: str | Path, min_meaningful_chars: int = 25) -> PdfExtractionReport:
    """Extract text page-by-page using PyMuPDF and classify pages needing offline OCR."""
    path = Path(file_path)
    try:
        import fitz  # PyMuPDF
    except ImportError as exc:
        logger.error("PyMuPDF (fitz) belum terpasang: %s", exc)
        return PdfExtractionReport(
            title=path.stem,
            author=None,
            total_pages=0,
            extracted_pages=0,
            ocr_candidate_pages=0,
            failed_pages=0,
            status=IndexingStatus.ERROR,
            message="Dependensi PyMuPDF (fitz) belum terpasang pada lingkungan Python.",
            pages=[],
        )

    pages_out: list[PageExtractionResult] = []
    try:
        with fitz.open(path) as doc:
            if doc.needs_pass:
                return PdfExtractionReport(
                    title=path.stem,
                    author=None,
                    total_pages=len(doc),
                    extracted_pages=0,
                    ocr_candidate_pages=0,
                    failed_pages=0,
                    status=IndexingStatus.PROTECTED,
                    message="Dokumen PDF dilindungi kata sandi atau pembatasan akses.",
                    pages=[],
                )

            metadata = doc.metadata or {}
            title = (metadata.get("title") or "").strip() or path.stem
            author = (metadata.get("author") or "").strip() or None
            total_pages = len(doc)
            text_pages_count = 0
            empty_pages_count = 0
            ocr_candidate_count = 0
            failed_pages_count = 0

            for idx in range(total_pages):
                page = None
                try:
                    page = doc.load_page(idx)
                    raw_text = (page.get_text("text") or "").strip()
                    char_count = len(raw_text)
                    if char_count >= min_meaningful_chars:
                        p_status = "TEXT_OK"
                        is_ocr_candidate = False
                        text_pages_count += 1
                    elif char_count > 0:
                        # Image-heavy page with little text (caption/header): keep short text AND schedule OCR enrichment
                        p_status = "LOW_TEXT"
                        is_ocr_candidate = True
                        text_pages_count += 1
                        ocr_candidate_count += 1
                    else:
                        p_status = "NO_TEXT"
                        is_ocr_candidate = True
                        empty_pages_count += 1
                        ocr_candidate_count += 1

                    pages_out.append(
                        PageExtractionResult(
                            page_number=idx + 1,
                            extracted_text=raw_text,
                            extraction_status=p_status,
                            is_ocr_candidate=is_ocr_candidate,
                        )
                    )
                except Exception as page_exc:
                    logger.warning("Gagal membaca halaman %d pada %s: %s", idx + 1, path, page_exc)
                    failed_pages_count += 1
                    pages_out.append(
                        PageExtractionResult(
                            page_number=idx + 1,
                            extracted_text="",
                            extraction_status="ERROR",
                            is_ocr_candidate=False,
                            error_message=str(page_exc),
                        )
                    )
                finally:
                    page = None

            if total_pages == 0:
                status = IndexingStatus.ERROR
                message = "Berkas PDF kosong (0 halaman)."
            elif failed_pages_count == total_pages:
                status = IndexingStatus.ERROR
                message = f"Seluruh {total_pages} halaman gagal diekstrak."
            elif text_pages_count == 0 and empty_pages_count > 0:
                status = IndexingStatus.LIKELY_SCANNED
                message = (
                    f"0 dari {total_pages} halaman memiliki lapisan teks; "
                    f"{ocr_candidate_count} halaman ditandai sebagai kandidat OCR offline."
                )
            elif empty_pages_count > 0 or ocr_candidate_count > 0 or failed_pages_count > 0:
                status = IndexingStatus.MIXED_CONTENT
                message = (
                    f"{text_pages_count} dari {total_pages} halaman memiliki teks, "
                    f"{ocr_candidate_count} halaman dijadwalkan untuk OCR offline."
                )
            else:
                status = IndexingStatus.TEXT_AVAILABLE
                message = f"Seluruh {text_pages_count} halaman teks berhasil diekstrak."

            return PdfExtractionReport(
                title=title,
                author=author,
                total_pages=total_pages,
                extracted_pages=text_pages_count,
                ocr_candidate_pages=ocr_candidate_count,
                failed_pages=failed_pages_count,
                status=status,
                message=message,
                pages=pages_out,
            )
    except Exception as exc:
        err_msg = str(exc)
        _release_exception_frames(exc)
        del exc
        empty_store = getattr(getattr(fitz, "mupdf", None), "fz_empty_store", None)
        if callable(empty_store):
            try:
                empty_store()
            except Exception:
                pass
        gc.collect()
        logger.error("Gagal memproses berkas PDF %s: %s", path, err_msg)
        return PdfExtractionReport(
            title=path.stem,
            author=None,
            total_pages=0,
            extracted_pages=0,
            ocr_candidate_pages=0,
            failed_pages=0,
            status=IndexingStatus.ERROR,
            message=f"Berkas PDF rusak atau gagal dibaca: {err_msg}",
            pages=[],
        )
