/**
 * One order read, end to end: settings, the hourly limit and the hard monthly cap (both shared
 * with label photos: the same spend log, the same lock, the same Settings switch and cap), the
 * Claude call, the spend log row, normalization, matching and the duplicate check. Server-only;
 * the db and the client are passed in, so tests run it against a migrated SQLite and a fake client.
 * Saves nothing but the log row. The document is never stored or logged.
 */
import "server-only";
import type { DbLike } from "@/lib/inventory/db";
import { getLabelPhotoSettings } from "@/lib/inventory/settings";
import { AsyncLock, checkCap, formatResetDay, labelPhotoLock } from "@/lib/label-photo/cap";
import { callsInLastHour, logLabelPhotoCall, monthToDate } from "@/lib/label-photo/log";
import type { LabelClient } from "@/lib/label-photo/parser";
import { labelPhotoStatus } from "@/lib/label-photo/service";
import { LABEL_PHOTO_HOURLY_LIMIT, type LabelPhotoStatus } from "@/lib/label-photo/types";
import { ORDER_IMPORT_MODEL, orderReservationCents } from "./cost";
import { productPictures } from "@/lib/pictures/service";
import { findDuplicateOrder, matchOrderLine } from "./match";
import { normalizeOrderOutput } from "./normalize";
import { documentSize, readOrderWithClaude, type OrderDocument, type OrderModelOutcome } from "./parser";
import type { ParseOrderResponse } from "./types";

export interface OrderReadDeps {
  db: DbLike;
  /** Null when no API key is configured. */
  client: LabelClient | null;
  now?: () => Date;
  lock?: AsyncLock;
}

/** Spend log error codes of order reads start with this, so Settings can say which read failed. */
export const ORDER_LOG_PREFIX = "order_";

const REFUSED = "Couldn't read this order. Try pasting the email text instead, or a clearer screenshot.";
const UNREADABLE = "Couldn't read this as an order. Check that the whole confirmation is included and try again.";
const NOT_AN_ORDER = "That doesn't look like an order confirmation. Paste or upload the order email, receipt or invoice.";
const MAX_TOKENS = "This order is too long to read in one go. Try it in parts (fewer screenshots or pages).";

export function orderOverCapMessage(resetsAt: number): string {
  return `Monthly limit reached — order imports and label reading are off until ${formatResetDay(resetsAt)}.`;
}

/** Reads one validated order document. Never throws for API failures; the answer says what happened. */
export async function readOrder(deps: OrderReadDeps, doc: OrderDocument): Promise<ParseOrderResponse> {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const lock = deps.lock ?? labelPhotoLock;

  if (!getLabelPhotoSettings(db).enabled) {
    return { ok: false, code: "disabled", message: "Order imports and label reading are turned off in Settings." };
  }
  const client = deps.client;
  if (!client) {
    return { ok: false, code: "not_configured", message: "Order import isn't set up: no Anthropic API key on the server." };
  }

  const reservation = orderReservationCents(documentSize(doc));
  type Early = { early: ParseOrderResponse };
  const outcome = await lock.runExclusive(async (): Promise<Early | { read: OrderModelOutcome }> => {
    const at = now();
    if (callsInLastHour(db, at) >= LABEL_PHOTO_HOURLY_LIMIT) {
      return {
        early: {
          ok: false,
          code: "hourly_limit",
          message: `That's ${LABEL_PHOTO_HOURLY_LIMIT} reads this hour (label photos and order imports together). Try again in an hour.`,
        },
      };
    }
    const cap = checkCap({
      spentCents: monthToDate(db, at).spentCents,
      reservationCents: reservation,
      capCents: getLabelPhotoSettings(db).capCents,
      now: at,
    });
    if (!cap.allowed) {
      logLabelPhotoCall(
        db,
        { model: ORDER_IMPORT_MODEL, inputTokens: 0, outputTokens: 0, estCostCents: 0, outcome: "over_cap", errorCode: `${ORDER_LOG_PREFIX}over_cap` },
        at,
      );
      return { early: { ok: false, code: "over_cap", message: orderOverCapMessage(cap.resetsAt) } };
    }
    const read = await readOrderWithClaude(client, doc);
    logLabelPhotoCall(
      db,
      {
        model: read.model,
        inputTokens: read.cost.inputTokens,
        outputTokens: read.cost.outputTokens,
        estCostCents: read.cost.estCostCents,
        outcome: read.kind === "ok" ? "ok" : read.kind === "unreadable" ? "error" : read.kind,
        errorCode: read.kind === "ok" ? null : `${ORDER_LOG_PREFIX}${read.errorCode}`,
      },
      now(),
    );
    return { read };
  });

  if ("early" in outcome) return outcome.early;
  const read = outcome.read;
  switch (read.kind) {
    case "ok": {
      const order = normalizeOrderOutput(read.output);
      if (!order.isOrder || order.lines.length === 0) return { ok: false, code: "not_an_order", message: NOT_AN_ORDER };
      const lines = order.lines.map((line) => ({ ...line, match: matchOrderLine(db, line) }));
      const pictures = productPictures(
        db,
        lines.flatMap((l) => l.match.candidates.flatMap((c) => (c.kind === "product" ? [c.productId] : []))),
      );
      return {
        ok: true,
        result: {
          header: order.header,
          lines,
          pictures: Object.fromEntries(pictures),
          duplicate: findDuplicateOrder(db, order.header.vendor, order.header.orderNumber),
          model: read.model,
          estCostCents: Math.round(read.cost.estCostCents * 10_000) / 10_000,
        },
      };
    }
    case "refusal":
      return { ok: false, code: "refused", message: REFUSED };
    case "max_tokens":
      return { ok: false, code: "cut_off", message: MAX_TOKENS };
    case "unreadable":
      return { ok: false, code: "unreadable", message: UNREADABLE };
    case "error":
      return { ok: false, code: read.code, message: read.message };
  }
}

/** The shared status (cap, spend, on/off), with "configured" for order imports. */
export function orderImportStatus(db: DbLike, configured: boolean, now: Date = new Date()): LabelPhotoStatus {
  return labelPhotoStatus(db, configured, now);
}
