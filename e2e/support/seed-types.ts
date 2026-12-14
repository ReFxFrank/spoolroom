// Shapes shared by e2e/support/seed.ts (test side) and e2e/support/seed-runner.ts (child process).

export type SeedOp =
  /** Finds an active product by brand + line + material + color name, or creates it. */
  | {
      op: "product";
      brandName: string;
      line?: string | null;
      material: string;
      colorName: string;
      storeHex?: string | null;
      netWeightG?: number;
      defaultPriceCents?: number | null;
      /** Store link (Phase 6 shopping list). */
      storeUrl?: string | null;
      /** Bambu 5-digit color code and filament id (Phase 5 claim ranking); optional, never required. */
      bambuColorCode?: string | null;
      bambuFilamentId?: string | null;
    }
  /** A past purchase (idempotent by vendor + order number): spools per line, status as given (default sealed), priced each. */
  | { op: "purchase"; vendor: string; orderNumber: string; lines: { productId: number; quantity: number; status?: "sealed" | "ordered" | "open"; pricePaidCents?: number | null }[] }
  /** Saves a code for a product (replacing any other mapping), like a learned scan. */
  | { op: "barcode"; raw: string; format: string; productId: number; source?: "learned" | "manual" }
  /** Removes every saved spelling of a code, so the next scan of it is unknown. */
  | { op: "forgetBarcode"; raw: string; format: string }
  /** Finds or creates a shelf. */
  | { op: "location"; name: string }
  /** A printer added by hand (no printer sync), found by name or created. */
  | { op: "printer"; name: string; model: string }
  | { op: "upkeepInfo" }
  | { op: "spools"; productId: number; quantity?: number; status?: "sealed" | "ordered" | "open"; pricePaidCents?: number | null }
  /** Makes sure the spool with this code exists (creating sealed spools of the product until it does). */
  | { op: "ensureSpool"; code: string; productId: number }
  | { op: "spoolInfo"; codes: string[] }
  | { op: "barcodeInfo"; raw: string; format: string }
  | { op: "latestSpools"; productId: number }
  /** Catalog cache status per source (the app's getCatalogStatus) plus totals. */
  | { op: "catalogStatus" }
  /** Runs the app's own catalog refresh against the e2e database, reading fixture files. */
  | { op: "catalogRefresh"; force?: boolean; fixtureDir: string }
  /** A product with its brand and catalog provenance. */
  | { op: "productInfo"; productId: number }
  /** A brand by name (case-insensitive): id and barcode prefixes. Null when there is none. */
  | { op: "brandInfo"; name: string }
  /** Removes these barcode prefixes from the brand, so a test can learn them again. */
  | { op: "dropBrandPrefixes"; name: string; prefixes: string[] }
  /** How many spools and products exist (every status, archived included). */
  | { op: "counts" }
  /** The owner's active products of a brand with this color name (case-insensitive), newest last. */
  | { op: "findProducts"; brandName: string; colorName: string }
  /** The label photo spend log (label_photo_calls), oldest first, plus the label photo settings. */
  | { op: "labelPhotoInfo" }
  /** Logs a past "ok" read of this estimated cost (model "e2e-seed"), through the app's own logger. */
  | { op: "labelPhotoSpend"; cents: number }
  /** Empties the spend log and puts the settings back to the defaults (on, $50). */
  | { op: "labelPhotoReset" }
  /** Household members (with their session, passkey and known-device counts) and every invite. */
  | { op: "householdInfo" }
  /** Moves the expiry of every open invite with this display name into the past. */
  | { op: "expireInvite"; displayName: string }
  /** Who added a spool and who made each of its usage events (null = the owner). */
  | { op: "spoolAttribution"; code: string }
  /** Phase 5: a spool's remaining weight, status, slot and its usage events (print bookings included). */
  | { op: "spoolUsage"; codes?: string[]; trayUuids?: string[] }
  /** Phase 5: the printer-sync account row as stored (token never returned: only how it is stored). */
  | { op: "syncAccount"; tokenMarker: string }
  /** Phase 5: print jobs with their per-slot usage rows. */
  | { op: "printJobs"; serial?: string }
  /** Phase 5: open sync prompts (setup, claim, assign, print review). */
  | { op: "syncPrompts" }
  /**
   * Stats history (Phase 6), idempotent by vendor + order number: a product of a third-party brand,
   * one purchase $45.00 dated the 10th of `monthsAgo` months back (local time) with two priced 1 kg
   * spools ($20 and $10), a 150 g print on the 12th, a weigh-in 30 g heavier on the 14th and a 60 g
   * print on the 5th of the month after.
   */
  | { op: "statsHistory"; brandName: string; material: string; colorName: string; storeHex: string; monthsAgo: number; orderNumber: string }
  /**
   * Runs-out forecast: an open spool of the product bought `startDaysAgo`, then set by hand to each
   * reading ([days ago, grams left], oldest first), through the app's own setRemainingManually.
   */
  | { op: "usageHistory"; productId: number; startDaysAgo: number; readings: [number, number][] }
  /** Drying log: open spools opened `openedDaysAgo` days back (never dried). */
  | { op: "openSpools"; productId: number; quantity: number; openedDaysAgo: number }
  /** Drying log: each spool's dried date (epoch ms or null) and the sessions it was in. */
  | { op: "dryingInfo"; codes: string[] }
  /**
   * Print history (idempotent): two printers known only by serial (no Bambu account, so Phase 5
   * specs are untouched), a Bambu PLA bought in a $45.00 order of two spools ($20 + $10: 3 cents a
   * gram), a third-party PETG at $15.00 loose (1.5 cents a gram) and a third-party PLA with no price.
   * Prints booked through the app's own bookPrintJob: "Dry Pod Holder" twice (100 g + 40 g, then
   * 20 g), "龙猫 摆件" failed at 50 % (30 g planned, no price), and "Cable clip" still printing.
   */
  | { op: "printHistory" }
  /**
   * Projects (idempotent): prints on a serial-only printer from a Bambu "Project Oak" PLA ($20.00
   * for 1000 g: 2 cents a gram), a third-party Sunlu "Project Slate" PETG ($15.00 loose: 1.5 cents
   * a gram) and an Elegoo "Project Fog" PLA with no price. "Shelf bracket" finished (100 g Oak + 40 g
   * Slate, 2 h), "Shelf bracket" failed at 50 % (30 g Fog planned -> 15 g, 1 h), "Shelf end cap"
   * finished (20 g Oak, 1 h), "Shelf peg" still printing. No project is made here.
   */
  | { op: "projectHistory" }
  /** A project with these prints (idempotent by name; the prints move into it). */
  | { op: "project"; name: string; printJobIds: number[] }
  /**
   * "Will it fit?" (idempotent): a hand-made printer "Fit Bench" (AMS lite) with a third-party Sunlu
   * "Fit White" PLA (300 g) and an Overture "Fit Teal" PETG with 20 g loaded, a sealed Fit Teal on
   * "Fit Shelf", and prints on a serial-only printer: "Fit Bracket" finished twice (50 g, then the
   * reference: 100 g Bambu Fit White + 40 g Fit Teal) and failed once after that, "Fit Never Done"
   * only failed.
   */
  | { op: "willItFit" }
  /**
   * Sale alerts: make a product a staple (or not) through the app's own setStaple, forget its price
   * watch row (`reset`), or move its "Check now" and readings back a day (`rewind`) so the spec can
   * check again without waiting 10 minutes. Returns the watch row as stored.
   */
  | { op: "saleWatch"; productId: number; staple?: boolean; reset?: boolean; rewind?: boolean }
  /**
   * Print queue (resets on every call): Bambu "Queue Grey" PLA (120 g loaded in "Queue Bench") and
   * Overture "Queue Orange" PETG (a sealed 1,000 g spool), "Queue Bracket" finished once on a
   * serial-only printer (100 g grey + 50 g orange) and "Queue Hook" only failed. Removes queue items
   * for those models and closes open shopping items for those products. `fill`: then queues
   * "Queue Bracket" twice and "Queue Hook" once.
   */
  | { op: "printQueue"; fill?: boolean }
  /** A finished print of a model, ending now (no grams), on the print-queue printer. */
  | { op: "printQueueFinish"; name: string }
  /**
   * Sample-data spec: save every inventory table to a JSON file (the app's own backup), empty the
   * inventory so SPOOLROOM looks brand new, and put the file back afterwards. Sign-in is untouched.
   */
  | { op: "snapshotInventory"; file: string }
  | { op: "wipeInventory" }
  | { op: "restoreInventory"; file: string };

