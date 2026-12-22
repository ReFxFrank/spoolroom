/** The sums behind GlideList. Pure, tested in glide.test.ts. */

export type Place = { x: number; y: number };

/** Bubbles up from a list whose items just set off, so the 3D spools in them turn as they go (studio.ts). */
export const GLIDE_EVENT = "spoolroom:glide";

export type Glide = { kind: "move"; dx: number; dy: number } | { kind: "arrive" } | null;

/**
 * What an item of a changed list does. `was`: where it stood, undefined for a new one. `lag`: how
 * far it still is from there because the last glide isn't over. `view`: the part of the list that
 * is on the screen (from, to; in the list's own pixels). What is out of sight before and after just
 * is where it belongs.
 */
export function glideFor(was: Place | undefined, now: Place, lag: Place, view: { from: number; to: number }): Glide {
  const inView = (y: number) => y >= view.from && y <= view.to;
  if (!was) return inView(now.y) ? { kind: "arrive" } : null;
  const dx = was.x + lag.x - now.x;
  const dy = was.y + lag.y - now.y;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return null;
  return inView(was.y) || inView(now.y) ? { kind: "move", dx, dy } : null;
}
