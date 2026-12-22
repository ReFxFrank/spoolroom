import { describe, expect, it } from "vitest";
import { describeUnexpectedError } from "../errors";
import { colorFamilyOf } from "../color-family";
import { buildProductSearchText, matchProducts, pickerSwatchHex, productLabel, type ProductPickerItem } from "../product-search";
import {
  formDataToObject,
  isLowSpool,
  parseSpoolFilters,
  productInputSchema,
  spoolCreateSchema,
  weighInSchema,
  zodFieldErrors,
} from "../schemas";

describe("colorFamilyOf", () => {
  it.each([
    ["#FFFFFF", "white"],
    ["#F5F5F0", "white"],
    ["#000000", "black"],
    ["#101010", "black"],
    ["#8E9089", "grey"],
    ["#C12E1F", "red"],
    ["#DC143C", "red"],
    ["#FF6A13", "orange"],
    ["#F4EE2A", "yellow"],
    ["#00AE42", "green"],
    ["#0A2989", "blue"],
    ["#0086D6", "blue"],
    ["#5E43B7", "purple"],
    ["#F55A74", "pink"],
    ["#FFC0CB", "pink"],
    ["#7D4E2A", "brown"],
    ["#C8A27A", "brown"],
  ])("%s is %s", (hex, family) => {
    expect(colorFamilyOf(hex)).toBe(family);
  });
  it("accepts lowercase, no #, and AMS alpha", () => {
    expect(colorFamilyOf("00ae42")).toBe("green");
    expect(colorFamilyOf("#00AE42FF")).toBe("green");
  });
  it("is unknown without a valid hex", () => {
    expect(colorFamilyOf(null)).toBe("unknown");
    expect(colorFamilyOf("")).toBe("unknown");
    expect(colorFamilyOf("teal")).toBe("unknown");
  });
  it("is multi when the color list spans families, else follows the main hex", () => {
    expect(colorFamilyOf("#FF0000", ["#FF0000", "#0000FF"])).toBe("multi");
    expect(colorFamilyOf(null, ["#00AE42"])).toBe("green");
    expect(colorFamilyOf("#0A2989", ["#0A2989", "#0086D6"])).toBe("blue");
  });
});

function item(id: number, fields: Parameters<typeof buildProductSearchText>[0]): ProductPickerItem {
  return {
    id,
    label: productLabel(fields),
    brandName: fields.brandName,
    line: fields.line ?? null,
    material: fields.material,
    colorName: fields.colorName,
    storeHex: fields.storeHex ?? null,
    colorHexes: [],
    bambuColorCode: fields.bambuColorCode ?? null,
    netWeightG: fields.netWeightG ?? 1000,
    searchText: buildProductSearchText(fields),
  };
}

