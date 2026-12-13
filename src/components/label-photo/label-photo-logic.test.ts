import { describe, expect, it } from "vitest";
import type { CatalogPick } from "@/lib/catalog/types";
import type { LabelFields, LabelPhotoStatus } from "@/lib/label-photo/types";
import {
  READER_ERRORS,
  barcodeMismatch,
  capDollarsText,
  capMeter,
  catalogConfirmDefaults,
  confidenceLevel,
  draftFromFields,
  draftNumber,
  editedFields,
  formatDollars,
  formatReadCost,
  labelBambuCode,
  labelManualProductHref,
  labelPhotoBlock,
  mergePickerPrefill,
  pickerSearch,
  prefillFromDraft,
  readAnnouncement,
  resetDateText,
  sameBarcode,
  statusHeadline,
} from "./label-photo-logic";

const NONE = { value: null, confidence: 0 };

function fields(over: Partial<LabelFields> = {}): LabelFields {
  return {
    brand: { value: "Polymaker", confidence: 0.97 },
    line: { value: "PolyTerra PLA", confidence: 0.9 },
    material: { value: "PLA", confidence: 0.95 },
    colorName: { value: "Charcoal Black", confidence: 0.7 },
    makerCode: NONE,
    hexOnLabel: NONE,
    netWeightG: { value: 1000, confidence: 0.92 },
    diameterMm: { value: 1.75, confidence: 0.9 },
    format: NONE,
    barcode: NONE,
    ...over,
  };
}

const RESETS = Date.UTC(2027, 0, 1);

function status(over: Partial<LabelPhotoStatus> = {}): LabelPhotoStatus {
  return { configured: true, enabled: true, capCents: 5000, spentCents: 0, calls: 0, resetsAt: RESETS, lastError: null, ...over };
}

describe("confidenceLevel", () => {
  it("is High at 0.85 and above, Check below, Not found without a value", () => {
    expect(confidenceLevel({ value: "PLA", confidence: 0.85 })).toBe("high");
    expect(confidenceLevel({ value: "PLA", confidence: 0.99 })).toBe("high");
    expect(confidenceLevel({ value: "PLA", confidence: 0.84 })).toBe("check");
    expect(confidenceLevel({ value: "PLA", confidence: 0.5 })).toBe("check");
    // Read but unsure is still "Check", never hidden.
    expect(confidenceLevel({ value: "PLA", confidence: 0.2 })).toBe("check");
    expect(confidenceLevel({ value: null, confidence: 0.9 })).toBe("none");
    expect(confidenceLevel({ value: "  ", confidence: 0.9 })).toBe("none");
    expect(confidenceLevel({ value: 1000, confidence: Number.NaN })).toBe("check");
  });
});

describe("field draft", () => {
  it("turns null into empty text and numbers into plain text", () => {
    const d = draftFromFields(fields({ netWeightG: { value: 1000.004, confidence: 0.9 }, format: { value: "refill", confidence: 0.9 } }));
    expect(d.brand).toBe("Polymaker");
    expect(d.makerCode).toBe("");
    expect(d.netWeightG).toBe("1000");
    expect(d.diameterMm).toBe("1.75");
    expect(d.format).toBe("refill");
  });

  it("tracks which fields Robin changed", () => {
    const original = draftFromFields(fields());
    const draft = { ...original, colorName: "Charcoal Grey", brand: " Polymaker " };
    expect([...editedFields(draft, original)]).toEqual(["colorName"]);
  });

  it("parses decimals with a comma or a unit", () => {
    expect(draftNumber("1,75")).toBe(1.75);
    expect(draftNumber("2.85 mm")).toBe(2.85);
    expect(draftNumber("")).toBeNull();
    expect(draftNumber("0")).toBeNull();
    expect(draftNumber("abc")).toBeNull();
  });

  it("builds the manual prefill without inventing anything", () => {
    const draft = {
      ...draftFromFields(fields()),
      hexOnLabel: "#1a1a1a",
      barcode: "6 975337 03914 2",
      makerCode: " 10101 ",
      format: "spool",
    };
    expect(prefillFromDraft(draft)).toEqual({
      brandName: "Polymaker",
      line: "PolyTerra PLA",
      material: "PLA",
      colorName: "Charcoal Black",
      storeHex: "#1A1A1A",
      netWeightG: 1000,
      diameterMm: 1.75,
      format: "spool",
      makerCode: "10101",
      barcode: "6975337039142",
    });
    const blank = prefillFromDraft(draftFromFields(fields({ brand: NONE, netWeightG: NONE })));
    expect(blank.brandName).toBeNull();
    expect(blank.netWeightG).toBeNull();
    expect(blank.storeHex).toBeNull();
    // A hex that isn't valid is dropped, not guessed.
    expect(prefillFromDraft({ ...draftFromFields(fields()), hexOnLabel: "#12" }).storeHex).toBeNull();
  });
});

