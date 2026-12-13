import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { createBrand } from "../brands";
import { CSV_BOM, csvCell, PURCHASES_CSV_HEADER, purchasesCsv, SPOOLS_CSV_HEADER, spoolsCsv, toCsv } from "../csv";
import { createLocation } from "../locations";
import { createProduct } from "../products";
import { createPurchase } from "../purchases";
import { createSpools } from "../spools";

/** Minimal RFC 4180 parser for round-trip checks. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" && text[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

describe("csvCell", () => {
  it("leaves plain values alone", () => {
    expect(csvCell("PLA Basic")).toBe("PLA Basic");
    expect(csvCell(812.5)).toBe("812.5");
    expect(csvCell(0)).toBe("0");
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(Number.NaN)).toBe("");
    expect(csvCell(true)).toBe("true");
    expect(csvCell(new Date("2026-12-11T12:00:00Z"))).toBe("2026-12-11T12:00:00.000Z");
  });
  it("quotes commas, quotes and newlines, doubling quotes", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(csvCell("line1\r\nline2")).toBe('"line1\r\nline2"');
  });
  it("neutralizes spreadsheet formulas", () => {
    expect(csvCell("=SUM(A1:A9)")).toBe("'=SUM(A1:A9)");
    expect(csvCell("+1 555")).toBe("'+1 555");
    expect(csvCell("-2")).toBe("'-2");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("\tx")).toBe("'\tx");
    expect(csvCell("\rx")).toBe(`"'\rx"`);
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
    // Numbers we generate are not strings and are never prefixed.
    expect(csvCell(-2)).toBe("-2");
  });
  it("toCsv adds the BOM, CRLF line endings and a trailing CRLF", () => {
    const text = toCsv(["a", "b"], [["1", 2], [null, "x,y"]]);
    expect(text).toBe(`${CSV_BOM}a,b\r\n1,2\r\n,"x,y"\r\n`);
  });
});

describe("exports", () => {
  let t: TestDb;
  beforeEach(() => {
    t = openTestDb();
  });
  afterEach(() => t.close());

  it("spoolsCsv: header, one row per spool, escaped values round-trip", () => {
    const brand = createBrand(t.db, { name: "Acme, Inc." });
    const product = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: '=cmd|"/c calc"!A1', netWeightG: 1000, storeHex: "#00AE42" });
    const shelf = createLocation(t.db, { name: "Shelf", type: "shelf" });
    const purchase = createPurchase(t.db, { vendor: "Store", orderNumber: "-123" });
    createSpools(t.db, { productId: product.id, pricePaidCents: 2490, purchaseId: purchase.id, locationId: shelf.id, notes: 'multi\nline "note"' });
    createSpools(t.db, { productId: product.id, status: "open", fill: "half" });

    const text = spoolsCsv(t.db);
    expect(text.startsWith(CSV_BOM)).toBe(true);
    const rows = parseCsv(text.slice(1));
    expect(rows[0]).toEqual([...SPOOLS_CSV_HEADER]);
    expect(rows).toHaveLength(3);
    const rec = Object.fromEntries(SPOOLS_CSV_HEADER.map((h, i) => [h, rows[1][i]]));
    expect(rec).toMatchObject({
      code: "S-0001",
      status: "sealed",
      brand: "Acme, Inc.",
      color_name: `'=cmd|"/c calc"!A1`,
      hex: "#00AE42",
      initial_net_g: "1000",
      remaining_g: "1000",
      percent_remaining: "100",
      location: "Shelf",
      vendor: "Store",
      order_number: "'-123",
      price_paid: "24.90",
      currency: "USD",
      notes: 'multi\nline "note"',
    });
    expect(rows[2][SPOOLS_CSV_HEADER.indexOf("remaining_g")]).toBe("500");
    expect(rows[2][SPOOLS_CSV_HEADER.indexOf("price_paid")]).toBe("");
  });

  it("purchasesCsv: totals as decimals and linked spool codes", () => {
    const brand = createBrand(t.db, { name: "Bambu Lab" });
    const product = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Black", netWeightG: 1000 });
    const purchase = createPurchase(t.db, { vendor: "Bambu Lab store", shippingCents: 499, notes: "gift, wrapped" });
    createSpools(t.db, { productId: product.id, quantity: 2, pricePaidCents: 1999, purchaseId: purchase.id });
    const rows = parseCsv(purchasesCsv(t.db).slice(1));
    expect(rows[0]).toEqual([...PURCHASES_CSV_HEADER]);
    const rec = Object.fromEntries(PURCHASES_CSV_HEADER.map((h, i) => [h, rows[1][i]]));
    expect(rec).toMatchObject({
      vendor: "Bambu Lab store",
      shipping: "4.99",
      tax: "0.00",
      subtotal: "",
      total_entered: "",
      total: "44.97",
      spool_count: "2",
      spool_codes: "S-0001 S-0002",
      notes: "gift, wrapped",
    });
  });
});
