import { cn } from "@/lib/utils";

/**
 * Spoolroom mark: a spool seen head-on, as concentric parts with clear gaps
 * between them: a thin flange rim, the wound filament band in hot-end orange
 * (filament is the hero) with a strand unwinding off its top, and a solid hub
 * with a bore. The strand leaves from the band, in front of the rim, so the
 * shape reads as a spool unwinding rather than a letter. Same proportions as
 * the app icons (scripts/gen-icons.mjs): flange 0.86-1.0, band 0.44-0.78,
 * hub 0.16-0.37 of the outer radius (10.4), centre nudged left by 0.08.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={cn("size-6 shrink-0", className)}>
      <circle cx="11.17" cy="12" r="9.67" fill="none" strokeWidth="1.45" style={{ stroke: "var(--fg)" }} />
      <g fill="none" style={{ stroke: "var(--hotend-text)" }}>
        <circle cx="11.17" cy="12" r="6.35" strokeWidth="3.5" />
        <path d="M11.17 4.72H22.8" strokeWidth="1.66" strokeLinecap="round" />
      </g>
      <path
        fillRule="evenodd"
        d="M11.17 8.15a3.85 3.85 0 1 1 0 7.7a3.85 3.85 0 1 1 0-7.7Zm0 2.2a1.65 1.65 0 1 0 0 3.3a1.65 1.65 0 1 0 0-3.3Z"
        style={{ fill: "var(--fg)" }}
      />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <BrandMark />
      <span className="text-[1.0625rem] font-semibold tracking-[-0.015em] text-fg">Spoolroom</span>
    </span>
  );
}
