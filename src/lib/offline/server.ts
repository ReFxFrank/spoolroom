/**
 * Applies one queued offline change (Phase 7), exactly once.
 *
 * POST /api/offline/write hands every change here after the session and Origin checks. In one
 * IMMEDIATE transaction it looks up the idempotency key; a key seen before returns the stored answer
 * and writes nothing. Otherwise the op runs through the same domain services as the online Server
 * Actions (never around them), with the time the change was made on the phone, attributed to the
 * person who made it, and the key is stored with the answer. A domain refusal rolls everything back
 * and stores no key, so the change can be retried once it is fixed.
 */
import "server-only";
import { eq, lt } from "drizzle-orm";
import { STATUS_LABEL } from "@/components/ui/status-pill";
import { offlineWrites } from "@/db/schema/offline";
import { addCountedSpoolsCore } from "@/app/(app)/inventory/count/count-service";
import { addedMessage } from "@/app/(app)/inventory/count/count-logic";
import { bulkMoveMessage } from "@/app/(app)/inventory/_lib/selection-logic";
import { afterStockChange } from "@/lib/alerts/hooks";
import type { Actor } from "@/lib/auth/actor";
import { formatGrams } from "@/lib/format";
import type { DbLike } from "@/lib/inventory/db";
import { InventoryError, isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { getLocation } from "@/lib/inventory/locations";
import {
  changeSpoolStatus,
  getSpool,
  markDried,
  moveSpool,
  moveSpools,
  recordWeighIn,
  setRemainingManually,
  type FigureOutcome,
} from "@/lib/inventory/spools";
import { cancelDrying, finishDrying, startDrying } from "@/lib/drying/service";
import { markTaskDone } from "@/lib/maintenance/service";
import { markOrderedSpoolsReceived } from "@/lib/scan/receive";
import { setShoppingItemChecked } from "@/lib/shopping/service";
import {
  OFFLINE_MAX_AGE_MS,
  offlineEnvelopeSchema,
  parseOfflineOp,
  type OfflineActor,
  type OfflineParsed,
  type OfflineWriteResult,
} from "./ops";

export interface ApplyContext {
  /** The signed-in person replaying the change. */
  actor: Actor;
  /** Server time. */
  now: number;
}

type Applied = Extract<OfflineWriteResult, { status: "applied" }>;
type Rejected = Extract<OfflineWriteResult, { status: "rejected" }>;

/** Who is signed in, in the queue's terms. */
export function offlineActorOf(actor: Actor): OfflineActor {
  return actor.kind === "member" ? { kind: "member", memberId: actor.memberId } : { kind: "owner" };
}

function sameActor(a: OfflineActor, b: OfflineActor): boolean {
  return a.kind === b.kind && (a.kind === "owner" || (b.kind === "member" && a.memberId === b.memberId));
}

function reject(code: Rejected["code"], message: string, fieldErrors?: Record<string, string>): Rejected {
  return fieldErrors && Object.keys(fieldErrors).length ? { status: "rejected", code, message, fieldErrors } : { status: "rejected", code, message };
}

/** Deletes idempotency keys processed more than OFFLINE_MAX_AGE_MS ago. Returns how many. */
export function expireOfflineKeys(db: DbLike, now: number): number {
  return db.delete(offlineWrites).where(lt(offlineWrites.processedAt, now - OFFLINE_MAX_AGE_MS)).run().changes;
}

/** "S-0001", "S-0001 and S-0002", "S-0001, S-0002 and 3 more". */
function listCodes(codes: readonly string[]): string {
  if (codes.length === 0) return "no spools";
  if (codes.length === 1) return codes[0];
  if (codes.length <= 3) return `${codes.slice(0, -1).join(", ")} and ${codes[codes.length - 1]}`;
  return `${codes.slice(0, 2).join(", ")} and ${codes.length - 2} more`;
}

/** A late figure that lost to a newer one (newest timestamp wins). */
function figureNote(outcome: FigureOutcome): string {
  return outcome === "superseded" ? "; a newer figure taken after it stays" : "";
}

/**
 * Runs one op through its domain service inside the caller's transaction. Returns the answer, and
 * the products received (for the shopping list), or throws InventoryError for a domain refusal.
 */
function runOp(tx: DbLike, parsed: OfflineParsed, at: Date, now: Date, memberId: number | null): { result: Applied; receivedProductIds?: number[] } {
  switch (parsed.op) {
    case "spool.weigh_in": {
      const p = parsed.payload;
      const r = recordWeighIn(
        tx,
        {
          spoolId: p.spoolId,
          grossG: p.grossG,
          emptySpoolG: p.emptySpoolG,
          saveEmptySpoolWeightTo: p.saveEmptySpoolWeightTo,
          note: p.note,
          occurredAt: at,
        },
        now,
        memberId,
      );
      const message =
        r.outcome === "superseded"
          ? `Weigh-in saved to the history: ${formatGrams(r.measuredG)}${figureNote(r.outcome)}`
          : `Weigh-in saved: ${formatGrams(r.remainingG)} left`;
      return { result: { status: "applied", message, warnings: r.warnings } };
    }
    case "spool.set_remaining": {
      const p = parsed.payload;
      const r = setRemainingManually(tx, { spoolId: p.spoolId, remainingG: p.remainingG, note: p.note, occurredAt: at }, now, memberId);
      const message = r.outcome === "superseded" ? `Remaining saved to the history${figureNote(r.outcome)}` : `Remaining set to ${formatGrams(r.remainingG)}`;
      return { result: { status: "applied", message } };
    }
    case "spool.status": {
      const spool = changeSpoolStatus(tx, parsed.payload.spoolId, parsed.payload.to, at, memberId);
      return { result: { status: "applied", message: `${spool.code} is now ${STATUS_LABEL[spool.status].toLowerCase()}` } };
    }
    case "spool.dried": {
      const spool = markDried(tx, parsed.payload.spoolId, at, memberId);
      return { result: { status: "applied", message: `${spool.code} marked dried` } };
    }
    case "spool.move": {
      const { spoolId, locationId } = parsed.payload;
      const before = getSpool(tx, spoolId);
      if (before?.status === "archived") throw new InventoryError("invalid", `${before.code} is archived, so it stays where it is.`, "locationId");
      const spool = moveSpool(tx, spoolId, locationId, at);
      const loc = locationId ? getLocation(tx, locationId) : null;
      const parts = [loc ? `Moved ${spool.code} to ${loc.name}` : `Cleared the location of ${spool.code}`];
      if (before && before.status !== spool.status) parts.push(`marked ${STATUS_LABEL[spool.status].toLowerCase()}`);
      return { result: { status: "applied", message: parts.join(", ") } };
    }
    case "spool.receive": {
      const [spool] = markOrderedSpoolsReceived(tx, { spoolIds: [parsed.payload.spoolId], receivedAt: at }, at);
      return { result: { status: "applied", message: `${spool.code} received and sealed` }, receivedProductIds: [spool.productId] };
    }
    case "spools.move": {
      const { location, results } = moveSpools(tx, parsed.payload.spoolIds, parsed.payload.locationId, at);
      const moved = results.flatMap((r) => (r.outcome === "moved" ? [r] : []));
      const skipped = results.flatMap((r) => (r.outcome === "skipped" ? [r] : []));
      const markedOpen = moved.filter((r) => r.fromStatus === "loaded" && r.status === "open").length;
      let message = bulkMoveMessage({
        moved: moved.length,
        skipped: skipped.length,
        locationName: location?.name ?? null,
        allAlreadyThere: skipped.every((r) => r.reason === "already_there"),
        firstSkipMessage: skipped[0]?.message,
      });
      if (markedOpen > 0) message += `. ${markedOpen} unloaded and marked open`;
      return {
        result: {
          status: "applied",
          message,
          data: {
            moved: moved.map((r) => ({ spoolId: r.spoolId, fromLocationId: r.fromLocationId, toLocationId: r.toLocationId })),
            skipped: skipped.map((r) => ({ code: r.code, message: r.message })),
          },
        },
      };
    }
    case "count.add": {
      const r = addCountedSpoolsCore(tx, parsed.payload, at, memberId);
      if (!r.ok) throw new InventoryError("invalid", r.message, r.field);
      return { result: { status: "applied", message: addedMessage(r.entry), data: { entry: r.entry } } };
    }
    case "maintenance.done": {
      const log = markTaskDone(tx, { taskId: parsed.payload.taskId, note: parsed.payload.note }, memberId, at.getTime());
      const message = log.repeated ? `${log.title}: already marked done just now.` : `${log.title}: done. Counting starts again from 0 hours.`;
      return { result: { status: "applied", message } };
    }
    case "shopping.check": {
      const item = setShoppingItemChecked(tx, parsed.payload.id, parsed.payload.checked, memberId, at.getTime());
      return { result: { status: "applied", message: parsed.payload.checked ? `Ticked off ${item.title}` : `${item.title} is back on the list` } };
    }
    case "drying.start": {
      const p = parsed.payload;
      const r = startDrying(
        tx,
        { spoolIds: p.spoolIds, key: p.sessionKey, temperatureC: p.temperatureC, plannedHours: p.plannedHours, method: p.method, note: p.note },
        memberId,
        at.getTime(),
      );
      return { result: { status: "applied", message: `Drying ${listCodes(r.codes)}`, data: { sessionKey: r.session.key } } };
    }
    case "drying.finish": {
      const r = finishDrying(tx, parsed.payload.sessionKey, memberId, at.getTime());
      return { result: { status: "applied", message: `Done drying: ${listCodes(r.codes)} marked dried` } };
    }
    case "drying.cancel": {
      const r = cancelDrying(tx, parsed.payload.sessionKey);
      return { result: { status: "applied", message: `Drying cancelled for ${listCodes(r.codes)}` } };
    }
  }
}

/** Ops whose writes move stock (the shopping list and alerts follow them, as online). */
const STOCK_OPS = new Set<OfflineParsed["op"]>([
  "spool.weigh_in",
  "spool.set_remaining",
  "spool.status",
  "spool.move",
  "spool.receive",
  "spools.move",
  "count.add",
]);

/**
 * Applies one envelope (already JSON-parsed, not yet validated) for the signed-in `ctx.actor`.
 * Never throws for bad input or a domain refusal: those are { status: "rejected" }.
 */
export function applyOfflineWrite(db: DbLike, raw: unknown, ctx: ApplyContext): OfflineWriteResult {
  const env = offlineEnvelopeSchema.safeParse(raw);
  if (!env.success) return reject("invalid", "That change couldn't be read. Discard it and make it again.");
  const { key, op, payload, actor } = env.data;

  if (!sameActor(actor, offlineActorOf(ctx.actor))) {
    return reject(
      "actor_mismatch",
      "Someone else made this change on this phone. Sign in as them to sync it, or discard it.",
    );
  }
  const parsed = parseOfflineOp(op, payload);
  if (!parsed) {
    return reject("not_offline", "This change needs a connection and can't be saved offline. Discard it and make it again online.");
  }
  // The phone's clock: never in the future of the server's (a fast phone clock would reorder history).
  const atMs = Math.min(env.data.at, ctx.now);
  const memberId = actor.kind === "member" ? actor.memberId : null;
  const at = new Date(atMs);
  const now = new Date(ctx.now);

  let receivedProductIds: number[] | undefined;
  let result: OfflineWriteResult;
  try {
    result = db.transaction(
      (tx) => {
        const seen = tx.select().from(offlineWrites).where(eq(offlineWrites.key, key)).get();
        if (seen) {
          if (seen.op !== op || seen.memberId !== memberId) {
            return reject("key_reused", "This change clashes with another one already synced. Discard it.");
          }
          const stored = JSON.parse(seen.result) as Applied;
          return { ...stored, duplicate: true };
        }
        // Checked after the key: an applied change replayed late is still answered as applied. A
        // key lives 30 days after it was processed, and processing is never before the change was
        // made, so a change whose key has expired is always refused here, never applied twice.
        if (atMs < ctx.now - OFFLINE_MAX_AGE_MS) {
          return reject("too_old", "This change is more than 30 days old, so it wasn't applied. Discard it and make it again if it still matters.");
        }
        const ran = runOp(tx, parsed, at, now, memberId);
        receivedProductIds = ran.receivedProductIds;
        tx.insert(offlineWrites)
          .values({ key, op, memberId, occurredAt: atMs, processedAt: ctx.now, result: JSON.stringify(ran.result) })
          .run();
        return ran.result as OfflineWriteResult;
      },
      { behavior: "immediate" },
    );
  } catch (e) {
    if (isInventoryError(e)) return reject("refused", e.message, e.fieldErrors);
    logUnexpectedError("offline", e);
    throw e;
  }

  if (result.status === "applied" && !result.duplicate && STOCK_OPS.has(parsed.op)) {
    afterStockChange({ db, receivedProductIds });
  }
  try {
    expireOfflineKeys(db, ctx.now);
  } catch (e) {
    logUnexpectedError("offline", e);
  }
  return result;
}
