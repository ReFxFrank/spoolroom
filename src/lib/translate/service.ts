/**
 * Name translation, end to end: which names are waiting, one translation (switches, hourly limit,
 * hard monthly cap inside labelPhotoLock, the Claude call, the shared spend log, the cache row) and
 * the read side the screens use. Server-only; the db and the client are passed in, so tests run it
 * against a migrated SQLite and a fake client.
 *
 * Shared with label photos and order imports: the API key, the Settings > Label photos switch, the
 * hard monthly cap, the spend log (model claude-haiku-5-5, error codes "translate_...") and the
 * lock. Its own: the owner's Translations switch and an hourly limit of its own. Only the name text
 * is sent. When the key is missing, a switch is off or the cap is reached nothing happens and the
 * screens simply show the original name: no error ever reaches a page.
 */
import "server-only";
import { and, desc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { nameTranslations, printerSyncPrintJobs } from "@/db/schema";
import type { DbLike } from "@/lib/inventory/db";
import { getLabelPhotoSettings, getTranslateEnabled } from "@/lib/inventory/settings";
import { AsyncLock, checkCap, labelPhotoLock } from "@/lib/label-photo/cap";
import { logLabelPhotoCall, monthToDate, translateCallsInLastHour } from "@/lib/label-photo/log";
import type { LabelClient } from "@/lib/label-photo/parser";
import { backoffAfter, TRANSLATE_AUTH_PAUSE_MS, TRANSLATE_HOURLY_LIMIT, TRANSLATE_MODEL, TRANSLATE_PAUSE_MS, translateReservationCents } from "./cost";
import { needsTranslation, normalizeName, type EnglishMap } from "./detect";
import { translateWithClaude } from "./parser";

/** Spend log error codes of translations start with this. */
export const TRANSLATE_LOG_PREFIX = "translate_";

// ---------------------------------------------------------------------------
// Read side
// ---------------------------------------------------------------------------

/** A name with a real translation; one that is English already is stored as its own translation. */
const isTranslated = and(isNotNull(nameTranslations.english), ne(nameTranslations.english, nameTranslations.source));

/** Every translated name (normalized source -> English), without the ones that are English already. One query. */
export function loadEnglishNames(db: DbLike): EnglishMap {
  const rows = db
    .select({ source: nameTranslations.source, english: nameTranslations.english })
    .from(nameTranslations)
    .where(isTranslated)
    .all();
  const map = new Map<string, string>();
  for (const r of rows) if (r.english) map.set(r.source, r.english);
  return map;
}

// ---------------------------------------------------------------------------
// What is waiting
// ---------------------------------------------------------------------------

/**
 * The next name to ask about: a print name with a word in it and no cache row, or a failed one
 * whose wait is over. Newest prints first. Null when nothing is due.
 */
export function nextPendingName(db: DbLike, now: number): string | null {
  const names = db
    .select({ name: printerSyncPrintJobs.subtaskName, last: sql<number>`max(${printerSyncPrintJobs.startedAt})` })
    .from(printerSyncPrintJobs)
    .where(isNotNull(printerSyncPrintJobs.subtaskName))
    .groupBy(printerSyncPrintJobs.subtaskName)
    .orderBy(desc(sql`max(${printerSyncPrintJobs.startedAt})`))
    .all();
  const rows = db.select().from(nameTranslations).all();
  const bySource = new Map(rows.map((r) => [r.source, r]));
  const seen = new Set<string>();
  for (const { name } of names) {
    if (!needsTranslation(name)) continue;
    const key = normalizeName(name);
    if (seen.has(key)) continue;
    seen.add(key);
    const row = bySource.get(key);
    if (!row) return key;
    if (row.english === null && row.nextAttemptAt !== null && row.nextAttemptAt <= now) return key;
  }
  return null;
}

/** How many names still wait (never tried, or a retry is due or planned). For tests and status. */
export function pendingCount(db: DbLike): number {
  const names = db.selectDistinct({ name: printerSyncPrintJobs.subtaskName }).from(printerSyncPrintJobs).where(isNotNull(printerSyncPrintJobs.subtaskName)).all();
  const done = new Set(
    db.select({ source: nameTranslations.source }).from(nameTranslations).where(or(isNotNull(nameTranslations.english), isNull(nameTranslations.nextAttemptAt))).all().map((r) => r.source),
  );
  const keys = new Set<string>();
  for (const { name } of names) if (needsTranslation(name)) keys.add(normalizeName(name));
  let n = 0;
  for (const k of keys) if (!done.has(k)) n++;
  return n;
}

// ---------------------------------------------------------------------------
// One translation
// ---------------------------------------------------------------------------

export interface TranslateDeps {
  db: DbLike;
  /** Null when no API key is configured. */
  client: LabelClient | null;
  now?: () => Date;
  lock?: AsyncLock;
}

export type TranslateStep =
  | { status: "idle"; reason: "nothing_pending" | "off" | "not_configured" | "hourly_limit" | "over_cap" }
  | { status: "translated"; source: string; english: string }
  /** Nothing to translate; remembered, so it is not asked again. */
  | { status: "already_english"; source: string }
  /** The name failed (its row was updated; `retryAt` null = given up). */
  | { status: "failed"; source: string; code: string; retryAt: number | null }
  /** The key, the quota or the network is the problem, not the name: the worker should rest. */
  | { status: "paused"; code: string; pauseMs: number };

/** Whether translation can run at all right now (switches and a client); never throws. */
export function translationOff(db: DbLike, client: LabelClient | null): "off" | "not_configured" | null {
  if (!getLabelPhotoSettings(db).enabled || !getTranslateEnabled(db)) return "off";
  if (!client) return "not_configured";
  return null;
}

function recordFailure(db: DbLike, source: string, model: string, code: string, now: number): { retryAt: number | null } {
  const row = db.select().from(nameTranslations).where(eq(nameTranslations.source, source)).get();
  const attempts = (row?.attempts ?? 0) + 1;
  const wait = backoffAfter(attempts);
  const retryAt = wait === null ? null : now + wait;
  if (row) {
    db.update(nameTranslations).set({ attempts, nextAttemptAt: retryAt, error: code, model, updatedAt: now }).where(eq(nameTranslations.id, row.id)).run();
  } else {
    db.insert(nameTranslations).values({ source, english: null, model, attempts, nextAttemptAt: retryAt, error: code, createdAt: now, updatedAt: now }).run();
  }
  return { retryAt };
}

function recordSuccess(db: DbLike, source: string, english: string, model: string, now: number): void {
  const row = db.select().from(nameTranslations).where(eq(nameTranslations.source, source)).get();
  if (row) {
    db.update(nameTranslations).set({ english, model, attempts: 0, nextAttemptAt: null, error: null, updatedAt: now }).where(eq(nameTranslations.id, row.id)).run();
  } else {
    db.insert(nameTranslations).values({ source, english, model, attempts: 0, nextAttemptAt: null, error: null, createdAt: now, updatedAt: now }).run();
  }
}

/**
 * Translates the next due name (or `only`, when given and not yet translated). Never throws for API
 * failures. Over the cap or the hourly limit nothing is logged and no row changes.
 */
export async function translateNext(deps: TranslateDeps, only?: string): Promise<TranslateStep> {
  const { db } = deps;
  const clock = deps.now ?? (() => new Date());
  const lock = deps.lock ?? labelPhotoLock;
  const off = translationOff(db, deps.client);
  if (off) return { status: "idle", reason: off };
  const client = deps.client!;

  return lock.runExclusive(async (): Promise<TranslateStep> => {
    const at = clock();
    const nowMs = at.getTime();
    const source = only ? normalizeName(only) : nextPendingName(db, nowMs);
    if (!source) return { status: "idle", reason: "nothing_pending" };
    const existing = db.select({ english: nameTranslations.english }).from(nameTranslations).where(eq(nameTranslations.source, source)).get();
    if (existing?.english) return { status: "idle", reason: "nothing_pending" };

    if (translateCallsInLastHour(db, at) >= TRANSLATE_HOURLY_LIMIT) return { status: "idle", reason: "hourly_limit" };
    const cap = checkCap({
      spentCents: monthToDate(db, at).spentCents,
      reservationCents: translateReservationCents(),
      capCents: getLabelPhotoSettings(db).capCents,
      now: at,
    });
    if (!cap.allowed) return { status: "idle", reason: "over_cap" };

    const read = await translateWithClaude(client, source);
    const outcome = read.kind === "ok" ? "ok" : read.kind === "unreadable" ? "error" : read.kind;
    const code = read.kind === "ok" ? null : `${TRANSLATE_LOG_PREFIX}${read.errorCode}`;
    const done = clock();
    logLabelPhotoCall(
      db,
      { model: read.model, inputTokens: read.cost.inputTokens, outputTokens: read.cost.outputTokens, estCostCents: read.cost.estCostCents, outcome, errorCode: code },
      done,
    );
    if (read.kind === "ok") {
      recordSuccess(db, source, read.english ?? source, read.model, done.getTime());
      if (read.english === null) return { status: "already_english", source };
      return { status: "translated", source, english: read.english };
    }
    if (read.kind === "error" && read.global) {
      return { status: "paused", code: read.errorCode, pauseMs: read.authProblem ? TRANSLATE_AUTH_PAUSE_MS : TRANSLATE_PAUSE_MS };
    }
    const { retryAt } = recordFailure(db, source, TRANSLATE_MODEL, read.errorCode, done.getTime());
    return { status: "failed", source, code: read.errorCode, retryAt };
  });
}

/** Status for Settings: how many names are translated (English ones don't count) and waiting. */
export function translationStatus(db: DbLike): { translated: number; waiting: number } {
  const translated = db.select({ n: sql<number>`count(*)` }).from(nameTranslations).where(isTranslated).get()?.n ?? 0;
  return { translated: Number(translated), waiting: pendingCount(db) };
}

