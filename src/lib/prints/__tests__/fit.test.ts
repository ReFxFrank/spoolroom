import { describe, expect, it } from "vitest";
import {
  buildNeeds,
  checkFit,
  checkPrinter,
  needVerdictText,
  pickReference,
  sameTypeAndColor,
  suggestionText,
  suggestSpools,
  withMargin,
  type FitFilament,
  type FitRefLine,
  type FitSpool,
} from "../fit";

const bambuWhite: FitFilament = { productId: 1, brandName: "Bambu Lab", line: "PLA Basic", material: "PLA", colorName: "Jade White", hex: "#FFFFFF" };
const sunluWhite: FitFilament = { productId: 2, brandName: "Sunlu", line: null, material: "PLA", colorName: "jade  WHITE", hex: "#F0F0F0" };
const esunMatteWhite: FitFilament = { productId: 3, brandName: "eSUN", line: "PLA Matte", material: "PLA", colorName: "Jade White", hex: "#FFFFFF" };
const overtureTeal: FitFilament = { productId: 4, brandName: "Overture", line: null, material: "PETG", colorName: "Teal", hex: "#11AA99" };
const otherWhiteHex: FitFilament = { productId: 5, brandName: "Elegoo", line: null, material: "PLA", colorName: "Snow", hex: "#FFFFFF" };

let nextId = 100;
function spool(f: FitFilament, o: Partial<FitSpool> = {}): FitSpool {
  const id = o.id ?? nextId++;
  return { ...f, id, code: `S-${String(id).padStart(4, "0")}`, status: "loaded", remainingG: 500, remainingSource: "estimate", locationLabel: "P1S · AMS 1 · Slot 1", ...o };
}

function line(f: FitFilament | null, grams: number, extra: Partial<FitRefLine> = {}): FitRefLine {
  return { spool: f ? { ...f, code: `S-00${f.productId}0` } : null, trayType: f ? f.material : "PLA", trayHex: "#123456", slotLabel: "AMS 1 slot 1", grams, ...extra };
}

describe("withMargin", () => {
  it("adds 5 %, at least 2 g", () => {
    expect(withMargin(100)).toBe(105);
    expect(withMargin(20)).toBe(22);
    expect(withMargin(1000)).toBe(1050);
    expect(withMargin(0)).toBe(2);
  });
});

describe("pickReference", () => {
  const job = (id: number, startedAt: number, outcome: "finished" | "failed" | "printing" | "unknown", gramsTotal: number | null) => ({ id, startedAt, outcome, gramsTotal });

  it("takes the newest finished print with grams, never a failed one", () => {
    const r = pickReference([job(1, 100, "finished", 140), job(2, 300, "failed", 15), job(3, 200, "finished", 150)]);
    expect(r).toEqual({ kind: "ok", job: job(3, 200, "finished", 150) });
  });

  it("skips a newer finished print without grams for an older one with grams", () => {
    expect(pickReference([job(1, 100, "finished", 140), job(2, 200, "finished", null)])).toMatchObject({ kind: "ok", job: { id: 1 } });
  });

  it("says waiting when the only finished prints have no grams yet", () => {
    expect(pickReference([job(1, 100, "finished", null), job(2, 200, "failed", 30)])).toMatchObject({ kind: "waiting", job: { id: 1 } });
  });

  it("never guesses from failed, running or unknown prints", () => {
    expect(pickReference([job(1, 100, "failed", 30), job(2, 200, "printing", null), job(3, 50, "unknown", 80)])).toEqual({ kind: "not_finished" });
    expect(pickReference([])).toEqual({ kind: "no_prints" });
  });
});

