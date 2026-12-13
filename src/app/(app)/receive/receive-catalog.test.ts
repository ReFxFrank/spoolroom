// Phase 3 receiving screen logic: catalog GTIN matches become lines that show the color, wait for a
// pick when several colors share the code, ask Spool / Refill only when the GTIN doesn't say, and
// are sent to the save as catalog lines (materialized there). Catalog data is fictional.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { barcodes, products } from "@/db/schema/inventory";
import { ALL_TEST_RECORDS, ALL_VERSIONS, BAMBU_TEST_GLASS, BAMBU_TEST_TEAL, TESTBRAND_LIME } from "@/lib/catalog/__tests__/catalog-fixtures";
import { replaceCatalog } from "@/lib/catalog/store";
import { saveReceivingSession } from "@/lib/receiving/session";
import { resolveScan } from "@/lib/scan/resolve";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { toCandidateView } from "../scan/_lib/views";
import {
  applyCatalog,
  asksEveryBox,
  bumpLineByCode,
  buildSaveInput,
  catalogPackFormat,
  chooseLineCatalog,
  draftProblems,
  emptyDraft,
  hitMessage,
  lineProductFromPick,
  lineReady,
  parseStoredDraft,
  setLineCatalogFormat,
  setLineProduct,
  shouldSendBarcode,
  type CatalogChoice,
  type CatalogHit,
  type ReceiveDraft,
} from "./receive-logic";

const DEFAULTS = { vendor: "Test store", locationId: null, today: "2026-12-12" };

function choice(over: Partial<CatalogChoice> & Pick<CatalogChoice, "catalogItemId" | "colorName">): CatalogChoice {
  return {
    source: "ofd",
    gtinSource: "ofd",
    brandName: "Testbrand",
    line: "Testline PLA",
    material: "PLA",
    hex: "#7FD13B",
    hexes: ["#7FD13B"],
    makerCode: null,
    format: "spool",
    netWeightG: 750,
    diameterMm: 1.75,
    inCatalog: false,
    ...over,
  };
}

const barcode = { raw: "2009876543213", format: "ean_13", code: "2009876543213", display: "2009876543213" };