describe("catalog confirm and search", () => {
  it("opens the catalog confirm on the label's packaging and weight, else Spool and the color's default", () => {
    const d = draftFromFields(fields({ format: { value: "refill", confidence: 0.9 }, netWeightG: { value: 750, confidence: 0.9 } }));
    expect(catalogConfirmDefaults(d, { defaultNetWeightG: 1000 })).toEqual({ format: "refill", weight: "750" });
    const none = draftFromFields(fields({ netWeightG: NONE }));
    expect(catalogConfirmDefaults(none, { defaultNetWeightG: 500 })).toEqual({ format: "spool", weight: "500" });
    expect(catalogConfirmDefaults(none, { defaultNetWeightG: null })).toEqual({ format: "spool", weight: "1000" });
  });

  it("searches by a 5-digit color code first, else brand, line and color", () => {
    const bambu = draftFromFields(fields({ brand: { value: "Bambu Lab", confidence: 1 }, makerCode: { value: "10101", confidence: 0.9 } }));
    expect(pickerSearch(bambu)).toEqual({ query: "10101", brandName: "Bambu Lab" });
    expect(pickerSearch(draftFromFields(fields()))).toEqual({ query: "Polymaker PolyTerra PLA Charcoal Black", brandName: "Polymaker" });
    // No color: open on the brand's lines instead of searching.
    expect(pickerSearch(draftFromFields(fields({ colorName: NONE })))).toEqual({ query: "", brandName: "Polymaker" });
  });

  it("lets the cascade position win over the label for the manual form", () => {
    const prefill = prefillFromDraft(draftFromFields(fields()));
    const merged = mergePickerPrefill(prefill, { brandName: "Elegoo", line: null, material: "PETG" });
    expect(merged).toMatchObject({ brandName: "Elegoo", line: "PolyTerra PLA", material: "PETG", colorName: "Charcoal Black" });
  });
});

describe("labelManualProductHref", () => {
  it("prefills the quick product form and keeps returnTo", () => {
    const prefill = prefillFromDraft({ ...draftFromFields(fields()), makerCode: "10101", hexOnLabel: "#000000" });
    const url = new URL(labelManualProductHref(prefill, "/inventory/new"), "http://x.invalid");
    expect(url.pathname).toBe("/catalog/new");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      brandName: "Polymaker",
      line: "PolyTerra PLA",
      material: "PLA",
      colorName: "Charcoal Black",
      storeHex: "#000000",
      netWeightG: "1000",
      diameterMm: "1.75",
      returnTo: "/inventory/new",
    });
  });

  it("sends the color code as a Bambu code only for a Bambu Lab label", () => {
    const base = draftFromFields(fields());
    const bambu = prefillFromDraft({ ...base, brand: "Bambu Lab", makerCode: "10101" });
    expect(new URL(labelManualProductHref(bambu), "http://x.invalid").searchParams.get("bambuColorCode")).toBe("10101");
    expect(labelBambuCode(bambu)).toBe("10101");
    expect(labelBambuCode({ brandName: "Polymaker", makerCode: "10101" })).toBeNull();
    expect(labelBambuCode({ brandName: "Bambu Lab", makerCode: "A1010" })).toBeNull();
  });

  it("leaves out what wasn't read", () => {
    const empty = prefillFromDraft(draftFromFields(fields({ brand: NONE, line: NONE, material: NONE, colorName: NONE, netWeightG: NONE, diameterMm: NONE })));
    expect(labelManualProductHref(empty)).toBe("/catalog/new");
  });
});

describe("barcodeMismatch", () => {
  it("flags different digits and ignores a leading zero", () => {
    expect(barcodeMismatch("6975337039142", "6975337039159")).toBe(true);
    expect(barcodeMismatch("012345678905", "0012345678905")).toBe(false);
    expect(barcodeMismatch("", "6975337039142")).toBe(false);
    expect(barcodeMismatch("6975337039142", null)).toBe(false);
  });

  it("sameBarcode needs two real codes that agree", () => {
    expect(sameBarcode("012345678905", "0012345678905")).toBe(true);
    expect(sameBarcode("6975337039142", "6975337039159")).toBe(false);
    expect(sameBarcode("", "")).toBe(false);
    expect(sameBarcode("0000", "0")).toBe(false);
    expect(sameBarcode("6975337039142", null)).toBe(false);
  });
});

