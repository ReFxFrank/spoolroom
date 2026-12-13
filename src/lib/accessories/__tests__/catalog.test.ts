// The seeded build plate / hotend catalog: every row sourced from its maker's own site, unique
// refs, re-seeding creates nothing new, and picking from it fills an accessory.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accessoryCatalogItems } from "@/db/schema/pictures";
import { InventoryError } from "@/lib/inventory/errors";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { ACCESSORY_CATALOG_SEED, ACCESSORY_CATALOG_SOURCES } from "../catalog-data";
import { CATALOG_REF_PATTERN } from "../catalog-shared";
import { accessoryCatalogItemsByRef, getAccessoryCatalogItem, listAccessoryCatalog, seedAccessoryCatalog } from "../catalog";
import { createAccessories, getAccessory } from "../service";

/** Bambu Lab printer model names as Bambu writes them (the fits checkboxes match these). */
const BAMBU_MODELS = ["P1P", "P1S", "P2S", "X1", "X1C", "X1E", "X2D", "A1", "A1 mini", "H2D", "H2D Pro", "H2S"];

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

describe("catalog data", () => {
  it("every row has an https source URL on its maker's own site", () => {
    const hosts = new Map<string, string>(ACCESSORY_CATALOG_SOURCES.map((s) => [s.brand, new URL(s.url).host]));
    for (const row of ACCESSORY_CATALOG_SEED) {
      const url = new URL(row.sourceUrl);
      expect(url.protocol, row.ref).toBe("https:");
      expect(url.host, row.ref).toBe(hosts.get(row.brand));
      // The exact variant is named in the link (?id= on the Bambu store, ?variant= on Shopify).
      expect(row.variantRef, row.ref).toMatch(/^\d{6,20}$/);
      expect(url.searchParams.get("id") ?? url.searchParams.get("variant"), row.ref).toBe(row.variantRef);
    }
  });

  it("refs are unique and well formed; specs are complete for their kind", () => {
    const refs = ACCESSORY_CATALOG_SEED.map((r) => r.ref);
    expect(new Set(refs).size).toBe(refs.length);
    for (const r of ACCESSORY_CATALOG_SEED) {
      expect(r.ref).toMatch(CATALOG_REF_PATTERN);
      if (r.kind === "hotend") {
        expect(r.nozzleDiameterMm, r.ref).not.toBeNull();
        expect(r.nozzleMaterial, r.ref).not.toBeNull();
        expect(r.plateType, r.ref).toBeNull();
      } else {
        expect(r.plateType, r.ref).not.toBeNull();
        expect(r.plateSurface, r.ref).not.toBeNull();
        expect(r.nozzleDiameterMm, r.ref).toBeNull();
      }
      expect(r.fitsModels.length, r.ref).toBeGreaterThan(0);
      for (const m of r.fitsModels) expect(BAMBU_MODELS, `${r.ref} ${m}`).toContain(m);
    }
  });

  it("lists every BIQU CryoGrip color and plate that fits a Bambu printer SPOOLROOM knows", () => {
    const biqu = ACCESSORY_CATALOG_SEED.filter((r) => r.brand === "BIQU");
    expect(biqu).toHaveLength(20);
    for (const r of biqu) expect(new URL(r.sourceUrl).host, r.ref).toBe("biqu.equipment");
    const cryo = biqu.filter((r) => /cryogrip/i.test(r.line));
    expect(cryo).toHaveLength(16);
    for (const r of cryo) {
      expect(r.plateSurface, r.ref).toBe("cryogrip");
      expect(r.plateType, r.ref).toBe("cool_plate");
    }
    expect(new Set(cryo.map((r) => r.variantRef)).size).toBe(cryo.length);
    const labels = cryo.map((r) => `${r.line} · ${r.variant}`);
    for (const want of [
      "Panda BuildPlate CryoGrip Pro · Matte Orange / Frostbite (Coarse Textures) / 256mm*256mm",
      "Panda BuildPlate CryoGrip Pro · Matte Orange / Frostbite (Coarse Textures) / 180mm*180mm (A1 mini)",
      "Panda CryoGrip Pro Build Plate for Bambu Lab · Glacier-Original",
      "Panda CryoGrip Pro Build Plate for Bambu Lab · Glacier-Purple",
      "Panda CryoGrip Pro Build Plate for Bambu Lab · Glacier-Green",
      "Panda CryoGrip Pro Build Plate for Bambu Lab · Glacier-Pink",
      "Panda CryoGrip Pro Build Plate for Bambu Lab · Glacier-Yellow",
      "CryoGrip Omni Universal Cold Print Plate · for Bambu Lab A1/P1/X1",
      "CryoGrip Omni Universal Cold Print Plate · for Bambu Lab A1 mini",
      "CryoGrip Omni Universal Cold Print Plate · for Bambu Lab H2D/H2S",
    ]) {
      expect(labels).toContain(want);
    }
    // The owner's printers: the P1S has CryoGrip choices in every color line.
    expect(new Set(cryo.filter((r) => r.fitsModels.includes("P1S")).map((r) => r.line)).size).toBe(3);
  });

  it("covers Bambu plates and hotends plus third-party plate makers", () => {
    const brands = new Set(ACCESSORY_CATALOG_SEED.map((r) => `${r.brand}/${r.kind}`));
    expect(brands).toEqual(new Set(["Bambu Lab/build_plate", "Bambu Lab/hotend", "BIQU/build_plate", "Wham Bam/build_plate", "FYSETC/build_plate"]));
  });
});