describe("catalog lines (pure)", () => {
  it("one match: a ready line showing the color; the same code again adds 1", () => {
    const hit: CatalogHit = { barcode, candidates: [choice({ catalogItemId: 7, colorName: "Lime Testcolor" })] };
    const a = applyCatalog([], hit);
    const line = a.lines[0];
    expect(line).toMatchObject({ product: null, barcodeStatus: "catalog", catalog: { chosenId: 7, packFormat: "spool" } });
    expect(lineReady(line)).toBe(true);
    expect(shouldSendBarcode(line)).toBe(true);
    expect(hitMessage(a.outcome)).toBe("Added Testline PLA Lime Testcolor");
    const b = applyCatalog(a.lines, hit);
    expect(b.lines).toHaveLength(1);
    expect(b.lines[0].quantity).toBe(2);
  });

  it("several matches wait for a pick; unknown packaging defaults to spool and can be switched", () => {
    const hit: CatalogHit = {
      barcode,
      candidates: [
        choice({ catalogItemId: 1, colorName: "Lime Testcolor" }),
        choice({ catalogItemId: 2, colorName: "Lime Testcolor", brandName: "E2E Filaments", format: null }),
      ],
    };
    const { lines, outcome } = applyCatalog([], hit);
    expect(hitMessage(outcome)).toMatch(/pick which color/);
    let draft: ReceiveDraft = { ...emptyDraft(DEFAULTS), lines };
    expect(lineReady(lines[0])).toBe(false);
    expect(draftProblems(draft).lines[lines[0].key].productId).toBe("Pick which color this is.");
    expect(buildSaveInput(draft, DEFAULTS.today).input.items).toEqual([]);

    let next = chooseLineCatalog(lines, lines[0].key, 2);
    expect(catalogPackFormat(next[0])).toBe("spool");
    next = setLineCatalogFormat(next, lines[0].key, "refill");
    expect(catalogPackFormat(next[0])).toBe("refill");
    // Not a candidate: ignored.
    expect(chooseLineCatalog(next, lines[0].key, 99)[0].catalog?.chosenId).toBe(2);

    draft = { ...draft, lines: next };
    expect(draftProblems(draft).count).toBe(0);
    const { input } = buildSaveInput(draft, DEFAULTS.today);
    expect(input.items).toEqual([
      expect.objectContaining({
        catalog: { catalogItemId: 2, format: "refill", netWeightG: 750 },
        barcode: { raw: barcode.raw, format: "ean_13" },
        markOrderedSpoolIds: [],
      }),
    ]);
    expect(input.items[0]).not.toHaveProperty("productId");
  });

  it("a known packaging wins over the switch; picking a product instead learns the code for it", () => {
    const { lines } = applyCatalog([], { barcode, candidates: [choice({ catalogItemId: 3, colorName: "Lime Testcolor", format: "spool" })] });
    expect(catalogPackFormat(setLineCatalogFormat(lines, lines[0].key, "refill")[0])).toBe("spool");

    const product = lineProductFromPick(41, {
      kind: "catalog",
      brandName: "Testbrand",
      line: null,
      material: "PLA",
      colorName: "Other",
      hex: "#11223380",
      defaultNetWeightG: null,
    });
    expect(product).toMatchObject({ id: 41, label: "Testbrand PLA Other", storeHex: "#112233", netWeightG: 1000 });
    const picked = setLineProduct(lines, lines[0].key, { product, pricePaidCents: 1500, orderedSpools: [] });
    expect(picked[0]).toMatchObject({ catalog: null, barcodeStatus: "learn", priceText: "15.00", product: { id: 41 } });
    expect(shouldSendBarcode(picked[0])).toBe(true);
    expect(buildSaveInput({ ...emptyDraft(DEFAULTS), lines: picked }, DEFAULTS.today).input.items[0]).toMatchObject({ productId: 41 });
  });

  it("a code on both spool and refill boxes: every box gets its own line with its own switch", () => {
    const twin = choice({ catalogItemId: 8, colorName: "Twin Testcolor", format: null, formatConflict: true });
    const hit: CatalogHit = { barcode, candidates: [twin] };
    const a = applyCatalog([], hit);
    expect(asksEveryBox(a.lines[0])).toBe(true);
    expect(hitMessage(a.outcome)).toBe("Added Testline PLA Twin Testcolor: set Spool or Refill");
    // The owner sets the first box to Refill; the second box (the screen's instant local path) is a new line.
    let lines = setLineCatalogFormat(a.lines, a.outcome.key, "refill");
    const b = bumpLineByCode(lines, barcode.code)!;
    expect(b.outcome.type).toBe("added");
    expect(b.lines).toHaveLength(2);
    expect(b.lines.map((l) => l.quantity)).toEqual([1, 1]);
    expect(b.lines[1].key).not.toBe(b.lines[0].key);
    expect(b.lines[1].catalog).toMatchObject({ chosenId: 8, packFormat: "spool" });
    // Through applyCatalog (the server path) too.
    lines = applyCatalog(b.lines, hit).lines;
    expect(lines).toHaveLength(3);
    const draft: ReceiveDraft = { ...emptyDraft(DEFAULTS), lines };
    expect(draftProblems(draft).count).toBe(0);
    expect(buildSaveInput(draft, DEFAULTS.today).input.items.map((i) => i.catalog?.format)).toEqual(["refill", "spool", "spool"]);
    // Survives the sessionStorage round trip.
    expect(parseStoredDraft(JSON.stringify(draft))?.lines).toEqual(lines);
    // A the owner-marked code behaves the same; a merely unknown packaging still adds 1.
    const marked = applyCatalog([], { barcode, candidates: [{ ...twin, markedBoth: true }] });
    expect(applyCatalog(marked.lines, hit).lines).toHaveLength(2);
    const unknown = applyCatalog([], { barcode, candidates: [choice({ catalogItemId: 9, colorName: "Glass", format: null })] });
    expect(asksEveryBox(unknown.lines[0])).toBe(false);
    expect(bumpLineByCode(unknown.lines, barcode.code)!.lines).toEqual([expect.objectContaining({ quantity: 2 })]);
  });

  it("survives the sessionStorage round trip; older drafts without catalog still load", () => {
    const { lines } = applyCatalog([], { barcode, candidates: [choice({ catalogItemId: 5, colorName: "Lime Testcolor" })] });
    const draft: ReceiveDraft = { ...emptyDraft(DEFAULTS), lines };
    expect(parseStoredDraft(JSON.stringify(draft))?.lines[0]).toEqual(lines[0]);
    const old = JSON.parse(JSON.stringify(draft));
    delete old.lines[0].catalog;
    old.lines[0].barcodeStatus = "learn";
    expect(parseStoredDraft(JSON.stringify(old))?.lines).toHaveLength(1);
  });
});

