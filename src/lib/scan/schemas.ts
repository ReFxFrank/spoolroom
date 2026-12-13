/**
 * Zod input schemas for the scan services (resolve, learn / fix barcodes, receive ordered spools).
 * Pure (client-safe), shared by Server Actions, route handlers and the services, which parse again.
 * Same leniency as src/lib/inventory/schemas.ts: ids as numbers or numeric strings, dates as Date,
 * epoch ms or "YYYY-MM-DD".
 */
import { z } from "zod";
import { BARCODE_SOURCES } from "@/db/schema/inventory";
import { fields } from "@/lib/inventory/schemas";
import { MAX_SCAN_LENGTH } from "./payload";

/** Raw scanned / typed payload: trailing CR/LF from wedge scanners dropped, never blank, at most 512 chars. */
const rawCode = z.preprocess(
  (v) => (typeof v === "string" ? v.replace(/^[\r\n]+|[\r\n]+$/g, "") : v),
  z
    .string({ error: "Scan or type a code." })
    .refine((s) => s.trim().length > 0, "Scan or type a code.")
    .refine((s) => s.length <= MAX_SCAN_LENGTH, `That code is longer than ${MAX_SCAN_LENGTH} characters.`),
);

/** Decoder format name ("ean_13", "QR_CODE", "Code128"); blank means unknown (typed / wedge). */
const formatName = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? null : v),
  z.string().max(40).nullable().optional(),
);

export const scanInputSchema = z.object({
  raw: rawCode,
  format: formatName,
});
export type ScanInput = z.input<typeof scanInputSchema>;

export const LEARN_BARCODE_SOURCES = ["learned", "manual"] as const;

export const learnBarcodeSchema = z.object({
  raw: rawCode,
  format: formatName,
  productId: fields.id("Product"),
  /** "learned" when it came from a scan, "manual" when typed. */
  source: z.enum(LEARN_BARCODE_SOURCES).optional(),
  /** Re-point a code that is already saved for a different product. */
  replace: fields.bool(),
});
export type LearnBarcodeInput = z.input<typeof learnBarcodeSchema>;

export const barcodeUpdateSchema = z.object({
  productId: fields.id("Product"),
});
export type BarcodeUpdateInput = z.input<typeof barcodeUpdateSchema>;

export const barcodeListFiltersSchema = z.object({
  q: fields.optionalText(200),
  productId: fields.optionalId(),
  source: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.enum(BARCODE_SOURCES).optional(),
  ),
});
export type BarcodeListFilters = z.input<typeof barcodeListFiltersSchema>;

/** Comma-separated string or array of ids. */
function toIdList(v: unknown): unknown {
  if (typeof v === "string") return v.split(",").map((x) => x.trim()).filter(Boolean);
  if (typeof v === "number") return [v];
  return v;
}

export const receiveSpoolsSchema = z.object({
  spoolIds: z.preprocess(
    toIdList,
    z
      .array(fields.id("Spool"), { error: "Pick the spools that arrived." })
      .min(1, "Pick the spools that arrived.")
      .max(100, "Receive at most 100 spools at once."),
  ),
  receivedAt: fields.date(),
  locationId: fields.optionalId(),
});
export type ReceiveSpoolsInput = z.input<typeof receiveSpoolsSchema>;
