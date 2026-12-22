/**
 * The English title that follows a print name written in another script: " · Kitchen Phone Stand".
 * Renders nothing when there is no translation (not needed, not done yet, translation off or over
 * its monthly cap), so a page just shows the original name. Always placed after the original,
 * never instead of it, and lighter: the original is the name.
 */
export function PrintEnglish({ english, className = "" }: { english: string | null | undefined; className?: string }) {
  if (!english) return null;
  return (
    <span className={`font-normal text-fg-2 ${className}`.trim()} data-testid="print-name-english">
      <span aria-hidden="true"> · </span>
      <span className="sr-only">, in English: </span>
      <span lang="en">{english}</span>
    </span>
  );
}