describe("read summary and cost", () => {
  it("announces fields read and matches", () => {
    expect(readAnnouncement({ fields: fields(), candidates: [] })).toBe(
      "Read 6 of 10 fields. No matches in your products or the catalog.",
    );
    expect(readAnnouncement({ fields: fields(), candidates: [{} as CatalogPick & { matchReason: string }] })).toBe(
      "Read 6 of 10 fields. 1 possible match.",
    );
  });

  it("formats the cost of one read", () => {
    expect(formatReadCost(1.2)).toBe("This read cost about 1¢");
    expect(formatReadCost(0.3)).toBe("This read cost less than 1¢");
    expect(formatReadCost(12.6)).toBe("This read cost about 13¢");
    expect(formatReadCost(120)).toBe("This read cost about $1.20");
    expect(formatReadCost(Number.NaN)).toBe("");
  });

  it("formats dollars and the cap input", () => {
    expect(formatDollars(42.4)).toBe("$0.42");
    expect(formatDollars(5000)).toBe("$50.00");
    expect(capDollarsText(5000)).toBe("50");
    expect(capDollarsText(1250)).toBe("12.50");
  });

  it("names the reset day in UTC", () => {
    expect(resetDateText(RESETS)).toBe("January 1");
    expect(resetDateText(Date.UTC(2027, 1, 1))).toBe("February 1");
  });
});

describe("labelPhotoBlock", () => {
  it("is null while the status loads and when everything is fine", () => {
    expect(labelPhotoBlock(null)).toBeNull();
    expect(labelPhotoBlock(status(), 25.6)).toBeNull();
  });

  it("explains not configured, off and over the cap, in that order", () => {
    expect(labelPhotoBlock(status({ configured: false, enabled: false }))?.code).toBe("not_configured");
    expect(labelPhotoBlock(status({ enabled: false }))?.code).toBe("disabled");
    const over = labelPhotoBlock(status({ spentCents: 4980 }), 25.6);
    expect(over).toEqual({ code: "over_cap", reason: "Monthly limit reached. Back on January 1." });
    // Exactly at the cap with the reservation still fits (the server's <= check).
    expect(labelPhotoBlock(status({ spentCents: 4974.4 }), 25.6)).toBeNull();
  });

  it("gives Settings a headline for each state", () => {
    expect(statusHeadline(status())).toMatch(/^On\./);
    expect(statusHeadline(status({ configured: false }))).toMatch(/^Not set up/);
    expect(statusHeadline(status({ enabled: false }))).toMatch(/^Off\./);
    expect(statusHeadline(status({ spentCents: 5000 }))).toBe("Monthly limit reached. Label reading is off until January 1.");
  });
});

describe("capMeter", () => {
  it("shows spend against the cap with a warning tone near it", () => {
    expect(capMeter({ capCents: 5000, spentCents: 42 })).toEqual({ pct: 1, tone: "ok", text: "$0.42 of $50.00 this month" });
    expect(capMeter({ capCents: 5000, spentCents: 4000 }).tone).toBe("low");
    expect(capMeter({ capCents: 5000, spentCents: 4600 }).tone).toBe("critical");
    expect(capMeter({ capCents: 5000, spentCents: 9000 }).pct).toBe(100);
  });
});

describe("READER_ERRORS", () => {
  it("never offers a retry for the monthly cap and points off/not set up to Settings", () => {
    expect(READER_ERRORS.over_cap.actions).toEqual(["settings"]);
    expect(READER_ERRORS.disabled.actions).toEqual(["settings"]);
    expect(READER_ERRORS.not_configured.actions).toEqual(["settings"]);
    expect(READER_ERRORS.refused.actions).toEqual(["retake"]);
    expect(READER_ERRORS.unreadable.actions).toEqual(["retake"]);
    expect(READER_ERRORS.rate_limited.actions).toEqual(["retry"]);
    // A cut-off read invites "Try again" with the same photo; the hourly limit offers no retry at all.
    expect(READER_ERRORS.cut_off.actions).toEqual(["retry", "retake"]);
    expect(READER_ERRORS.hourly_limit.actions).toEqual([]);
    expect(READER_ERRORS.api_error.actions[0]).toBe("retry");
  });
});
