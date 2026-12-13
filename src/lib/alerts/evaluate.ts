/**
 * The one alert evaluator (Phase 6, server-only): `evaluateAlerts(db, now)`.
 *
 * Cheap and idempotent. It looks at what is true right now and makes the stored state match:
 * - shopping list: an automatic item for every staple below its reorder rule and every hotend /
 *   plate spec below its stock rule; items whose subject is back at its minimum close as restocked;
 * - alerts: one open alert per subject (low stock, Bambu sign-in expired / expiring, printer sync down
 *   for a while, label-photo cap reached); an alert whose condition went away is cleared, and the
 *   subject fires again only after that.
 *
 * Called right after every inventory write (src/lib/alerts/hooks.ts, from the Server Actions), after
 * printer sync changes (bookings, slot loads: src/lib/alerts/runner.ts listens to the sync change
 * bus) and once a minute (time-based conditions). It never sends anything itself: new alerts are
 * "pending" for push / Discord and src/lib/alerts/deliver.ts sends them afterwards, off the write path.
 */
import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { alertConfig, alerts, type Alert, type AlertKind, type AlertSeverity } from "@/db/schema/alerts";
import { reorderAlerts } from "@/lib/accessories/service";
import { formatPlanned, isPastPlanned } from "@/lib/drying/logic";
import { listRunningSessions } from "@/lib/drying/service";
import type { DbLike } from "@/lib/inventory/db";
import { getLabelPhotoSettings } from "@/lib/inventory/settings";
import { listLowStapleGroups, type StapleGroupItem } from "@/lib/inventory/staple-groups";
import { listLowStock, type LowStockItem } from "@/lib/inventory/summary";
import { getSampleManifest, sampleSubjectKeys } from "@/lib/sample-data/service";
import { monthToDate } from "@/lib/label-photo/log";
import { CREDENTIAL_MESSAGES, getAccountSummary, loadCredentials } from "@/lib/printer-sync/auth";
import { isPrinterSyncDisabledByEnv, PHASE_MESSAGES, syncRuntime, type SyncPhase } from "@/lib/printer-sync/status";
import { autoQuantity, stapleAlertBody, stapleDetail, stapleGroupDetail, stapleShortfall } from "@/lib/shopping/logic";
import { syncAutoItems, type AutoNeed, type AutoSyncResult } from "@/lib/shopping/service";

/** Printer sync must be down this long before it alerts (short reconnects are normal). */
export const SYNC_DOWN_AFTER_MS = 15 * 60_000;

export interface AlertCandidate {
  kind: AlertKind;
  subjectKey: string;
  severity: AlertSeverity;
  title: string;
  body: string;
  href: string;
}

export interface EvaluateResult {
  opened: Alert[];
  cleared: number;
  shopping: AutoSyncResult;
}

export interface EvaluateOptions {
  env?: Record<string, string | undefined>;
  /** Override of the sync phase (tests); default: this process's printer sync runtime. */
  syncPhase?: SyncPhase;
}

// ---------------------------------------------------------------------------
// What is low right now
// ---------------------------------------------------------------------------

/**
 * Staples, any-brand staples and accessory specs below their minimum, as shopping needs. A staple
 * (sealed count, grams and/or days-left rule, one subject per product whichever tripped) is left
 * off while what is on order covers it; so is an any-brand staple (`group:<id>`, summed over every matching product).
 */
export function currentNeeds(
  db: DbLike,
  now: number,
  low: readonly LowStockItem[] = listLowStock(db, now),
  lowGroups: readonly StapleGroupItem[] = listLowStapleGroups(db, now),
): AutoNeed[] {
  const needs: AutoNeed[] = [];
  for (const p of low) {
    const shortfall = stapleShortfall(p);
    if (shortfall === 0) continue;
    needs.push({
      subjectKey: `product:${p.productId}`,
      source: "staple",
      productId: p.productId,
      accessorySpecKey: null,
      title: p.label,
      quantity: autoQuantity(shortfall, 0),
      detail: stapleDetail(p),
    });
  }
  for (const g of lowGroups) {
    const shortfall = stapleShortfall(g);
    if (shortfall === 0) continue;
    needs.push({
      subjectKey: `group:${g.groupId}`,
      source: "staple",
      // The product to buy: the matching one bought most recently (its store link and swatch).
      productId: g.suggested?.productId ?? null,
      accessorySpecKey: null,
      title: g.label,
      quantity: autoQuantity(shortfall, 0),
      detail: stapleGroupDetail(g),
      suggestion: {
        groupId: g.groupId,
        buyLabel: g.suggested?.label ?? null,
        others: g.products.slice(1).map((p) => ({ productId: p.productId, label: p.label, storeUrl: p.storeUrl })),
      },
    });
  }
  for (const g of reorderAlerts(db, now)) {
    const min = g.minInStock ?? 1;
    needs.push({
      subjectKey: `accessory:${g.specKey}`,
      source: "accessory",
      productId: null,
      accessorySpecKey: g.specKey,
      title: g.title.charAt(0).toUpperCase() + g.title.slice(1),
      quantity: autoQuantity(min, g.inStock.length),
      detail: `${g.inStock.length} spare${g.inStock.length === 1 ? "" : "s"} · keep ${min}`,
    });
  }
  return needs;
}

