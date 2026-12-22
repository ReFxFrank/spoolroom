import { cleanHexes } from "@/components/swatch";
import { formatDate, formatGrams } from "@/lib/format";
import { Section } from "@/components/ui/section";
import { UseScrub } from "./use-scrub";
import { areaClip, filamentFill, linePath, stepCorners, type SpoolStory } from "./use-chart-logic";

/**
 * Grams over time, from full to now. The fill is the filament; the ink line on top keeps a white or
 * black one visible. The usage history further down has every step in words.
 */
export function UseChart({ story, hex }: { story: SpoolStory; hex: string | readonly string[] | null }) {
  const corners = stepCorners(story.steps);
  const last = story.steps[story.steps.length - 1];
  return (
    <Section title="Use" data-testid="spool-use">
      <UseScrub
        summary={`${formatGrams(story.usedG)} used since ${formatDate(story.usedSince)}`}
        steps={story.steps.map((s) => ({ x: s.x, y: s.y, text: `${formatGrams(s.grams)} on ${formatDate(s.at)}` }))}
        axis={
          <div className="spool-use-scale" aria-hidden="true">
            <span>{formatGrams(story.maxG)}</span>
            <span>{formatGrams(story.maxG / 2)}</span>
            <span>0 g</span>
          </div>
        }
        dates={
          <p className="spool-use-dates">
            <span>{formatDate(story.from)}</span>
            <span>{formatDate(story.to)}</span>
          </p>
        }
        label={`Filament left over time: ${formatGrams(story.steps[0].grams)} on ${formatDate(story.from)}, ${formatGrams(last.grams)} on ${formatDate(story.to)}`}
      >
        <span className="spool-use-fill" style={{ background: filamentFill(cleanHexes(hex)), clipPath: areaClip(corners) }} />
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="spool-use-line">
          <path d={linePath(corners)} vectorEffect="non-scaling-stroke" />
        </svg>
      </UseScrub>
    </Section>
  );
}
