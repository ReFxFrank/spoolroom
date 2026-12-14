/**
 * The background price watch (server-only), started by src/instrumentation.ts.
 *
 * A minute after start, then every tick (SPOOLROOM_SALE_INTERVAL_MS, default 30 s) it checks at
 * most one watched product whose daily check is due; every 10 minutes it re-syncs which products
 * are watched (staples, any-brand suggestions, changed links). With the shared network queue's gap
 * (SPOOLROOM_SALE_GAP_MS, 5 s) that is never more than one store request every few seconds, and a
 * store page is fetched once for every product on it. A drop or "back in stock" is queued for
 * delivery (push / Discord, route group "sale"). It never throws and never blocks a request.
 * SPOOLROOM_SALE_AUTO=0 turns it off (vitest, CI and the e2e server); "Check now" still works.
 */
import "server-only";
import type { Db } from "@/db/client";
import { queueSaleNotices } from "@/lib/alerts/deliver";
import { checkWatch, defaultSaleDeps, nextDueWatch, saleAutoEnabled, syncWatches } from "./service";

const SYNC_EVERY_MS = 10 * 60_000;

const g = globalThis as unknown as { __spoolroomSaleWorker?: { stop: () => void } };

function envMs(name: string, fallback: number, min: number): number {
  const raw = process.env[name]?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= min ? n : fallback;
}

export function startSaleWorker(opts: { getDb: () => Db }): void {
  if (g.__spoolroomSaleWorker) return;
  if (!saleAutoEnabled()) {
    console.log("[sale-watch] price watch is off (SPOOLROOM_SALE_AUTO=0)");
    return;
  }
  const tickMs = envMs("SPOOLROOM_SALE_INTERVAL_MS", 30_000, 200);
  const firstDelay = envMs("SPOOLROOM_SALE_DELAY_MS", 60_000, 0);
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let lastSync = 0;
  const deps = defaultSaleDeps();

  const tick = async () => {
    if (stopped) return;
    try {
      const db = opts.getDb();
      const now = deps.now();
      if (now - lastSync >= SYNC_EVERY_MS) {
        lastSync = now;
        syncWatches(db, now, deps.fixtures);
      }
      const due = nextDueWatch(db, now);
      if (due) {
        const result = await checkWatch(db, due.productId, deps);
        if (result.notice) queueSaleNotices([result.notice]);
        // Not checkable any more (no longer a staple, link removed): re-sync on the next tick.
        if (result.outcome === "skipped") lastSync = 0;
      }
    } catch (e) {
      console.error(`[sale-watch] worker tick failed: ${e instanceof Error ? e.message : "unknown error"}`);
    } finally {
      if (!stopped) {
        timer = setTimeout(() => void tick(), tickMs);
        timer.unref?.();
      }
    }
  };

  timer = setTimeout(() => void tick(), firstDelay);
  timer.unref?.();
  g.__spoolroomSaleWorker = {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      g.__spoolroomSaleWorker = undefined;
    },
  };
}

export function stopSaleWorker(): void {
  g.__spoolroomSaleWorker?.stop();
}
