/**
 * One label read, end to end: settings, rate limit, cap check (inside the lock), the Claude call,
 * the spend log, normalization and catalog matching. Server-only; the db and the client are passed
 * in, so tests run it against a migrated SQLite and a fake client. Saves nothing but the log row.
 */
import "server-only";
import type { DbLike } from "@/lib/inventory/db";
import { getLabelPhotoSettings } from "@/lib/inventory/settings";
import { AsyncLock, checkCap, labelPhotoLock, monthWindowUtc, overCapMessage } from "./cap";
import { LABEL_PHOTO_MODEL, worstCaseReservationCents } from "./cost";
import { callsInLastHour, lastLabelPhotoError, logLabelPhotoCall, monthToDate } from "./log";
import { matchLabelCandidates } from "./match";
import { normalizeLabelOutput } from "./normalize";
import { readLabelWithClaude, type LabelClient, type LabelImage, type ModelReadOutcome } from "./parser";
import { LABEL_PHOTO_HOURLY_LIMIT, type LabelPhotoStatus, type ParseLabelPhotoResponse } from "./types";

export interface LabelReadDeps {
  db: DbLike;
  /** Null when no API key is configured. */
  client: LabelClient | null;
  now?: () => Date;
  lock?: AsyncLock;
}

const REFUSED = "Couldn't read this label. Try another photo, closer and straight on.";
const UNREADABLE = "Couldn't read this label. Try another photo with the label filling the frame.";
const MAX_TOKENS = "Couldn't finish reading this label. Try again, or a photo of just the label.";

/** Reads one validated image. Never throws for API failures; the answer says what happened. */
export async function readLabelPhoto(deps: LabelReadDeps, image: LabelImage): Promise<ParseLabelPhotoResponse> {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const lock = deps.lock ?? labelPhotoLock;

  const settings = getLabelPhotoSettings(db);
  if (!settings.enabled) {
    return { ok: false, code: "disabled", message: "Label reading is turned off in Settings." };
  }
  const client = deps.client;
  if (!client) {
    return { ok: false, code: "not_configured", message: "Label reading isn't set up: no Anthropic API key on the server." };
  }

  type Early = { early: ParseLabelPhotoResponse };
  const outcome = await lock.runExclusive(async (): Promise<Early | { read: ModelReadOutcome }> => {
    const at = now();
    if (callsInLastHour(db, at) >= LABEL_PHOTO_HOURLY_LIMIT) {
      return { early: { ok: false, code: "hourly_limit", message: `That's ${LABEL_PHOTO_HOURLY_LIMIT} label reads this hour. Try again in an hour.` } };
    }
    const cap = checkCap({
      spentCents: monthToDate(db, at).spentCents,
      reservationCents: worstCaseReservationCents(),
      capCents: getLabelPhotoSettings(db).capCents,
      now: at,
    });
    if (!cap.allowed) {
      logLabelPhotoCall(db, { model: LABEL_PHOTO_MODEL, inputTokens: 0, outputTokens: 0, estCostCents: 0, outcome: "over_cap" }, at);
      return { early: { ok: false, code: "over_cap", message: overCapMessage(cap.resetsAt) } };
    }
    const read = await readLabelWithClaude(client, image);
    const logged = read.kind === "ok" ? "ok" : read.kind === "unreadable" ? "error" : read.kind;
    logLabelPhotoCall(
      db,
      {
        model: read.model,
        inputTokens: read.cost.inputTokens,
        outputTokens: read.cost.outputTokens,
        estCostCents: read.cost.estCostCents,
        outcome: logged,
        errorCode: read.kind === "ok" ? null : read.errorCode,
      },
      now(),
    );
    return { read };
  });

  if ("early" in outcome) return outcome.early;
  const read = outcome.read;
  switch (read.kind) {
    case "ok": {
      const fields = normalizeLabelOutput(read.output);
      return {
        ok: true,
        result: {
          fields,
          candidates: matchLabelCandidates(db, fields),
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

/** Settings > Label photos and the photo button's state. */
export function labelPhotoStatus(db: DbLike, configured: boolean, now: Date = new Date()): LabelPhotoStatus {
  const settings = getLabelPhotoSettings(db);
  const mtd = monthToDate(db, now);
  return {
    configured,
    enabled: settings.enabled,
    capCents: settings.capCents,
    spentCents: Math.round(mtd.spentCents * 10_000) / 10_000,
    calls: mtd.calls,
    resetsAt: monthWindowUtc(now).end,
    lastError: lastLabelPhotoError(db),
  };
}
