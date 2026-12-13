import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spools } from "@/db/schema/inventory";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { createBrand } from "@/lib/inventory/brands";
import { InventoryError } from "@/lib/inventory/errors";
import { createProduct } from "@/lib/inventory/products";
import { archiveSpool, changeSpoolStatus, createSpools } from "@/lib/inventory/spools";
import { bambuJadeWhite, polymakerTeal } from "@/lib/inventory/__tests__/fixtures";
import {
  clearLabelPrinted,
  getLabelData,
  labelOrigin,
  listUnlabeledSpools,
  markLabelsPrinted,
  spoolLabelUrl,
} from "../data";

const ENV = { APP_URL: "https://spoolroom.my.test", NODE_ENV: "production" };

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function errorCode(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof InventoryError ? e.code : "other";
  }
}

describe("label URLs", () => {
  it("use APP_URL's origin, never a request host", () => {
    expect(spoolLabelUrl("S-0042", ENV)).toBe("https://spoolroom.my.test/s/S-0042");
    expect(labelOrigin({ APP_URL: "https://spoolroom.my.test/some/path/", NODE_ENV: "production" })).toBe("https://spoolroom.my.test");
  });

  it("fall back to localhost outside production and refuse a missing APP_URL in production", () => {
    expect(labelOrigin({ NODE_ENV: "development" })).toBe("http://localhost:3000");
    expect(() => labelOrigin({ NODE_ENV: "production" })).toThrow(/APP_URL/);
  });
});

describe("getLabelData", () => {
  it("returns the fields a label shows, in the order asked", () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const [a] = createSpools(t.db, { productId: jade.id, batchNumber: "A12", receivedAt: "2026-12-01" }, new Date("2026-12-02T10:00:00Z"));
    const [b] = createSpools(t.db, { productId: teal.id }, new Date("2026-12-03T10:00:00Z"));

    const labels = getLabelData(t.db, [b.id, a.id], { env: ENV });
    expect(labels.map((l) => l.code)).toEqual(["S-0002", "S-0001"]);
    expect(labels[1]).toMatchObject({
      spoolId: a.id,
      code: "S-0001",
      url: "https://spoolroom.my.test/s/S-0001",
      brandName: "Bambu Lab",
      line: "PLA Basic",
      material: "PLA",
      colorName: "Jade White",
      hex: "#FFFFFF",
      modifiers: [],
      netWeightG: 1000,
      batchNumber: "A12",
      status: "sealed",
      labelPrintedAt: null,
    });
    expect(labels[1].receivedOrCreatedAt.getTime()).toBe(new Date(2026, 11, 1).getTime());
    // Third-party, no line, no hex, no received date: created date and a null hex.
    expect(labels[0]).toMatchObject({ brandName: "Polymaker", line: null, hex: null, batchNumber: null });
    expect(labels[0].receivedOrCreatedAt.toISOString()).toBe("2026-12-03T10:00:00.000Z");
  });

  it("falls back to the first color hex and keeps modifiers", () => {
    const brand = createBrand(t.db, { name: "eSUN" });
    const product = createProduct(t.db, {
      brandId: brand.id,
      material: "PLA",
      modifiers: ["silk"],
      colorName: "Rainbow",
      colorHexes: ["#ff0000", "#00FF00"],
      netWeightG: 1000,
    });
    const [s] = createSpools(t.db, { productId: product.id });
    expect(getLabelData(t.db, [s.id], { env: ENV })[0]).toMatchObject({ hex: "#FF0000", modifiers: ["silk"] });
  });

  it("skips archived spools unless asked, repeats a repeated id, and refuses unknown ids", () => {
    const { product } = polymakerTeal(t.db);
    const [a, b] = createSpools(t.db, { productId: product.id, quantity: 2 });
    archiveSpool(t.db, b.id);
    expect(getLabelData(t.db, [a.id, b.id], { env: ENV }).map((l) => l.spoolId)).toEqual([a.id]);
    expect(getLabelData(t.db, [b.id, a.id], { env: ENV, includeArchived: true }).map((l) => l.spoolId)).toEqual([b.id, a.id]);
    expect(getLabelData(t.db, [a.id, a.id], { env: ENV })).toHaveLength(2);
    expect(getLabelData(t.db, [], { env: ENV })).toEqual([]);
    expect(errorCode(() => getLabelData(t.db, [a.id, 9999], { env: ENV }))).toBe("not_found");
    expect(errorCode(() => getLabelData(t.db, [0], { env: ENV }))).toBe("not_found");
  });
});

describe("unlabeled spools and printing", () => {
  it("lists sealed spools without a label, newest first; open and loaded on request", () => {
    const { product } = polymakerTeal(t.db);
    const [old] = createSpools(t.db, { productId: product.id }, new Date("2026-12-01T10:00:00Z"));
    const [opened] = createSpools(t.db, { productId: product.id, status: "open" }, new Date("2026-12-02T10:00:00Z"));
    const [fresh] = createSpools(t.db, { productId: product.id }, new Date("2026-12-03T10:00:00Z"));
    createSpools(t.db, { productId: product.id, status: "ordered" }, new Date("2026-12-04T10:00:00Z"));
    const [gone] = createSpools(t.db, { productId: product.id, status: "open" }, new Date("2026-12-05T10:00:00Z"));
    changeSpoolStatus(t.db, gone.id, "empty");
    const [archived] = createSpools(t.db, { productId: product.id }, new Date("2026-12-06T10:00:00Z"));
    archiveSpool(t.db, archived.id);

    expect(listUnlabeledSpools(t.db, { env: ENV }).map((l) => l.spoolId)).toEqual([fresh.id, old.id]);
    expect(listUnlabeledSpools(t.db, { includeOpen: true, env: ENV }).map((l) => l.spoolId)).toEqual([fresh.id, opened.id, old.id]);

    const at = new Date("2026-12-12T09:00:00Z");
    expect(markLabelsPrinted(t.db, [fresh.id, fresh.id, old.id], at)).toBe(2);
    expect(listUnlabeledSpools(t.db, { includeOpen: true, env: ENV }).map((l) => l.spoolId)).toEqual([opened.id]);
    expect(t.db.select().from(spools).where(eq(spools.id, fresh.id)).get()!.labelPrintedAt?.getTime()).toBe(at.getTime());

    clearLabelPrinted(t.db, fresh.id);
    expect(listUnlabeledSpools(t.db, { env: ENV }).map((l) => l.spoolId)).toEqual([fresh.id]);
  });

  it("refuses unknown spools without stamping any", () => {
    const { product } = polymakerTeal(t.db);
    const [s] = createSpools(t.db, { productId: product.id });
    expect(errorCode(() => markLabelsPrinted(t.db, [s.id, 777]))).toBe("not_found");
    expect(t.db.select().from(spools).where(eq(spools.id, s.id)).get()!.labelPrintedAt).toBeNull();
    expect(errorCode(() => clearLabelPrinted(t.db, 777))).toBe("not_found");
    expect(markLabelsPrinted(t.db, [])).toBe(0);
  });
});