export type SeedSpool = { id: number; code: string };

export type SeedMember = {
  id: number;
  displayName: string;
  loginName: string;
  hasPassword: boolean;
  removedAt: number | null;
  sessions: number;
  passkeys: number;
  knownDevices: number;
};

export type SeedInvite = {
  id: number;
  displayName: string;
  expiresAt: number;
  usedAt: number | null;
  usedByMemberId: number | null;
  revokedAt: number | null;
};

export type SeedCounts = { items: number; gtins: number; stale: number };

export type SeedCatalogSource = {
  source: "bambustudio" | "ofd" | "spoolmandb";
  label: string;
  license: string;
  version: string | null;
  importedAt: number | null;
  checkedAt: number | null;
  itemCount: number;
  gtinCount: number;
  lastError: string | null;
};

export type SeedProductInfo = {
  id: number;
  brandName: string;
  line: string | null;
  material: string;
  colorName: string;
  storeHex: string | null;
  amsHex: string | null;
  colorHexes: string[] | null;
  bambuColorCode: string | null;
  format: string;
  netWeightG: number;
  dataSource: string;
  sourceRef: string | null;
  archivedAt: number | null;
};

export type SeedUsageEvent = {
  kind: string;
  gramsDelta: number | null;
  remainingG: number | null;
  printTaskId: string | null;
  byPrinter: boolean | null;
  note: string | null;
  /** Epoch ms: when it happened (an offline change keeps its own time) and when it was saved. */
  occurredAt: number;
  createdAt: number;
};

