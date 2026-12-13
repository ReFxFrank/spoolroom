/**
 * SPOOLROOM's suggested printer maintenance jobs (pure, client-safe).
 *
 * These are SPOOLROOM's own round-number suggestions for enclosed Bambu Lab printers, made to be
 * edited. They are NOT Bambu Lab's official maintenance schedule and the screens say so: the owner
 * changes the interval of any job, archives the ones the owner doesn't do, and adds their own. See
 * docs/how-it-works.md, "Accessories and maintenance".
 */

export interface SuggestedJob {
  key: string;
  title: string;
  intervalHours: number;
  notes: string;
}

export const SUGGESTED_PRINTER_JOBS: readonly SuggestedJob[] = [
  {
    key: "clean_nozzle_wiper",
    title: "Clean the nozzle wiper and purge chute",
    intervalHours: 100,
    notes: "Remove filament strings and purge waste so the nozzle wipes clean.",
  },
  {
    key: "clean_lube_xy",
    title: "Clean and lubricate the X/Y rods or rails",
    intervalHours: 200,
    notes: "Wipe off dust, then a thin coat of the lubricant your printer's guide names.",
  },
  {
    key: "lube_z",
    title: "Clean and lubricate the Z lead screws",
    intervalHours: 300,
    notes: "",
  },
  {
    key: "check_belts",
    title: "Check belt tension",
    intervalHours: 300,
    notes: "",
  },
  {
    key: "check_ptfe",
    title: "Check the PTFE tubes and filament path for wear",
    intervalHours: 500,
    notes: "",
  },
];

/** Shown next to every suggested job and the "Add suggested jobs" button. */
export const SUGGESTION_DISCLAIMER =
  "SPOOLROOM suggestion, not Bambu Lab's official schedule. Change the hours to match your printer's guide.";
