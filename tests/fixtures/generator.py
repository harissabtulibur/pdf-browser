"""Synthetic PDF and EPUB fixture builders for automated Phase 2 testing."""
from __future__ import annotations

import zipfile
from pathlib import Path


def create_minimal_pdf_bytes(page_texts: list[str]) -> bytes:
    """Build a syntactically valid minimal PDF 1.4 byte stream with the given pages."""
    if not page_texts:
        # 0-page empty catalog PDF
        return (
            b"%PDF-1.4\n"
            b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n"
            b"2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n"
            b"xref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n"
            b"trailer << /Size 3 /Root 1 0 R >>\nstartxref\n110\n%%EOF\n"
        )

    objects: list[bytes] = []
    # 1: Catalog, 2: Pages
    objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    kids_refs = " ".join(f"{3 + i * 2} 0 R" for i in range(len(page_texts)))
    objects.append(f"<< /Type /Pages /Kids [{kids_refs}] /Count {len(page_texts)} >>".encode())

    font_obj_num = 3 + len(page_texts) * 2
    for idx, text in enumerate(page_texts):
        page_num = 3 + idx * 2
        content_num = page_num + 1
        objects.append(
            (
                f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
                f"/Resources << /Font << /F1 {font_obj_num} 0 R >> >> "
                f"/Contents {content_num} 0 R >>"
            ).encode()
        )
        safe = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        stream = f"BT /F1 12 Tf 72 720 Td ({safe}) Tj ET".encode("latin-1", errors="replace")
        objects.append(
            f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream"
        )

    objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")

    out = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = [0]
    for i, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out.extend(f"{i} 0 obj\n".encode())
        out.extend(body)
        out.extend(b"\nendobj\n")

    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objects) + 1}\n".encode())
    out.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode())
    out.extend(
        f"trailer << /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode()
    )
    return bytes(out)


def create_corrupted_file(target: Path) -> Path:
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b"CORRUPT_HEADER_INVALID_BYTES_0000")
    return target


def create_epub_file(
    target: Path,
    title: str,
    author: str,
    chapters: list[tuple[str, str | None, str]],
) -> Path:
    """Create a valid EPUB 3 archive with container.xml, OPF metadata, spine, and XHTML chapters."""
    target.parent.mkdir(parents=True, exist_ok=True)
    manifest_items = []
    spine_items = []

    with zipfile.ZipFile(target, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        zf.writestr(
            "META-INF/container.xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
            '<rootfiles><rootfile full-path="OEBPS/content.opf" '
            'media-type="application/oebps-package+xml"/></rootfiles></container>',
        )

        for idx, (ch_title, sub_title, body_text) in enumerate(chapters, start=1):
            item_id = f"ch{idx}"
            href = f"Text/chapter_{idx}.xhtml"
            manifest_items.append(
                f'<item id="{item_id}" href="{href}" media-type="application/xhtml+xml"/>'
            )
            spine_items.append(f'<itemref idref="{item_id}"/>')
            sub_html = f"<h3>{sub_title}</h3>" if sub_title else ""
            xhtml = (
                '<?xml version="1.0" encoding="utf-8"?>'
                '<html xmlns="http://www.w3.org/1999/xhtml"><head>'
                f"<title>{ch_title}</title></head><body>"
                f"<h1>{ch_title}</h1>{sub_html}<p>{body_text}</p>"
                "</body></html>"
            )
            zf.writestr(f"OEBPS/{href}", xhtml)

        opf = (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">'
            '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
            '<dc:identifier id="uid">urn:uuid:12345678-1234-4234-8234-123456789012</dc:identifier>'
            '<dc:language>id</dc:language>'
            '<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>'
            f"<dc:title>{title}</dc:title>"
            f"<dc:creator>{author}</dc:creator>"
            "</metadata>"
            f"<manifest>{''.join(manifest_items)}</manifest>"
            f"<spine>{''.join(spine_items)}</spine>"
            "</package>"
        )
        zf.writestr("OEBPS/content.opf", opf)

    return target
