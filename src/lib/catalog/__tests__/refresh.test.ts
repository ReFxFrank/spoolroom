import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogItems } from "@/db/schema/catalog";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import type { SourceFetchResult, SourcePrev } from "../sources";
import type { CatalogRecord, CatalogSource } from "../types";
import { BAMBU_TEST_TEAL, SPOOLMAN_PURPLE, TESTBRAND_LIME } from "./catalog-fixtures";

// The network side is the sources module's job (tested there); here it is a programmable fake.
type Behaviour = { records: CatalogRecord[]; etag: string } | Error;
const upstream: Record<CatalogSource, Behaviour> = {} as Record<CatalogSource, Behaviour>;
const calls: { source: CatalogSource; prev: SourcePrev | null }[] = [];

vi.mock("../sources", () => ({
  SOURCE_META: {
    bambustudio: { source: "bambustudio", label: "Bambu", url: "https://bambu.test/f.json", homepage: "https://bambu.test", license: "AGPL-3.0", attribution: "Bambu credit" },
    ofd: { source: "ofd", label: "OFD", url: "https://ofd.test/all.json.gz", homepage: "https://ofd.test", license: "MIT", attribution: "OFD credit" },
    spoolmandb: { source: "spoolmandb", label: "SpoolmanDB", url: "https://sdb.test/f.json", homepage: "https://sdb.test", license: "MIT", attribution: "SDB credit" },
  },
  fetchSource: vi.fn(async (source: CatalogSource, prev: SourcePrev | null): Promise<SourceFetchResult> => {
    calls.push({ source, prev });
    const b = upstream[source];
    if (b instanceof Error) throw b;
    const notModified = prev?.etag === b.etag;
    return {
      source,
      notModified,
      version: `v-${b.etag}`,
      etag: b.etag,
      lastModified: null,
      records: notModified ? [] : b.records,
      warnings: [],
    };
  }),
  mergeCatalog: (bySource: Partial<Record<CatalogSource, CatalogRecord[]>>) => ({
    records: Object.values(bySource).flat(),
    warnings: [],
  }),
}));

const { refreshCatalogs, getCatalogStatus, needsAutoRefresh, scheduleAutoRefresh, REFRESH_THROTTLE_MS } = await import("../refresh");

