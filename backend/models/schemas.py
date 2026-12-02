"""Data models and IPC payload schemas for Universal Offline Library."""
from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Optional


class DocumentFormat(str, Enum):
    PDF = "PDF"
    EPUB = "EPUB"


class IndexingStatus(str, Enum):
    # Phase 2 Addendum lifecycle & diagnostic statuses
    QUEUED = "QUEUED"
    SCANNING = "SCANNING"
    EXTRACTING = "EXTRACTING"
    OCR_PENDING = "OCR_PENDING"
    OCR_PROCESSING = "OCR_PROCESSING"
    COMPLETED = "COMPLETED"
    PARTIAL = "PARTIAL"
    FAILED = "FAILED"
    PROTECTED = "PROTECTED"
    DRM_PROTECTED = "DRM_PROTECTED"
    MISSING = "MISSING"
    SKIPPED = "SKIPPED"
    # Legacy / parser-level statuses preserved for backward compatibility
    PENDING = "PENDING"
    INDEXING = "INDEXING"
    TEXT_AVAILABLE = "TEXT_AVAILABLE"
    LIKELY_SCANNED = "LIKELY_SCANNED"
    MIXED_CONTENT = "MIXED_CONTENT"
    ERROR = "ERROR"


class JobStatus(str, Enum):
    QUEUED = "QUEUED"
    PROCESSING = "PROCESSING"
    COMPLETED = "COMPLETED"
    PARTIAL = "PARTIAL"
    FAILED = "FAILED"
    SKIPPED = "SKIPPED"


class OcrStatus(str, Enum):
    NOT_NEEDED = "NOT_NEEDED"
    PENDING = "PENDING"
    RUNNING = "RUNNING"
    COMPLETED = "COMPLETED"
    PARTIAL = "PARTIAL"
    FAILED = "FAILED"
    TESSERACT_MISSING = "TESSERACT_MISSING"


@dataclass(slots=True)
class PageExtractionResult:
    page_number: int
    extracted_text: str
    extraction_status: str  # TEXT_OK | NO_TEXT | LOW_TEXT | ERROR
    is_ocr_candidate: bool = False
    error_message: str | None = None


@dataclass(slots=True)
class ChapterSection:
    title: str
    section_order: int
    section_identifier: str
    text_content: str
    subchapter_title: Optional[str] = None
    parent_order: Optional[int] = None


@dataclass(slots=True)
class ScannedFile:
    absolute_path: str
    relative_path: str
    folder_relative_path: str
    file_name: str
    format: DocumentFormat
    file_size: int
    file_hash: str
    modified_at: str
    is_duplicate: bool = False
    duplicate_of_path: Optional[str] = None


@dataclass(slots=True)
class ScanDiffReport:
    root_folder: str
    total_files: int
    total_pdf: int
    total_epub: int
    new_files: list[ScannedFile] = field(default_factory=list)
    changed_files: list[ScannedFile] = field(default_factory=list)
    unchanged_files: list[ScannedFile] = field(default_factory=list)
    duplicate_files: list[ScannedFile] = field(default_factory=list)
    missing_paths: list[str] = field(default_factory=list)
    skipped_symlinks: int = 0


@dataclass(slots=True)
class IndexingProgress:
    state: str = "idle"  # idle | running | paused | cancelled | completed | error
    phase: str = "idle"  # idle | scanning | extracting | ocr | completed
    total_files: int = 0
    total_pdf: int = 0
    total_epub: int = 0
    processed_files: int = 0
    succeeded: int = 0
    partial: int = 0
    failed: int = 0
    unindexed: int = 0
    skipped: int = 0
    ocr_total_pages: int = 0
    ocr_processed_pages: int = 0
    ocr_succeeded_pages: int = 0
    ocr_failed_pages: int = 0
    ocr_pending_documents: int = 0
    current_document: str = ""
    current_page: int = 0
    progress_percent: int = 0
    elapsed_seconds: float = 0.0
    duplicate_count: int = 0
    new_count: int = 0
    changed_count: int = 0
    missing_count: int = 0
    errors: list[str] = field(default_factory=list)
