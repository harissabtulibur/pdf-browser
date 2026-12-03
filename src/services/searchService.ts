import {
  LibraryDocument,
  SearchFilters,
  SearchMatchType,
  SearchResponsePayload,
  SearchResultItem,
} from '../types/library';
import { isDocumentIndexed } from './formatters';

export const FALLBACK_NOTICE_UNINDEXED =
  'Dokumen ini ditemukan berdasarkan judul atau metadata. Isi dokumen belum berhasil diindeks sehingga belum dapat dicari berdasarkan konten.';
export const FALLBACK_NOTICE_INDEXED_META =
  'Kata kunci tidak ditemukan pada isi teks dokumen; hasil ditemukan berdasarkan judul atau metadata.';

function normalizeQuery(raw: string): string {
  return raw
    .replace(/\u201c|\u201d/g, '"')
    .replace(/\u2018|\u2019/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseSearchTerms(rawQuery: string): {
  phrases: string[];
  words: string[];
  allTerms: string[];
} {
  const cleaned = normalizeQuery(rawQuery);
  if (!cleaned) return { phrases: [], words: [], allTerms: [] };

  const phrases: string[] = [];
  let remainder = cleaned;
  if ((cleaned.match(/"/g) || []).length >= 2) {
    remainder = cleaned.replace(/"([^"]+)"/g, (_m, inner: string) => {
      const norm = normalizeQuery(inner);
      if (norm) phrases.push(norm);
      return ' ';
    });
  }

  const words = remainder
    .replace(/"/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => /[\p{L}\p{N}_]/u.test(t));

  const seen = new Set<string>();
  const allTerms: string[] = [];
  for (const item of [...phrases, ...words]) {
    const low = item.toLowerCase();
    if (!seen.has(low)) {
      seen.add(low);
      allTerms.push(item);
    }
  }

  return { phrases, words, allTerms };
}

function buildSnippet(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  let matchIndex = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term.toLowerCase());
    if (idx !== -1 && (matchIndex === -1 || idx < matchIndex)) {
      matchIndex = idx;
    }
  }
  if (matchIndex === -1) {
    return text.slice(0, 180) + (text.length > 180 ? '...' : '');
  }
  const start = Math.max(0, matchIndex - 60);
  const end = Math.min(text.length, matchIndex + 135);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < text.length ? '...' : '';
  return `${prefix}${text.slice(start, end)}${suffix}`;
}

function scoreMatch(haystack: string, phrases: string[], words: string[]): number {
  const lower = haystack.toLowerCase();
  for (const p of phrases) {
    if (!lower.includes(p.toLowerCase())) return 0;
  }
  for (const w of words) {
    if (!lower.includes(w.toLowerCase())) return 0;
  }

  let score = phrases.length * 40 + words.length * 15;
  for (const term of [...phrases, ...words]) {
    const occurrences = lower.split(term.toLowerCase()).length - 1;
    score += Math.min(20, occurrences * 4);
  }
  if (words.length >= 2) {
    const positions = words
      .map((w) => lower.indexOf(w.toLowerCase()))
      .filter((p) => p >= 0);
    if (positions.length >= 2) {
      const span = Math.max(...positions) - Math.min(...positions);
      if (span <= 40) score += 18;
      else if (span <= 120) score += 10;
    }
  }
  return score;
}

function findMatchedTerms(text: string, terms: string[]): string[] {
  const lower = text.toLowerCase();
  return terms.filter((t) => lower.includes(t.toLowerCase()));
}

/**
 * Two-layer client-side search over DEMO documents mirroring backend/search.py:
 * Layer A: Full Content Search (extracted PDF/EPUB text -> Content Match, OCR text -> OCR Match)
 * Layer B: Metadata Fallback Search (title/filename -> Title Match, author/folder -> Metadata Match)
 */