describe("matchProducts", () => {
  const items = [
    item(1, { brandName: "Bambu Lab", line: "PLA Basic", material: "PLA", colorName: "Jade White", bambuColorCode: "10100", netWeightG: 1000 }),
    item(2, { brandName: "Bambu Lab", line: "PLA Basic", material: "PLA", colorName: "Yellow", bambuColorCode: "10400", netWeightG: 1000 }),
    item(3, { brandName: "Bambu Lab", line: "PLA Basic", material: "PLA", colorName: "Black", bambuColorCode: "10101" }),
    item(4, { brandName: "Bambu Lab", line: "PLA Basic", material: "PLA", colorName: "Black Walnut" }),
    item(5, { brandName: "Bambu Lab", line: "PETG HF", material: "PETG", colorName: "Jade White", bambuColorCode: "33102" }),
    item(6, { brandName: "Polymaker", material: "PLA", modifiers: ["matte"], colorName: "Teal", netWeightG: 750 }),
    item(7, { brandName: "Elegoo", line: "Rapid PETG", material: "PETG", colorName: "Crème" }),
  ];
  const ids = (q: string) => matchProducts(items, q).map((i) => i.id);

  it("matches every token: 'pla basic jade' finds PLA Basic Jade White only", () => {
    expect(ids("pla basic jade")).toEqual([1]);
  });
  it("finds a Bambu 5-digit color code", () => {
    expect(ids("10400")).toEqual([2]);
    expect(ids("10101")[0]).toBe(3);
  });
  it("ranks shorter labels first so 'Black' beats 'Black Walnut'", () => {
    expect(ids("pla basic black")).toEqual([3, 4]);
  });
  it("matches brand only", () => {
    expect(ids("polymaker")).toEqual([6]);
    expect(ids("bambu").length).toBe(5);
  });
  it("matches third-party products by modifier, weight and folded accents", () => {
    expect(ids("matte teal")).toEqual([6]);
    expect(ids("polymaker 750g")).toEqual([6]);
    expect(ids("creme")).toEqual([7]);
    expect(ids("CRÈME")).toEqual([7]);
  });
  it("returns everything for an empty query and nothing for no match", () => {
    expect(ids("  ")).toEqual(items.map((i) => i.id));
    expect(ids("nylon")).toEqual([]);
  });
  it("respects a limit", () => {
    expect(matchProducts(items, "bambu", 2)).toHaveLength(2);
  });
  it("labels use the line, or the material when there is no line", () => {
    expect(items[0].label).toBe("Bambu Lab PLA Basic Jade White");
    expect(items[5].label).toBe("Polymaker PLA Teal");
  });
});

describe("schemas", () => {
  it("parses a quick third-party product from form strings", () => {
    const v = productInputSchema.parse({
      brandName: " Polymaker ",
      material: "PLA",
      colorName: "Teal",
      netWeightG: "1,000",
      storeHex: "1a9e8f",
      modifiers: "matte, silk",
      bambuColorCode: "",
      defaultPriceCents: "$22.99",
    });
    expect(v).toMatchObject({
      brandName: "Polymaker",
      material: "PLA",
      colorName: "Teal",
      netWeightG: 1000,
      storeHex: "#1A9E8F",
      modifiers: ["matte", "silk"],
      bambuColorCode: null,
      defaultPriceCents: 2299,
    });
  });
  it("reports readable field errors", () => {
    const r = productInputSchema.safeParse({ material: "", colorName: "Teal", netWeightG: "abc", storeHex: "#12" });
    expect(r.success).toBe(false);
    const errors = zodFieldErrors(r.error!);
    expect(errors.material).toBe("Material is required.");
    expect(errors.netWeightG).toBe("Enter net weight in grams.");
    expect(errors.storeHex).toContain("hex color");
  });
  it("asks for a brand once the other fields are valid", () => {
    const r = productInputSchema.safeParse({ material: "PLA", colorName: "Teal", netWeightG: 1000 });
    expect(r.success).toBe(false);
    expect(zodFieldErrors(r.error!)).toEqual({ brandId: "Pick a brand or type a new one." });
  });
  it("keeps invalid money visible instead of clearing it", () => {
    const r = spoolCreateSchema.safeParse({ productId: "3", pricePaidCents: "abc" });
    expect(r.success).toBe(false);
    expect(zodFieldErrors(r.error!).pricePaidCents).toBe("Enter an amount like 24.99.");
  });
  it("defaults quantity 1 and status sealed; parses dates as local midnight", () => {
    const v = spoolCreateSchema.parse({ productId: "3", quantity: "", receivedAt: "2026-12-01" });
    expect(v.quantity).toBe(1);
    expect(v.status).toBe("sealed");
    expect(v.receivedAt).toEqual(new Date(2026, 11, 1));
    expect(spoolCreateSchema.safeParse({ productId: 3, quantity: 101 }).success).toBe(false);
    expect(spoolCreateSchema.safeParse({ productId: 3, status: "empty" }).success).toBe(false);
  });
  it("weigh-in requires a positive gross weight", () => {
    expect(weighInSchema.safeParse({ spoolId: 1, grossG: "0" }).success).toBe(false);
    expect(weighInSchema.parse({ spoolId: "1", grossG: "862.5", emptySpoolG: "" })).toMatchObject({
      spoolId: 1,
      grossG: 862.5,
      emptySpoolG: null,
    });
  });
  it("formDataToObject keeps last values, collects arrays, skips files and action keys", () => {
    const fd = new FormData();
    fd.append("name", "a");
    fd.append("name", "b");
    fd.append("status", "open");
    fd.append("status", "loaded");
    fd.append("$ACTION_ID_123", "");
    fd.append("file", new Blob(["x"]), "x.txt");
    expect(formDataToObject(fd, ["status"])).toEqual({ name: "b", status: ["open", "loaded"] });
  });
  it("parseSpoolFilters is lenient", () => {
    expect(
      parseSpoolFilters({
        q: " jade ",
        status: "open,loaded,bogus",
        brand: "2",
        color: "green",
        location: "x",
        sort: "remaining_asc",
      }),
    ).toEqual({ q: "jade", status: ["open", "loaded"], brandId: 2, colorFamily: "green", sort: "remaining_asc" });
    expect(parseSpoolFilters(new URLSearchParams("status=all&sort=nope")).status).toHaveLength(6);
    expect(parseSpoolFilters({})).toEqual({});
    expect(parseSpoolFilters({ low: "1" })).toEqual({ low: true });
    expect(parseSpoolFilters({ low: "yes" })).toEqual({});
  });

  it("isLowSpool: open or loaded with less than a quarter left", () => {
    const spool = { status: "open", remainingG: 249.9, initialNetG: 1000 } as const;
    expect(isLowSpool(spool)).toBe(true);
    expect(isLowSpool({ ...spool, status: "loaded" })).toBe(true);
    expect(isLowSpool({ ...spool, remainingG: 250 })).toBe(false);
    // A quarter of what the spool held new, not of a kilo.
    expect(isLowSpool({ ...spool, remainingG: 200, initialNetG: 750 })).toBe(false);
    expect(isLowSpool({ ...spool, remainingG: 0 })).toBe(true);
    for (const status of ["ordered", "sealed", "empty", "archived"] as const) expect(isLowSpool({ ...spool, status })).toBe(false);
    expect(isLowSpool({ ...spool, initialNetG: 0 })).toBe(false);
  });
});

