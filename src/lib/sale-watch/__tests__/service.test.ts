// The price watch against a real migrated SQLite with a fake fetcher (a map of URL -> answer):
// never the network. Which products are watched, one check (baseline, drop, back in stock), a store
// page shared by its products, errors and backoff, 429 / 403, "Check now", the guard on links, and
// delivery to the right devices.
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { salePriceHistory, saleWatches } from "@/db/schema/sale-watch";
import { deliverSaleNotice } from "@/lib/alerts/deliver";
import type { PushSender } from "@/lib/alerts/push";
import { saveDiscordWebhook, savePushSubscription } from "@/lib/alerts/service";
import { archiveProduct, createProduct, setStaple, updateProduct } from "@/lib/inventory/products";
import { getAlertRoutes, setAlertRoutes } from "@/lib/inventory/settings";
import { createStapleGroup } from "@/lib/inventory/staple-groups";
import { createSpools } from "@/lib/inventory/spools";
import { networkFetcher, PictureFetchError, type FetchedBody, type FetchOptions, type PictureFetcher } from "@/lib/pictures/net";
import { getSampleManifest, loadSampleData, removeSampleData } from "@/lib/sample-data/service";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { HISTORY_CAP, MANUAL_LIMIT_MS } from "../logic";
import {
  checkPriceNow,
  checkWatch,
  clearSaleCachesForTests,
  defaultSaleDeps,
  getSalePushOff,
  linkProblem,
  nextDueWatch,
  onSaleProductIds,
  PAGE_CACHE_MS,
  pageFetchUrl,
  priceWatchView,
  saleAutoEnabled,
  saleFixturesDir,
  salePushOnFor,
  setSalePushFor,
  storePrices,
  syncWatches,
  watchedProductIds,
  type SaleDeps,
} from "../service";

type Answer = { type: string; body: string } | Error;

function fakeFetcher(answers: Record<string, Answer>): PictureFetcher & { calls: { url: string; opts: FetchOptions }[] } {
  const calls: { url: string; opts: FetchOptions }[] = [];
  const f = (async (url: string, opts: FetchOptions): Promise<FetchedBody> => {
    calls.push({ url, opts });
    const a = answers[url];
    if (!a) throw new PictureFetchError("shop answered HTTP 404.", 404);
    if (a instanceof Error) throw a;
    return { url, status: 200, contentType: a.type, headers: { "content-type": a.type }, body: Buffer.from(a.body) };
  }) as unknown as PictureFetcher & { calls: { url: string; opts: FetchOptions }[] };
  f.calls = calls;
  return f;
}

const FIXTURES = path.join(process.cwd(), "src", "lib", "pictures", "__fixtures__");
const BAMBU_PAGE = "https://us.store.bambulab.com/products/pla-matte";
const BAMBU_HTML = fs.readFileSync(path.join(FIXTURES, "bambu-us-pla-matte.html"), "utf8");
const html = (s: string) => ({ type: "text/html", body: s });
const json = (o: unknown) => ({ type: "application/json", body: JSON.stringify(o) });

const SHOP_PAGE = "https://shop.example.com/products/petg-hf";
const SHOP_HTML = `<html><head><link rel="preconnect" href="https://cdn.shopify.com"><script>Shopify.currency = {"active":"USD","rate":"1.0"};</script></head></html>`;
const shopJs = (price: number, available: boolean) => ({
  id: 1,
  title: "PETG HF",
  variants: [
    { id: 4100000001, title: "Teal / 1 kg", price, available },
    { id: 4100000002, title: "Black / 1 kg", price: 1899, available: true },
  ],
});

let t: TestDb;
let clock: number;
const T0 = 1_800_000_000_000;
const deps = (fetcher: PictureFetcher): SaleDeps => ({ fetcher, gapMs: 0, now: () => clock, fixtures: false, cacheMs: PAGE_CACHE_MS });

beforeEach(() => {
  t = openTestDb();
  clock = T0;
  clearSaleCachesForTests();
});
afterEach(() => t.close());

function product(colorName: string, storeUrl: string | null, extra: Record<string, unknown> = {}) {
  return createProduct(t.db, { brandName: "Bambu Lab", line: "PLA Matte", material: "PLA", colorName, netWeightG: 1000, storeUrl: storeUrl ?? undefined, ...extra });
}

function staple(id: number) {
  setStaple(t.db, id, true, { minSealed: 1 });
}

const row = (productId: number) => t.db.select().from(saleWatches).all().find((r) => r.productId === productId);

