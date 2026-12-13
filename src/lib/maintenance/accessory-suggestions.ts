/**
 * SPOOLROOM's suggested upkeep jobs for hotends and build plates (pure, client-safe).
 *
 * Every interval in print hours here is SPOOLROOM's own default. Bambu Lab's wiki describes the
 * care steps below but states no hour intervals for them: its hotend page counts spools ("clean the
 * nozzle every 5 spools"; 2 for carbon fiber) or says "when worn"; its plate pages say "periodically"
 * or "when the coating is worn". So `sourceUrl` is where the care STEP is described, never the number
 * of hours, and the screens say "SPOOLROOM suggests", not "Bambu says". Suggestions are offered, never
 * created on their own: the owner accepts (optionally with other hours) or dismisses. See docs/how-it-works.md,
 * "Suggested upkeep for hotends and plates", for the full list and what was left out.
 *
 * Counting uses the item's own print hours (only while installed), so moving a plate to another
 * printer keeps its hours.
 */
import type { AccessoryKind, NozzleMaterial, PlateType } from "@/db/schema/accessories";

export interface AccessorySuggestion {
  /** Stored as maintenance_tasks.suggestion_key, prefixed so it can't clash with a printer key. */
  key: string;
  title: string;
  /** SPOOLROOM's default, in print hours of this item. */
  intervalHours: number;
  notes: string;
  /** Where the care step is described (maker's page), or null when it is SPOOLROOM's own idea. */
  sourceUrl: string | null;
  sourceLabel: string | null;
  kind: AccessoryKind;
  /** Plate types it applies to (build plates only); omitted = every plate. */
  plateTypes?: readonly PlateType[];
  /** Only for items picked from these catalog lines (accessories.catalog_ref matches). */
  onlyCatalogRef?: RegExp;
  /** Not for items picked from these catalog lines (they have their own maker's step). */
  notCatalogRef?: RegExp;
}

/** BIQU CryoGrip plates (every line and color in the plate catalog). */
const CRYOGRIP_REF = /^biqu:.*cryogrip/;

const BAMBU_A1_MAINTENANCE = "https://wiki.bambulab.com/en/a1/maintenance/basic-maintenance";
const BAMBU_P1_MAINTENANCE = "https://wiki.bambulab.com/en/p1/maintenance/p1p-maintenance";
const BAMBU_PEI_CLEAN = "https://wiki.bambulab.com/en/filament-acc/acc/pei-plate-clean-guide";
const BAMBU_TEXTURED_TROUBLE = "https://wiki.bambulab.com/en/general/textured-PEI-plate-not-working-as-expected";
const BAMBU_SMOOTH_TROUBLE = "https://wiki.bambulab.com/en/general/high-temperature-plate-not-working-as-expected";
// Read 2026-12-13 in a browser (the plain fetch got HTTP 429): "A simple wipe with water, soap, or
// alcohol restores full adhesion." No interval on the page.
const BIQU_CRYOGRIP = "https://biqu.equipment/products/biqu-panda-buildplate-cryogrip-pro";

