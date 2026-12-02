import { IndexingStatus } from '../types/library';

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  return `${value.toFixed(exp === 0 ? 0 : 1)} ${units[exp]}`;
}

export function formatDateId(isoString: string | null): string {
  if (!isoString) return 'Belum diindeks';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function formatDateTimeId(isoString: string): string {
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

export function getStatusLabel(status: IndexingStatus): {
  label: string;
  tone: 'success' | 'warning' | 'danger' | 'neutral';
} {
  switch (status) {
    case 'TEXT_AVAILABLE':
      return { label: 'TEXT AVAILABLE', tone: 'success' };
    case 'MIXED_CONTENT':
      return { label: 'MIXED CONTENT', tone: 'warning' };
    case 'LIKELY_SCANNED':
      return { label: 'LIKELY SCANNED', tone: 'warning' };
    case 'PROTECTED':
      return { label: 'PROTECTED', tone: 'danger' };
    case 'DRM_PROTECTED':
      return { label: 'DRM PROTECTED', tone: 'danger' };
    case 'ERROR':
      return { label: 'ERROR', tone: 'danger' };
    case 'PENDING':
    default:
      return { label: 'BELUM DIPROSES', tone: 'neutral' };
  }
}
