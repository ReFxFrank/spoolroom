/**
 * The inside of a spool card, shared by Inventory (inside its selectable item) and Home's
 * "Recently added" (inside a link). Server-safe, no hooks.
 *
 * The picture leads (the owner's own photo, else the official one, else the drawn spool in the real
 * color). Then the color as the title, with the swatch and hex right beside the name (the swatch
 * rule), the product line, the remaining grams on a bar tinted with the filament color, and the
 * code and location as quiet secondary text. Phone first: one compact row, no dead space.
 */
import { MapPin } from "lucide-react";
import type { ReactNode } from "react";
import { ItemPicture } from "@/components/pictures/item-picture";
import { filamentDrawing } from "@/components/pictures/specs";
import { normalizeHex, Swatch } from "@/components/swatch";
import { RemainingGauge } from "@/components/ui/gauge";
import { StatusPill } from "@/components/ui/status-pill";
import type { SpoolListItem } from "@/lib/inventory/queries";
import type { PictureRef } from "@/lib/pictures/types";
import { cn } from "@/lib/utils";

type CardSpool = Pick<
  SpoolListItem,
  | "code"
  | "status"
  | "brandName"
  | "line"
  | "material"
  | "colorName"
  | "storeHex"
  | "colorHexes"
  | "format"
  | "remainingG"
  | "initialNetG"
  | "locationLabel"
>;

/** Hexes to paint: every color for multi-color filaments, else the store hex. */
export function spoolSwatchHex(p: { storeHex: string | null; colorHexes: readonly string[] | null }): string | readonly string[] | null {
  const hexes = p.colorHexes ?? [];
  if (hexes.length > 1) return hexes;
  return p.storeHex ?? hexes[0] ?? null;
}

/** "Bambu Lab PLA Basic", plus " · PLA" style material when the line doesn't name it. */
function productLine(p: { brandName: string; line: string | null; material: string }): { title: string; suffix: string | null } {
  const line = p.line?.trim() || null;
  const title = `${p.brandName} ${line ?? p.material}`.replace(/\s+/g, " ").trim();
  const suffix = line && !line.toLowerCase().includes(p.material.toLowerCase()) ? p.material : null;
  return { title, suffix };
}

export function SpoolCardBody({
  spool,
  picture,
  meta,
  flag,
  className,
}: {
  spool: CardSpool;
  picture: PictureRef | null | undefined;
  /** Extra secondary line at the bottom (e.g. "Added by the owner"). */
  meta?: ReactNode;
  /** A state line under the code row (drying now, open too long): see DryingFlag. */
  flag?: ReactNode;
  className?: string;
}) {
  const hex = spoolSwatchHex(spool);
  const first = typeof hex === "string" ? hex : hex?.[0];
  const tint = first ? normalizeHex(first) : null;
  const { title, suffix } = productLine(spool);
  return (
    // Wraps the text under the picture only when the column would be too narrow (very large text).
    <span className={cn("flex min-w-0 flex-wrap items-start gap-3", className)}>
      <ItemPicture
        picture={picture}
        drawing={filamentDrawing(spool)}
        alt={`${title} ${spool.colorName}`}
        size="md"
        // The card's own text names the product and color right beside it.
        decorative
      />
      <span className="flex min-w-[min(10rem,100%)] flex-1 basis-0 flex-col gap-1.5">
        {/* The color leads; name and hex wrap rather than being cut off. */}
        <Swatch
          name={spool.colorName}
          hex={hex}
          size="sm"
          layout="inline"
          wrap
          nameClassName="text-[0.9375rem] font-semibold"
          className="gap-2"
        />
        <span className="truncate text-sm text-fg-2">
          {title}
          {suffix ? <span className="text-fg-muted"> · {suffix}</span> : null}
        </span>
        <RemainingGauge remainingG={spool.remainingG} initialNetG={spool.initialNetG} tint={tint} />
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
          <span className="mono shrink-0 text-fg-2">{spool.code}</span>
          {spool.locationLabel ? (
            <span className="flex min-w-0 items-center gap-1">
              <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{spool.locationLabel}</span>
            </span>
          ) : null}
          <StatusPill status={spool.status} className="ml-auto shrink-0" />
        </span>
        {flag ? <span className="flex min-w-0 flex-wrap gap-1 text-xs">{flag}</span> : null}
        {meta ? <span className="truncate text-xs text-fg-muted">{meta}</span> : null}
      </span>
    </span>
  );
}