describe("buildNeeds", () => {
  it("adds up lines of the same product and keeps a line without a spool on its own", () => {
    const needs = buildNeeds(
      [line(bambuWhite, 60, { slotLabel: "AMS 1 slot 1" }), line(bambuWhite, 40, { slotLabel: "AMS 1 slot 2" }), line(overtureTeal, 20), line(null, 12, { trayType: "PETG", slotLabel: "AMS 1 slot 4" }), line(overtureTeal, 0)],
      { margin: true },
    );
    expect(needs).toHaveLength(3);
    expect(needs[0]).toMatchObject({ key: "p1", grams: 100, neededG: 105, typeLabel: "PLA", swatchName: "Jade White", slotLabels: ["AMS 1 slot 1", "AMS 1 slot 2"] });
    expect(needs[1]).toMatchObject({ key: "p4", grams: 20, neededG: 22, typeLabel: "PETG" });
    expect(needs[2]).toMatchObject({ filament: null, grams: 12, neededG: 14, typeLabel: "PETG", swatchName: "PETG, no spool", swatchHex: "#123456" });
  });

  it("uses the exact grams without the margin", () => {
    expect(buildNeeds([line(bambuWhite, 100)], { margin: false })[0].neededG).toBe(100);
  });
});

describe("matching", () => {
  it("matches type and folded color name, never a hex alone", () => {
    expect(sameTypeAndColor(bambuWhite, sunluWhite)).toBe(true);
    // PLA Matte is its own type.
    expect(sameTypeAndColor(bambuWhite, esunMatteWhite)).toBe(false);
    // Same hex, other name.
    expect(sameTypeAndColor(bambuWhite, otherWhiteHex)).toBe(false);
  });

  const needs = buildNeeds([line(bambuWhite, 100), line(overtureTeal, 40)], { margin: true });

  it("fits when the same product is loaded with enough grams", () => {
    const r = checkPrinter(needs, { id: 1, name: "P1S", slotCount: 4, loaded: [spool(bambuWhite, { remainingG: 640 }), spool(overtureTeal, { remainingG: 200 })] }, []);
    expect(r.verdict).toBe("fits");
    expect(r.needs.map((n) => [n.verdict, n.match])).toEqual([
      ["fits", "product"],
      ["fits", "product"],
    ]);
  });

  it("falls back to the same type and color from another brand (third-party first-class)", () => {
    const sunlu = spool(sunluWhite, { remainingG: 300 });
    const r = checkPrinter(needs, { id: 1, name: "P1S", slotCount: 4, loaded: [sunlu, spool(esunMatteWhite, { remainingG: 900 }), spool(otherWhiteHex, { remainingG: 900 })] }, []);
    expect(r.needs[0]).toMatchObject({ verdict: "fits", match: "type_color", spool: { id: sunlu.id } });
    expect(r.needs[1].verdict).toBe("not_loaded");
    expect(r.verdict).toBe("no");
  });

  it("prefers the product over a type + color match even with fewer grams", () => {
    const own = spool(bambuWhite, { remainingG: 50 });
    const r = checkPrinter(needs.slice(0, 1), { id: 1, name: "P1S", slotCount: 4, loaded: [spool(sunluWhite, { remainingG: 900 }), own] }, []);
    expect(r.needs[0]).toMatchObject({ verdict: "short", match: "product", spool: { id: own.id }, shortByG: 55 });
  });

  it("counts only the best spool and names the others, never adding them up", () => {
    const a = spool(bambuWhite, { remainingG: 60 });
    const b = spool(bambuWhite, { remainingG: 80 });
    const r = checkPrinter(needs.slice(0, 1), { id: 1, name: "P1S", slotCount: 4, loaded: [a, b] }, []);
    expect(r.needs[0]).toMatchObject({ verdict: "short", spool: { id: b.id }, shortByG: 25 });
    expect(r.needs[0].alsoLoaded.map((s) => s.id)).toEqual([a.id]);
  });

  it("gives a spool to one need only", () => {
    const twoWhites = buildNeeds([line(bambuWhite, 10), line(sunluWhite, 10)], { margin: false });
    const only = spool(bambuWhite, { remainingG: 900 });
    const r = checkPrinter(twoWhites, { id: 1, name: "P1S", slotCount: 4, loaded: [only] }, []);
    expect(r.needs.map((n) => n.verdict)).toEqual(["fits", "not_loaded"]);
  });

  it("ignores empty spools still sitting in a slot", () => {
    const r = checkPrinter(needs.slice(0, 1), { id: 1, name: "P1S", slotCount: 4, loaded: [spool(bambuWhite, { status: "empty", remainingG: 0 })] }, []);
    expect(r.needs[0].verdict).toBe("not_loaded");
  });

  it("says when grams left aren't known, and when a line had no spool", () => {
    const withUnknown = buildNeeds([line(bambuWhite, 10), line(null, 5)], { margin: false });
    const r = checkPrinter(withUnknown, { id: 1, name: "P1S", slotCount: 4, loaded: [spool(bambuWhite, { remainingG: null })] }, []);
    expect(r.needs.map((n) => n.verdict)).toEqual(["unknown_remaining", "unknown_filament"]);
    expect(r.verdict).toBe("unsure");
    expect(needVerdictText(r.needs[0])).toBe("Grams left not known");
  });

  it("marks a printer without slots", () => {
    expect(checkPrinter(needs, { id: 1, name: "Bench", slotCount: 0, loaded: [] }, []).verdict).toBe("no_slots");
  });

  it("orders printers: fits first", () => {
    const res = checkFit(
      needs,
      [
        { id: 1, name: "A1", slotCount: 4, loaded: [] },
        { id: 2, name: "P2S", slotCount: 4, loaded: [spool(bambuWhite), spool(overtureTeal)] },
        { id: 3, name: "Bench", slotCount: 0, loaded: [] },
      ],
      [],
    );
    expect(res.map((p) => [p.printer.name, p.verdict])).toEqual([
      ["P2S", "fits"],
      ["A1", "no"],
      ["Bench", "no_slots"],
    ]);
  });
});

