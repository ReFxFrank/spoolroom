import { describe, expect, it } from "vitest";
import {
  addButtonLabel,
  addedMessage,
  catalogDetail,
  catalogHeading,
  catalogProvenance,
  placesFitInARow,
  sealedText,
  codeRange,
  continuousSavedCaption,
  defaultPackFormat,
  effectivePackFormat,
  notThisBrandGuess,
  ownedInPackaging,
  packagingHint,
  catalogRepeatScan,
  otherPackFormat,
  packagingSwitchLabel,
  hitFormat,
  initialCandidateId,
  isContinuousControls,
  isPlainClick,
  labelsHref,
  lookingUpCaption,
  offerPrefix,
  receiveButtonLabel,
  receiveCount,
  receivedMessage,
  spoolHref,
  viewHref,
} from "./flow-logic";

describe("scan flow wording", () => {
  it("labels the one primary button by quantity", () => {
    expect(addButtonLabel(1)).toBe("Add spool");
    expect(addButtonLabel(3)).toBe("Add 3 spools");
    expect(receiveButtonLabel(1)).toBe("Mark received");
    expect(receiveButtonLabel(2)).toBe("Mark 2 received");
  });

  it("names the new codes in the saved toast", () => {
    expect(codeRange([])).toBe("");
    expect(addedMessage(["S-0042"])).toBe("Added S-0042");
    expect(addedMessage(["S-0042", "S-0043", "S-0044"])).toBe("Added 3 spools (S-0042 to S-0044)");
    expect(receivedMessage(["S-0040"])).toBe("S-0040 received");
    expect(receivedMessage(["S-0040", "S-0047"])).toBe("2 spools received (S-0040, S-0047)");
  });

  it("links View to the spool or the list, and Print to exactly those spools", () => {
    expect(viewHref(["S-0042"])).toBe("/inventory/S-0042");
    expect(viewHref(["S-0042", "S-0043"])).toBe("/inventory");
    expect(labelsHref([12, 13])).toBe("/labels?ids=12,13");
    expect(spoolHref("S-0042")).toBe("/inventory/S-0042?from=label");
  });

  it("shortens long payloads in the overlay caption", () => {
    expect(lookingUpCaption("6975337123459")).toBe("Looking up 6975337123459…");
    expect(lookingUpCaption("x".repeat(80))).toHaveLength("Looking up ".length + 32 + 1);
    expect(continuousSavedCaption("Added S-0042", "Bambu Lab PLA Basic Jade White")).toBe("Added S-0042 · Bambu Lab PLA Basic Jade White");
    expect(continuousSavedCaption("Added S-0042", null)).toBe("Added S-0042");
  });
});

describe("scan flow decisions", () => {
  it("never marks more spools received than are on order", () => {
    expect(receiveCount(3, 1)).toBe(1);
    expect(receiveCount(3, 5)).toBe(3);
    expect(receiveCount(2, 0)).toBe(1);
    expect(receiveCount(0, 4)).toBe(0);
  });

  it("hands only plain primary clicks to the scanner", () => {
    const base = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
    expect(isPlainClick(base)).toBe(true);
    expect(isPlainClick({ ...base, metaKey: true })).toBe(false);
    expect(isPlainClick({ ...base, ctrlKey: true })).toBe(false);
    expect(isPlainClick({ ...base, shiftKey: true })).toBe(false);
    expect(isPlainClick({ ...base, button: 1 })).toBe(false);
  });

  it("treats the overlay as single-scan unless the controls say continuous", () => {
    expect(isContinuousControls({ isOpen: true })).toBe(false);
    expect(isContinuousControls({ continuous: false })).toBe(false);
    expect(isContinuousControls({ continuous: true })).toBe(true);
  });

  it("sends no format for typed and wedge input", () => {
    expect(hitFormat("Unknown")).toBeNull();
    expect(hitFormat("")).toBeNull();
    expect(hitFormat(undefined)).toBeNull();
    expect(hitFormat("EAN13")).toBe("EAN13");
  });
});

