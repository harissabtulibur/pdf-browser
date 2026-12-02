import { AlertTriangle, CheckCircle2, Clock, Lock, XCircle } from 'lucide-react';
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
    neutral: 'text-slate-600 dark:text-slate-400',
  };

  const Icon =
    info.tone === 'success'
      ? CheckCircle2
      : info.tone === 'warning'
        ? AlertTriangle
        : status === 'PROTECTED' || status === 'DRM_PROTECTED'
          ? Lock
          : info.tone === 'danger'
            ? XCircle
            : Clock;

  return (
    <span
      className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${colorMap[info.tone]}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{compact && status === 'TEXT_AVAILABLE' ? 'Terindeks' : info.label}</span>
    </span>
  );
}
