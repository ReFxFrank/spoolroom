/**
 * Barcode learning for receiving sessions: a thin mapping onto the scan domain's
 * `tryLearnBarcode` (src/lib/scan/barcodes.ts), which owns normalization (UPC-A / EAN-13 / GTIN
 * folding), spool-label and URL rejection, and the learned / confirmed rules. Receiving uses the
 * "try" variant so one code never fails a whole unboxing: a code already saved for another product
 * comes back as a conflict (mapping left alone; the owner fixes it in Settings) and an unlearnable
 * payload (spool label, URL, prose) as skipped. Codes are never re-pointed from here.
 */
import "server-only";
import type { BarcodeSymbology } from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";
import { learnableCode, tryLearnBarcode } from "@/lib/scan/barcodes";

export interface LearnBarcodeForReceivingInput {
  /** The decoded payload as scanned or typed. */
  raw: string;
  /** Decoder format ("ean_13", "upc_a", "code_128", "qr_code", ...); blank/null for typed or wedge input. */
  format?: string | null;
  productId: number;
  /**
   * The code came with a catalog GTIN match that the owner saved: a new row is stored as "seeded" and
   * verified (see tryLearnBarcode's seeded option). Default false: "learned".
   */
  seeded?: boolean;
}

export type LearnOutcome = "learned" | "confirmed" | "conflict" | "skipped";

export interface LearnedBarcode {
  /** Stored (canonical) code; for a skipped payload, the trimmed input. */
  code: string;
  symbology: BarcodeSymbology;
  productId: number;
  outcome: LearnOutcome;
  barcodeId?: number;
  /** The product the code already points at (conflict). */
  existingProductId?: number;
  /** Readable reason for a conflict or a skip. */
  message?: string;
}

function canonical(raw: string, format: string | null | undefined): { code: string; symbology: BarcodeSymbology } {
  try {
    const c = learnableCode(raw, format);
    return { code: c.code, symbology: c.storedSymbology };
  } catch {
    return { code: raw.trim(), symbology: "other" };
  }
}

export function learnBarcodeForReceiving(
  db: DbLike,
  input: LearnBarcodeForReceivingInput,
  now: Date = new Date(),
): LearnedBarcode {
  const r = tryLearnBarcode(
    db,
    { raw: input.raw, format: input.format ?? null, productId: input.productId, source: "learned" },
    now,
    { seeded: input.seeded === true },
  );
  switch (r.outcome) {
    case "learned":
    case "confirmed":
    case "replaced":
      return {
        code: r.barcode.code,
        symbology: r.barcode.symbology,
        productId: input.productId,
        outcome: r.outcome === "replaced" ? "learned" : r.outcome,
        barcodeId: r.barcode.id,
      };
    case "conflict":
      return {
        ...canonical(input.raw, input.format),
        productId: input.productId,
        outcome: "conflict",
        barcodeId: r.barcodeId,
        existingProductId: r.existingProductId,
        message: r.message,
      };
    case "skipped":
      return { ...canonical(input.raw, input.format), productId: input.productId, outcome: "skipped", message: r.message };
  }
}
