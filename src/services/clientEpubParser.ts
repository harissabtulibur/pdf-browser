import DOMPurify from 'dompurify';
import {
  EpubChapterPayload,
  EpubInDocMatch,
  EpubMetadataResponse,
  EpubTocEntry,
} from '../types/library';

interface ZipEntryRecord {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
};

function normalizeZipPath(raw: string, baseDir = ''): string | null {
  const cleaned = decodeURIComponent(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .split('#')[0]
    .split('?')[0];
  if (!cleaned) return null;
  if (/^(https?:|file:|javascript:|data:|vbscript:|\/\/)/i.test(cleaned)) {
    return null;
  }
  const combined = cleaned.startsWith('/')
    ? cleaned.slice(1)
    : baseDir
      ? `${baseDir}/${cleaned}`
      : cleaned;
  const parts: string[] = [];
  for (const seg of combined.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

function dirnamePosix(pathStr: string): string {
  const idx = pathStr.lastIndexOf('/');
  return idx > 0 ? pathStr.slice(0, idx) : '';
}

async function parseZipIndex(buffer: ArrayBuffer): Promise<Map<string, ZipEntryRecord>> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const decoder = new TextDecoder('utf-8');

  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Berkas EPUB tidak memiliki struktur ZIP yang valid (EOCD tidak ditemukan).');
  }

  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const entries = new Map<string, ZipEntryRecord>();

  let ptr = cdOffset;
  const cdEnd = Math.min(bytes.length, cdOffset + cdSize);
  while (ptr + 46 <= cdEnd) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const compressionMethod = view.getUint16(ptr + 10, true);
    const compressedSize = view.getUint32(ptr + 20, true);
    const uncompressedSize = view.getUint32(ptr + 24, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);
    const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    entries.set(name, {
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function readZipEntryBytes(
  buffer: ArrayBuffer,
  entry: ZipEntryRecord,
): Promise<Uint8Array> {
  const view = new DataView(buffer);
  const off = entry.localHeaderOffset;
  if (view.getUint32(off, true) !== 0x04034b50) {
    throw new Error(`Header ZIP rusak pada entri ${entry.name}.`);
  }
  const nameLen = view.getUint16(off + 26, true);
  const extraLen = view.getUint16(off + 28, true);
  const dataStart = off + 30 + nameLen + extraLen;
  const compressedSlice = new Uint8Array(buffer, dataStart, entry.compressedSize);

  if (entry.compressionMethod === 0) {
    return new Uint8Array(compressedSlice);
  }
  if (entry.compressionMethod === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Browser tidak mendukung dekompresi DEFLATE untuk EPUB.');
    }
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    await writer.write(new Uint8Array(compressedSlice));
    await writer.close();
    const outBuf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(outBuf);
  }
  throw new Error(`Metode kompresi ZIP (${entry.compressionMethod}) tidak didukung.`);
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export interface ParsedBrowserEpub {
  metadata: EpubMetadataResponse;
  loadChapter: (opts: { chapterId?: string; sectionIdentifier?: string }) => Promise<EpubChapterPayload>;
  getResourceBlob: (resourcePath: string) => Promise<{ mimeType: string; blob: Blob }>;
  searchText: (query: string) => Promise<{ totalOccurrences: number; matches: EpubInDocMatch[] }>;
}

export async function parseLocalEpubFile(
  file: File,
  documentId: string,
): Promise<ParsedBrowserEpub> {
  const buffer = await file.arrayBuffer();
  const entries = await parseZipIndex(buffer);
  const decoder = new TextDecoder('utf-8');

  const readTextEntry = async (member: string): Promise<string> => {
    const rec = entries.get(member);
    if (!rec) throw new Error(`Entri EPUB tidak ditemukan: ${member}`);
    return decoder.decode(await readZipEntryBytes(buffer, rec));
  };

  if (entries.has('META-INF/encryption.xml') || entries.has('META-INF/rights.xml')) {
    return {
      metadata: {
        documentId,
        title: file.name.replace(/\.epub$/i, ''),
        author: 'Tidak Diketahui',
        fileExistsOnDisk: true,
        error: 'EPUB dilindungi DRM sehingga tidak dapat dibuka oleh reader.',
        coverDataUrl: null,
        chapters: [],
        toc: [],
      },
      loadChapter: async () => {
        throw new Error('EPUB dilindungi DRM.');
      },
      getResourceBlob: async () => {
        throw new Error('EPUB dilindungi DRM.');
      },
      searchText: async () => ({ totalOccurrences: 0, matches: [] }),
    };
  }

  const containerXml = await readTextEntry('META-INF/container.xml');
  const parser = new DOMParser();
  const containerDoc = parser.parseFromString(containerXml, 'application/xml');
  const rootfileEl = containerDoc.querySelector('rootfile');
  const opfRaw = rootfileEl?.getAttribute('full-path') || '';
  const opfPath = normalizeZipPath(opfRaw);
  if (!opfPath || !entries.has(opfPath)) {
    throw new Error('Struktur OPF EPUB tidak valid.');
  }
  const opfDir = dirnamePosix(opfPath);
  const opfDoc = parser.parseFromString(await readTextEntry(opfPath), 'application/xml');

  const title =
    opfDoc.querySelector('metadata title, dc\\:title')?.textContent?.trim() ||
    file.name.replace(/\.epub$/i, '');
  const author =
    opfDoc.querySelector('metadata creator, dc\\:creator')?.textContent?.trim() ||
    'Tidak Diketahui';

  let coverId = '';
  opfDoc.querySelectorAll('metadata meta').forEach((meta) => {
    if ((meta.getAttribute('name') || '').toLowerCase() === 'cover') {
      coverId = (meta.getAttribute('content') || '').trim();
    }
  });

  const manifest = new Map<string, { href: string; mediaType: string }>();
  let coverHref: string | null = null;
  let navHref: string | null = null;
  let ncxHref: string | null = null;

  for (const item of Array.from(opfDoc.querySelectorAll('manifest item'))) {
    const id = (item.getAttribute('id') || '').trim();
    const href = (item.getAttribute('href') || '').trim();
    const mediaType = (item.getAttribute('media-type') || '').trim().toLowerCase();
    const props = (item.getAttribute('properties') || '').toLowerCase().split(/\s+/);
    const resolved = normalizeZipPath(href, opfDir);
    if (!id || !resolved) continue;
    manifest.set(id, { href: resolved, mediaType });
    if (props.includes('cover-image') || (coverId && id === coverId)) {
      coverHref = resolved;
    }
    if (mediaType === 'application/x-dtbncx+xml') {
      ncxHref = resolved;
    }
    if (props.includes('nav')) {
      navHref = resolved;
    }
  }

  let coverDataUrl: string | null = null;
  if (coverHref && entries.has(coverHref)) {
    const dotIdx = coverHref.lastIndexOf('.');
    const ext = dotIdx >= 0 ? coverHref.slice(dotIdx).toLowerCase() : '';
    const mime = IMAGE_MIME_BY_EXT[ext];
    if (mime) {
      const bytes = await readZipEntryBytes(buffer, entries.get(coverHref)!);
      if (bytes.byteLength <= 5 * 1024 * 1024) {
        coverDataUrl = `data:${mime};base64,${uint8ToBase64(bytes)}`;
      }
    }
  }

  const spineSections: Array<{ spineIndex: number; sectionIdentifier: string }> = [];
  let spIdx = 1;
  opfDoc.querySelectorAll('spine itemref').forEach((itemref) => {
    const idref = (itemref.getAttribute('idref') || '').trim();
    const m = manifest.get(idref);
    if (!m) return;
    if (m.mediaType.includes('html') || /\.(xhtml|html|htm)$/i.test(m.href)) {
      spineSections.push({ spineIndex: spIdx, sectionIdentifier: m.href });
      spIdx += 1;
    }
  });

  const toc: EpubTocEntry[] = [];
  if (navHref && entries.has(navHref)) {
    try {
      const navDoc = parser.parseFromString(await readTextEntry(navHref), 'text/html');
      const navDir = dirnamePosix(navHref);
      const navEl =
        navDoc.querySelector('nav[epub\\:type="toc"], nav[role="doc-toc"], nav') || null;
      navEl?.querySelectorAll('a[href]').forEach((a) => {
        const href = (a.getAttribute('href') || '').trim();
        const label = (a.textContent || '').replace(/\s+/g, ' ').trim();
        if (!href || !label) return;
        const [filePart, fragPart] = href.split('#');
        const sec = filePart ? normalizeZipPath(filePart, navDir) : navHref;
        if (sec) {
          toc.push({
            label,
            sectionIdentifier: sec,
            anchorId: fragPart || null,
            depth: 0,
            chapterId: null,
          });
        }
      });
    } catch {
      // Fallback to NCX
    }
  }

  if (toc.length === 0 && ncxHref && entries.has(ncxHref)) {
    try {
      const ncxDoc = parser.parseFromString(await readTextEntry(ncxHref), 'application/xml');
      const ncxDir = dirnamePosix(ncxHref);
      const walkNavPoints = (parent: Element, depth: number) => {
        for (const child of Array.from(parent.children)) {
          if (child.localName !== 'navPoint') continue;
          const label = child.querySelector('navLabel > text')?.textContent?.trim() || '';
          const src = child.querySelector('content')?.getAttribute('src')?.trim() || '';
          if (label && src) {
            const [filePart, fragPart] = src.split('#');
            const sec = normalizeZipPath(filePart, ncxDir);
            if (sec) {
              toc.push({
                label,
                sectionIdentifier: sec,
                anchorId: fragPart || null,
                depth,
                chapterId: null,
              });
            }
          }
          walkNavPoints(child, depth + 1);
        }
      };
      const navMap = ncxDoc.querySelector('navMap');
      if (navMap) walkNavPoints(navMap, 0);
    } catch {
      // Ignore malformed NCX
    }
  }

  const labelBySec = new Map<string, string>();
  for (const t of toc) {
    if (!labelBySec.has(t.sectionIdentifier)) {
      labelBySec.set(t.sectionIdentifier, t.label);
    }
  }

  const chapters = spineSections.map((sp) => ({
    id: String(sp.spineIndex),
    title: labelBySec.get(sp.sectionIdentifier) || `Bagian ${sp.spineIndex}`,
    subchapterTitle: null,
    sectionOrder: sp.spineIndex,
    sectionIdentifier: sp.sectionIdentifier,
    spineIndex: sp.spineIndex,
  }));

  const chIdBySec = new Map(chapters.map((c) => [c.sectionIdentifier, c.id]));
  toc.forEach((entry) => {
    entry.chapterId = chIdBySec.get(entry.sectionIdentifier) ?? null;
  });

  const rewriteAndSanitizeChapter = (rawHtml: string, sectionId: string) => {
    const chDir = dirnamePosix(sectionId);
    const htmlDoc = parser.parseFromString(rawHtml, 'text/html');
    const body = htmlDoc.body || htmlDoc.documentElement;
    const anchors: string[] = [];

    body.querySelectorAll('[id]').forEach((el) => {
      const id = el.getAttribute('id');
      if (id) anchors.push(id);
    });

    body.querySelectorAll('img').forEach((img) => {
      const src = img.getAttribute('src') || '';
      const resolved = normalizeZipPath(src, chDir);
      if (resolved && entries.has(resolved)) {
        img.setAttribute('data-epub-src', resolved);
        img.removeAttribute('src');
        img.setAttribute('class', 'uol-epub-img');
      } else {
        img.remove();
      }
    });

    body.querySelectorAll('a').forEach((a) => {
      const href = (a.getAttribute('href') || '').trim();
      if (!href || /^(javascript:|vbscript:|data:|file:)/i.test(href)) {
        a.setAttribute('data-blocked-link', 'true');
        a.removeAttribute('href');
      } else if (/^(https?:|mailto:|ftp:|\/\/)/i.test(href)) {
        a.setAttribute('href', '#external-blocked');
        a.setAttribute('data-external-blocked', 'true');
      } else if (href.startsWith('#')) {
        a.setAttribute('data-epub-anchor', href.slice(1));
      } else {
        const [filePart, frag] = href.split('#');
        const targetSec = normalizeZipPath(filePart, chDir);
        if (targetSec && entries.has(targetSec)) {
          a.setAttribute('href', '#epub-internal');
          a.setAttribute('data-epub-href', targetSec);
          if (frag) a.setAttribute('data-epub-anchor', frag);
        } else {
          a.setAttribute('data-blocked-link', 'true');
        }
      }
    });

    const sanitized = DOMPurify.sanitize(body.innerHTML, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'svg', 'math'],
      FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick', 'srcset'],
      ALLOW_DATA_ATTR: true,
    });
    const plainText = (body.textContent || '').replace(/\s+\n/g, '\n').trim();
    return { sanitized, plainText, anchors };
  };

  return {
    metadata: {
      documentId,
      title,
      author,
      fileExistsOnDisk: true,
      error: null,
      coverDataUrl,
      chapters,
      toc,
    },
    loadChapter: async (opts) => {
      const chosen =
        chapters.find(
          (c) =>
            (opts.chapterId && c.id === opts.chapterId) ||
            (opts.sectionIdentifier && c.sectionIdentifier === opts.sectionIdentifier),
        ) ?? chapters[0];
      if (!chosen) {
        throw new Error('EPUB tidak memiliki bab konten.');
      }
      const rawHtml = await readTextEntry(chosen.sectionIdentifier);
      const { sanitized, plainText, anchors } = rewriteAndSanitizeChapter(
        rawHtml,
        chosen.sectionIdentifier,
      );
      return {
        documentId,
        chapterId: chosen.id,
        title: chosen.title,
        subchapterTitle: chosen.subchapterTitle ?? null,
        sectionOrder: chosen.sectionOrder,
        sectionIdentifier: chosen.sectionIdentifier,
        spineIndex: chosen.spineIndex,
        cfiBase: `epubcfi(/6/${chosen.spineIndex * 2}!/4)`,
        anchors,
        htmlContent: sanitized,
        plainText,
      };
    },
    getResourceBlob: async (resourcePath) => {
      const norm = normalizeZipPath(resourcePath);
      if (!norm || !entries.has(norm)) {
        throw new Error(`Gambar EPUB tidak ditemukan: ${resourcePath}`);
      }
      const dotIdx = norm.lastIndexOf('.');
      const ext = dotIdx >= 0 ? norm.slice(dotIdx).toLowerCase() : '';
      const mime = IMAGE_MIME_BY_EXT[ext] || 'application/octet-stream';
      const bytes = await readZipEntryBytes(buffer, entries.get(norm)!);
      const safeBytes = new Uint8Array(bytes.byteLength);
      safeBytes.set(bytes);
      return { mimeType: mime, blob: new Blob([safeBytes], { type: mime }) };
    },
    searchText: async (query) => {
      const q = query.trim().toLowerCase();
      if (!q) return { totalOccurrences: 0, matches: [] };
      const terms = q.split(/\s+/).filter(Boolean);
      const matches: EpubInDocMatch[] = [];
      let totalOccurrences = 0;
      for (const ch of chapters) {
        const raw = await readTextEntry(ch.sectionIdentifier);
        const { plainText } = rewriteAndSanitizeChapter(raw, ch.sectionIdentifier);
        const combined = `${ch.title}\n${plainText}`;
        const low = combined.toLowerCase();
        if (!terms.every((t) => low.includes(t))) continue;
        const count = terms.reduce((s, t) => s + Math.max(0, low.split(t).length - 1), 0);
        totalOccurrences += Math.max(1, count);
        const pos = low.indexOf(terms[0]);
        const start = Math.max(0, pos - 60);
        const end = Math.min(combined.length, pos + 140);
        matches.push({
          chapterId: ch.id,
          title: ch.title,
          subchapterTitle: null,
          sectionIdentifier: ch.sectionIdentifier,
          matchCount: Math.max(1, count),
          snippet: combined.slice(start, end).replace(/\s+/g, ' '),
        });
      }
      return { totalOccurrences, matches };
    },
  };
}
