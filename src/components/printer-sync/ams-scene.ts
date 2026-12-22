/**
 * The AMS as a studio scene, and where its bays are on the page (pure, server-safe).
 *
 * The tray is as wide as the block it stands in, so everything about it can be said in hundredths of
 * that width: AMS_LAYOUT is what the camera of `amsScene` makes of the unit, and what stands over
 * and under the picture (the number lamps, the columns of text) is placed with it.
 * ams-scene.test.ts works the numbers out from the camera again.
 */
import type { DrawingSpec } from "@/components/pictures/drawn";
import type { AmsScene, AmsSlotScene } from "@/components/studio/scene";

/** One bay: what is in it (null = nothing), and whether the printer feeds from it right now. */
export interface AmsPictureSlot {
  drawing: DrawingSpec | null;
  active?: boolean;
}

/** An AMS has four bays, whatever the printer has told us about them. */
export const BAYS = 4;

export const AMS_CAMERA = { zoom: 4.23, ty: -0.212 } as const;

export const AMS_LAYOUT = {
  /** From the top of a spool in its bay to the bottom of the tray. */
  high: 67.2,
  /** The middle of the lamps on the tray's front, from the top. */
  lamp: 61.4,
  /** From one bay to the next. */
  bay: 22.24,
  /** The canvas: how far it reaches above the spools, how high it is, how far it reaches out at the sides. */
  over: 8.5,
  box: 80,
  side: 3,
} as const;

function slotScene(slot: AmsPictureSlot | undefined): AmsSlotScene | null {
  const d = slot?.drawing;
  if (!slot || d?.kind !== "filament") return null;
  return { hexes: d.hexes, finish: d.finish, fill: d.fill ?? 1, active: slot.active ?? false };
}

export function amsScene(slots: readonly AmsPictureSlot[]): AmsScene {
  return { kind: "ams", slots: Array.from({ length: BAYS }, (_, i) => slotScene(slots[i])), ...AMS_CAMERA };
}
