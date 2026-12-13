/**
 * The label photo spend log (label_photo_calls): one row per attempted Claude call, plus one per
 * call the cap refused (cost 0). Never stores images, prompts, answers or keys.
 */
import "server-only";
import { and, count, desc, eq, gte, lt, ne, sql } from "drizzle-orm";
import { labelPhotoCalls, type LabelPhotoOutcome } from "@/db/schema/label-photo";
import type { DbLike } from "@/lib/inventory/db";
import { monthWindowUtc } from "./cap";
import { TRANSLATE_MODEL } from "./cost";

export interface LabelPhotoCallLog {
  model: string;
  inputTokens: number;
  outputTokens: number;
  estCostCents: number;
  outcome: LabelPhotoOutcome;
  errorCode?: string | null;
}

function safeInt(v: number): number {
  return Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
}

export function logLabelPhotoCall(db: DbLike, entry: LabelPhotoCallLog, now: Date = new Date()): void {
  db.insert(labelPhotoCalls)
    .values({
      createdAt: now,
      model: entry.model.trim().slice(0, 100) || "unknown",
      inputTokens: safeInt(entry.inputTokens),
      outputTokens: safeInt(entry.outputTokens),
      estCostCents: Number.isFinite(entry.estCostCents) && entry.estCostCents > 0 ? entry.estCostCents : 0,
      outcome: entry.outcome,
      errorCode: entry.errorCode ? entry.errorCode.slice(0, 60) : null,
    })
    .run();
}

/**
 * Month-to-date estimated spend (US cents; label reads, order imports and name translations
 * together) and the read call count (cap refusals and translations not counted).
 */
export function monthToDate(db: DbLike, now: Date = new Date()): { spentCents: number; calls: number } {
  const { start, end } = monthWindowUtc(now);
  const row = db
    .select({
      spent: sql<number>`coalesce(sum(${labelPhotoCalls.estCostCents}), 0)`,
      calls: sql<number>`coalesce(sum(case when ${labelPhotoCalls.outcome} <> 'over_cap' and ${labelPhotoCalls.model} <> ${TRANSLATE_MODEL} then 1 else 0 end), 0)`,
    })
    .from(labelPhotoCalls)
    .where(and(gte(labelPhotoCalls.createdAt, new Date(start)), lt(labelPhotoCalls.createdAt, new Date(end))))
    .get();
  return { spentCents: Number(row?.spent ?? 0), calls: Number(row?.calls ?? 0) };
}

/** Label and order reads in the last hour (cap refusals and translations not counted), for the hourly rate limit. */
export function callsInLastHour(db: DbLike, now: Date = new Date()): number {
  const since = new Date(now.getTime() - 60 * 60 * 1000);
  const row = db
    .select({ n: count() })
    .from(labelPhotoCalls)
    .where(and(gte(labelPhotoCalls.createdAt, since), ne(labelPhotoCalls.outcome, "over_cap"), ne(labelPhotoCalls.model, TRANSLATE_MODEL)))
    .get();
  return row?.n ?? 0;
}

/** Name translations in the last hour (their own hourly limit; same log and cap). */
export function translateCallsInLastHour(db: DbLike, now: Date = new Date()): number {
  const since = new Date(now.getTime() - 60 * 60 * 1000);
  const row = db
    .select({ n: count() })
    .from(labelPhotoCalls)
    .where(and(gte(labelPhotoCalls.createdAt, since), eq(labelPhotoCalls.model, TRANSLATE_MODEL)))
    .get();
  return row?.n ?? 0;
}

const LAST_ERROR_TEXT: Record<string, string> = {
  authentication: "The Anthropic API key is missing or invalid.",
  permission: "The Anthropic API key isn't allowed to use this model.",
  rate_limit: "Anthropic's rate limit was hit. Try again in a minute.",
  overloaded: "Anthropic was busy. Try again in a minute.",
  connection: "Couldn't reach Anthropic. Check the server's internet connection.",
  timeout: "Anthropic took too long to answer.",
  stream_error: "Anthropic's answer broke off before it finished.",
  refusal: "Claude declined to read the last photo.",
  max_tokens: "The last read ran out of room before it finished.",
  unreadable: "The last answer couldn't be read as a label.",
  bad_request: "Anthropic rejected the request.",
};

const ORDER_PREFIX = "order_";

/** Order import wording where the label wording doesn't fit. */
const ORDER_ERROR_TEXT: Record<string, string> = {
  refusal: "Claude declined to read the last order.",
  max_tokens: "The last order was too long to read in one go.",
  unreadable: "The last answer couldn't be read as an order.",
};

/** A friendly description of the most recent read when it failed (cap refusals skipped), else null. */
export function lastLabelPhotoError(db: DbLike): string | null {
  const row = db
    .select({ outcome: labelPhotoCalls.outcome, errorCode: labelPhotoCalls.errorCode })
    .from(labelPhotoCalls)
    .where(and(ne(labelPhotoCalls.outcome, "over_cap"), ne(labelPhotoCalls.model, TRANSLATE_MODEL)))
    .orderBy(desc(labelPhotoCalls.createdAt), desc(labelPhotoCalls.id))
    .limit(1)
    .get();
  if (!row || row.outcome === "ok") return null;
  // Order imports (Phase 6) share this log; their error codes start with "order_".
  const order = row.errorCode?.startsWith(ORDER_PREFIX) ?? false;
  const code = order ? row.errorCode!.slice(ORDER_PREFIX.length) : row.errorCode;
  const key = row.outcome === "error" ? (code ?? "api_error") : row.outcome;
  if (order) return ORDER_ERROR_TEXT[key] ?? LAST_ERROR_TEXT[key] ?? "The last order import failed.";
  return LAST_ERROR_TEXT[key] ?? "The last label read failed.";
}