describe("which products are watched", () => {
  it("staples and any-brand suggestions with an https link; never archived, sample or unlinked products", () => {
    const charcoal = product("Charcoal", `${BAMBU_PAGE}?id=40489681944712`, { bambuColorCode: "11101", format: "refill" });
    // Not a Bambu product: those get their store page filled in on create (store-links.ts).
    const noLink = createProduct(t.db, { brandName: "Sunlu", material: "PLA", colorName: "Ivory White", netWeightG: 1000 });
    const httpLink = product("Lemon Yellow", "http://shop.example.com/products/x");
    const notStaple = product("Grey", "https://shop.example.com/products/grey");
    const archived = product("Old", "https://shop.example.com/products/old");
    const groupPick = createProduct(t.db, { brandName: "Elegoo", material: "PETG", colorName: "Teal", netWeightG: 1000, storeUrl: "https://shop.example.com/products/teal" });
    for (const p of [charcoal, noLink, httpLink, archived]) staple(p.id);
    archiveProduct(t.db, archived.id);
    createStapleGroup(t.db, { productId: groupPick.id }, { minSealed: 1, minGrams: null });

    expect([...watchedProductIds(t.db, clock)].sort()).toEqual([charcoal.id, noLink.id, httpLink.id, groupPick.id].sort());
    expect(syncWatches(t.db, clock, false)).toEqual({ watched: 2, removed: 0 });
    expect(t.db.select().from(saleWatches).all().map((r) => r.productId).sort()).toEqual([charcoal.id, groupPick.id].sort());
    expect(row(charcoal.id)).toMatchObject({ status: "pending", host: "us.store.bambulab.com", nextCheckAt: clock });
    void notStaple;

    // No longer a staple: the row (a cache) goes.
    setStaple(t.db, charcoal.id, false);
    expect(syncWatches(t.db, clock, false)).toEqual({ watched: 1, removed: 1 });
  });

  it("sample products are never watched", () => {
    loadSampleData(t.db, clock);
    const m = getSampleManifest(t.db)!;
    const sampleId = m.ids.products[0];
    updateProduct(t.db, sampleId, { storeUrl: "https://shop.example.com/products/sample" });
    staple(sampleId);
    expect(watchedProductIds(t.db, clock).has(sampleId)).toBe(false);
    syncWatches(t.db, clock, false);
    expect(row(sampleId)).toBeUndefined();
    expect(priceWatchView(t.db, { id: sampleId, storeUrl: "https://shop.example.com/products/sample", archived: false }, { watched: true, fixtures: false }, clock)).toEqual({ state: "sample" });
    expect(removeSampleData(t.db).status).toBe("removed");
  });
});

