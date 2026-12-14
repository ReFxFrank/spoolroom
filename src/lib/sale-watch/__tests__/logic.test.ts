// Sale alerts: the change rules, the schedule and the wording (pure).
import { describe, expect, it } from "vitest";
import {
  agoText,
  applyReading,
  BLOCKED_FOR_MS,
  buildSaleNotice,
  CHECK_EVERY_MS,
  isBlockingStatus,
  isNotableDrop,
  isOnSale,
  manualWaitMinutes,
  nextCheckAfter,
  SALE_FRESH_MS,
  UNREADABLE_RECHECK_MS,
  type WatchPrice,
} from "../logic";

const T = 1_800_000_000_000;
const EMPTY: WatchPrice = { priceCents: null, currency: null, available: null, saleFromCents: null, saleAt: null, lowestCents: null, lowestAt: null };
const usd = (priceCents: number, available: boolean | null = true) => ({ priceCents, currency: "USD", available });

describe("the change rules", () => {
  it("the first reading is a baseline: nothing is sent", () => {
    const r = applyReading(EMPTY, usd(2499), T);
    expect(r.change).toBe("baseline");
    expect(r.next).toEqual({ priceCents: 2499, currency: "USD", available: true, saleFromCents: null, saleAt: null, lowestCents: 2499, lowestAt: T });
    expect(r.changed).toBe(true);
  });

  it("a drop counts from 5 % or 1.00, whichever is smaller", () => {
    expect(isNotableDrop(2499, 2399)).toBe(true); // 1.00
    expect(isNotableDrop(2499, 2400)).toBe(false); // 0.99 and under 5 %
    expect(isNotableDrop(500, 475)).toBe(true); // 5 % of 5.00
    expect(isNotableDrop(500, 476)).toBe(false);
    expect(isNotableDrop(10000, 9900)).toBe(true); // 1.00 of 100.00 (1 %)
    expect(isNotableDrop(2499, 2499)).toBe(false);
    expect(isNotableDrop(2499, 2599)).toBe(false);
  });

  it("a notable drop is announced with the previous price; a small one is only recorded", () => {
    const base = applyReading(EMPTY, usd(2499), T).next;
    const small = applyReading(base, usd(2450), T + 1);
    expect(small.change).toBe("quiet");
    expect(small.changed).toBe(true);
    expect(small.next.saleFromCents).toBeNull();
    const drop = applyReading(small.next, usd(1999), T + 2);
    expect(drop.change).toBe("drop");
    expect(drop.wasCents).toBe(2450);
    expect(drop.next).toMatchObject({ priceCents: 1999, saleFromCents: 2450, saleAt: T + 2, lowestCents: 1999, lowestAt: T + 2 });
    // Same price the next day: still on sale, nothing sent, no history row.
    const same = applyReading(drop.next, usd(1999), T + 3);
    expect(same).toMatchObject({ change: "quiet", changed: false });
    expect(same.next.saleFromCents).toBe(2450);
    // A further drop keeps the price before the sale as "was" for the tag, the last reading for the push.
    const deeper = applyReading(same.next, usd(1799), T + 4);
    expect(deeper.change).toBe("drop");
    expect(deeper.wasCents).toBe(1999);
    expect(deeper.next.saleFromCents).toBe(2450);
    // Any rise ends the sale; lowest seen stays.
    const up = applyReading(deeper.next, usd(1899), T + 5);
    expect(up.change).toBe("quiet");
    expect(up.next).toMatchObject({ saleFromCents: null, saleAt: null, lowestCents: 1799, lowestAt: T + 4 });
  });

  it("back in stock is announced; a drop while out of stock waits for it", () => {
    const base = applyReading(EMPTY, usd(2499, false), T).next;
    const quietDrop = applyReading(base, usd(1999, false), T + 1);
    expect(quietDrop.change).toBe("quiet");
    expect(quietDrop.next.saleFromCents).toBe(2499);
    const back = applyReading(quietDrop.next, usd(1999, true), T + 2);
    expect(back.change).toBe("drop_back");
    expect(back.wasCents).toBe(2499);

    const plainBack = applyReading(applyReading(EMPTY, usd(2499, false), T).next, usd(2499, true), T + 1);
    expect(plainBack).toMatchObject({ change: "back", wasCents: null });

    const both = applyReading(applyReading(EMPTY, usd(2499, false), T).next, usd(1999, true), T + 1);
    expect(both).toMatchObject({ change: "drop_back", wasCents: 2499 });
  });

  it("unknown stock never counts as back in stock; a drop with unknown stock is announced", () => {
    const base = applyReading(EMPTY, usd(2499, null), T).next;
    expect(applyReading(base, usd(2499, true), T + 1).change).toBe("quiet");
    expect(applyReading(base, usd(1999, null), T + 1).change).toBe("drop");
  });

  it("another currency is a new baseline (never compared)", () => {
    const base = applyReading(EMPTY, usd(2499), T).next;
    const eur = applyReading(base, { priceCents: 1500, currency: "EUR", available: true }, T + 1);
    expect(eur.change).toBe("baseline");
    expect(eur.next.lowestCents).toBe(1500);
  });
});

