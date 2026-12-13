/**
 * Pure, client-safe helpers for hotends and build plates: labels, the spec key that groups identical
 * items (and keys the reorder rule), the nozzle type the printer reports, and the "does the printer
 * agree with what SPOOLROOM thinks is installed" check.
 */
import {
  NOZZLE_DIAMETERS,
  NOZZLE_MATERIALS,
  PLATE_TYPES,
  type AccessoryKind,
  type NozzleMaterial,
  type PlateType,
} from "@/db/schema/accessories";

export const KIND_LABEL: Readonly<Record<AccessoryKind, string>> = {
  hotend: "Hotend",
  build_plate: "Build plate",
};

export const KIND_LABEL_PLURAL: Readonly<Record<AccessoryKind, string>> = {
  hotend: "Hotends",
  build_plate: "Build plates",
};

export const NOZZLE_MATERIAL_LABEL: Readonly<Record<NozzleMaterial, string>> = {
  stainless_steel: "Stainless steel",
  hardened_steel: "Hardened steel",
  other: "Other material",
};

export const PLATE_TYPE_LABEL: Readonly<Record<PlateType, string>> = {
  textured_pei: "Textured PEI",
  smooth_pei: "Smooth PEI",
  cool_plate: "Cool plate (incl. SuperTack)",
  engineering_plate: "Engineering plate",
  other: "Other plate",
};

export interface AccessorySpec {
  kind: AccessoryKind;
  nozzleDiameterMm: number | null;
  nozzleMaterial: NozzleMaterial | null;
  plateType: PlateType | null;
}

/** "0.4" for 0.4 (one decimal is enough for the sizes in use). */
export function formatDiameter(mm: number): string {
  return Number.isInteger(mm * 10) ? mm.toFixed(1) : String(Math.round(mm * 100) / 100);
}

/** The diameter from NOZZLE_DIAMETERS closest to `mm` within 0.01 mm, else null. */
export function knownDiameter(mm: number | null | undefined): number | null {
  if (mm === null || mm === undefined || !Number.isFinite(mm)) return null;
  return NOZZLE_DIAMETERS.find((d) => Math.abs(d - mm) < 0.01) ?? null;
}

/** Groups identical items: "hotend:0.4:hardened_steel", "build_plate:textured_pei". */
export function specKey(spec: AccessorySpec): string {
  if (spec.kind === "hotend") return `hotend:${formatDiameter(spec.nozzleDiameterMm ?? 0)}:${spec.nozzleMaterial ?? "other"}`;
  return `build_plate:${spec.plateType ?? "other"}`;
}

/** "0.4 mm hardened steel hotend", "Textured PEI plate". */
export function specTitle(spec: AccessorySpec): string {
  if (spec.kind === "hotend") {
    const material = spec.nozzleMaterial ? NOZZLE_MATERIAL_LABEL[spec.nozzleMaterial].toLowerCase() : "";
    const size = spec.nozzleDiameterMm !== null ? `${formatDiameter(spec.nozzleDiameterMm)} mm` : "";
    return [size, material === "other material" ? "" : material, "hotend"].filter(Boolean).join(" ");
  }
  const plate = spec.plateType ? PLATE_TYPE_LABEL[spec.plateType] : "Build plate";
  return spec.plateType === "other" ? "Build plate (other)" : plate.replace(" (incl. SuperTack)", "");
}

export function isNozzleMaterial(v: unknown): v is NozzleMaterial {
  return typeof v === "string" && (NOZZLE_MATERIALS as readonly string[]).includes(v);
}

export function isPlateType(v: unknown): v is PlateType {
  return typeof v === "string" && (PLATE_TYPES as readonly string[]).includes(v);
}

// ---------------------------------------------------------------------------
// Nozzle type as the printer reports it
// ---------------------------------------------------------------------------

export type NozzleFlow = "standard" | "high_flow" | "tpu_high_flow";

export interface ReportedNozzleType {
  /** Mapped to SPOOLROOM's materials; null when unknown. Tungsten carbide maps to "other". */
  material: NozzleMaterial | null;
  /** Human words for what was reported ("hardened steel", "tungsten carbide"), null when unknown. */
  materialName: string | null;
  flow: NozzleFlow | null;
}