describe("suggestions", () => {
  const need = buildNeeds([line(bambuWhite, 100)], { margin: true })[0];

  it("suggests the same product first: enough grams, opened before sealed, smallest that is enough", () => {
    const sealedFull = spool(bambuWhite, { status: "sealed", remainingG: 1000, locationLabel: "Shelf A" });
    const openSmall = spool(bambuWhite, { status: "open", remainingG: 200, locationLabel: "Dry box" });
    const openBig = spool(bambuWhite, { status: "open", remainingG: 700, locationLabel: "Dry box" });
    const tooLittle = spool(bambuWhite, { status: "open", remainingG: 30, locationLabel: "Shelf B" });
    const similar = spool(sunluWhite, { status: "sealed", remainingG: 1000, locationLabel: "Shelf C" });
    const s = suggestSpools(need, [similar, tooLittle, sealedFull, openBig, openSmall]);
    expect(s.map((x) => x.spool.id)).toEqual([openSmall.id, openBig.id, sealedFull.id]);
    expect(suggestionText(s[2])).toBe(`Load ${sealedFull.code} (1,000 g, Shelf A)`);
  });

  it("falls back to the same type and color, then ones that aren't enough on their own", () => {
    const similar = spool(sunluWhite, { status: "sealed", remainingG: 1000, locationLabel: null });
    const tooLittle = spool(bambuWhite, { status: "open", remainingG: 30 });
    const s = suggestSpools(need, [tooLittle, similar, spool(otherWhiteHex, { status: "sealed" }), spool(bambuWhite, { status: "ordered" }), spool(bambuWhite, { status: "open", remainingG: 0 })]);
    expect(s.map((x) => [x.spool.id, x.match, x.enough])).toEqual([
      [tooLittle.id, "product", false],
      [similar.id, "type_color", true],
    ]);
    expect(suggestionText(s[1])).toBe(`Load ${similar.code} (1,000 g, no location)`);
  });

  it("comes with short and not-loaded needs only", () => {
    const shelf = [spool(bambuWhite, { status: "sealed", remainingG: 1000 })];
    const fits = checkPrinter([need], { id: 1, name: "P1S", slotCount: 4, loaded: [spool(bambuWhite, { remainingG: 500 })] }, shelf);
    expect(fits.needs[0].suggestions).toEqual([]);
    const short = checkPrinter([need], { id: 1, name: "P1S", slotCount: 4, loaded: [spool(bambuWhite, { remainingG: 50 })] }, shelf);
    expect(short.needs[0].suggestions).toHaveLength(1);
    expect(needVerdictText(short.needs[0])).toBe("Short by 55 g");
  });
});
