// The labels / settings / spool-detail Server Actions with the session and Next cache mocked, run
// against a real migrated SQLite database.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { barcodes, spools } from "@/db/schema/inventory";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

const state = vi.hoisted(() => ({ db: undefined as unknown as Db, sessionChecks: 0 }));

vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: () => state.db,
}));
vi.mock("@/lib/auth/session", () => ({
  requireSession: async () => {
    state.sessionChecks++;
    return { id: "test-session" };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, refresh: () => {} }));

const { markLabelsPrintedAction } = await import("./actions");
const { saveLabelSettings, resetLabelNextCellAction, changeBarcodeProductAction, deleteBarcodeAction } = await import(
  "../settings/actions"
);
const { clearLabelPrintedAction, markReceivedAction } = await import("../inventory/[code]/actions");
const { getLabelSettings, rememberLabelNextCell } = await import("@/lib/inventory/settings");
const { createSpools } = await import("@/lib/inventory/spools");
const { learnBarcode } = await import("@/lib/scan/barcodes");
const { bambuJadeWhite, polymakerTeal } = await import("@/lib/inventory/__tests__/fixtures");

const INITIAL = { ok: false };

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
  state.db = t.db;
  state.sessionChecks = 0;
});
afterEach(() => t.close());

describe("markLabelsPrintedAction", () => {
  it("stamps the spools and remembers the next free label in one go", async () => {
    const jade = bambuJadeWhite(t.db);
    const [a, b] = createSpools(t.db, { productId: jade.id, quantity: 2 });
    const result = await markLabelsPrintedAction(
      INITIAL,
      form({ spoolIds: `${a.id},${b.id},${b.id}`, templateId: "avery-5160", start: "4", count: "3" }),
    );
    expect(result.ok).toBe(true);
    expect(result.nextCell).toBe(7);
    expect(result.message).toContain("label #8");
    expect(state.sessionChecks).toBe(1);
    const rows = t.db.select().from(spools).all();
    expect(rows.every((s) => s.labelPrintedAt !== null)).toBe(true);
    expect(getLabelSettings(t.db).nextCell).toEqual({ templateId: "avery-5160", index: 7 });
  });

  it("clears the memory when the sheet is used up", async () => {
    const jade = bambuJadeWhite(t.db);
    const [a] = createSpools(t.db, { productId: jade.id });
    rememberLabelNextCell(t.db, "avery-5163", 0, 9);
    const result = await markLabelsPrintedAction(INITIAL, form({ spoolIds: String(a.id), templateId: "avery-5163", start: "9", count: "1" }));
    expect(result.ok).toBe(true);
    expect(result.nextCell).toBeNull();
    expect(getLabelSettings(t.db).nextCell).toBeNull();
  });

  it("changes nothing when a spool is missing (all or nothing)", async () => {
    const { product } = polymakerTeal(t.db);
    const [a] = createSpools(t.db, { productId: product.id });
    const result = await markLabelsPrintedAction(INITIAL, form({ spoolIds: `${a.id},999`, templateId: "avery-5160", start: "0", count: "2" }));
    expect(result.ok).toBe(false);
    expect(t.db.select().from(spools).where(eq(spools.id, a.id)).get()!.labelPrintedAt).toBeNull();
    expect(getLabelSettings(t.db).nextCell).toBeNull();
  });

  it("refuses a start off the sheet", async () => {
    const result = await markLabelsPrintedAction(INITIAL, form({ spoolIds: "1", templateId: "avery-5163", start: "12", count: "1" }));
    expect(result.ok).toBe(false);
    expect(result.fieldErrors?.start).toBeTruthy();
  });
});

describe("label settings actions", () => {
  it("saves the sheet and a rounded, clamped nudge", async () => {
    const result = await saveLabelSettings(
      INITIAL,
      form({ label_template: "avery-22807", label_nudge_x: "0,6", label_nudge_y: "−8" }),
    );
    expect(result.ok).toBe(true);
    const s = getLabelSettings(t.db);
    expect(s.templateId).toBe("avery-22807");
    expect(s.nudgeMm).toEqual({ x: 0.5, y: -6 });
  });

  it("treats a blank nudge as 0 and refuses an unknown sheet", async () => {
    expect((await saveLabelSettings(INITIAL, form({ label_template: "avery-5160", label_nudge_x: "", label_nudge_y: "" }))).ok).toBe(true);
    expect(getLabelSettings(t.db).nudgeMm).toEqual({ x: 0, y: 0 });
    const bad = await saveLabelSettings(INITIAL, form({ label_template: "avery-0000", label_nudge_x: "0", label_nudge_y: "0" }));
    expect(bad.ok).toBe(false);
  });

  it("starts a new sheet", async () => {
    rememberLabelNextCell(t.db, "avery-5160", 0, 4);
    expect((await resetLabelNextCellAction()).ok).toBe(true);
    expect(getLabelSettings(t.db).nextCell).toBeNull();
  });
});

describe("learned barcode actions", () => {
  it("re-points a third-party UPC to another product, then deletes the mapping (never a spool)", async () => {
    const { product: teal } = polymakerTeal(t.db);
    const jade = bambuJadeWhite(t.db);
    const [spool] = createSpools(t.db, { productId: teal.id });
    const code = learnBarcode(t.db, { raw: "012345678905", format: "UPC_A", productId: jade.id });

    const changed = await changeBarcodeProductAction(INITIAL, form({ barcodeId: String(code.id), productId: String(teal.id) }));
    expect(changed.ok).toBe(true);
    const row = t.db.select().from(barcodes).where(eq(barcodes.id, code.id)).get()!;
    expect(row.productId).toBe(teal.id);
    expect(row.source).toBe("manual");

    expect((await changeBarcodeProductAction(INITIAL, form({ barcodeId: String(code.id), productId: "" }))).fieldErrors?.productId).toBeTruthy();

    expect((await deleteBarcodeAction(INITIAL, form({ barcodeId: String(code.id) }))).ok).toBe(true);
    expect(t.db.select().from(barcodes).all()).toHaveLength(0);
    expect(t.db.select().from(spools).where(eq(spools.id, spool.id)).get()).toBeTruthy();
    expect((await deleteBarcodeAction(INITIAL, form({ barcodeId: String(code.id) }))).ok).toBe(false);
  });
});

describe("spool detail label actions", () => {
  it("clears a printed label", async () => {
    const jade = bambuJadeWhite(t.db);
    const [s] = createSpools(t.db, { productId: jade.id });
    await markLabelsPrintedAction(INITIAL, form({ spoolIds: String(s.id), templateId: "avery-5160", start: "0", count: "1" }));
    expect((await clearLabelPrintedAction(INITIAL, form({ spoolId: String(s.id) }))).ok).toBe(true);
    expect(t.db.select().from(spools).where(eq(spools.id, s.id)).get()!.labelPrintedAt).toBeNull();
  });

  it("marks an ordered spool received and refuses one that isn't on order", async () => {
    const { product } = polymakerTeal(t.db);
    const [ordered] = createSpools(t.db, { productId: product.id, status: "ordered" });
    const result = await markReceivedAction(INITIAL, form({ spoolId: String(ordered.id) }));
    expect(result.ok).toBe(true);
    const row = t.db.select().from(spools).where(eq(spools.id, ordered.id)).get()!;
    expect(row.status).toBe("sealed");
    expect(row.receivedAt).not.toBeNull();
    expect((await markReceivedAction(INITIAL, form({ spoolId: String(ordered.id) }))).ok).toBe(false);
  });
});
