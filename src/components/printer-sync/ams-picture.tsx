/**
 * The AMS as it stands next to the printer, with the spools in it: each in its color, as full as it
 * is, the one that feeds turning. An empty bay is empty. Put other slots in and the spools glide:
 * one that goes is lifted out, one that comes drops in.
 *
 * It takes the width it is given (up to 30rem) and its height follows. Children are the bays'
 * columns, `li`s in the slots' order: they stand exactly under their bays, and reach up over them,
 * so a bay and its text are one target. Class names for what goes in a column are in printers.css
 * (`printers-bay`, `printers-lamp`, ...). `below` goes under the columns and can point at a bay
 * (`printers-note`). Without either it is the picture alone. It says nothing to screen readers: the
 * text has to name every color, its hex and the grams.
 *
 * Server-safe (no hooks); used for printers with and without sync.
 */
import type { CSSProperties, ReactNode } from "react";
import { StudioView } from "@/components/studio/studio-view";
import { cn } from "@/lib/utils";
import { AMS_LAYOUT, amsScene, type AmsPictureSlot } from "./ams-scene";

const LAYOUT = Object.fromEntries(Object.entries(AMS_LAYOUT).map(([key, value]) => [`--ams-${key}`, `${value}cqi`])) as CSSProperties;

/** Long enough to see a spool go in: it covers most of the way in the first third. */
export const SWAP_MS = 900;

export function AmsPicture({ slots, children, below, className }: { slots: readonly AmsPictureSlot[]; children?: ReactNode; below?: ReactNode; className?: string }) {
  return (
    <div className={cn("printers-ams", className)} style={LAYOUT}>
      <div className="printers-ams-in">
        <StudioView scene={amsScene(slots)} ms={SWAP_MS} className="printers-ams-scene" />
        {children ? <ul className="printers-bays">{children}</ul> : null}
      </div>
      {below}
    </div>
  );
}