describe("the link guard (the pictures' SSRF rules)", () => {
  it("only public https links can be watched", () => {
    expect(linkProblem(null, false)).toBe("Add a store link to watch the price.");
    expect(linkProblem("http://shop.example.com/p", false)).toBe("Only https:// store links can be watched.");
    expect(linkProblem("https://192.168.1.10/products/x", false)).toBe("That address points at a private network.");
    expect(linkProblem("https://printer.local/products/x", false)).toBe("That address points at a private network.");
    expect(linkProblem("https://shop.example.com:8443/products/x", false)).toBe("Only the standard https port is fetched.");
    expect(linkProblem("https://user:pw@shop.example.com/x", false)).toBe("Addresses with a user name or password aren't fetched.");
    expect(linkProblem("https://us.store.bambulab.com/products/pla-matte?id=1", false)).toBeNull();
    // Fixture mode (e2e) allows the made-up .test hosts its files answer for.
    expect(linkProblem("https://shop.fixture.test/products/x", true)).toBeNull();
  });

  it("the real fetcher refuses private addresses before any connection", async () => {
    await expect(networkFetcher("https://127.0.0.1/products/x", { accept: "text/html", maxBytes: 1000 })).rejects.toThrow("private network");
    await expect(networkFetcher("http://shop.example.com/products/x", { accept: "text/html", maxBytes: 1000 })).rejects.toThrow("Only https://");
  });

  it("fetches the page without its variant id, so one request serves every color", () => {
    expect(pageFetchUrl(`${BAMBU_PAGE}?id=40489681944712#reviews`)).toBe(BAMBU_PAGE);
    expect(pageFetchUrl("https://shop.example.com/products/petg-hf?variant=4100000001")).toBe("https://shop.example.com/products/petg-hf");
    expect(pageFetchUrl("https://shop.example.com/item.php?id=12")).toBe("https://shop.example.com/item.php?id=12");
  });

  it("fixture mode and the worker switch follow the env", () => {
    const warn = vi.fn();
    expect(saleFixturesDir({ SPOOLROOM_SALE_FIXTURES: "/tmp/x", NODE_ENV: "test" }, warn)).toBe("/tmp/x");
    expect(saleFixturesDir({ SPOOLROOM_SALE_FIXTURES: "/tmp/x", NODE_ENV: "production", SPOOLROOM_E2E: "1", APP_URL: "http://localhost:3600" }, warn)).toBe("/tmp/x");
    expect(saleFixturesDir({ SPOOLROOM_SALE_FIXTURES: "/tmp/x", NODE_ENV: "production", APP_URL: "https://spoolroom.example.com" }, warn)).toBeNull();
    expect(saleFixturesDir({ SPOOLROOM_SALE_FIXTURES: "/tmp/x", NODE_ENV: "production", SPOOLROOM_E2E: "1", APP_URL: "https://spoolroom.example.com" }, warn)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    const real = defaultSaleDeps({ NODE_ENV: "production" });
    expect(real).toMatchObject({ fixtures: false, gapMs: 5000, cacheMs: PAGE_CACHE_MS });
    expect(real.fetcher).toBe(networkFetcher);
    expect(defaultSaleDeps({ NODE_ENV: "test", SPOOLROOM_SALE_FIXTURES: "/tmp/x" })).toMatchObject({ fixtures: true, gapMs: 0, cacheMs: 0 });
    expect(saleAutoEnabled({ SPOOLROOM_SALE_AUTO: "0" })).toBe(false);
    expect(saleAutoEnabled({})).toBe(true);
  });
});

describe("one check", () => {
  it("Bambu's store: a baseline, then a drop announced once, with the price paid; one page serves both colors", async () => {
    const charcoal = product("Charcoal", `${BAMBU_PAGE}?id=40489681944712`, { bambuColorCode: "11101", format: "refill" });
    const ivory = product("Ivory White", `${BAMBU_PAGE}?id=41078280159368`, { bambuColorCode: "11100" });
    staple(charcoal.id);
    staple(ivory.id);
    createSpools(t.db, { productId: charcoal.id, quantity: 1, pricePaidCents: 1699 }, new Date(T0 - 86_400_000));
    syncWatches(t.db, clock, false);
    const f = fakeFetcher({ [BAMBU_PAGE]: html(BAMBU_HTML) });

    const first = await checkWatch(t.db, charcoal.id, deps(f));
    expect(first).toEqual({ outcome: "ok", notice: null, changed: true, change: "baseline" });
    expect(row(charcoal.id)).toMatchObject({ status: "ok", reader: "jsonld", variantRef: "40489681944712", priceCents: 1599, currency: "USD", available: true, lowestCents: 1599, readAt: T0, nextCheckAt: T0 + 86_400_000 });
    const second = await checkWatch(t.db, ivory.id, deps(f));
    expect(second.outcome).toBe("ok");
    expect(row(ivory.id)).toMatchObject({ priceCents: 1899, available: true });
    expect(f.calls.map((c) => c.url)).toEqual([BAMBU_PAGE]); // one request for both
    expect(f.calls[0].opts.userAgent).toMatch(/^SPOOLROOM\/\d+\.\d+\.\d+ \(price watch;/);

    // A day later the refill is 12.99.
    clock = T0 + 86_400_000;
    clearSaleCachesForTests();
    const cheaper = BAMBU_HTML.replace(`"url":"https://us.store.bambulab.com/products/pla-matte?id=40489681944712","priceCurrency":"USD","price":15.99`, `"url":"https://us.store.bambulab.com/products/pla-matte?id=40489681944712","priceCurrency":"USD","price":12.99`);
    expect(cheaper).not.toBe(BAMBU_HTML);
    const g = fakeFetcher({ [BAMBU_PAGE]: html(cheaper) });
    const drop = await checkWatch(t.db, charcoal.id, deps(g));
    expect(drop).toMatchObject({ outcome: "ok", change: "drop" });
    expect(drop.notice).toEqual({
      productId: charcoal.id,
      title: "Price drop: Bambu Lab PLA Matte Charcoal",
      body: "12.99 USD (was 15.99), you last paid 16.99\nus.store.bambulab.com",
      href: `/catalog/${charcoal.id}`,
      tag: `sale:${charcoal.id}`,
    });
    expect(onSaleProductIds(t.db, clock)).toEqual(new Set([charcoal.id]));
    expect(storePrices(t.db, clock).get(charcoal.id)).toEqual({ pageUrl: `${BAMBU_PAGE}?id=40489681944712`, cents: 1299, currency: "USD", wasCents: 1599 });
    // A drop read long ago is a price, no longer a sale.
    expect(storePrices(t.db, clock + 30 * 86_400_000).get(charcoal.id)).toMatchObject({ cents: 1299, wasCents: null });
    expect(t.db.select().from(salePriceHistory).all().filter((h) => h.productId === charcoal.id).map((h) => h.priceCents)).toEqual([1599, 1299]);

    // Same price the next day: no second notice.
    clock += 86_400_000;
    clearSaleCachesForTests();
    expect((await checkWatch(t.db, charcoal.id, deps(g))).notice).toBeNull();
    const view = priceWatchView(t.db, { id: charcoal.id, storeUrl: `${BAMBU_PAGE}?id=40489681944712`, archived: false }, { watched: true, fixtures: false }, clock);
    expect(view).toMatchObject({ state: "watched", status: "ok", priceCents: 1299, onSale: true, saleFromCents: 1599, lowestCents: 1299, lastPaid: { cents: 1699, currency: "USD" } });
  });

  it("Shopify: the product JSON's variant with the page's currency; back in stock is announced", async () => {
    const teal = createProduct(t.db, { brandName: "Elegoo", material: "PETG", colorName: "Teal", netWeightG: 1000, storeUrl: `${SHOP_PAGE}?variant=4100000001` });
    staple(teal.id);
    syncWatches(t.db, clock, false);
    const answers: Record<string, Answer> = { [SHOP_PAGE]: html(SHOP_HTML), [`${SHOP_PAGE}.js`]: json(shopJs(2499, false)) };
    expect(await checkWatch(t.db, teal.id, deps(fakeFetcher(answers)))).toMatchObject({ outcome: "ok", change: "baseline" });
    expect(row(teal.id)).toMatchObject({ reader: "shopify", priceCents: 2499, currency: "USD", available: false });

    clock += 86_400_000;
    clearSaleCachesForTests();
    answers[`${SHOP_PAGE}.js`] = json(shopJs(2499, true));
    const back = await checkWatch(t.db, teal.id, deps(fakeFetcher(answers)));
    expect(back.notice?.title).toBe("Back in stock: Elegoo PETG Teal");
    expect(back.notice?.body).toBe("24.99 USD\nshop.example.com");
  });

  it("a page with no readable price: Can't watch this store, with the reason; looked at again in a week", async () => {
    const p = createProduct(t.db, { brandName: "Overture", material: "PLA", colorName: "Sky", netWeightG: 1000, storeUrl: "https://plain.example.com/filament/sky" });
    staple(p.id);
    syncWatches(t.db, clock, false);
    const f = fakeFetcher({ "https://plain.example.com/filament/sky": html("<html><body><b>$19.99</b> In stock!</body></html>") });
    expect(await checkWatch(t.db, p.id, deps(f))).toEqual({ outcome: "unreadable", notice: null, reason: "The store page has no price SPOOLROOM can read." });
    expect(row(p.id)).toMatchObject({ status: "unreadable", priceCents: null, lastError: "The store page has no price SPOOLROOM can read.", nextCheckAt: clock + 7 * 86_400_000 });
    const view = priceWatchView(t.db, { id: p.id, storeUrl: "https://plain.example.com/filament/sky", archived: false }, { watched: true, fixtures: false }, clock);
    expect(view).toMatchObject({ state: "watched", status: "unreadable", priceCents: null });
  });

  it("network errors back off 1 h, 6 h, then daily, keeping the last reading", async () => {
    const p = product("Charcoal", `${BAMBU_PAGE}?id=40489681944712`);
    staple(p.id);
    syncWatches(t.db, clock, false);
    await checkWatch(t.db, p.id, deps(fakeFetcher({ [BAMBU_PAGE]: html(BAMBU_HTML) })));
    const down = fakeFetcher({ [BAMBU_PAGE]: new PictureFetchError("us.store.bambulab.com did not answer in time.") });
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) {
      clock += 2 * 86_400_000;
      clearSaleCachesForTests();
      expect((await checkWatch(t.db, p.id, deps(down))).outcome).toBe("error");
      waits.push(row(p.id)!.nextCheckAt - clock);
    }
    expect(waits).toEqual([3600_000, 6 * 3600_000, 86_400_000, 86_400_000]);
    expect(row(p.id)).toMatchObject({ status: "error", attempts: 4, priceCents: 1599, lastError: "us.store.bambulab.com did not answer in time." });
    expect(down.calls).toHaveLength(4); // one request per check, no retries inside a check
  });

  it("a 429 or 403 leaves the whole store alone for a day (no request for its other products)", async () => {
    const a = product("Charcoal", `${BAMBU_PAGE}?id=40489681944712`);
    const b = createProduct(t.db, { brandName: "Bambu Lab", line: "PETG HF", material: "PETG", colorName: "Black", netWeightG: 1000, storeUrl: "https://us.store.bambulab.com/products/petg-hf?id=42735939682440" });
    staple(a.id);
    staple(b.id);
    syncWatches(t.db, clock, false);
    const busy = fakeFetcher({ [BAMBU_PAGE]: new PictureFetchError("us.store.bambulab.com answered HTTP 429.", 429) });
    const r = await checkWatch(t.db, a.id, deps(busy));
    expect(r.outcome).toBe("blocked");
    expect(row(a.id)).toMatchObject({ status: "blocked", nextCheckAt: clock + 86_400_000 });
    clock += 60_000;
    const other = await checkWatch(t.db, b.id, deps(busy));
    expect(other.outcome).toBe("blocked");
    expect(busy.calls).toHaveLength(1);
    expect(row(b.id)!.nextCheckAt).toBe(T0 + 86_400_000);
    expect(nextDueWatch(t.db, clock)).toBeUndefined();

    // A 403 from the product JSON of a Shopify page is a block too.
    const teal = createProduct(t.db, { brandName: "Elegoo", material: "PETG", colorName: "Teal", netWeightG: 1000, storeUrl: `${SHOP_PAGE}?variant=4100000001` });
    staple(teal.id);
    syncWatches(t.db, clock, false);
    const forbidden = fakeFetcher({ [SHOP_PAGE]: html(SHOP_HTML), [`${SHOP_PAGE}.js`]: new PictureFetchError("shop.example.com answered HTTP 403.", 403) });
    expect((await checkWatch(t.db, teal.id, deps(forbidden))).outcome).toBe("blocked");
  });

  it("a failing page is not asked again by its siblings within 30 minutes", async () => {
    const a = product("Charcoal", `${BAMBU_PAGE}?id=40489681944712`);
    const b = product("Ivory White", `${BAMBU_PAGE}?id=41078280159368`);
    staple(a.id);
    staple(b.id);
    syncWatches(t.db, clock, false);
    const down = fakeFetcher({ [BAMBU_PAGE]: new PictureFetchError("Could not reach us.store.bambulab.com (ECONNRESET).") });
    await checkWatch(t.db, a.id, deps(down));
    await checkWatch(t.db, b.id, deps(down));
    expect(down.calls).toHaveLength(1);
    expect(row(b.id)).toMatchObject({ status: "error", lastError: "Could not reach us.store.bambulab.com (ECONNRESET)." });
  });

  it("a changed store link starts a new baseline and forgets the old history; history is capped", async () => {
    const p = createProduct(t.db, { brandName: "Elegoo", material: "PETG", colorName: "Teal", netWeightG: 1000, storeUrl: `${SHOP_PAGE}?variant=4100000001` });
    staple(p.id);
    syncWatches(t.db, clock, false);
    const answers: Record<string, Answer> = { [SHOP_PAGE]: html(SHOP_HTML) };
    for (let i = 0; i < HISTORY_CAP + 5; i++) {
      answers[`${SHOP_PAGE}.js`] = json(shopJs(2000 + (i % 2) * 500, true));
      clock += 86_400_000;
      clearSaleCachesForTests();
      await checkWatch(t.db, p.id, deps(fakeFetcher(answers)));
    }
    expect(t.db.select().from(salePriceHistory).all()).toHaveLength(HISTORY_CAP);

    updateProduct(t.db, p.id, { storeUrl: `${SHOP_PAGE}?variant=4100000002` });
    syncWatches(t.db, clock, false);
    expect(row(p.id)).toMatchObject({ status: "pending", priceCents: null, lowestCents: null, nextCheckAt: clock });
    expect(t.db.select().from(salePriceHistory).all()).toHaveLength(0);
    expect(await checkWatch(t.db, p.id, deps(fakeFetcher(answers)))).toMatchObject({ change: "baseline" });
    expect(row(p.id)).toMatchObject({ variantRef: "4100000002", priceCents: 1899 });
  });
});

describe("Check now", () => {
  it("once per product per 10 minutes; only for watched products", async () => {
    const p = product("Charcoal", `${BAMBU_PAGE}?id=40489681944712`);
    const plain = product("Grey", "https://shop.example.com/products/grey");
    const f = fakeFetcher({ [BAMBU_PAGE]: html(BAMBU_HTML) });
    expect(await checkPriceNow(t.db, plain.id, deps(f))).toEqual({ kind: "not_watched", reason: "Only staples are watched. Mark this product as a staple first." });
    staple(p.id);
    // No sync yet: Check now makes the row itself.
    const first = await checkPriceNow(t.db, p.id, deps(f));
    expect(first).toMatchObject({ kind: "checked", result: { outcome: "ok", change: "baseline" } });
    clock += 60_000;
    expect(await checkPriceNow(t.db, p.id, deps(f))).toEqual({ kind: "too_soon", minutes: 9 });
    clock = T0 + MANUAL_LIMIT_MS;
    expect((await checkPriceNow(t.db, p.id, deps(f))).kind).toBe("checked");
    expect(f.calls).toHaveLength(1); // the page cache answered the second one

    updateProduct(t.db, p.id, { storeUrl: "" });
    expect(await checkPriceNow(t.db, p.id, deps(f))).toEqual({ kind: "not_watched", reason: "Add a store link to watch the price." });
  });
});

describe("delivery", () => {
  const VAPID_ENV = {
    SPOOLROOM_VAPID_PUBLIC_KEY: `B${"A".repeat(86)}`,
    SPOOLROOM_VAPID_PRIVATE_KEY: "C".repeat(43),
    SPOOLROOM_VAPID_SUBJECT: "mailto:owner@example.com",
    APP_URL: "https://spoolroom.example.com",
  };
  const KEY = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
  const AUTH = "tBHItJI5svbpez7KI4CCXg";
  const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_ABCDEFG-123";
  const notice = { productId: 7, title: "Price drop: Bambu Lab PLA Matte Charcoal", body: "12.99 USD (was 15.99)\nus.store.bambulab.com", href: "/catalog/7", tag: "sale:7" };
  const subscribe = (memberId: number | null) =>
    savePushSubscription(t.db, { endpoint: `https://fcm.googleapis.com/fcm/send/${memberId ?? "owner"}`, keys: { p256dh: KEY, auth: AUTH } }, memberId, "Mozilla/5.0 (iPhone)");

  it("pushes to everyone except people who turned sale alerts off; Discord only when the owner turns it on", async () => {
    subscribe(null);
    subscribe(4);
    saveDiscordWebhook(t.db, WEBHOOK);
    setSalePushFor(t.db, 4, false);
    expect(salePushOnFor(t.db, 4)).toBe(false);
    expect(getSalePushOff(t.db)).toEqual({ owner: false, members: [4] });
    const sender = vi.fn<PushSender>(async () => undefined);
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 204 }));
    expect(await deliverSaleNotice(t.db, notice, { env: VAPID_ENV, pushSender: sender, fetch: fetchImpl })).toEqual({ push: "sent (1 device)", discord: "skipped" });
    expect(sender.mock.calls.map((c) => c[0].endpoint)).toEqual(["https://fcm.googleapis.com/fcm/send/owner"]);
    expect(JSON.parse(sender.mock.calls[0][1])).toEqual({ title: notice.title, body: notice.body, url: "/catalog/7", tag: "sale:7" });

    const r = getAlertRoutes(t.db);
    expect(r.push.sale).toBe(true);
    expect(r.discord.sale).toBe(false);
    setAlertRoutes(t.db, { push: { ...r.push, sale: false }, discord: { ...r.discord, sale: true } });
    sender.mockClear();
    expect(await deliverSaleNotice(t.db, notice, { env: VAPID_ENV, pushSender: sender, fetch: fetchImpl })).toEqual({ push: "skipped", discord: "sent" });
    expect(sender).not.toHaveBeenCalled();
    const content = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).content as string;
    expect(content).toBe(`**${notice.title}**\n${notice.body}\nhttps://spoolroom.example.com/catalog/7`);
    expect(await deliverSaleNotice(t.db, notice, { env: {}, pushSender: sender, fetch: fetchImpl })).toMatchObject({ discord: "sent" });
  });
});
