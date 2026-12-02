"""PDF text extraction and classification using PyMuPDF (without OCR)."""
from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

from models.schemas import IndexingStatus, PageExtractionResult

logger = logging.getLogger("uol.pdf_parser")


@dataclass(slots=True)
class PdfExtractionReport:
    title: str
    author: str | None
    total_pages: int
    extracted_pages: int
    status: IndexingStatus
    message: str
    pages: list[PageExtractionResult]


def extract_pdf(file_path: str | Path, min_meaningful_chars: int = 25) -> PdfExtractionReport:
    """Extract text page-by-page using PyMuPDF and classify document extractability."""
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

            for idx in range(total_pages):
                page = None
                try:
                    page = doc.load_page(idx)
                    raw_text = (page.get_text("text") or "").strip()
                    char_count = len(raw_text)
                    if char_count >= min_meaningful_chars:
                        p_status = "TEXT_OK"
                        text_pages_count += 1
                    elif char_count > 0:
                        # Short pages (covers, tables, diagrams) remain searchable without error
                        p_status = "LOW_TEXT"
                        text_pages_count += 1
                    else:
                        p_status = "NO_TEXT"
                        empty_pages_count += 1

                    pages_out.append(
                        PageExtractionResult(
                            page_number=idx + 1,
                            extracted_text=raw_text,
                            extraction_status=p_status,
                        )
                    )
                except Exception as page_exc:
                    logger.warning("Gagal membaca halaman %d pada %s: %s", idx + 1, path, page_exc)
                    pages_out.append(
                        PageExtractionResult(
                            page_number=idx + 1,
                            extracted_text="",
                            extraction_status="ERROR",
                        )
                    )
                finally:
                    page = None

            if total_pages == 0:
                status = IndexingStatus.ERROR
                message = "Berkas PDF kosong (0 halaman)."
            elif text_pages_count == 0:
                status = IndexingStatus.LIKELY_SCANNED
                message = (
                    f"Perkiraan berdasarkan ekstraksi teks (tanpa OCR): 0 dari {total_pages} halaman memiliki teks yang dapat dibaca. "
                    "Kemungkinan PDF hasil pindai (scan/gambar)."
                )
            elif empty_pages_count > 0:
                status = IndexingStatus.MIXED_CONTENT
                message = (
                    f"{text_pages_count} dari {total_pages} halaman memiliki teks, "
                    f"{empty_pages_count} halaman tidak memiliki teks."
                )
            else:
                status = IndexingStatus.TEXT_AVAILABLE
                message = f"Seluruh {text_pages_count} halaman teks berhasil diekstrak."

            return PdfExtractionReport(
                title=title,
                author=author,
                total_pages=total_pages,
                extracted_pages=text_pages_count,
                status=status,
                message=message,
                pages=pages_out,
            )
    except Exception as exc:
        logger.exception("Gagal memproses berkas PDF %s", path)
        return PdfExtractionReport(
            title=path.stem,
            author=None,
            total_pages=0,
            extracted_pages=0,
            status=IndexingStatus.ERROR,
            message=f"Berkas PDF rusak atau gagal dibaca: {exc}",
            pages=[],
        )