describe("describeUnexpectedError", () => {
  it("drops Drizzle's SQL parameters (what Robin typed) but keeps the SQLite cause", () => {
    const cause = Object.assign(new Error("CHECK constraint failed: spools_remaining_chk"), {
      code: "SQLITE_CONSTRAINT_CHECK",
    });
    const err = new Error('Failed query: update "spools" set "notes" = ? where "id" = ?\nparams: my secret note,4', {
      cause,
    });
    err.name = "DrizzleQueryError";
    const line = describeUnexpectedError(err);
    expect(line).toContain('DrizzleQueryError: Failed query: update "spools"');
    expect(line).toContain("SQLITE_CONSTRAINT_CHECK: CHECK constraint failed");
    expect(line).not.toContain("my secret note");
    expect(line).not.toContain("params");
    expect(describeUnexpectedError("oops")).toBe("non-Error thrown (string)");
  });
});

describe("pickerSwatchHex", () => {
  it("uses the store hex for a single-color product", () => {
    expect(pickerSwatchHex({ storeHex: "#00AE42", colorHexes: [] })).toBe("#00AE42");
    expect(pickerSwatchHex({ storeHex: "#00AE42", colorHexes: ["#00AE42"] })).toBe("#00AE42");
  });

  it("falls back to the only color hex, then null (third-party product without a hex)", () => {
    expect(pickerSwatchHex({ storeHex: null, colorHexes: ["#123456"] })).toBe("#123456");
    expect(pickerSwatchHex({ storeHex: null, colorHexes: [] })).toBeNull();
    expect(pickerSwatchHex({ storeHex: null, colorHexes: null })).toBeNull();
  });

  it("returns every color for a multi-color product", () => {
    expect(pickerSwatchHex({ storeHex: "#FF0000", colorHexes: ["#FF0000", "#0000FF"] })).toEqual(["#FF0000", "#0000FF"]);
  });
});