describe("on sale", () => {
  const row = { status: "ok", priceCents: 1999, saleFromCents: 2499, available: true as boolean | null, readAt: T };
  it("holds while the drop is current and fresh", () => {
    expect(isOnSale(row, T + 1000)).toBe(true);
    expect(isOnSale({ ...row, status: "error" }, T + 1000)).toBe(true); // a later network hiccup keeps it
    expect(isOnSale({ ...row, status: "unreadable" }, T + 1000)).toBe(false);
    expect(isOnSale({ ...row, available: false }, T + 1000)).toBe(false);
    expect(isOnSale({ ...row, saleFromCents: null }, T + 1000)).toBe(false);
    expect(isOnSale(row, T + SALE_FRESH_MS + 1)).toBe(false);
  });
});

describe("the schedule", () => {
  it("daily after a reading, backoff after errors, a day off after 429/403, weekly for unreadable pages", () => {
    expect(nextCheckAfter("ok", 0, T)).toBe(T + CHECK_EVERY_MS);
    expect(nextCheckAfter("error", 1, T)).toBe(T + 3600_000);
    expect(nextCheckAfter("error", 2, T)).toBe(T + 6 * 3600_000);
    expect(nextCheckAfter("error", 3, T)).toBe(T + CHECK_EVERY_MS);
    expect(nextCheckAfter("error", 30, T)).toBe(T + CHECK_EVERY_MS);
    expect(nextCheckAfter("blocked", 0, T)).toBe(T + BLOCKED_FOR_MS);
    expect(nextCheckAfter("unreadable", 0, T)).toBe(T + UNREADABLE_RECHECK_MS);
    expect(isBlockingStatus(429)).toBe(true);
    expect(isBlockingStatus(403)).toBe(true);
    expect(isBlockingStatus(404)).toBe(false);
    expect(isBlockingStatus(undefined)).toBe(false);
  });

  it("Check now: once per product per 10 minutes", () => {
    expect(manualWaitMinutes(null, T)).toBe(0);
    expect(manualWaitMinutes(T, T)).toBe(10);
    expect(manualWaitMinutes(T, T + 9 * 60_000 + 1)).toBe(1);
    expect(manualWaitMinutes(T, T + 10 * 60_000)).toBe(0);
  });

  it("says how long ago", () => {
    expect(agoText(T, T + 10_000)).toBe("just now");
    expect(agoText(T, T + 5 * 60_000)).toBe("5 min ago");
    expect(agoText(T, T + 3 * 3600_000)).toBe("3 h ago");
    expect(agoText(T, T + 3 * 86_400_000)).toBe("3 days ago");
  });
});

describe("the notice", () => {
  const base = { productId: 12, label: "Bambu Lab PLA Matte Charcoal", priceCents: 1999, currency: "USD", lowestCents: 1999, host: "us.store.bambulab.com" };

  it("a drop: price, was, what was paid, the store; opens the product", () => {
    const n = buildSaleNotice({ ...base, change: "drop", wasCents: 2499, lastPaid: { cents: 2199, currency: "USD" } });
    expect(n).toEqual({
      productId: 12,
      title: "Price drop: Bambu Lab PLA Matte Charcoal",
      body: "19.99 USD (was 24.99), you last paid 21.99\nus.store.bambulab.com",
      href: "/catalog/12",
      tag: "sale:12",
    });
  });

  it("back in stock, lowest seen below today, paid in another currency, no price paid", () => {
    const n = buildSaleNotice({ ...base, change: "back", wasCents: null, lowestCents: 1799, lastPaid: { cents: 2000, currency: "CAD" }, host: "www.shop.example.com" });
    expect(n.title).toBe("Back in stock: Bambu Lab PLA Matte Charcoal");
    expect(n.body).toBe("19.99 USD, you last paid 20.00 CAD\nlowest seen 17.99 · shop.example.com");
    const m = buildSaleNotice({ ...base, change: "drop_back", wasCents: 2499, lastPaid: null });
    expect(m.title).toBe("Back in stock and cheaper: Bambu Lab PLA Matte Charcoal");
    expect(m.body).toBe("19.99 USD (was 24.99)\nus.store.bambulab.com");
  });
});