describe("seeding", () => {
  it("is idempotent: a second run inserts and updates nothing", () => {
    const first = seedAccessoryCatalog(t.db, undefined, 1000);
    expect(first).toEqual({ inserted: ACCESSORY_CATALOG_SEED.length, updated: 0, unchanged: 0, staled: 0 });
    expect(seedAccessoryCatalog(t.db, undefined, 2000)).toEqual({ inserted: 0, updated: 0, unchanged: ACCESSORY_CATALOG_SEED.length, staled: 0 });
    expect(t.db.select().from(accessoryCatalogItems).all()).toHaveLength(ACCESSORY_CATALOG_SEED.length);
  });

  it("updates a changed row in place and marks a removed row stale (never deletes: items keep their link)", () => {
    seedAccessoryCatalog(t.db, undefined, 1000);
    // Change the first row and drop the last (the others keep their sort position).
    const a = ACCESSORY_CATALOG_SEED[0]!;
    const b = ACCESSORY_CATALOG_SEED.at(-1)!;
    const changed = { ...a, sizeLabel: "changed" };
    expect(seedAccessoryCatalog(t.db, [changed, ...ACCESSORY_CATALOG_SEED.slice(1, -1)], 2000)).toMatchObject({ inserted: 0, updated: 1, staled: 1 });
    expect(getAccessoryCatalogItem(t.db, a.ref)?.sizeLabel).toBe("changed");
    expect(listAccessoryCatalog(t.db).some((r) => r.ref === b.ref)).toBe(false);
    expect(accessoryCatalogItemsByRef(t.db, [b.ref]).has(b.ref)).toBe(true); // still readable for items picked earlier
    expect(seedAccessoryCatalog(t.db, undefined, 3000)).toMatchObject({ updated: 2, staled: 0 }); // back
    expect(t.db.select().from(accessoryCatalogItems).all()).toHaveLength(ACCESSORY_CATALOG_SEED.length);
  });

  it("the picker lists by kind; an accessory keeps its catalog ref", () => {
    seedAccessoryCatalog(t.db);
    const plates = listAccessoryCatalog(t.db, "build_plate");
    const hotends = listAccessoryCatalog(t.db, "hotend");
    expect(plates.length + hotends.length).toBe(ACCESSORY_CATALOG_SEED.length);
    const plate = plates.find((p) => p.brand === "BIQU")!;
    const created = createAccessories(t.db, { kind: "build_plate", plateType: plate.plateType!, fitsModels: plate.fitsModels, catalogRef: plate.ref }, null).created[0]!;
    expect(getAccessory(t.db, created.id)?.catalogRef).toBe(plate.ref);
    // A ref of the wrong kind, or an unknown one, is refused; custom items need none.
    expect(() => createAccessories(t.db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "stainless_steel", catalogRef: plate.ref }, null)).toThrow(InventoryError);
    expect(() => createAccessories(t.db, { kind: "build_plate", plateType: "other", catalogRef: "nobody:nothing:x" }, null)).toThrow(InventoryError);
    expect(createAccessories(t.db, { kind: "build_plate", plateType: "other", label: "Garage G10" }, null).created[0]!.catalogRef).toBeNull();
  });
});