export type SeedSpoolUsage = {
  id: number;
  code: string;
  status: string;
  remainingG: number;
  remainingSource: string;
  locationName: string | null;
  bambuTrayUuid: string | null;
  events: SeedUsageEvent[];
};

export type SeedPrintJob = {
  id: number;
  serial: string;
  taskId: string | null;
  status: string;
  result: string | null;
  lastPercent: number | null;
  reviewReason: string | null;
  /** Run-out warning: the plan's state (null = never looked at) and when the first warning was claimed. */
  planState: string | null;
  runoutWarnedAt: number | null;
  usage: { unitIndex: number; trayIndex: number; spoolId: number | null; grams: number; factor: number; status: string }[];
};

export type SeedResult =
  | { op: "product"; productId: number }
  | { op: "purchase"; purchaseId: number }
  | { op: "barcode"; barcodeId: number; code: string }
  | { op: "forgetBarcode"; deleted: number }
  | { op: "location"; locationId: number }
  | { op: "printer"; printerId: number }
  | {
      op: "upkeepInfo";
      accessories: { id: number; kind: string; installedPrinterId: number | null; createdByMemberId: number | null }[];
      log: { title: string; note: string | null; printerId: number | null }[];
    }
  | { op: "spools"; spools: SeedSpool[] }
  | { op: "ensureSpool"; spool: SeedSpool }
  | {
      op: "spoolInfo";
      spools: { id: number; code: string; status: string; labelPrintedAt: number | null; productId: number; locationId: number | null }[];
    }
  | {
      op: "barcodeInfo";
      barcodes: { id: number; code: string; productId: number; source: string; verifiedAt: number | null }[];
    }
  | { op: "latestSpools"; spools: { id: number; code: string; status: string; productId: number }[] }
  | { op: "catalogStatus"; sources: SeedCatalogSource[]; counts: SeedCounts }
  | { op: "catalogRefresh"; changed: boolean; skipped: string | null; errors: string[]; counts: SeedCounts }
  | { op: "productInfo"; product: SeedProductInfo | null }
  | { op: "brandInfo"; brand: { id: number; name: string; barcodePrefixes: string[] } | null }
  | { op: "dropBrandPrefixes"; barcodePrefixes: string[] }
  | { op: "counts"; spools: number; products: number }
  | { op: "findProducts"; productIds: number[] }
  | { op: "labelPhotoInfo"; calls: SeedLabelPhotoCall[]; enabled: boolean; capCents: number }
  | { op: "labelPhotoSpend" }
  | { op: "labelPhotoReset" }
  | { op: "householdInfo"; members: SeedMember[]; invites: SeedInvite[] }
  | { op: "expireInvite"; expired: number }
  | { op: "spoolAttribution"; createdByMemberId: number | null; events: { kind: string; createdByMemberId: number | null }[] }
  | { op: "spoolUsage"; spools: SeedSpoolUsage[] }
  | {
      op: "syncAccount";
      account: {
        email: string;
        uid: string;
        tokenStoredEncrypted: boolean;
        tokenPlaintextFound: boolean;
        expiresAt: number;
        authState: string;
      } | null;
    }
  | { op: "printJobs"; jobs: SeedPrintJob[] }
  | { op: "syncPrompts"; prompts: { id: number; kind: string; serial: string | null; unitIndex: number | null; trayIndex: number | null }[] }
  | { op: "statsHistory"; productId: number; months: { purchase: string; next: string } }
  | { op: "openSpools"; spools: SeedSpool[] }
  | { op: "usageHistory"; spool: SeedSpool }
  | {
      op: "dryingInfo";
      spools: { code: string; driedAt: number | null; sessions: { startedAt: number; endedAt: number | null; quick: boolean; temperatureC: number | null; method: string | null }[] }[];
    }
  | {
      op: "saleWatch";
      watch: { status: string; priceCents: number | null; currency: string | null; available: boolean | null; saleFromCents: number | null; lowestCents: number | null } | null;
    }
  | { op: "snapshotInventory" }
  | { op: "wipeInventory" }
  | { op: "restoreInventory" }
  | { op: "printQueue"; printerName: string; jobs: { bracket: number; hook: number }; spools: { grey: SeedSpool; orange: SeedSpool } }
  | { op: "printQueueFinish"; jobId: number }
  | {
      op: "willItFit";
      printerName: string;
      jobs: Record<"old" | "reference" | "failed" | "never", number>;
      spools: { loadedWhite: SeedSpool; loadedTeal: SeedSpool; shelfTeal: SeedSpool };
    }
  | { op: "project"; projectId: number }
  | { op: "projectHistory"; jobs: Record<"bracket" | "failed" | "cap" | "running", number> }
  | { op: "printHistory"; serials: { p1s: string; p2s: string }; spools: { white: SeedSpool; teal: SeedSpool; grey: SeedSpool }; jobs: Record<"pod1" | "pod2" | "cjk" | "running", number> };

export type SeedLabelPhotoCall = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  estCostCents: number;
  outcome: string;
  errorCode: string | null;
};
