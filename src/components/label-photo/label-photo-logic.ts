/**
 * Pure logic for the label photo UI (Phase 4): confidence badges, the editable field draft, what
 * a confirmed read hands to the host screen, error copy, the cap meter and the photo button's
 * disabled reason. No React, no directive: client-safe and unit tested (label-photo-logic.test.ts).
 */
import { defaultWeightText, parseNetWeight, type CatalogColorPick } from "@/components/catalog-picker/catalog-picker-logic";
import { normalizeHexInput } from "@/components/forms/hex";
import type { PillTone } from "@/components/ui/status-pill";
import type { CatalogFormat, CatalogPick, CatalogSelection } from "@/lib/catalog/types";
import { worstCaseReservationCents } from "@/lib/label-photo/cost";
import {
  LABEL_FIELD_NAMES,
  type LabelField,
  type LabelFieldName,
  type LabelFields,
  type LabelPhotoErrorCode,
  type LabelPhotoStatus,
  type LabelReadResult,
} from "@/lib/label-photo/types";

// ---------------------------------------------------------------------------
// Confidence
// ---------------------------------------------------------------------------

export const CONFIDENCE_HIGH = 0.85;
export const CONFIDENCE_CHECK = 0.5;

/** high: >= 0.85; check: anything lower that was read; none: not printed or not legible. */
export type ConfidenceLevel = "high" | "check" | "none";

export function confidenceLevel(field: Pick<LabelField, "value" | "confidence">): ConfidenceLevel {
  if (field.value === null || (typeof field.value === "string" && field.value.trim() === "")) return "none";
  const c = Number.isFinite(field.confidence) ? field.confidence : 0;
  return c >= CONFIDENCE_HIGH ? "high" : "check";
}

export const CONFIDENCE_LABEL: Readonly<Record<ConfidenceLevel, string>> = {
  high: "High",
  check: "Check",
  none: "Not found",
};

export const CONFIDENCE_TONE: Readonly<Record<ConfidenceLevel, PillTone>> = {
  high: "green",
  check: "amber",
  none: "muted",
};

// ---------------------------------------------------------------------------
// Field draft (what the owner edits)
// ---------------------------------------------------------------------------

export const FIELD_LABELS: Readonly<Record<LabelFieldName, string>> = {
  brand: "Brand",
  line: "Line",
  material: "Material",
  colorName: "Color name",
  makerCode: "Color code",
  hexOnLabel: "Hex on the label",
  netWeightG: "Net weight",
  diameterMm: "Diameter",
  format: "Spool or refill",
  barcode: "Barcode digits",
};

/** Every field as the text in its input. "" = not printed / not read. */
export type LabelDraft = Record<LabelFieldName, string>;

function numberText(n: number): string {
  return String(Math.round(n * 100) / 100);
}

export function draftFromFields(fields: LabelFields): LabelDraft {
  const out = {} as LabelDraft;
  for (const name of LABEL_FIELD_NAMES) {
    const v = fields[name]?.value ?? null;
    out[name] = v === null ? "" : typeof v === "number" ? (Number.isFinite(v) ? numberText(v) : "") : String(v).trim();
  }
  return out;
}

/** Fields whose text differs from what was read. */
export function editedFields(draft: LabelDraft, original: LabelDraft): Set<LabelFieldName> {
  const out = new Set<LabelFieldName>();
  for (const name of LABEL_FIELD_NAMES) if (draft[name].trim() !== original[name].trim()) out.add(name);
  return out;
}

function text(v: string): string | null {
  const t = v.trim().replace(/\s+/g, " ");
  return t ? t : null;
}

