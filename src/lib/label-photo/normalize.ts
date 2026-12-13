/**
 * Cleans Claude's structured output into LabelFields. Pure (no I/O).
 *
 * Values are tidied, never invented: blank strings become null, a hex must be a real "#RRGGBB",
 * barcode digits must be 8 to 14 digits, weights and diameters must be plausible. A dropped value
 * gets confidence 0, and every confidence is clamped to 0..1.
 */
import type { LabelField, LabelFields } from "./types";
import type { LabelOutput } from "./prompt";

function clamp01(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, Math.round(v * 100) / 100)) : 0;
}

function field<T extends string | number>(value: T | null, conf: unknown): LabelField<T> {
  return value === null ? { value: null, confidence: 0 } : { value, confidence: clamp01(conf) };
}

function text(v: unknown, max = 120): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  if (!t || /^(n\/?a|null|none|unknown|-+)$/i.test(t)) return null;
  return t.slice(0, max);
}

function hex(v: unknown): string | null {
  const t = text(v, 20);
  if (!t) return null;
  const m = /^#?([0-9A-Fa-f]{6})$/.exec(t);
  return m ? `#${m[1].toUpperCase()}` : null;
}

function barcodeDigits(v: unknown): string | null {
  const t = text(v, 40);
  if (!t) return null;
  const digits = t.replace(/[\s-]/g, "");
  return /^\d{8,14}$/.test(digits) ? digits : null;
}

function makerCode(v: unknown): string | null {
  const t = text(v, 40);
  return t ? t.replace(/^#/, "") : null;
}

function grams(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 50 || v > 50_000) return null;
  return Math.round(v * 10) / 10;
}

function diameter(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 1 || v > 3.5) return null;
  return Math.round(v * 100) / 100;
}

export function normalizeLabelOutput(o: LabelOutput): LabelFields {
  return {
    brand: field(text(o.brand.value), o.brand.confidence),
    line: field(text(o.line.value), o.line.confidence),
    material: field(text(o.material.value, 40), o.material.confidence),
    colorName: field(text(o.colorName.value), o.colorName.confidence),
    makerCode: field(makerCode(o.makerCode.value), o.makerCode.confidence),
    hexOnLabel: field(hex(o.hexOnLabel.value), o.hexOnLabel.confidence),
    netWeightG: field(grams(o.netWeightG.value), o.netWeightG.confidence),
    diameterMm: field(diameter(o.diameterMm.value), o.diameterMm.confidence),
    format: field(o.format.value === "spool" || o.format.value === "refill" ? o.format.value : null, o.format.confidence),
    barcode: field(barcodeDigits(o.barcode.value), o.barcode.confidence),
  };
}
