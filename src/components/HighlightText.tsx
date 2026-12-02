import { parseSearchTerms } from '../services/searchService';

interface HighlightTextProps {
  text: string;
  query: string;
}

export function HighlightText({ text, query }: HighlightTextProps) {
  const { allTerms } = parseSearchTerms(query);
  if (allTerms.length === 0 || !text) {
    return <>{text}</>;
  }

  // Sort longest first so multi-word phrases highlight before individual words
  const orderedTerms = [...allTerms].sort((a, b) => b.length - a.length);
  const escaped = orderedTerms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(regex);

  return (
    <>
      {parts.map((part, idx) => {
        if (!part) return null;
        const isMatch = orderedTerms.some((t) => part.toLowerCase() === t.toLowerCase());
        if (isMatch) {
          return (
            <mark
              key={idx}
              className="rounded-sm bg-amber-200/90 px-0.5 font-semibold text-slate-950 dark:bg-amber-400/30 dark:text-amber-100"
            >
              {part}
            </mark>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </>
  );
}
