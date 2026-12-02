interface HighlightTextProps {
  text: string;
  query: string;
}

export function HighlightText({ text, query }: HighlightTextProps) {
  const cleaned = query.trim();
  if (!cleaned) return <>{text}</>;

  const isPhrase = cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length > 2;
  const terms = isPhrase
    ? [cleaned.slice(1, -1).trim()]
    : cleaned
        .split(/\s+/)
        .map((t) => t.replace(/^"|"$/g, '').trim())
        .filter(Boolean);

  if (terms.length === 0) return <>{text}</>;

  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(regex);

  return (
    <>
      {parts.map((part, idx) => {
        const isMatch = terms.some((t) => part.toLowerCase() === t.toLowerCase());
        if (isMatch) {
          return (
            <mark
              key={idx}
              className="rounded-sm bg-amber-200/80 px-0.5 font-medium text-slate-950 dark:bg-amber-400/30 dark:text-amber-100"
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
