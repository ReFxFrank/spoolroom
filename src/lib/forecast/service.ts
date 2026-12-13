/**
 * Runs-out forecast (server-only, synchronous, read-only): counted uses per product from
 * usage_events, walked exactly like Stats (src/lib/stats/usage-walk.ts). One query whatever the
 * number of products, so list screens stay O(1) in queries. Pure math and wording: ./logic.ts.
 */
import "server-only";
import { asc, eq, inArray } from "drizzle-orm";
import { spools, usageEvents } from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";
import { walkUsage } from "@/lib/stats/usage-walk";
import { forecastFrom, usageRate, type Forecast, type UsageRate, type UseSample } from "./logic";

/**
 * Counted uses (after corrections) per product, over the products' whole history: archived and
 * empty spools included, as in Stats (the use happened). One query; none for an empty list.
 */
export function loadUseSamples(db: DbLike, productIds: readonly number[]): Map<number, UseSample[]> {
  const out = new Map<number, UseSample[]>();
  const ids = [...new Set(productIds)];
  if (ids.length === 0) return out;
  const events = db
    .select({
      spoolId: usageEvents.spoolId,
      productId: spools.productId,
      kind: usageEvents.kind,
      occurredAt: usageEvents.occurredAt,
      gramsDelta: usageEvents.gramsDelta,
      remainingG: usageEvents.remainingG,
    })
    .from(usageEvents)
    .innerJoin(spools, eq(usageEvents.spoolId, spools.id))
    .where(inArray(spools.productId, ids))
    .orderBy(asc(usageEvents.spoolId), asc(usageEvents.occurredAt), asc(usageEvents.id))
    .all();
  for (const u of walkUsage(events)) {
    const list = out.get(u.productId) ?? [];
    list.push({ at: u.at, grams: u.grams });
    out.set(u.productId, list);
  }
  return out;
}

/** The uses of several products together (an any-brand staple sums its products). */
export function samplesOf(samples: ReadonlyMap<number, readonly UseSample[]>, productIds: readonly number[]): UseSample[] {
  return productIds.flatMap((id) => samples.get(id) ?? []);
}

/** The pace of several products together (an any-brand staple). */
export function rateOf(samples: ReadonlyMap<number, readonly UseSample[]>, productIds: readonly number[], now: number): UsageRate {
  return usageRate(samplesOf(samples, productIds), now);
}

/** One product's forecast for what is on hand (the product page). */
export function productForecast(db: DbLike, productId: number, remainingG: number, now: number = Date.now()): Forecast {
  return forecastFrom(loadUseSamples(db, [productId]).get(productId) ?? [], remainingG, now);
}
