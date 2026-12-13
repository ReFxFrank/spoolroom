/**
 * The offline write queue's contract (Phase 7). Pure and client-safe: the phone validates a change
 * with these schemas before it queues it, and POST /api/offline/write validates it again before the
 * domain services (src/lib/inventory/** and friends) apply it with their own rules.
 *
 * Only everyday writes are here. Anything that needs the server's answer to make sense, costs money
 * or AI, or is admin (adding products from catalogs, label photos, order import, settings, people,
 * printer connection, Undo of a bulk move) is deliberately missing: the server refuses an unknown
 * op ("needs a connection"), so an owner-only action can never be queued.
 */
import { z } from "zod";
import { FILL_LEVELS } from "@/lib/inventory/weights";

/** Same list and order as SPOOL_STATUSES in src/db/schema/inventory.ts (pinned by a test). */
export const OFFLINE_SPOOL_STATUSES = ["ordered", "sealed", "open", "loaded", "empty", "archived"] as const;

/** How long a queued change may wait before the server refuses it (and how long keys are kept). */
export const OFFLINE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const id = z.number().int().positive().max(2_147_483_647);
/** A drying session's key: a UUID made on the phone when the session was started. */
const sessionKey = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** Typed form text: the domain schema parses and checks it, with the same messages as online. */
const typed = (max = 64) => z.string().max(max);

export const OFFLINE_OPS = {
  /** Scale reading -> remaining (recordWeighIn). */
  "spool.weigh_in": z.object({
    spoolId: id,
    grossG: typed(),
    emptySpoolG: typed(),
    saveEmptySpoolWeightTo: z.enum(["product", "brand"]).nullable(),
    note: typed(500),
  }),
  /** "About 200 g left" (setRemainingManually). */
  "spool.set_remaining": z.object({ spoolId: id, remainingG: typed(), note: typed(500) }),
  /** One step along the status flow: opened, empty, unloaded, archived, restored (changeSpoolStatus). */
  "spool.status": z.object({ spoolId: id, to: z.enum(OFFLINE_SPOOL_STATUSES) }),
  /** Mark dried (markDried). */
  "spool.dried": z.object({ spoolId: id }),
  /** Move to a location or none; a printer slot loads it by hand (moveSpool). */
  "spool.move": z.object({ spoolId: id, locationId: id.nullable() }),
  /** An ordered spool arrived: scanned its label, tapped Mark received (markOrderedSpoolsReceived). */
  "spool.receive": z.object({ spoolId: id }),
  /** Bulk "Move to…" on Inventory (moveSpools). */
  "spools.move": z.object({ spoolIds: z.array(id).min(1).max(1000), locationId: id.nullable() }),
  /** Count mode: add counted spools (createSpools through the count rules). */
  "count.add": z.object({
    productId: id,
    quantity: z.number().int().min(1).max(100),
    fill: z.enum(FILL_LEVELS),
    locationId: id.nullable(),
  }),
  /** Mark a maintenance job done (markTaskDone). */
  "maintenance.done": z.object({ taskId: id, note: typed(500) }),
  /** Tick or untick a shopping list item (setShoppingItemChecked). */
  "shopping.check": z.object({ id, checked: z.boolean() }),
  /** Put spools in the dryer (startDrying). The key is made on the phone, so finish can follow offline. */
  "drying.start": z.object({
    sessionKey,
    spoolIds: z.array(id).min(1).max(100),
    temperatureC: typed(16),
    plannedHours: typed(16),
    method: typed(80),
    note: typed(500),
  }),
  /** Take them out: the session ends and every spool's dried date is set (finishDrying). */
  "drying.finish": z.object({ sessionKey }),
  /** Remove a session started by mistake (cancelDrying). */
  "drying.cancel": z.object({ sessionKey }),
} as const;

export type OfflineOpName = keyof typeof OFFLINE_OPS;
export type OfflinePayload<O extends OfflineOpName> = z.infer<(typeof OFFLINE_OPS)[O]>;