export function runDemoSearchPayload(
  documents: LibraryDocument[],
  filters: SearchFilters,
  limit = 20,
  offset = 0,
): SearchResponsePayload {
  const normalized = normalizeQuery(filters.query);
  const indexedTotal = documents.filter((d) => isDocumentIndexed(d.indexingStatus)).length;

  if (documents.length === 0) {
    return {
      status: 'empty_library',
      dbReady: true,
      tooShort: false,
      total: 0,
      limit,
      offset,
      hasMore: false,
      libraryTotalDocuments: 0,
      libraryIndexedDocuments: 0,
      contentMatchCount: 0,
      ocrMatchCount: 0,
      metadataMatchCount: 0,
      hasMetadataFallback: false,
      queryNormalized: normalized,
      terms: [],
      items: [],
    };
  }

  if (!normalized) {
    return {
      status: 'empty_query',
      dbReady: true,
      tooShort: false,
      total: 0,
      limit,
      offset,
      hasMore: false,
      libraryTotalDocuments: documents.length,
      libraryIndexedDocuments: indexedTotal,
      contentMatchCount: 0,
      ocrMatchCount: 0,
      metadataMatchCount: 0,
      hasMetadataFallback: false,
      queryNormalized: normalized,
      terms: [],
      items: [],
    };
  }

  const { phrases, words, allTerms } = parseSearchTerms(normalized);
  const alnumLen = normalized.replace(/[^\p{L}\p{N}]/gu, '').length;
  if (alnumLen > 0 && alnumLen < 2) {
    return {
      status: 'too_short',
      dbReady: true,
      tooShort: true,
      total: 0,
      limit,
      offset,
      hasMore: false,
      libraryTotalDocuments: documents.length,
      libraryIndexedDocuments: indexedTotal,
      contentMatchCount: 0,
      ocrMatchCount: 0,
      metadataMatchCount: 0,
      hasMetadataFallback: false,
      queryNormalized: normalized,
      terms: allTerms,
      items: [],
    };
  }

  if (allTerms.length === 0) {
    return {
      status: 'no_results',
      dbReady: true,
      tooShort: false,
      total: 0,
      limit,
      offset,
      hasMore: false,
      libraryTotalDocuments: documents.length,
      libraryIndexedDocuments: indexedTotal,
      contentMatchCount: 0,
      ocrMatchCount: 0,
      metadataMatchCount: 0,
      hasMetadataFallback: false,
      queryNormalized: normalized,
      terms: [],
      items: [],
    };
  }

  const filteredDocs = documents.filter((doc) => {
    const showMissing =
      Boolean(filters.includeMissing) ||
      filters.status === 'MISSING' ||
      filters.indexFilter === 'failed';
    if (!showMissing && doc.indexingStatus === 'MISSING') return false;
    if (filters.format !== 'ALL' && doc.format !== filters.format) return false;
    if (filters.status !== 'ALL' && doc.indexingStatus !== filters.status) return false;
    if (filters.indexFilter === 'indexed' && !isDocumentIndexed(doc.indexingStatus)) return false;
    if (filters.indexFilter === 'unindexed' && isDocumentIndexed(doc.indexingStatus)) return false;
    if (filters.indexFilter === 'ocr' && (doc.ocrPages ?? 0) <= 0) return false;
    if (filters.indexFilter === 'failed') {
      const isFailed =
        doc.indexingStatus === 'FAILED' ||
        doc.indexingStatus === 'ERROR' ||
        doc.indexingStatus === 'PROTECTED' ||
        doc.indexingStatus === 'DRM_PROTECTED' ||
        doc.indexingStatus === 'MISSING' ||
        (doc.failedExtractPages ?? 0) > 0 ||
        (doc.failedOcrPages ?? 0) > 0;
      if (!isFailed) return false;
    }
    if (
      filters.folderPath &&
      !doc.folderPath.toLowerCase().startsWith(filters.folderPath.toLowerCase())
    ) {
      return false;
    }
    if (filters.author && doc.author.toLowerCase() !== filters.author.toLowerCase()) {
      return false;
    }
    return true;
  });

  const results: SearchResultItem[] = [];
  const docMatchCounts = new Map<string, number>();

  for (const doc of filteredDocs) {
    let matchedInContent = false;
    const docMatches: SearchResultItem[] = [];

    if (doc.format === 'PDF' && doc.pdfPages) {
      for (const page of doc.pdfPages) {
        const textScore = page.extractedText
          ? scoreMatch(page.extractedText, phrases, words)
          : 0;
        const ocrScore = page.ocrText ? scoreMatch(page.ocrText, phrases, words) : 0;

        if (textScore > 0) {
          matchedInContent = true;
          const snippet = buildSnippet(page.extractedText, allTerms);
          docMatches.push({
            id: `${doc.id}-p${page.pageNumber}-txt`,
            documentId: doc.id,
            title: doc.title,
            fileName: doc.fileName,
            author: doc.author,
            format: doc.format,
            folderPath: doc.folderPath,
            relativePath: doc.relativePath,
            absolutePath: doc.absolutePath ?? null,
            fileExistsOnDisk: doc.fileExistsOnDisk ?? doc.indexingStatus !== 'MISSING',
            indexingStatus: doc.indexingStatus,
            isMissing: doc.indexingStatus === 'MISSING',
            pageNumber: page.pageNumber,
            snippet,
            score: 120 + textScore,
            matchType: 'CONTENT',
            isFallbackMatch: false,
            fallbackNotice: null,
            matchedFields: ['Isi Dokumen'],
            matchedTerms: findMatchedTerms(snippet, allTerms),
          });
        } else if (ocrScore > 0 && page.ocrText) {
          matchedInContent = true;
          const snippet = buildSnippet(page.ocrText, allTerms);
          docMatches.push({
            id: `${doc.id}-p${page.pageNumber}-ocr`,
            documentId: doc.id,
            title: doc.title,
            fileName: doc.fileName,
            author: doc.author,
            format: doc.format,
            folderPath: doc.folderPath,
            relativePath: doc.relativePath,
            absolutePath: doc.absolutePath ?? null,
            fileExistsOnDisk: doc.fileExistsOnDisk ?? doc.indexingStatus !== 'MISSING',
            indexingStatus: doc.indexingStatus,
            isMissing: doc.indexingStatus === 'MISSING',
            pageNumber: page.pageNumber,
            snippet,
            score: 110 + ocrScore,
            matchType: 'OCR',
            isFallbackMatch: false,
            fallbackNotice: null,
            matchedFields: ['Isi OCR'],
            matchedTerms: findMatchedTerms(snippet, allTerms),
          });
        }
      }
    } else if (doc.format === 'EPUB' && doc.epubChapters) {
      for (const chap of doc.epubChapters) {
        const combined = `${chap.title} ${chap.subchapterTitle ?? ''} ${chap.plainText}`;
        const score = scoreMatch(combined, phrases, words);
        if (score > 0) {
          matchedInContent = true;
          const snippet = buildSnippet(
            chap.plainText || `${chap.title} ${chap.subchapterTitle ?? ''}`,
            allTerms,
          );
          docMatches.push({
            id: `${doc.id}-${chap.id}`,
            documentId: doc.id,
            title: doc.title,
            fileName: doc.fileName,
            author: doc.author,
            format: doc.format,
            folderPath: doc.folderPath,
            relativePath: doc.relativePath,
            indexingStatus: doc.indexingStatus,
            isMissing: doc.indexingStatus === 'MISSING',
            chapterId: chap.id,
            chapterTitle: chap.title,
            subchapterTitle: chap.subchapterTitle,
            sectionIdentifier: chap.sectionIdentifier,
            snippet,
            score: 120 + score,
            matchType: 'CONTENT',
            isFallbackMatch: false,
            fallbackNotice: null,
            matchedFields: ['Isi Bab EPUB'],
            matchedTerms: findMatchedTerms(`${combined}`, allTerms),
          });
        }
      }
    }

    if (matchedInContent) {
      docMatchCounts.set(doc.id, docMatches.length);
      results.push(...docMatches);
    } else {
      const metaTarget = `${doc.title} ${doc.fileName} ${doc.author} ${doc.folderPath} ${doc.relativePath}`;
      const metaScore = scoreMatch(metaTarget, phrases, words);

      if (metaScore > 0) {
        const matchedFields: string[] = [];
        if (findMatchedTerms(doc.title, allTerms).length > 0) matchedFields.push('Judul');
        if (findMatchedTerms(doc.fileName, allTerms).length > 0) matchedFields.push('Nama File');
        if (findMatchedTerms(doc.author, allTerms).length > 0) matchedFields.push('Penulis');
        if (findMatchedTerms(doc.folderPath, allTerms).length > 0) matchedFields.push('Folder');

        const matchType: SearchMatchType =
          matchedFields.includes('Judul') || matchedFields.includes('Nama File')
            ? 'TITLE'
            : 'METADATA';
        const fallbackNotice = isDocumentIndexed(doc.indexingStatus)
          ? FALLBACK_NOTICE_INDEXED_META
          : FALLBACK_NOTICE_UNINDEXED;

        docMatchCounts.set(doc.id, 1);
        results.push({
          id: `${doc.id}-meta`,
          documentId: doc.id,
          title: doc.title,
          fileName: doc.fileName,
          author: doc.author,
          format: doc.format,
          folderPath: doc.folderPath,
          relativePath: doc.relativePath,
          absolutePath: doc.absolutePath ?? null,
          fileExistsOnDisk: doc.fileExistsOnDisk ?? doc.indexingStatus !== 'MISSING',
          indexingStatus: doc.indexingStatus,
          isMissing: doc.indexingStatus === 'MISSING',
          pageNumber: doc.format === 'PDF' ? 1 : undefined,
          chapterId: doc.epubChapters?.[0]?.id,
          chapterTitle: doc.epubChapters?.[0]?.title,
          snippet: [
            `Berkas: ${doc.fileName}`,
            doc.folderPath ? `Folder: ${doc.folderPath}` : '',
            doc.author ? `Penulis: ${doc.author}` : '',
            doc.indexingMessage,
          ]
            .filter(Boolean)
            .join(' · '),
          score: Math.min(85, 10 + metaScore * 0.4),
          matchType,
          isFallbackMatch: true,
          fallbackNotice,
          matchedFields: matchedFields.length > 0 ? matchedFields : ['Metadata'],
          matchedTerms: findMatchedTerms(metaTarget, allTerms),
        });
      }
    }
  }

  for (const r of results) {
    r.totalDocMatches = docMatchCounts.get(r.documentId) ?? 1;
  }

  results.sort((a, b) => {
    if (filters.sortBy === 'title_asc') {
      return a.title.localeCompare(b.title, 'id');
    }
    if (filters.sortBy === 'title_desc') {
      return b.title.localeCompare(a.title, 'id');
    }
    if (filters.sortBy === 'recent') {
      const docA = documents.find((d) => d.id === a.documentId);
      const docB = documents.find((d) => d.id === b.documentId);
      const dateA = docA?.indexedAt ?? docA?.modifiedAt ?? '';
      const dateB = docB?.indexedAt ?? docB?.modifiedAt ?? '';
      return dateB.localeCompare(dateA);
    }
    if (filters.sortBy === 'format') {
      const fmtCmp = a.format.localeCompare(b.format);
      if (fmtCmp !== 0) return fmtCmp;
      return a.title.localeCompare(b.title, 'id');
    }
    if (Boolean(a.isFallbackMatch) !== Boolean(b.isFallbackMatch)) {
      return a.isFallbackMatch ? 1 : -1;
    }
    return b.score - a.score;
  });

  const paged = results.slice(offset, offset + limit);
  const contentMatchCount = results.filter((r) => r.matchType === 'CONTENT').length;
  const ocrMatchCount = results.filter((r) => r.matchType === 'OCR').length;
  const metadataMatchCount = results.filter((r) => Boolean(r.isFallbackMatch)).length;

  return {
    status: results.length > 0 ? 'ok' : 'no_results',
    dbReady: true,
    tooShort: false,
    total: results.length,
    limit,
    offset,
    hasMore: offset + paged.length < results.length,
    libraryTotalDocuments: documents.length,
    libraryIndexedDocuments: indexedTotal,
    contentMatchCount,
    ocrMatchCount,
    metadataMatchCount,
    hasMetadataFallback: metadataMatchCount > 0,
    queryNormalized: normalized,
    terms: allTerms,
    items: paged,
  };
}
