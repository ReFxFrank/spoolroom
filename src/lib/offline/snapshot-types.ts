/**
 * The offline snapshot (Phase 7): what the phone keeps in IndexedDB to resolve a scanned spool
 * label and offer quick actions with no connection. Fetched from GET /api/offline/snapshot on
 * every online app load, kept per signed-in person and deleted on sign-out. Pure types.
 */
import type { SpoolStatus } from "@/db/schema/inventory";

export interface OfflineSnapshotSpool {
  id: number;
  code: string;
  status: SpoolStatus;
  brandName: string;
  /** "Bambu Lab PLA Basic Jade White". */
  productLabel: string;
  colorName: string;
  storeHex: string | null;
  colorHexes: string[];
  remainingG: number;
  initialNetG: number;
  locationId: number | null;
  locationLabel: string | null;
  emptySpoolG: number | null;
  emptySpoolSource: "product" | "brand" | null;
}

export interface OfflineSnapshotLocation {
  id: number;
  label: string;
  printerId: number | null;
}

export interface OfflineSnapshot {
  /** Bump when the shape changes; an older stored snapshot is ignored. */
  version: 1;
  /** "owner" or "member:<id>": cached data belongs to this person only. */
  userKey: string;
  actor: { kind: "owner" } | { kind: "member"; memberId: number };
  displayName: string;
  /** Server time it was built (epoch ms): "last synced". */
  at: number;
  spools: OfflineSnapshotSpool[];
  locations: OfflineSnapshotLocation[];
}

export function userKeyOf(actor: OfflineSnapshot["actor"]): string {
  return actor.kind === "member" ? `member:${actor.memberId}` : "owner";
}
