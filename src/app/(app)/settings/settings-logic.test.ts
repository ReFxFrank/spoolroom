import { describe, expect, it } from "vitest";
import {
  countState,
  currencyOptions,
  describeCatalogCounts,
  describeCatalogState,
  describeRestoreCounts,
  formatCatalogTime,
  interpretRestoreResponse,
  peopleState,
  shortCatalogVersion,
} from "./settings-logic";

describe("settings helpers", () => {
  it("keeps a stored currency that isn't in the list", () => {
    expect(currencyOptions("USD")[0].code).toBe("USD");
    expect(currencyOptions("DKK")[0]).toEqual({ code: "DKK", label: "DKK" });
    expect(currencyOptions("DKK").filter((c) => c.code === "DKK")).toHaveLength(1);
  });

  it("describes restore counts in a fixed order with singulars", () => {
    expect(
      describeRestoreCounts({ brands: 1, spools: 1200, products: 3, usage_events: 0, unknown_table: 9, ams_units: "x" }),
    ).toEqual(["1,200 spools", "3 products", "1 brand", "0 usage events"]);
  });

  it("interprets the restore endpoint's replies", () => {
    expect(interpretRestoreResponse(200, { ok: true, counts: { spools: 2 }, snapshot: "pre-restore-x.db" })).toEqual({
      ok: true,
      counts: { spools: 2 },
      snapshot: "pre-restore-x.db",
    });
    expect(interpretRestoreResponse(400, { error: "Type RESTORE to confirm." })).toEqual({
      ok: false,
      error: "Type RESTORE to confirm.",
    });
    expect(interpretRestoreResponse(401, { error: "Not signed in." }).ok).toBe(false);
    expect(interpretRestoreResponse(413, null)).toEqual({ ok: false, error: "That file is too large to restore." });
    expect(interpretRestoreResponse(502, null)).toEqual({ ok: false, error: "The restore failed (HTTP 502)." });
    expect(interpretRestoreResponse(200, { ok: false })).toEqual({ ok: false, error: "The restore failed (HTTP 200)." });
  });
});

describe("learned barcode helpers", () => {
  it("summarises counts by source, leaving out empty ones", async () => {
    const { describeBarcodeCounts } = await import("./settings-logic");
    expect(describeBarcodeCounts({ total: 0 })).toBe("None saved yet.");
    expect(describeBarcodeCounts({ total: 12, learned: 8, manual: 3, seeded: 0, "seeded-unverified": 1 })).toBe(
      "12 saved: 8 learned from scans, 3 added by hand, 1 from the catalog, not confirmed yet.",
    );
  });

  it("drops the color from a product label (the swatch shows it)", async () => {
    const { titleWithoutColor } = await import("./settings-logic");
    expect(titleWithoutColor("Bambu Lab PLA Basic Jade White", "Jade White")).toBe("Bambu Lab PLA Basic");
    expect(titleWithoutColor("Polymaker PLA Teal", "teal")).toBe("Polymaker PLA");
    expect(titleWithoutColor("Teal", "Teal")).toBe("Teal");
  });
});

describe("catalog settings helpers", () => {
  it("formats times and missing times", () => {
    expect(formatCatalogTime(null)).toBe("Never");
    expect(formatCatalogTime(0)).toBe("Never");
    expect(formatCatalogTime(Date.UTC(2026, 11, 12, 12, 0))).toMatch(/Dec 1[12], 2026/);
  });

  it("describes counts with singulars and separators", () => {
    expect(describeCatalogCounts(17060, 6316)).toBe("17,060 colors · 6,316 barcodes");
    expect(describeCatalogCounts(1, 1)).toBe("1 color · 1 barcode");
    expect(describeCatalogCounts(0, Number.NaN)).toBe("0 colors · 0 barcodes");
  });

  it("shortens long versions and strips ETag quoting", () => {
    expect(shortCatalogVersion(null)).toBeNull();
    expect(shortCatalogVersion('W/"abc"')).toBe("abc");
    expect(shortCatalogVersion("1.0.0@abc1234")).toBe("1.0.0@abc1234");
    expect(shortCatalogVersion('"0123456789abcdef0123456789abcdef"')).toBe("0123456789ab…");
  });

  it("summarizes the catalog state", () => {
    expect(describeCatalogState([])).toMatch(/haven't downloaded/);
    expect(describeCatalogState([{ importedAt: null, itemCount: 0, lastError: "ofd: HTTP 503" }])).toMatch(/failed/);
    expect(describeCatalogState([{ importedAt: 1, itemCount: 5, lastError: "x" }])).toMatch(/left as they were/);
    expect(describeCatalogState([{ importedAt: 1, itemCount: 5, lastError: null }])).toMatch(/once a week/);
  });
});

describe("section index states", () => {
  it("names a pair and counts a bigger household", () => {
    expect(peopleState("Alex", [])).toBe("Only you");
    expect(peopleState("Alex", ["Sam"])).toBe("Alex and Sam");
    expect(peopleState("Alex", ["Sam", "Kim"])).toBe("3 people");
  });

  it("counts with a singular and a plain none", () => {
    expect(countState(0, "device")).toBe("No devices");
    expect(countState(1, "passkey")).toBe("1 passkey");
    expect(countState(20074, "color")).toBe("20,074 colors");
  });
});