/** One low-stock alert per staple below its rule (on hand), whether or not enough is on order. */
function stapleCandidates(low: readonly LowStockItem[]): AlertCandidate[] {
  return low.map((p) => ({
    kind: "low_stock",
    subjectKey: `product:${p.productId}`,
    severity: "warning",
    title: `Low stock: ${p.label}`,
    body: stapleAlertBody(p),
    href: "/shopping",
  }));
}

/** One low-stock alert per any-brand staple below its rule. */
function stapleGroupCandidates(low: readonly StapleGroupItem[]): AlertCandidate[] {
  return low.map((g) => ({
    kind: "low_stock",
    subjectKey: `group:${g.groupId}`,
    severity: "warning",
    title: `Low stock: ${g.label}`,
    body: g.suggested ? stapleAlertBody(g) : `${stapleAlertBody({ ...g, netWeightG: 1 })} No product of this type and color is in the catalog.`,
    href: "/shopping",
  }));
}

function accessoryCandidates(needs: readonly AutoNeed[]): AlertCandidate[] {
  return needs.filter((n) => n.source === "accessory").map((n) => ({
    kind: "accessory_low",
    subjectKey: n.subjectKey,
    severity: "warning",
    title: `Low stock: ${n.title}`,
    body: `${n.detail}. It's on the shopping list.`,
    href: "/shopping",
  }));
}

// ---------------------------------------------------------------------------
// Printer sync
// ---------------------------------------------------------------------------

const globalForSync = globalThis as unknown as { __spoolroomSyncDownSince?: number | null };

const DOWN_PHASES: ReadonlySet<SyncPhase> = new Set(["waiting", "error", "connecting"]);
const BROKEN_SETUP: ReadonlySet<SyncPhase> = new Set(["key_missing", "key_invalid", "token_unreadable"]);

/** Bambu sign-in and connection problems, only while a Bambu account is connected. */
export function syncCandidates(db: DbLike, now: number, opts: EvaluateOptions = {}): AlertCandidate[] {
  const env = opts.env ?? process.env;
  if (isPrinterSyncDisabledByEnv(env)) {
    globalForSync.__spoolroomSyncDownSince = null;
    return [];
  }
  const account = getAccountSummary(db, now);
  if (!account) {
    globalForSync.__spoolroomSyncDownSince = null;
    return [];
  }
  const out: AlertCandidate[] = [];
  const href = "/settings/printers";
  if (account.expired || account.rejected) {
    out.push({
      kind: "sync_token_expired",
      subjectKey: "sync:token",
      severity: "error",
      title: account.rejected ? "Bambu stopped accepting SPOOLROOM's sign-in" : "Bambu sign-in expired",
      body: `${account.rejected ? CREDENTIAL_MESSAGES.token_rejected : CREDENTIAL_MESSAGES.token_expired} Printer sync is paused until then.`,
      href,
    });
  } else if (account.expiringSoon) {
    out.push({
      kind: "sync_token_expiring",
      subjectKey: "sync:token-expiring",
      severity: "warning",
      title: "Bambu sign-in expires soon",
      body: `It ends in ${account.daysLeft} day${account.daysLeft === 1 ? "" : "s"}. Connect your Bambu account again in Settings › Printers to keep printer sync running.`,
      href,
    });
  }

  let phase = opts.syncPhase ?? syncRuntime().phase;
  if (phase === "idle" && opts.syncPhase === undefined) {
    // The worker isn't running in this process: only a broken setup counts.
    const creds = loadCredentials(db, env, now);
    phase = creds.ok ? "idle" : creds.problem;
  }
  if (BROKEN_SETUP.has(phase)) {
    out.push({ kind: "sync_down", subjectKey: "sync:down", severity: "error", title: "Printer sync can't start", body: PHASE_MESSAGES[phase] ?? "", href });
    return out;
  }
  if (DOWN_PHASES.has(phase)) {
    const since = (globalForSync.__spoolroomSyncDownSince ??= now);
    if (now - since >= SYNC_DOWN_AFTER_MS) {
      const minutes = Math.round((now - since) / 60_000);
      out.push({
        kind: "sync_down",
        subjectKey: "sync:down",
        severity: "warning",
        title: "Printer sync is disconnected",
        body: `No connection to Bambu Cloud for ${minutes} minutes. SPOOLROOM keeps trying by itself; prints in that time are booked when it is back.`,
        href,
      });
    }
  } else {
    globalForSync.__spoolroomSyncDownSince = null;
  }
  return out;
}

/** Tests: forget when sync went down. */
export function resetSyncDownForTests(since: number | null = null): void {
  globalForSync.__spoolroomSyncDownSince = since;
}

// ---------------------------------------------------------------------------
// Label-photo cap
// ---------------------------------------------------------------------------