let t: TestDb;
const T0 = new Date("2026-12-10T08:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);

beforeEach(() => {
  t = openTestDb();
  calls.length = 0;
  upstream.bambustudio = { records: [BAMBU_TEST_TEAL], etag: '"b1"' };
  upstream.ofd = { records: [TESTBRAND_LIME], etag: '"o1"' };
  upstream.spoolmandb = { records: [SPOOLMAN_PURPLE], etag: '"s1"' };
});
afterEach(() => t.close());

describe("refreshCatalogs", () => {
  it("imports every source on the first run and records versions", async () => {
    expect(needsAutoRefresh(t.db, T0)).toBe(true);
    const r = await refreshCatalogs(t.db, { now: T0, fixtureDir: null });
    expect(r).toMatchObject({ changed: true, skipped: null, errors: [], counts: { items: 3, gtins: 3, stale: 0 } });
    expect(calls.every((c) => c.prev === null)).toBe(true);
    const status = getCatalogStatus(t.db);
    expect(status.map((s) => [s.source, s.version, s.itemCount, s.importedAt, s.lastError])).toEqual([
      ["bambustudio", 'v-"b1"', 1, T0.getTime(), null],
      ["ofd", 'v-"o1"', 1, T0.getTime(), null],
      ["spoolmandb", 'v-"s1"', 1, T0.getTime(), null],
    ]);
    expect(status[1]).toMatchObject({ label: "OFD", url: "https://ofd.test", license: "MIT", attribution: "OFD credit" });
    expect(needsAutoRefresh(t.db, later(60_000))).toBe(false);
    expect(needsAutoRefresh(t.db, later(8 * 24 * 3600_000))).toBe(true);
  });

  it("throttles manual refreshes for 10 minutes unless forced", async () => {
    await refreshCatalogs(t.db, { now: T0, fixtureDir: null });
    calls.length = 0;
    const throttled = await refreshCatalogs(t.db, { now: later(60_000), fixtureDir: null });
    expect(throttled).toMatchObject({ changed: false, skipped: "throttled" });
    expect(calls).toHaveLength(0);
    const forced = await refreshCatalogs(t.db, { now: later(60_000), force: true, fixtureDir: null });
    expect(forced.skipped).toBeNull();
    expect(calls).toHaveLength(3);
  });

  it("sends conditional requests and rebuilds nothing when nothing changed", async () => {
    await refreshCatalogs(t.db, { now: T0, fixtureDir: null });
    calls.length = 0;
    const r = await refreshCatalogs(t.db, { now: later(REFRESH_THROTTLE_MS + 1), fixtureDir: null });
    expect(r).toMatchObject({ changed: false, errors: [] });
    expect(calls.map((c) => c.prev?.etag)).toEqual(['"b1"', '"o1"', '"s1"']);
    expect(getCatalogStatus(t.db).every((s) => s.checkedAt === later(REFRESH_THROTTLE_MS + 1).getTime())).toBe(true);
  });

  it("re-downloads unchanged sources in full when one changed, and marks vanished rows stale", async () => {
    await refreshCatalogs(t.db, { now: T0, fixtureDir: null });
    calls.length = 0;
    // SpoolmanDB renamed a color (its ids change on renames): new row, old one goes stale.
    upstream.spoolmandb = { records: [{ ...SPOOLMAN_PURPLE, sourceRef: "renamed-purple" }], etag: '"s2"' };
    const r = await refreshCatalogs(t.db, { now: later(REFRESH_THROTTLE_MS + 1), fixtureDir: null });
    expect(r).toMatchObject({ changed: true, errors: [], counts: { items: 3, stale: 1 } });
    // First pass conditional, then a full download of the two unchanged sources.
    expect(calls.map((c) => [c.source, c.prev ? "conditional" : "full"])).toEqual([
      ["bambustudio", "conditional"],
      ["ofd", "conditional"],
      ["spoolmandb", "conditional"],
      ["bambustudio", "full"],
      ["ofd", "full"],
    ]);
    const stale = t.db.select().from(catalogItems).all().filter((i) => i.staleAt);
    expect(stale.map((i) => i.sourceRef)).toEqual([SPOOLMAN_PURPLE.sourceRef]);
  });

  it("a source imported by an older parser (before Phase 5's tag color codes) downloads in full once", async () => {
    await refreshCatalogs(t.db, { now: T0, fixtureDir: null });
    // Simulate a Phase 4 database: the column is new, so its rows have no parser version.
    t.sqlite.prepare("update catalog_sources set parser_version = null where source = 'bambustudio'").run();
    expect(needsAutoRefresh(t.db, later(60_000))).toBe(true);
    calls.length = 0;
    const r = await refreshCatalogs(t.db, { now: later(REFRESH_THROTTLE_MS + 1), fixtureDir: null });
    expect(r).toMatchObject({ changed: true, errors: [] });
    expect(calls.find((c) => c.source === "bambustudio")?.prev).toBeNull();
    expect(calls.find((c) => c.source === "ofd")?.prev).not.toBeNull();
    // Afterwards the version is current: no further forced downloads.
    expect(needsAutoRefresh(t.db, later(REFRESH_THROTTLE_MS + 2))).toBe(false);
    calls.length = 0;
    await refreshCatalogs(t.db, { now: later(2 * REFRESH_THROTTLE_MS + 3), fixtureDir: null });
    expect(calls.every((c) => c.prev !== null)).toBe(true);
  });

  it("rebuilds nothing when a source fails, and stores the error", async () => {
    await refreshCatalogs(t.db, { now: T0, fixtureDir: null });
    upstream.bambustudio = { records: [{ ...BAMBU_TEST_TEAL, colorName: "Changed" }], etag: '"b2"' };
    upstream.ofd = new Error("ofd.test answered HTTP 503");
    const r = await refreshCatalogs(t.db, { now: later(REFRESH_THROTTLE_MS + 1), fixtureDir: null });
    expect(r.changed).toBe(false);
    expect(r.errors).toEqual(["OFD: ofd.test answered HTTP 503"]);
    expect(t.db.select().from(catalogItems).all().map((i) => i.colorName).sort()).toEqual(["Lime Testcolor", "Test Purple", "Test Teal"]);
    const ofd = getCatalogStatus(t.db).find((s) => s.source === "ofd")!;
    expect(ofd.lastError).toBe("OFD: ofd.test answered HTTP 503");
    expect(ofd.checkedAt).toBe(T0.getTime());
    // After a failure the owner can retry at once (no throttle), and success clears the error.
    upstream.ofd = { records: [TESTBRAND_LIME], etag: '"o1"' };
    const retry = await refreshCatalogs(t.db, { now: later(REFRESH_THROTTLE_MS + 2), fixtureDir: null });
    expect(retry).toMatchObject({ changed: true, skipped: null, errors: [] });
    expect(getCatalogStatus(t.db).every((s) => s.lastError === null)).toBe(true);
    expect(t.db.select().from(catalogItems).all().some((i) => i.colorName === "Changed")).toBe(true);
  });

  it("refuses to import a source that suddenly has no records", async () => {
    await refreshCatalogs(t.db, { now: T0, fixtureDir: null });
    upstream.spoolmandb = { records: [], etag: '"s9"' };
    const r = await refreshCatalogs(t.db, { now: later(REFRESH_THROTTLE_MS + 1), fixtureDir: null });
    expect(r.changed).toBe(false);
    expect(r.errors[0]).toMatch(/SpoolmanDB: the download had no filament records/);
    expect(r.counts).toMatchObject({ items: 3, stale: 0 });
  });

  it("shares one run between concurrent callers", async () => {
    const [a, b] = await Promise.all([
      refreshCatalogs(t.db, { now: T0, fixtureDir: null }),
      refreshCatalogs(t.db, { now: T0, fixtureDir: null }),
    ]);
    expect(a).toBe(b);
    expect(calls).toHaveLength(3);
  });
});

describe("scheduleAutoRefresh", () => {
  it("does nothing when SPOOLROOM_CATALOG_AUTO=0 (vitest and CI)", () => {
    expect(process.env.SPOOLROOM_CATALOG_AUTO).toBe("0");
    const spy = vi.spyOn(globalThis, "setTimeout");
    scheduleAutoRefresh();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("schedules one unref'd timer per process when enabled", () => {
    vi.stubEnv("SPOOLROOM_CATALOG_AUTO", "1");
    vi.useFakeTimers();
    try {
      const spy = vi.spyOn(globalThis, "setTimeout");
      scheduleAutoRefresh();
      scheduleAutoRefresh();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][1]).toBe(30_000);
      spy.mockRestore();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });
});