describe("catalog lines end to end: resolve -> line -> save", () => {
  let t: TestDb;
  beforeEach(() => {
    t = openTestDb();
    replaceCatalog(t.db, ALL_TEST_RECORDS, { versions: ALL_VERSIONS });
  });
  afterEach(() => t.close());

  function hitFor(raw: string): CatalogHit {
    const r = resolveScan(t.db, raw, "ean_13", { appOrigin: "" });
    if (r.kind !== "catalog") throw new Error(`expected catalog, got ${r.kind}`);
    return { barcode: { raw, format: "ean_13", code: r.code, display: r.display }, candidates: r.candidates.map(toCandidateView) };
  }

  it("saves scanned catalog boxes as products with verified barcodes", () => {
    let lines = applyCatalog([], hitFor(BAMBU_TEST_TEAL.sizes[0].gtin!)).lines;
    lines = applyCatalog(lines, hitFor(BAMBU_TEST_TEAL.sizes[0].gtin!)).lines; // same box again
    lines = applyCatalog(lines, hitFor(BAMBU_TEST_GLASS.sizes[0].gtin!)).lines; // format unknown
    const shared = applyCatalog(lines, hitFor(TESTBRAND_LIME.sizes[0].gtin!));
    lines = chooseLineCatalog(shared.lines, shared.outcome.key, shared.outcome.line.catalog!.candidates.find((c) => c.brandName === "Testbrand")!.catalogItemId);
    lines = setLineCatalogFormat(lines, lines[1].key, "refill");

    const draft: ReceiveDraft = { ...emptyDraft(DEFAULTS), lines };
    expect(draftProblems(draft).count).toBe(0);
    const r = saveReceivingSession(t.db, buildSaveInput(draft, DEFAULTS.today).input);
    // Test Glass's GTIN doesn't say spool or refill: its code is saved with the packaging on the
    // line (refill), so all three codes are learned.
    expect(r.counts).toMatchObject({ spools: 4, barcodesLearned: 3 });
    const made = t.db.select().from(products).all().map((p) => [p.colorName, p.format, p.netWeightG]);
    expect(made.sort()).toEqual([
      ["Lime Testcolor", "spool", 750],
      ["Test Glass", "refill", 1000],
      ["Test Teal", "spool", 1000],
    ]);
    expect(new Set(t.db.select().from(barcodes).all().map((b) => b.source))).toEqual(new Set(["seeded"]));
  });
});

describe("catalog lines with Robin's ordered spools", () => {
  const ordered = [
    { id: 41, code: "S-0041", purchaseId: null, vendor: null, orderNumber: null },
    { id: 42, code: "S-0042", purchaseId: null, vendor: null, orderNumber: null },
  ];

  it("pre-ticks the ordered spools of the product the color already is, and sends them", () => {
    const hit: CatalogHit = {
      barcode,
      candidates: [choice({ catalogItemId: 7, colorName: "Lime Testcolor" })],
      ownedOrdered: [{ catalogItemId: 7, format: "spool", orderedSpools: ordered }],
    };
    const { lines } = applyCatalog([], hit);
    expect(lines[0].orderedSpools.map((s) => s.id)).toEqual([41, 42]);
    expect(lines[0].markOrderedSpoolIds).toEqual([41]);
    const draft: ReceiveDraft = { ...emptyDraft(DEFAULTS), lines };
    expect(buildSaveInput(draft, DEFAULTS.today).input.items[0]).toMatchObject({ markOrderedSpoolIds: [41] });
    // The draft (with ownedOrdered) survives the sessionStorage round trip.
    expect(parseStoredDraft(JSON.stringify(draft))?.lines[0]).toEqual(lines[0]);
  });

  it("an unknown packaging follows the switch, and defaults to Refill when Robin only has the refill", () => {
    const owned = { spool: null, refill: { productId: 9, archived: false, orderedSpools: [] } };
    const hit: CatalogHit = {
      barcode,
      candidates: [choice({ catalogItemId: 7, colorName: "Lime Testcolor", format: null, owned })],
      ownedOrdered: [{ catalogItemId: 7, format: "refill", orderedSpools: ordered }],
    };
    const { lines } = applyCatalog([], hit);
    expect(lines[0].catalog?.packFormat).toBe("refill");
    expect(lines[0].orderedSpools).toHaveLength(2);
    const asSpool = setLineCatalogFormat(lines, lines[0].key, "spool");
    expect(asSpool[0].orderedSpools).toEqual([]);
    expect(asSpool[0].markOrderedSpoolIds).toEqual([]);
  });

  it("two boxes of a code on both packagings never tick the same ordered spool", () => {
    const hit: CatalogHit = {
      barcode,
      candidates: [choice({ catalogItemId: 7, colorName: "Lime Testcolor", format: null, formatConflict: true })],
      ownedOrdered: [{ catalogItemId: 7, format: "spool", orderedSpools: ordered }],
    };
    let lines = applyCatalog([], hit).lines;
    lines = applyCatalog(lines, hit).lines;
    lines = applyCatalog(lines, hit).lines;
    expect(lines.map((l) => l.markOrderedSpoolIds)).toEqual([[41], [42], []]);
    // Switching a line away and back re-ticks only a free spool.
    lines = setLineCatalogFormat(lines, lines[0].key, "refill");
    expect(lines[0].markOrderedSpoolIds).toEqual([]);
    lines = setLineCatalogFormat(lines, lines[2].key, "refill");
    lines = setLineCatalogFormat(lines, lines[2].key, "spool");
    expect(lines[2].markOrderedSpoolIds).toEqual([41]);
  });
});