export const ACCESSORY_SUGGESTIONS: readonly AccessorySuggestion[] = [
  {
    key: "acc:clean_nozzle",
    title: "Clean the nozzle",
    intervalHours: 80,
    notes: "Bambu's guide counts spools (about every 5 spools of PLA/PETG, every 2 of carbon fiber); the hours are SPOOLROOM's rough stand-in.",
    sourceUrl: BAMBU_A1_MAINTENANCE,
    sourceLabel: "Bambu Lab wiki: A1 maintenance (nozzle)",
    kind: "hotend",
  },
  {
    key: "acc:check_nozzle_wear",
    title: "Check the nozzle for wear and leaks",
    intervalHours: 250,
    notes: "Bambu says to replace the hotend when the nozzle is clearly worn, leaks, and cleaning does not help. It gives no hours.",
    sourceUrl: BAMBU_P1_MAINTENANCE,
    sourceLabel: "Bambu Lab wiki: P1 series maintenance (nozzle)",
    kind: "hotend",
  },
  {
    key: "acc:wash_plate",
    title: "Wash the plate with dish soap",
    intervalHours: 50,
    notes: "Warm water and dish soap without oils or moisturizers, rinse, dry; not alcohol or acetone. Bambu says \"periodically\" and gives no hours.",
    sourceUrl: BAMBU_PEI_CLEAN,
    sourceLabel: "Bambu Lab wiki: Textured PEI plate cleaning guide",
    kind: "build_plate",
    plateTypes: ["textured_pei", "smooth_pei"],
  },
  {
    key: "acc:clean_plate_other",
    title: "Clean the plate",
    intervalHours: 50,
    notes: "Follow the plate maker's care instructions; SPOOLROOM found none with an interval, so this is only a reminder.",
    sourceUrl: null,
    sourceLabel: null,
    kind: "build_plate",
    plateTypes: ["cool_plate", "engineering_plate", "other"],
    notCatalogRef: CRYOGRIP_REF,
  },
  {
    key: "acc:wipe_cryogrip",
    title: "Wipe the plate with water, soap or alcohol",
    intervalHours: 50,
    notes: "BIQU says a simple wipe with water, soap or alcohol restores full adhesion. It gives no hours.",
    sourceUrl: BIQU_CRYOGRIP,
    sourceLabel: "BIQU: Panda BuildPlate CryoGrip Pro product page",
    kind: "build_plate",
    onlyCatalogRef: CRYOGRIP_REF,
  },
  {
    key: "acc:reapply_glue",
    title: "Re-apply glue stick",
    intervalHours: 20,
    notes: "Bambu says filaments other than PLA need glue on the smooth/high-temperature plate and to clean off old glue periodically. It gives no hours.",
    sourceUrl: BAMBU_SMOOTH_TROUBLE,
    sourceLabel: "Bambu Lab wiki: High-temperature / smooth PEI plate guide",
    kind: "build_plate",
    plateTypes: ["smooth_pei"],
  },
  {
    key: "acc:check_plate_wear_textured",
    title: "Check the plate for coating wear",
    intervalHours: 200,
    notes: "Bambu says: if coating wear is inside the printing area, switch to the other side or a new plate. It gives no hours.",
    sourceUrl: BAMBU_TEXTURED_TROUBLE,
    sourceLabel: "Bambu Lab wiki: Textured PEI plate troubleshooting",
    kind: "build_plate",
    plateTypes: ["textured_pei"],
  },
  {
    key: "acc:check_plate_wear_smooth",
    title: "Check the plate for scratches or bubbles",
    intervalHours: 200,
    notes: "Bambu says damaged or bubbled sheets are replaced. It gives no hours.",
    sourceUrl: BAMBU_SMOOTH_TROUBLE,
    sourceLabel: "Bambu Lab wiki: High-temperature / smooth PEI plate guide",
    kind: "build_plate",
    plateTypes: ["smooth_pei"],
  },
];

export const ACCESSORY_SUGGESTION_DISCLAIMER =
  "SPOOLROOM suggests these hours, not Bambu Lab or the plate's maker. Their guides describe the care but give no hours. Counts this item's own print hours.";

export function suggestionsFor(item: {
  kind: AccessoryKind;
  plateType: PlateType | null;
  nozzleMaterial?: NozzleMaterial | null;
  catalogRef?: string | null;
}): AccessorySuggestion[] {
  const ref = item.catalogRef ?? "";
  return ACCESSORY_SUGGESTIONS.filter(
    (s) =>
      s.kind === item.kind &&
      (!s.plateTypes || (item.plateType !== null && s.plateTypes.includes(item.plateType))) &&
      (!s.onlyCatalogRef || s.onlyCatalogRef.test(ref)) &&
      !(s.notCatalogRef && s.notCatalogRef.test(ref)),
  );
}

export function findSuggestion(key: string): AccessorySuggestion | undefined {
  return ACCESSORY_SUGGESTIONS.find((s) => s.key === key);
}
