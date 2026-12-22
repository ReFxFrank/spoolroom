/**
 * What a spool in each state needs at hand (pure, client-safe): up to four tiles, the rest under
 * "More actions". Status steps come from the allowed transitions, so nothing is offered that the
 * service would refuse, and nothing allowed is left out.
 */
import type { SpoolStatus } from "@/db/schema/inventory";
import { statusActionLabel } from "@/lib/inventory/status";

export type SpoolStep = "weigh" | "move" | "dry" | { to: SpoolStatus };

const TILES: Readonly<Record<SpoolStatus, readonly SpoolStep[]>> = {
  ordered: [{ to: "sealed" }, { to: "open" }, "move"],
  sealed: ["weigh", "move", "dry", { to: "open" }],
  open: ["weigh", "move", "dry", { to: "empty" }],
  loaded: ["weigh", "move", "dry", { to: "empty" }],
  empty: [{ to: "archived" }, { to: "open" }, "weigh", "move"],
  archived: [{ to: "sealed" }, { to: "open" }, { to: "empty" }],
};

export interface ActionPlan {
  tiles: SpoolStep[];
  /** Status steps that aren't a tile. */
  moreSteps: SpoolStatus[];
  /** Weighing an ordered spool is possible, but not what it is waiting for. */
  weighInMore: boolean;
}

export function actionPlan(status: SpoolStatus, allowed: readonly SpoolStatus[]): ActionPlan {
  const tiles = TILES[status].filter((s) => typeof s === "string" || allowed.includes(s.to));
  const shown = tiles.flatMap((s) => (typeof s === "string" ? [] : [s.to]));
  return {
    tiles,
    moreSteps: allowed.filter((s) => !shown.includes(s)),
    weighInMore: status !== "archived" && !tiles.includes("weigh"),
  };
}

/** The one word on a status tile. Its accessible name is the whole `statusActionLabel`. */
export function stepWord(from: SpoolStatus, to: SpoolStatus): string {
  if (from === "archived") return statusActionLabel(from, to);
  if (from === "ordered" && to === "sealed") return "Received";
  if (from === "empty" && to === "open") return "Not empty";
  if (to === "open") return "Open";
  if (to === "empty") return "Empty";
  if (to === "archived") return "Archive";
  return statusActionLabel(from, to);
}

/** `?do=` on a spool's address: the sheet it opens on arrival. */
export const DO_PARAM = "do";
export type ArrivalSheet = "weigh" | "move" | "dry";

export function arrivalSheet(value: string | null | undefined): ArrivalSheet | null {
  return value === "weigh" || value === "move" || value === "dry" ? value : null;
}