function labelPhotoCandidates(db: DbLike, now: number): AlertCandidate[] {
  const settings = getLabelPhotoSettings(db);
  if (!settings.enabled) return [];
  const spent = monthToDate(db, new Date(now)).spentCents;
  if (spent < settings.capCents) return [];
  const month = new Date(now).toISOString().slice(0, 7);
  return [
    {
      kind: "label_photo_cap",
      subjectKey: `label_photo:cap:${month}`,
      severity: "info",
      title: "Label photo limit reached",
      body: `This month's $${(settings.capCents / 100).toFixed(2)} limit is used up. Label photos pause until the 1st (UTC); the owner can raise the limit in Settings › Label photos.`,
      href: "/settings#settings-label-photos",
    },
  ];
}

// ---------------------------------------------------------------------------
// Drying time is up (the owner, 2026-12-13)
// ---------------------------------------------------------------------------

/**
 * One alert per running drying session whose planned time has passed. It clears when the session
 * is finished or cancelled. Sessions without a planned time never alert.
 */
export function dryingCandidates(db: DbLike, now: number): AlertCandidate[] {
  return listRunningSessions(db)
    .filter((session) => isPastPlanned(session, now))
    .map((session) => {
      const names = session.spools.map((sp) => `${sp.code} ${sp.colorName}`);
      const shown = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
      const temp = session.temperatureC !== null ? ` at ${session.temperatureC} °C` : "";
      return {
        kind: "drying_done" as const,
        subjectKey: `drying:${session.key}`,
        severity: "info" as const,
        title: names.length === 1 ? `Drying done: ${shown}` : `Drying done: ${names.length} spools`,
        body: `The planned ${formatPlanned(session.plannedMinutes!)}${temp} is up for ${shown}. Tap Finish in the drying log to record them as dried.`,
        href: "/drying",
      };
    });
}

// ---------------------------------------------------------------------------
// Evaluator
// ---------------------------------------------------------------------------

/**
 * Brings the shopping list and the open alerts up to date. New alerts are "pending" for push and
 * Discord, except on the very first run on a database (the baseline): alerts that are already true
 * then are listed in the app but not pushed, so turning alerts on doesn't send a burst.
 */
export function evaluateAlerts(db: DbLike, now: number = Date.now(), opts: EvaluateOptions = {}): EvaluateResult {
  // Sync and label checks read outside the write transaction (sync touches process state only).
  const outside = [...syncCandidates(db, now, opts), ...labelPhotoCandidates(db, now)];
  return db.transaction((tx) => {
    const low = listLowStock(tx, now);
    const lowGroups = listLowStapleGroups(tx, now);
    const needs = currentNeeds(tx, now, low, lowGroups);
    const shopping = syncAutoItems(tx, needs, now);
    const candidates = [...stapleCandidates(low), ...stapleGroupCandidates(lowGroups), ...accessoryCandidates(needs), ...dryingCandidates(tx, now), ...outside];
    const wanted = new Map(candidates.map((c) => [c.subjectKey, c]));

    const config = tx.select().from(alertConfig).where(eq(alertConfig.id, 1)).get();
    const baseline = !config?.baselineAt;
    if (!config) tx.insert(alertConfig).values({ id: 1, baselineAt: now, updatedAt: now }).run();
    else if (baseline) tx.update(alertConfig).set({ baselineAt: now, updatedAt: now }).where(eq(alertConfig.id, 1)).run();

    const open = tx.select().from(alerts).where(isNull(alerts.clearedAt)).all();
    const openSubjects = new Set(open.map((a) => a.subjectKey));
    let cleared = 0;
    for (const a of open) {
      if (wanted.has(a.subjectKey)) continue;
      tx.update(alerts).set({ clearedAt: now }).where(and(eq(alerts.id, a.id), isNull(alerts.clearedAt))).run();
      cleared += 1;
    }
    // Alerts about sample data are listed in the app (they demo the feature) but never pushed or sent to Discord.
    const sampleManifest = getSampleManifest(tx);
    const sampleSubjects = new Set(sampleManifest ? sampleSubjectKeys(sampleManifest) : []);
    const opened: Alert[] = [];
    for (const c of candidates) {
      if (openSubjects.has(c.subjectKey)) continue;
      const skip = sampleSubjects.has(c.subjectKey)
        ? { status: "skipped" as const, detail: "Sample data" }
        : baseline
          ? { status: "skipped" as const, detail: "Already open when alerts started" }
          : null;
      opened.push(
        tx
          .insert(alerts)
          .values({
            kind: c.kind,
            subjectKey: c.subjectKey,
            severity: c.severity,
            title: c.title.slice(0, 300),
            body: c.body.slice(0, 1000),
            href: c.href,
            openedAt: now,
            pushStatus: skip?.status ?? "pending",
            pushDetail: skip?.detail ?? null,
            discordStatus: skip?.status ?? "pending",
            discordDetail: skip?.detail ?? null,
          })
          .returning()
          .get(),
      );
    }
    return { opened, cleared, shopping };
  });
}
