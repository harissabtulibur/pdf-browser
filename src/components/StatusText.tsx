import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileWarning,
  Lock,
  ScanText,
  SkipForward,
  XCircle,
} from 'lucide-react';
import { getStatusLabel } from '../services/formatters';
import { IndexingStatus } from '../types/library';

interface StatusTextProps {
  status: IndexingStatus;
  compact?: boolean;
}

export function StatusText({ status, compact = false }: StatusTextProps) {
  const info = getStatusLabel(status);

  const colorMap = {
    success: 'text-emerald-700 dark:text-emerald-400',
    warning: 'text-amber-700 dark:text-amber-400',
    danger: 'text-rose-700 dark:text-rose-400',
    info: 'text-sky-700 dark:text-sky-400',
    neutral: 'text-slate-600 dark:text-slate-400',
  };

  const Icon =
    info.tone === 'success'
      ? CheckCircle2
      : status === 'OCR_PROCESSING' || status === 'OCR_PENDING'
        ? ScanText
        : status === 'PROTECTED' || status === 'DRM_PROTECTED'
          ? Lock
          : status === 'MISSING'
            ? FileWarning
            : status === 'SKIPPED'
              ? SkipForward
              : info.tone === 'warning'
                ? AlertTriangle
                : info.tone === 'danger'
                  ? XCircle
                  : Clock;

  const displayLabel =
    compact && (status === 'TEXT_AVAILABLE' || status === 'COMPLETED')
      ? 'Terindeks'
      : info.label;

  return (
    <span
      className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${colorMap[info.tone]}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{displayLabel}</span>
    </span>
  );
}
