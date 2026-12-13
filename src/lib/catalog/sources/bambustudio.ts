import "server-only";
import { z } from "zod";
import type { CatalogRecord } from "@/lib/catalog/types";
import { BAMBU_BRAND_NAME, normalizeHex, text, WarningLog } from "./normalize";

// Parser for BambuStudio's filament color table (resources/profiles/BBL/filament/
// filaments_color_codes.json). The repository is AGPL-3.0: SPOOLROOM fetches the file at runtime
// and keeps only facts (line, filament id, 5-digit color code, English name, hex). The file itself
// is never committed or redistributed. Its hex is Bambu's marketing/store hex, not the AMS value.

export const BAMBUSTUDIO_URL =
  "https://raw.githubusercontent.com/bambulab/BambuStudio/master/resources/profiles/BBL/filament/filaments_color_codes.json";

const rowSchema = z.object({
  fila_color_code: z.unknown(),
  fila_id: z.unknown().optional(),
  fila_type: z.unknown(),
  fila_color_name: z.object({ en: z.unknown().optional() }).loose(),
  fila_color: z.array(z.unknown()).optional(),
  fila_color_type: z.unknown().optional(),
  /** Short tag color code ("W1"): the RFID tray_id_name suffix. */
  color_code: z.unknown().optional(),
});

const payloadSchema = z.object({ data: z.array(z.unknown()) }).loose();

/** fila_color_type values (Chinese in the file) -> our words. */
const COLOR_TYPES: Record<string, string> = {
  单色: "solid",
  渐变色: "gradient",
  多拼色: "multi",
};

/** Nylon line tokens folded into the PA family. Other first tokens (PLA, PETG, PET, ABS, ASA, TPU, PC, PPA, PPS, PVA) are the family. */
const FAMILY_ALIASES: Record<string, string> = { PAHT: "PA", PA6: "PA", PA12: "PA" };

/**
 * Base material of a Bambu line, from its first word: "PLA Basic" -> "PLA", "PETG-CF" -> "PETG",
 * "PAHT-CF" -> "PA", "Support for PLA/PETG" -> "Support". Never derived from the color code digits.
 */
export function bambuMaterialFromLine(line: string): string {
  const trimmed = line.trim();
  if (/^support\b/i.test(trimmed)) return "Support";
  const token = trimmed.split(/[\s-]+/)[0].toUpperCase();
  return FAMILY_ALIASES[token] ?? token;
}

/** Support/PVA lines are sold in other weights; no source here says which, so leave it unset. */
function isSupportLine(line: string): boolean {
  return /^support\b/i.test(line) || /^pva\b/i.test(line);
}

/** "TPU 75A (2.85mm)" -> 2.85. Other lines don't state a diameter in this file. */
function diameterFromLine(line: string): number | null {
  const m = /\((\d+(?:\.\d+)?)\s*mm\)/i.exec(line);
  return m ? Number(m[1]) : null;
}

export function parseBambuStudio(payload: unknown): { records: CatalogRecord[]; warnings: string[] } {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) throw new Error("BambuStudio color table: expected an object with a data array.");
  const log = new WarningLog("bambustudio");
  const records: CatalogRecord[] = [];
  const seen = new Set<string>();

  for (const raw of parsed.data.data) {
    const row = rowSchema.safeParse(raw);
    if (!row.success) {
      log.add("skipped rows that don't match the expected shape");
      continue;
    }
    const r = row.data;
    const code = typeof r.fila_color_code === "string" ? r.fila_color_code.trim() : "";
    if (!/^\d{5}$/.test(code)) {
      log.add("skipped rows without a 5-digit color code", String(r.fila_color_code));
      continue;
    }
    if (seen.has(code)) {
      log.add("skipped duplicate color codes", code);
      continue;
    }
    const line = text(r.fila_type);
    const colorName = text(r.fila_color_name.en);
    if (!line || !colorName) {
      log.add("skipped rows without a line or English color name", code);
      continue;
    }
    seen.add(code);

    const hexes: string[] = [];
    for (const h of r.fila_color ?? []) {
      const hex = normalizeHex(h);
      if (hex) hexes.push(hex);
      else log.add("dropped unreadable hex values", `${code} ${String(h)}`);
    }
    if (hexes.length === 0) log.add("colors without a hex", code);

    const filaId = typeof r.fila_id === "string" && /^GF[A-Z0-9]{2,6}$/.test(r.fila_id.trim()) ? r.fila_id.trim() : null;
    if (r.fila_id !== undefined && filaId === null) log.add("ignored unreadable filament ids", `${code} ${String(r.fila_id)}`);

    const typeWord = typeof r.fila_color_type === "string" ? r.fila_color_type.trim() : "";
    const colorType = typeWord ? (COLOR_TYPES[typeWord] ?? typeWord) : null;

    records.push({
      source: "bambustudio",
      sourceRef: code,
      brandName: BAMBU_BRAND_NAME,
      line,
      material: bambuMaterialFromLine(line),
      colorName,
      hexes,
      makerCode: code,
      bambuFilamentId: filaId,
      tagColorCode: typeof r.color_code === "string" && /^[A-Z]{1,4}\d{1,3}$/i.test(r.color_code.trim()) ? r.color_code.trim().toUpperCase() : null,
      colorType,
      diameterMm: diameterFromLine(line),
      density: null,
      nozzleTempMinC: null,
      nozzleTempMaxC: null,
      bedTempMinC: null,
      bedTempMaxC: null,
      emptySpoolWeightG: null,
      sizes: [],
      defaultNetWeightG: isSupportLine(line) ? null : 1000,
      sourceUrl: BAMBUSTUDIO_URL,
    });
  }
  if (parsed.data.data.length > 0 && records.length === 0) {
    throw new Error("BambuStudio color table: no usable rows (the file format may have changed).");
  }
  return { records, warnings: log.toArray() };
}
