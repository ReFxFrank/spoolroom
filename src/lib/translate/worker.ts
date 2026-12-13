/**
 * The background translation worker (server-only), started by src/instrumentation.ts.
 *
 * Every tick (SPOOLROOM_TRANSLATE_INTERVAL_MS, default 20 s = 3 a minute at most) it translates at
 * most one waiting print name. A failure that is about the name backs that name off (10 min, 1 h,
 * 6 h, then it is left); a failure that is about the key, the quota or the network rests the whole
 * worker (5 or 30 min). Over the cap, over the hourly limit, a switch off or no key: it just waits
 * for the next tick. It never throws and never blocks a request or the printer sync.
 * SPOOLROOM_TRANSLATE_AUTO=0 turns it off (vitest and CI set it).
 */
import "server-only";
import type { Db } from "@/db/client";
import { getTranslateClient } from "./client";
import { translateNext, type TranslateStep } from "./service";

const g = globalThis as unknown as { __spoolroomTranslateWorker?: { stop: () => void } };

export function translateAutoEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.SPOOLROOM_TRANSLATE_AUTO !== "0";
}

/** One tick: exposed so tests can drive the worker's logic without timers. Returns the step and the pause (ms) to add. */
export async function translateTick(db: Db, now: () => Date = () => new Date()): Promise<{ step: TranslateStep; pauseMs: number }> {
  const step = await translateNext({ db, client: getTranslateClient(), now });
  return { step, pauseMs: step.status === "paused" ? step.pauseMs : 0 };
}

export function startTranslateWorker(opts: { getDb: () => Db }): void {
  if (g.__spoolroomTranslateWorker) return;
  if (!translateAutoEnabled()) {
    console.log("[translate] background translation is off (SPOOLROOM_TRANSLATE_AUTO=0)");
    return;
  }
  const interval = Number(process.env.SPOOLROOM_TRANSLATE_INTERVAL_MS);
  const tickMs = Number.isFinite(interval) && interval >= 100 ? interval : 20_000;
  const firstDelay = Number(process.env.SPOOLROOM_TRANSLATE_DELAY_MS);
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let restUntil = 0;

  const tick = async () => {
    if (stopped) return;
    try {
      if (Date.now() >= restUntil) {
        const { step, pauseMs } = await translateTick(opts.getDb());
        if (pauseMs > 0) {
          restUntil = Date.now() + pauseMs;
          console.warn(`[translate] resting ${Math.round(pauseMs / 60_000)} min after a ${step.status === "paused" ? step.code : "problem"}`);
        }
      }
    } catch (e) {
      console.error(`[translate] worker tick failed: ${e instanceof Error ? e.message : "unknown error"}`);
    } finally {
      if (!stopped) {
        timer = setTimeout(() => void tick(), tickMs);
        timer.unref?.();
      }
    }
  };

  timer = setTimeout(() => void tick(), Number.isFinite(firstDelay) && firstDelay >= 0 ? firstDelay : 20_000);
  timer.unref?.();
  g.__spoolroomTranslateWorker = {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