/** A positive decimal ("1000", "1,75", "1.75 mm") or null. */
export function draftNumber(v: string): number | null {
  const m = /^\s*(\d+(?:[.,]\d+)?)/.exec(v);
  if (!m) return null;
  const n = Number(m[1].replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function draftFormat(v: string): CatalogFormat | null {
  return v === "spool" || v === "refill" ? v : null;
}

/** What a manual product form is prefilled with, from the (edited) fields. */
export interface LabelProductPrefill {
  brandName: string | null;
  line: string | null;
  material: string | null;
  colorName: string | null;
  /** Only a hex printed on the label, "#RRGGBB". */
  storeHex: string | null;
  netWeightG: number | null;
  diameterMm: number | null;
  format: CatalogFormat | null;
  makerCode: string | null;
  /** Digits only. */
  barcode: string | null;
}

export function prefillFromDraft(draft: LabelDraft): LabelProductPrefill {
  const weight = parseNetWeight(draft.netWeightG);
  const barcode = draft.barcode.replace(/\D/g, "");
  return {
    brandName: text(draft.brand),
    line: text(draft.line),
    material: text(draft.material),
    colorName: text(draft.colorName),
    storeHex: normalizeHexInput(draft.hexOnLabel),
    netWeightG: weight,
    diameterMm: draftNumber(draft.diameterMm),
    format: draftFormat(draft.format),
    makerCode: text(draft.makerCode),
    barcode: barcode ? barcode : null,
  };
}

/** Packaging and weight the catalog confirm step opens with: the label's, else Spool and the color's default. */
export function catalogConfirmDefaults(
  draft: LabelDraft,
  pick: Pick<CatalogColorPick, "defaultNetWeightG">,
): { format: CatalogFormat; weight: string } {
  const weight = parseNetWeight(draft.netWeightG);
  return {
    format: draftFormat(draft.format) ?? "spool",
    weight: weight !== null ? String(weight) : defaultWeightText(pick),
  };
}

/** What the in-sheet catalog search starts with: the color code, else brand + line + color. */
export function pickerSearch(draft: LabelDraft): { query: string; brandName: string | null } {
  const brandName = text(draft.brand);
  const code = text(draft.makerCode);
  if (code && /^\d{5}$/.test(code)) return { query: code, brandName };
  const color = text(draft.colorName);
  if (!color) return { query: "", brandName };
  return { query: [brandName, text(draft.line), color].filter(Boolean).join(" "), brandName };
}

/** The picker's manual prefill (where the owner was in the cascade) wins over the label's. */
export function mergePickerPrefill(
  prefill: LabelProductPrefill,
  picker: { brandName: string | null; line: string | null; material: string | null },
): LabelProductPrefill {
  return {
    ...prefill,
    brandName: picker.brandName ?? prefill.brandName,
    line: picker.line ?? prefill.line,
    material: picker.material ?? prefill.material,
  };
}

/**
 * What a confirmed read hands to the host screen. Nothing has been saved, except a catalog color
 * turned into the owner's product when the reader was asked to (`materialize`), exactly as the
 * catalog picker does.
 */
export type LabelConfirmed =
  | {
      kind: "pick";
      selection: CatalogSelection;
      pick: CatalogPick;
      /** The owner's product: set for a product pick, and for a catalog color the reader materialized. */
      productId: number | null;
      prefill: LabelProductPrefill;
    }
  | { kind: "manual"; prefill: LabelProductPrefill };

/**
 * The label's color code as a Bambu color code: only 5 digits on a Bambu Lab label. Another
 * brand's article number never lands in the Bambu-only field.
 */
export function labelBambuCode(prefill: Pick<LabelProductPrefill, "brandName" | "makerCode">): string | null {
  const code = prefill.makerCode?.trim() ?? "";
  if (!/^\d{5}$/.test(code)) return null;
  return /bambu/i.test(prefill.brandName ?? "") ? code : null;
}

/**
 * The new product form (/catalog/new) prefilled from the label: brand, line, material, color
 * name, printed hex, net weight, diameter, spool/refill and (Bambu Lab only) the color code. The
 * page validates every value again (newProductFormValues).
 */
export function labelManualProductHref(prefill: LabelProductPrefill, returnTo?: string | null): string {
  const params = new URLSearchParams();
  const set = (key: string, v: string | number | null) => {
    if (v !== null && v !== "") params.set(key, String(v));
  };
  set("brandName", prefill.brandName);
  set("line", prefill.line);
  set("material", prefill.material);
  set("colorName", prefill.colorName);
  set("storeHex", prefill.storeHex);
  set("netWeightG", prefill.netWeightG);
  set("diameterMm", prefill.diameterMm);
  set("format", prefill.format);
  set("bambuColorCode", labelBambuCode(prefill));
  if (returnTo) params.set("returnTo", returnTo);
  const qs = params.toString();
  return qs ? `/catalog/new?${qs}` : "/catalog/new";
}

/**
 * The label shows barcode digits that aren't the code that was scanned (another box in the
 * photo, or a misread). Leading zeros are ignored (UPC-A 12 digits vs EAN-13 with a leading 0).
 */
export function barcodeMismatch(labelDigits: string | null | undefined, scannedCode: string | null | undefined): boolean {
  const a = barcodeDigits(labelDigits);
  const b = barcodeDigits(scannedCode);
  return a.length >= 8 && b.length >= 8 && a !== b;
}

/** Both are barcodes (8+ digits) and the same number, leading zeros ignored. */
export function sameBarcode(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = barcodeDigits(a);
  return x.length >= 8 && x === barcodeDigits(b);
}

function barcodeDigits(v: string | null | undefined): string {
  return (v ?? "").replace(/\D/g, "").replace(/^0+/, "");
}

// ---------------------------------------------------------------------------
// Read summary and cost
// ---------------------------------------------------------------------------

/** "Read 7 of 10 fields. 3 possible matches." (announced politely when the read finishes). */
export function readAnnouncement(result: Pick<LabelReadResult, "fields" | "candidates">): string {
  const read = LABEL_FIELD_NAMES.filter((n) => confidenceLevel(result.fields[n]) !== "none").length;
  const n = result.candidates.length;
  const matches = n === 0 ? "No matches in your products or the catalog." : n === 1 ? "1 possible match." : `${n} possible matches.`;
  return `Read ${read} of ${LABEL_FIELD_NAMES.length} fields. ${matches}`;
}

/** "This read cost about 1¢" / "less than 1¢" / "about $1.20". Empty for an unknown cost. */
export function formatReadCost(cents: number | null | undefined): string {
  if (typeof cents !== "number" || !Number.isFinite(cents) || cents < 0) return "";
  if (cents < 0.5) return "This read cost less than 1¢";
  if (cents < 99.5) return `This read cost about ${Math.round(cents)}¢`;
  return `This read cost about ${formatDollars(cents)}`;
}

/** "$0.42", "$50.00". */
export function formatDollars(cents: number): string {
  const c = Number.isFinite(cents) ? Math.max(0, cents) : 0;
  return `$${(Math.round(c) / 100).toFixed(2)}`;
}

/** Cap in the settings input: "50", "12.5". */
export function capDollarsText(capCents: number): string {
  const d = Math.round(capCents) / 100;
  return Number.isInteger(d) ? String(d) : d.toFixed(2);
}

const resetFormat = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** "January 1": the month resets at 00:00 UTC on the 1st (formatted in UTC so it never shows the 31st). */
export function resetDateText(resetsAt: number): string {
  return Number.isFinite(resetsAt) ? resetFormat.format(new Date(resetsAt)) : "the 1st";
}

// ---------------------------------------------------------------------------
// Status: the button's disabled reason, the Settings meter
// ---------------------------------------------------------------------------

export interface LabelPhotoBlock {
  code: "not_configured" | "disabled" | "over_cap";
  /** Short reason shown under the disabled button. */
  reason: string;
}

/**
 * Why the photo button is disabled, or null. Over cap mirrors the server's check: month-to-date
 * plus one read's worst case must fit under the cap (the server decides; this only explains).
 */
export function labelPhotoBlock(
  status: Pick<LabelPhotoStatus, "configured" | "enabled" | "capCents" | "spentCents" | "resetsAt"> | null,
  reservationCents: number = worstCaseReservationCents(),
): LabelPhotoBlock | null {
  if (!status) return null;
  if (!status.configured) return { code: "not_configured", reason: "Label reading isn't set up yet." };
  if (!status.enabled) return { code: "disabled", reason: "Label reading is turned off." };
  if (status.spentCents + reservationCents > status.capCents) {
    return { code: "over_cap", reason: `Monthly limit reached. Back on ${resetDateText(status.resetsAt)}.` };
  }
  return null;
}

export interface CapMeter {
  /** 0..100, rounded. */
  pct: number;
  tone: "ok" | "low" | "critical";
  /** "$0.42 of $50.00 this month" */
  text: string;
}

export function capMeter(status: Pick<LabelPhotoStatus, "capCents" | "spentCents">): CapMeter {
  const cap = status.capCents > 0 ? status.capCents : 0;
  const pct = cap > 0 ? Math.min(100, Math.max(0, Math.round((status.spentCents / cap) * 100))) : 100;
  return {
    pct,
    tone: pct >= 90 ? "critical" : pct >= 75 ? "low" : "ok",
    text: `${formatDollars(status.spentCents)} of ${formatDollars(cap)} this month`,
  };
}

/** One line for Settings: what state label reading is in. */
export function statusHeadline(status: LabelPhotoStatus): string {
  const block = labelPhotoBlock(status);
  if (!block) return "On. Take a photo of a box or spool label to read it.";
  if (block.code === "not_configured") return "Not set up. The server has no Anthropic API key.";
  if (block.code === "disabled") return "Off. The photo buttons stay visible but can't be used.";
  return `Monthly limit reached. Label reading is off until ${resetDateText(status.resetsAt)}.`;
}

export function callsText(calls: number): string {
  return calls === 1 ? "1 read" : `${calls} reads`;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Server codes plus two the browser produces: the photo can't be opened, or the server can't be reached. */
export type ReaderErrorCode = LabelPhotoErrorCode | "decode" | "network";

export type ReaderErrorAction = "retake" | "retry" | "settings";

export interface ReaderErrorView {
  title: string;
  /** Used when the server sent no message (browser-side errors). */
  fallback: string;
  /** In order of usefulness; the first is the primary button. */
  actions: readonly ReaderErrorAction[];
}

export const READER_ERRORS: Readonly<Record<ReaderErrorCode, ReaderErrorView>> = {
  not_configured: {
    title: "Label reading isn't set up",
    fallback: "Add an Anthropic API key on the server, then try again.",
    actions: ["settings"],
  },
  disabled: { title: "Label reading is off", fallback: "Turn it on in Settings.", actions: ["settings"] },
  // No retry: the cap is hard until the 1st.
  over_cap: { title: "Monthly limit reached", fallback: "Label reading is off until the 1st.", actions: ["settings"] },
  too_large: { title: "That photo is too big", fallback: "Choose a smaller photo.", actions: ["retake"] },
  bad_image: { title: "Can't use that file", fallback: "Take a photo, or choose a JPEG, PNG or WebP image.", actions: ["retake"] },
  refused: { title: "Couldn't read this label", fallback: "Try another photo.", actions: ["retake"] },
  unreadable: {
    title: "Couldn't read this label",
    fallback: "Try another photo: closer, flat and in good light.",
    actions: ["retake"],
  },
  // The same photo may finish on a second try (the server's message says "Try again").
  cut_off: {
    title: "Couldn't read this label",
    fallback: "Couldn't finish reading this label. Try again, or a photo of just the label.",
    actions: ["retry", "retake"],
  },
  // Anthropic's rate limit or a read still running: a retry shortly works.
  rate_limited: { title: "Wait a moment", fallback: "Too many reads right now. Try again shortly.", actions: ["retry"] },
  // No retry: every tap would fail the same way until the hour has passed.
  hourly_limit: { title: "That's enough reads for this hour", fallback: "Try again in an hour.", actions: [] },
  api_error: { title: "Something went wrong", fallback: "The label couldn't be read this time. Try again.", actions: ["retry", "retake"] },
  decode: {
    title: "Couldn't open that photo",
    fallback: "Take the photo again, or choose a JPEG or PNG.",
    actions: ["retake"],
  },
  network: {
    title: "Couldn't reach SPOOLROOM",
    fallback: "Check the connection and try again. Nothing was saved.",
    actions: ["retry", "retake"],
  },
};

/** The photo button's phases, driven by LabelPhotoButton and shown by LabelReviewSheet. */
export type ReaderPhase =
  | { kind: "idle" }
  | { kind: "preparing" }
  | { kind: "reading"; thumbUrl: string }
  | { kind: "error"; thumbUrl: string | null; code: ReaderErrorCode; message: string; resetsAt?: number | null }
  | { kind: "review"; thumbUrl: string; result: LabelReadResult; readId: number };

/** Where the disabled reasons and error actions send the owner. */
export const LABEL_PHOTO_SETTINGS_HREF = "/settings#settings-label-photos";