export const OFFLINE_OP_NAMES = Object.keys(OFFLINE_OPS) as OfflineOpName[];

export function isOfflineOp(op: string): op is OfflineOpName {
  return Object.prototype.hasOwnProperty.call(OFFLINE_OPS, op);
}

/** Who queued a change: the owner or a household member (captured at enqueue). */
export const offlineActorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("owner") }),
  z.object({ kind: z.literal("member"), memberId: id }),
]);
export type OfflineActor = z.infer<typeof offlineActorSchema>;

/** One queued change as the phone sends it. */
export const offlineEnvelopeSchema = z.object({
  /** Idempotency key: a UUID made on the phone when the change was made. */
  key: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "Bad key."),
  op: z.string().min(1).max(64),
  payload: z.unknown(),
  actor: offlineActorSchema,
  /** When the change was made, epoch ms (the phone's clock). */
  at: z.number().int().positive(),
});
export type OfflineEnvelope = z.infer<typeof offlineEnvelopeSchema>;

export type OfflineParsed = { [O in OfflineOpName]: { op: O; payload: OfflinePayload<O> } }[OfflineOpName];

/** Validates an op and its payload. Returns null when the op isn't queueable or the payload is bad. */
export function parseOfflineOp(op: string, payload: unknown): OfflineParsed | null {
  if (!isOfflineOp(op)) return null;
  const parsed = OFFLINE_OPS[op].safeParse(payload);
  return parsed.success ? ({ op, payload: parsed.data } as OfflineParsed) : null;
}

/**
 * What a change is about, for FIFO order: changes to the same spool (or job, or list item) apply
 * in the order they were made, and one that was refused holds back the later ones on the same
 * subject until it is retried or discarded. Different subjects don't wait for each other.
 */
export function subjectsOf(parsed: OfflineParsed): string[] {
  switch (parsed.op) {
    case "spool.weigh_in":
    case "spool.set_remaining":
    case "spool.status":
    case "spool.dried":
    case "spool.move":
    case "spool.receive":
      return [`spool:${parsed.payload.spoolId}`];
    case "spools.move":
      return parsed.payload.spoolIds.map((s) => `spool:${s}`);
    case "count.add":
      return ["count"];
    case "maintenance.done":
      return [`task:${parsed.payload.taskId}`];
    case "shopping.check":
      return [`shopping:${parsed.payload.id}`];
    case "drying.start":
      return [`drying:${parsed.payload.sessionKey}`, ...parsed.payload.spoolIds.map((s) => `spool:${s}`)];
    case "drying.finish":
    case "drying.cancel":
      return [`drying:${parsed.payload.sessionKey}`];
  }
}

/** Why the server refused a change. */
export const OFFLINE_REJECT_CODES = [
  /** The domain said no (archived spool, slot taken, bad number): the message says why. */
  "refused",
  /** Queued by someone else than who is signed in now. */
  "actor_mismatch",
  /** Not something that can be saved offline (or no longer: an older app version). */
  "not_offline",
  /** Older than OFFLINE_MAX_AGE_MS. */
  "too_old",
  /** The key was used before for a different change. */
  "key_reused",
  /** The request didn't parse. */
  "invalid",
] as const;
export type OfflineRejectCode = (typeof OFFLINE_REJECT_CODES)[number];

/** The server's answer to one change (HTTP 200 for both; 401 / 403 carry `{ error }` instead). */
export type OfflineWriteResult =
  | {
      status: "applied";
      message: string;
      /** True when this key was applied before and this is the stored answer. */
      duplicate?: boolean;
      warnings?: string[];
      /** Op-specific extras: bulk move undo list, created spool codes. */
      data?: Record<string, unknown>;
    }
  | { status: "rejected"; code: OfflineRejectCode; message: string; fieldErrors?: Record<string, string> };

/** Same text everywhere the phone says it saved something for later. */
export const QUEUED_MESSAGE = "Saved on this phone. It syncs when you're back online.";
