/**
 * The background picture worker (server-only), started by src/instrumentation.ts.
 *
 * Every tick (SPOOLROOM_IMAGES_INTERVAL_MS, default 4 s) it fetches at most one due official
 * picture; every 10 minutes it re-runs the backfill (new products with a store link, new catalog
 * rows, changed links). With the network queue's own 3 s gap that is at most one request every few
 * seconds, never a burst. Failures retry with backoff (1 min, 10 min, 1 h, 6 h) and then stop with
 * the reason recorded. It never throws and never blocks a request. SPOOLROOM_IMAGES_AUTO=0 turns it
 * off (vitest and CI set it); "Find picture" still works then.
 */
import "server-only";
import type { Db } from "@/db/client";
import { ensureAccessoryCatalog } from "@/lib/accessories/catalog";
import { backfillOfficial, defaultPictureDeps, fetchOfficialPicture, nextDuePicture } from "./service";

const BACKFILL_EVERY_MS = 10 * 60_000;

const g = globalThis as unknown as { __spoolroomPictureWorker?: { stop: () => void } };

export function picturesAutoEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.SPOOLROOM_IMAGES_AUTO !== "0";
}

export function startPictureWorker(opts: { getDb: () => Db }): void {
  if (g.__spoolroomPictureWorker) return;
  if (!picturesAutoEnabled()) {
    console.log("[pictures] background picture fetching is off (SPOOLROOM_IMAGES_AUTO=0)");
    return;
  }
  const interval = Number(process.env.SPOOLROOM_IMAGES_INTERVAL_MS);
  const tickMs = Number.isFinite(interval) && interval >= 200 ? interval : 4_000;
  const firstDelay = Number(process.env.SPOOLROOM_IMAGES_DELAY_MS);
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let lastBackfill = 0;
  const deps = defaultPictureDeps();

  const tick = async () => {
    if (stopped) return;
    try {
      const db = opts.getDb();
      const now = deps.now();
      if (now - lastBackfill >= BACKFILL_EVERY_MS) {
        lastBackfill = now;
        ensureAccessoryCatalog(db);
        backfillOfficial(db, now);
      }
      const due = nextDuePicture(db, now);
      if (due) await fetchOfficialPicture(db, due.id, deps);
    } catch (e) {
      console.error(`[pictures] worker tick failed: ${e instanceof Error ? e.message : "unknown error"}`);
    } finally {
      if (!stopped) {
        timer = setTimeout(() => void tick(), tickMs);
        timer.unref?.();
      }
    }
  };

  timer = setTimeout(() => void tick(), Number.isFinite(firstDelay) && firstDelay >= 0 ? firstDelay : 15_000);
  timer.unref?.();
  g.__spoolroomPictureWorker = {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