const NAMED_MATERIALS: Record<string, { material: NozzleMaterial; name: string }> = {
  stainless_steel: { material: "stainless_steel", name: "stainless steel" },
  hardened_steel: { material: "hardened_steel", name: "hardened steel" },
  tungsten_carbide: { material: "other", name: "tungsten carbide" },
  brass: { material: "other", name: "brass" },
};

/** Material digits of a nozzle type code such as "HS01" (ha-bambulab pybambu `_nozzle_type_name`). */
const CODE_MATERIALS: Record<string, string> = {
  "00": "stainless_steel",
  "01": "hardened_steel",
  "05": "tungsten_carbide",
};

/**
 * Reads the nozzle type a Bambu printer reports. Two shapes are known (sources in docs/how-it-works.md,
 * "Accessories and maintenance"):
 * - print.nozzle_type: a word, "stainless_steel" or "hardened_steel" (OpenBambuAPI mqtt.md).
 * - device.nozzle.info[].type: a code like "HS01" (newer printers, ha-bambulab): the 2nd letter
 *   is the flow ("H"/"E" high flow, "U" TPU high flow, else standard), digits 3-4 the material
 *   ("00" stainless steel, "01" hardened steel, "05" tungsten carbide).
 * Anything else is "unknown" (null), never guessed.
 */
export function parseNozzleType(raw: string | null | undefined): ReportedNozzleType {
  const unknown: ReportedNozzleType = { material: null, materialName: null, flow: null };
  if (typeof raw !== "string") return unknown;
  const s = raw.trim();
  if (s === "") return unknown;
  const word = NAMED_MATERIALS[s.toLowerCase()];
  if (word) return { material: word.material, materialName: word.name, flow: "standard" };
  const code = /^[A-Z]([A-Z])(\d{2})$/.exec(s.toUpperCase());
  if (!code) return unknown;
  const flow: NozzleFlow = code[1] === "U" ? "tpu_high_flow" : code[1] === "H" || code[1] === "E" ? "high_flow" : "standard";
  const named = CODE_MATERIALS[code[2]] ? NAMED_MATERIALS[CODE_MATERIALS[code[2]]] : undefined;
  return { material: named?.material ?? null, materialName: named?.name ?? null, flow };
}

/** "0.4 mm hardened steel", "0.4 mm (type not reported)". */
export function describeReportedNozzle(diameterMm: number | null, rawType: string | null): string {
  const t = parseNozzleType(rawType);
  const size = diameterMm !== null ? `${formatDiameter(diameterMm)} mm` : "Unknown size";
  const flow = t.flow === "high_flow" ? " high-flow" : t.flow === "tpu_high_flow" ? " TPU high-flow" : "";
  if (t.materialName) return `${size}${flow} ${t.materialName}`;
  return rawType ? `${size}${flow} (type “${rawType}”)` : `${size} (type not reported)`;
}

export interface InstalledHotendFacts {
  id: number;
  nozzleDiameterMm: number;
  nozzleMaterial: NozzleMaterial;
}

/**
 * True when the printer's report disagrees with the hotend SPOOLROOM has installed: nothing
 * installed, another diameter, or another material (only when the printer named one). A report
 * without a diameter says nothing.
 */
export function nozzleDisagrees(report: { diameterMm: number | null; material: NozzleMaterial | null }, installed: InstalledHotendFacts | null): boolean {
  if (report.diameterMm === null) return false;
  if (!installed) return true;
  if (Math.abs(report.diameterMm - installed.nozzleDiameterMm) >= 0.01) return true;
  return report.material !== null && report.material !== installed.nozzleMaterial;
}

/** What the owner answered "keep as is" to: this report with this installed hotend. */
export function nozzleSignature(report: { diameterMm: number | null; rawType: string | null }, installedId: number | null): string {
  return `${report.diameterMm === null ? "?" : formatDiameter(report.diameterMm)}|${report.rawType ?? ""}|${installedId ?? "none"}`;
}

/** True when a printer model is in `fits` (case and spacing ignored); an empty list fits everything. */
export function fitsPrinter(fits: readonly string[], printerModel: string): boolean {
  if (fits.length === 0) return true;
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");
  const model = norm(printerModel);
  return fits.some((f) => norm(f) === model);
}
