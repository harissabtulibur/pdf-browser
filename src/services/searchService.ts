import { LibraryDocument, SearchFilters, SearchMatchType, SearchResultItem } from '../types/library';
import { isDocumentIndexed } from './formatters';

export const FALLBACK_NOTICE_UNINDEXED =
  'Belum dapat dicari berdasarkan isi dokumen. Hasil ditemukan berdasarkan judul atau metadata.';
export const FALLBACK_NOTICE_INDEXED_META =
  'Kata kunci tidak ditemukan pada isi teks dokumen; hasil ditemukan berdasarkan judul atau metadata.';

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
    return text.slice(0, 170) + (text.length > 170 ? '...' : '');
  }
  const start = Math.max(0, matchIndex - 55);
  const end = Math.min(text.length, matchIndex + 125);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < text.length ? '...' : '';
  return `${prefix}${text.slice(start, end)}${suffix}`;
}

function parseSearchTerms(rawQuery: string): { isPhrase: boolean; terms: string[] } {
  const trimmed = rawQuery.trim();
  if (!trimmed) return { isPhrase: false, terms: [] };
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length > 2) {
    return { isPhrase: true, terms: [trimmed.slice(1, -1).trim()] };
  }
  const tokens = trimmed
    .split(/\s+/)
    .map((t) => t.replace(/^"|"$/g, '').trim())
    .filter(Boolean);
  return { isPhrase: false, terms: tokens };
}

function matchesAllTerms(haystack: string, terms: string[], isPhrase: boolean): number {
  const lower = haystack.toLowerCase();
  if (terms.length === 0) return 0;
  if (isPhrase) {
    const phrase = terms[0].toLowerCase();
    if (!lower.includes(phrase)) return 0;
    return lower.split(phrase).length - 1;
  }
  let score = 0;
  for (const term of terms) {
    const t = term.toLowerCase();
    if (!lower.includes(t)) return 0;
    score += lower.split(t).length - 1;
  }
  return score;
}

/**
 * Two-layer client-side search over DEMO documents mirroring backend/search.py:
 * Layer A: Full Content Search (extracted PDF/EPUB text -> Content Match, OCR text -> OCR Match)
 * Layer B: Metadata Fallback Search (title/filename -> Title Match, author/folder -> Metadata Match)
 */
export function runDemoSearch(
  documents: LibraryDocument[],
  filters: SearchFilters,
): SearchResultItem[] {
  const { isPhrase, terms } = parseSearchTerms(filters.query);

  const filteredDocs = documents.filter((doc) => {
    if (filters.format !== 'ALL' && doc.format !== filters.format) return false;
    if (filters.status !== 'ALL' && doc.indexingStatus !== filters.status) return false;
    if (
      filters.folderPath &&
      !doc.folderPath.toLowerCase().startsWith(filters.folderPath.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  if (terms.length === 0) {
    return [];
  }

  const results: SearchResultItem[] = [];

  for (const doc of filteredDocs) {
    let matchedInContent = false;

    if (doc.format === 'PDF' && doc.pdfPages) {
      for (const page of doc.pdfPages) {
        const textScore = page.extractedText
          ? matchesAllTerms(page.extractedText, terms, isPhrase)
          : 0;
        const ocrScore = page.ocrText
          ? matchesAllTerms(page.ocrText, terms, isPhrase)
          : 0;

        if (textScore > 0) {
          matchedInContent = true;
          results.push({
            id: `${doc.id}-p${page.pageNumber}-txt`,
            documentId: doc.id,
            title: doc.title,
            author: doc.author,
            format: doc.format,
            folderPath: doc.folderPath,
            relativePath: doc.relativePath,
            pageNumber: page.pageNumber,
            snippet: buildSnippet(page.extractedText, terms),
            score: textScore * 4 + 10,
            matchType: 'CONTENT',
            isFallbackMatch: false,
            fallbackNotice: null,
          });
        } else if (ocrScore > 0 && page.ocrText) {
          matchedInContent = true;
          results.push({
            id: `${doc.id}-p${page.pageNumber}-ocr`,
            documentId: doc.id,
            title: doc.title,
            author: doc.author,
            format: doc.format,
            folderPath: doc.folderPath,
            relativePath: doc.relativePath,
            pageNumber: page.pageNumber,
            snippet: buildSnippet(page.ocrText, terms),
            score: ocrScore * 3 + 8,
            matchType: 'OCR',
            isFallbackMatch: false,
            fallbackNotice: null,
          });
        }
      }
    } else if (doc.format === 'EPUB' && doc.epubChapters) {
      for (const chap of doc.epubChapters) {
        const combined = `${chap.title} ${chap.subchapterTitle ?? ''} ${chap.plainText}`;
        const score = matchesAllTerms(combined, terms, isPhrase);
        if (score > 0) {
          matchedInContent = true;
          results.push({
            id: `${doc.id}-${chap.id}`,
            documentId: doc.id,
            title: doc.title,
            author: doc.author,
            format: doc.format,
            folderPath: doc.folderPath,
            relativePath: doc.relativePath,
            chapterId: chap.id,
            chapterTitle: chap.title,
            subchapterTitle: chap.subchapterTitle,
            sectionIdentifier: chap.sectionIdentifier,
            snippet: buildSnippet(chap.plainText, terms),
            score: score * 4 + 10,
            matchType: 'CONTENT',
            isFallbackMatch: false,
            fallbackNotice: null,
          });
        }
      }
    }

    // Layer B: Metadata Fallback Search when Layer A found nothing in document content
    if (!matchedInContent) {
      const titleTarget = `${doc.title} ${doc.fileName}`;
      const titleScore = matchesAllTerms(titleTarget, terms, isPhrase);
      const metaTarget = `${doc.title} ${doc.fileName} ${doc.author} ${doc.folderPath} ${doc.relativePath}`;
      const metaScore = matchesAllTerms(metaTarget, terms, isPhrase);

      if (metaScore > 0) {
        const matchType: SearchMatchType = titleScore > 0 ? 'TITLE' : 'METADATA';
        const fallbackNotice = isDocumentIndexed(doc.indexingStatus)
          ? FALLBACK_NOTICE_INDEXED_META
          : FALLBACK_NOTICE_UNINDEXED;

        results.push({
          id: `${doc.id}-meta`,
          documentId: doc.id,
          title: doc.title,
          author: doc.author,
          format: doc.format,
          folderPath: doc.folderPath,
          relativePath: doc.relativePath,
          pageNumber: doc.format === 'PDF' ? 1 : undefined,
          chapterId: doc.epubChapters?.[0]?.id,
          chapterTitle: doc.epubChapters?.[0]?.title,
          snippet: doc.indexingMessage || `${doc.title} (${doc.relativePath})`,
          score: metaScore,
          matchType,
          isFallbackMatch: true,
          fallbackNotice,
        });
      }
    }
  }

  results.sort((a, b) => {
    if (filters.sortBy === 'name') {
      return a.title.localeCompare(b.title, 'id');
    }
    if (filters.sortBy === 'date') {
      const docA = documents.find((d) => d.id === a.documentId)?.modifiedAt ?? '';
      const docB = documents.find((d) => d.id === b.documentId)?.modifiedAt ?? '';
      return docB.localeCompare(docA);
    }
    if (Boolean(a.isFallbackMatch) !== Boolean(b.isFallbackMatch)) {
      return a.isFallbackMatch ? 1 : -1;
    }
    return b.score - a.score;
  });

  return results;
}