describe("catalog matches", () => {
  it("says where the match comes from", () => {
    expect(catalogProvenance({ gtinSource: "ofd", source: "ofd" })).toBe("From Open Filament Database. Check it matches the box.");
    expect(catalogProvenance({ gtinSource: "ofd", source: "bambustudio" })).toBe(
      "From Open Filament Database (color from Bambu Lab's color table). Check it matches the box.",
    );
  });

  it("describes a catalog color", () => {
    const c = { brandName: "Testbrand", line: "Testline PLA", material: "PLA", makerCode: "12345", diameterMm: 1.75 };
    expect(catalogHeading(c)).toBe("Testbrand Testline PLA");
    expect(catalogHeading({ ...c, line: null })).toBe("Testbrand PLA");
    expect(catalogDetail(c, 1000, "spool")).toBe("PLA · 1 kg · Code 12345");
    expect(catalogDetail({ ...c, line: null, makerCode: null, diameterMm: 2.85 }, 750, "refill")).toBe("750 g · refill · 2.85 mm");
  });

  it("uses the GTIN's packaging, else Robin's pick, else spool; preselects a single match", () => {
    expect(effectivePackFormat("refill", "spool")).toBe("refill");
    expect(effectivePackFormat(null, "refill")).toBe("refill");
    expect(effectivePackFormat(null, undefined)).toBe("spool");
    expect(initialCandidateId([{ catalogItemId: 4 }])).toBe(4);
    expect(initialCandidateId([{ catalogItemId: 4 }, { catalogItemId: 5 }])).toBeNull();
  });

  it("offers a prefix only for a chosen, non-Bambu brand the prefixes didn't already guess", () => {
    expect(offerPrefix("4012345", "Testbrand", null)).toBe(true);
    expect(offerPrefix("4012345", "Testbrand", " testbrand ")).toBe(false);
    expect(offerPrefix("4012345", "Testbrand", "Other")).toBe(true);
    expect(offerPrefix("4012345", "bambu  lab", null)).toBe(false);
    expect(offerPrefix(null, "Testbrand", null)).toBe(false);
    expect(offerPrefix("4012345", "  ", null)).toBe(false);
  });
});

describe("catalog sheet packaging helpers", () => {
  const refillOnly = { spool: null, refill: { archived: false } };
  it("defaultPackFormat: the GTIN wins, else Refill only when Robin has just the refill", () => {
    expect(defaultPackFormat(null)).toBe("spool");
    expect(defaultPackFormat({ format: "refill" })).toBe("refill");
    expect(defaultPackFormat({ format: null })).toBe("spool");
    expect(defaultPackFormat({ format: null, owned: refillOnly })).toBe("refill");
    expect(defaultPackFormat({ format: null, owned: { spool: { archived: false }, refill: { archived: false } } })).toBe("spool");
  });

  it("ownedInPackaging: 'In your catalog' only for the selected packaging", () => {
    expect(ownedInPackaging({ inCatalog: true, owned: refillOnly }, "spool")).toBe(false);
    expect(ownedInPackaging({ inCatalog: true, owned: refillOnly }, "refill")).toBe(true);
    expect(ownedInPackaging({ inCatalog: true }, "spool")).toBe(true);
    expect(ownedInPackaging({ inCatalog: false, owned: { spool: { archived: true }, refill: null } }, "spool")).toBe(false);
  });

  it("notThisBrandGuess: the brand only when every match agrees", () => {
    expect(notThisBrandGuess([{ brandName: "Testbrand" }, { brandName: "testbrand" }])).toEqual({ id: null, name: "Testbrand" });
    expect(notThisBrandGuess([{ brandName: "Testbrand" }, { brandName: "E2E Rebadge Co" }])).toBeNull();
    expect(notThisBrandGuess([])).toBeNull();
  });

  it("packagingHint: an unknown packaging is saved with the choice; a spool/refill clash asks every time", () => {
    expect(packagingHint({})).toMatch(/doesn't say.*saved with it/);
    expect(packagingHint({ formatConflict: false })).toBe(packagingHint({}));
    expect(packagingHint({ formatConflict: true })).toMatch(/both a spool and a refill.*every time/);
    expect(packagingHint({ formatConflict: true, markedBoth: true })).toMatch(/^You marked this barcode as on both.*every time/);
    // Receive a delivery gives every box of such a code its own line.
    expect(packagingHint({ formatConflict: true }, "receive")).toMatch(/listed for both.*own line/);
    expect(packagingHint({ formatConflict: true }, "receive")).not.toMatch(/asks every time/);
    expect(packagingHint({}, "receive")).toBe(packagingHint({}));
  });

  it("a repeat scan of an open catalog sheet asks only for a code on both packagings", () => {
    expect(catalogRepeatScan([{ format: "spool" }])).toBe("bump");
    expect(catalogRepeatScan([{ format: null }])).toBe("bump");
    expect(catalogRepeatScan([{ format: null, formatConflict: false }])).toBe("bump");
    expect(catalogRepeatScan([{ format: "spool" }, { format: null, formatConflict: true }])).toBe("ask");
  });

  it("packaging switch label", () => {
    expect(otherPackFormat("spool")).toBe("refill");
    expect(otherPackFormat("refill")).toBe("spool");
    expect(packagingSwitchLabel("spool")).toBe("It's a refill, not a spool");
    expect(packagingSwitchLabel("refill")).toBe("It's a spool, not a refill");
  });
});

describe("the confirm sheet's small texts", () => {
  it("says what is sealed on the shelf, and nothing when there is nothing", () => {
    expect(sealedText(2)).toBe("You have 2 sealed");
    expect(sealedText(0)).toBeNull();
    expect(sealedText(undefined)).toBeNull();
  });

  it("shows places at once only when they fit", () => {
    expect(placesFitInARow(["Shelf A", "Dry box"])).toBe(true);
    expect(placesFitInARow([])).toBe(false);
    expect(placesFitInARow(["Shelf A", "Shelf B", "Dry box"])).toBe(false);
    expect(placesFitInARow(["Garage › Dry box 2"])).toBe(false);
  });
});
