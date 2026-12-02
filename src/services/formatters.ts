import { IndexingStatus, SearchMatchType } from '../types/library';

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  return `${value.toFixed(exp === 0 ? 0 : 1)} ${units[exp]}`;
}

export function formatDateId(isoString: string | null | undefined): string {
  if (!isoString) return 'Belum diindeks';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function formatDateTimeId(isoString: string | null | undefined): string {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function isDocumentIndexed(status: IndexingStatus): boolean {
  return status === 'COMPLETED' || status === 'TEXT_AVAILABLE';
}

export function getStatusLabel(status: IndexingStatus): {
  label: string;
  tone: 'success' | 'warning' | 'danger' | 'info' | 'neutral';
} {
  switch (status) {
    case 'COMPLETED':
      return { label: 'COMPLETED', tone: 'success' };
    case 'TEXT_AVAILABLE':
      return { label: 'TEXT AVAILABLE', tone: 'success' };
    case 'PARTIAL':
      return { label: 'PARTIAL', tone: 'warning' };
    case 'MIXED_CONTENT':
      return { label: 'MIXED CONTENT', tone: 'warning' };
    case 'OCR_PENDING':
      return { label: 'OCR PENDING', tone: 'warning' };
    case 'OCR_PROCESSING':
      return { label: 'OCR PROCESSING', tone: 'info' };
    case 'LIKELY_SCANNED':
      return { label: 'LIKELY SCANNED', tone: 'warning' };
    case 'PROTECTED':
      return { label: 'PROTECTED', tone: 'danger' };
    case 'DRM_PROTECTED':
      return { label: 'DRM PROTECTED', tone: 'danger' };
    case 'FAILED':
      return { label: 'FAILED', tone: 'danger' };
    case 'ERROR':
      return { label: 'ERROR', tone: 'danger' };
    case 'MISSING':
      return { label: 'MISSING', tone: 'danger' };
    case 'SKIPPED':
      return { label: 'SKIPPED', tone: 'neutral' };
    case 'SCANNING':
      return { label: 'SCANNING', tone: 'info' };
    case 'EXTRACTING':
      return { label: 'EXTRACTING', tone: 'info' };
    case 'QUEUED':
      return { label: 'QUEUED', tone: 'neutral' };
    case 'PENDING':
    default:
      return { label: 'BELUM DIPROSES', tone: 'neutral' };
  }
}

export function getMatchTypeMeta(matchType: SearchMatchType): {
  label: string;
  tone: 'success' | 'info' | 'warning' | 'neutral';
} {
  switch (matchType) {
    case 'CONTENT':
      return { label: 'Content Match', tone: 'success' };
    case 'OCR':
      return { label: 'OCR Match', tone: 'info' };
    case 'TITLE':
      return { label: 'Title Match', tone: 'warning' };
    case 'METADATA':
    default:
      return { label: 'Metadata Match', tone: 'neutral' };
  }
}
