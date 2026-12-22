/**
 * The TV dashboard snapshot (server-only, synchronous, db first): exactly the JSON of
 * GET /api/tv/dashboard in docs/tv-api.md, built from real data.
 *
 * - printers: Phase 5's printer cards (src/lib/printer-sync/view.ts listPrinterCards: every printer
 *   bound to the Bambu account or linked to one earlier), with the live or last saved picture. No
 *   Bambu account and nothing linked = [] (the contract: "Empty until printers are connected", the TV
 *   shows "No printers yet"). Printers defined by hand in Phase 1 without a Bambu link are not shown.
 * - A printer is online only while printer sync can actually see it: an account that isn't expired
 *   or refused, the secrets key, sync not turned off, the worker connected to Bambu Cloud (phase
 *   "connected", no Bambu Cloud block), and a live picture from this process that is fresh: a busy
 *   printer reports every few seconds (BUSY_FRESH_MS); a quiet idle, finished or failed one may stay
 *   silent for hours, so it stays online while the broker could have told us otherwise (its last
 *   report came during the current unbroken subscription, which would have delivered a
 *   client.disconnected) or within IDLE_FRESH_MS. A saved picture's online flag is never trusted.
 *   Otherwise the printer reads "offline" (no job fields, no active slot) and an alert says why,
 *   instead of a frozen "printing 42 %".
 * - Slots: the spool SPOOLROOM has in the slot (its code, brand, line, material, its filament type
 *   (filamentType: what the TV labels the tile with, "PLA Matte" whether the product says material
 *   "PLA Matte" or material "PLA" + line "PLA Matte"), color, the
 *   product's hex the same way the web app's swatches pick it, remaining grams and where that figure
 *   comes from: a weigh-in -> "weighed", the AMS (RFID spools follow it) -> "ams", anything else ->
 *   "estimate"). A tray the AMS has read but SPOOLROOM has no spool for (an unclaimed RFID spool, an
 *   unassigned third-party roll) is "unknown" plus `unclaimed` (what the AMS reports: material, the
 *   catalog color name, the tray color); the TV says "Not in SPOOLROOM". Plain "unknown" only while
 *   the tray hasn't been read; "empty" only when the printer reports the tray empty. Product hexes
 *   are never invented: a product without a hex sends null. `active` only while the printer is
 *   printing or paused.
 * - Slot pictures (added 2026-12-12, optional): a slot with a SPOOLROOM spool carries
 *   `picture: { key, url }` when its product has a cached picture, own photo over official store
 *   picture (productPictures, the web's rule). The url is the TV picture route (/api/tv/pictures/<key>,
 *   Bearer TV token, a JPEG of the thumb: src/lib/tv/picture.ts), which serves only keys this
 *   function would put on the dashboard (tvSlotPictureKeys). Unclaimed trays never carry one.
 * - lowStock: the staple rule of Home's "Low stock" card (src/lib/inventory/summary.ts listLowStock):
 *   a staple with fewer sealed spools than its minimum or fewer grams on hand than its grams limit
 *   (no new contract field: totalRemainingG already carries the grams). spoolsLeft counts sealed + open + loaded.
 * - maintenance (added 2026-12-12, optional in the contract): the maintenance jobs due soon or
 *   overdue, from the same dueSummary() Home's "Printer upkeep" card uses (src/lib/maintenance:
 *   print hours since last done against the interval, due soon at 90 %), overdue first, at most
 *   TV_MAINTENANCE_MAX. Never the notes or who did a job last.
 * - accessoryLowStock (added 2026-12-12, optional): hotend and build plate specs with fewer spares
 *   in stock than their reorder minimum, from reorderAlerts() (Home's "Reorder:" line and the
 *   shopping list's accessory items). A separate array so an older channel, which draws every
 *   lowStock item as a filament swatch, never shows a hotend as "Unnamed color".
 * - alerts: the Bambu sign-in (refused, expired, expiring within 7 days), sync turned off or missing
 *   its secrets key, the connection to Bambu Cloud (not started, connecting, lost, failed), a Bambu
 *   Cloud block, printers linked earlier with no Bambu account connected, and printers reported
 *   offline while sync is connected. Most urgent first.
 *
 * Privacy (a guest may see the TV): no member or owner names, emails, prices, serials, tokens or
 * URLs. Printer and AMS ids are short hashes of the serial.
 */
import "server-only";
import { createHash } from "node:crypto";
import { inArray } from "drizzle-orm";
import type { Db } from "@/db/client";
import { spools } from "@/db/schema/inventory";
import { filamentType } from "@/lib/inventory/filament-type";
import { listLowStock } from "@/lib/inventory/summary";
import { listLowStapleGroups } from "@/lib/inventory/staple-groups";
import { reorderAlerts } from "@/lib/accessories/service";
import { productPictures } from "@/lib/pictures/service";
import type { PictureRef } from "@/lib/pictures/types";
import { dueSummary } from "@/lib/maintenance/service";
import { selectSpoolItems, type SpoolListItem } from "@/lib/inventory/queries";
import { percentRemaining } from "@/lib/inventory/weights";
import { getAccountSummary, getBambuHttpClient } from "@/lib/printer-sync/auth";
import { EXTERNAL_UNIT_INDEX } from "@/lib/printer-sync/ams-model";
import { secretsKeyProblem } from "@/lib/printer-sync/crypto";
import { isPrinterSyncDisabledByEnv, syncRuntime, type SyncPhase } from "@/lib/printer-sync/status";
import { listPrinterCards, type PrinterCardView, type SlotView, type UnitView } from "@/lib/printer-sync/view";

// ---------------------------------------------------------------------------
// Contract types (docs/tv-api.md)
// ---------------------------------------------------------------------------

export const TV_PRINTER_STATES = ["idle", "printing", "paused", "finished", "failed", "offline"] as const;
export type TvPrinterState = (typeof TV_PRINTER_STATES)[number];
export const TV_SLOT_STATES = ["empty", "spool", "unknown"] as const;
export const TV_SPOOL_SOURCES = ["weighed", "estimate", "ams"] as const;
export const TV_ALERT_KINDS = ["info", "warning", "error"] as const;

export interface TvSpool {
  code: string;
  brand: string;
  line: string;
  material: string;
  /** The filament's type for the tile label (filamentType: material "PLA" + line "PLA Matte" -> "PLA Matte"). */
  type?: string;
  colorName: string;
  hex: string | null;
  colors?: string[];
  remainingG?: number;
  remainingPct?: number;
  source: (typeof TV_SPOOL_SOURCES)[number];
}

/** What the AMS reports for a tray SPOOLROOM has no spool for (contract: slot.unclaimed). */
export interface TvUnclaimed {
  material: string;
  /** filamentType(AMS tray type, AMS sub-brand), e.g. "PLA" + "PLA Matte" -> "PLA Matte". */
  type?: string;
  colorName: string;
  hex: string | null;
}

/** A cached picture of the spool's product, served to the TV as a JPEG thumb (contract: slot.picture). */
export interface TvSlotPicture {
  /** The picture's file key (32 hex digits; a content hash, so a key's image never changes). */
  key: string;
  /** Path on the SPOOLROOM server: GET it with the TV token. */
  url: string;
}

export interface TvSlot {
  index: number;
  label: string;
  state: (typeof TV_SLOT_STATES)[number];
  active: boolean;
  spool?: TvSpool;
  unclaimed?: TvUnclaimed;
  picture?: TvSlotPicture;
}

export function tvPictureUrl(key: string): string {
  return `/api/tv/pictures/${key}`;
}

export interface TvAmsUnit {
  id: string;
  label: string;
  model: string;
  humidityPct?: number;
  tempC?: number;
  slots: TvSlot[];
}

export interface TvPrinter {
  id: string;
  name: string;
  model: string;
  online: boolean;
  state: TvPrinterState;
  jobName?: string;
  /** English title of `jobName` when it is in another language and translated (added 2026-12-12). */
  jobNameEnglish?: string;
  progressPct?: number;
  remainingMin?: number;
  layer?: number;
  totalLayers?: number;
  amsUnits: TvAmsUnit[];
  externalSpool?: TvSlot;
  /**
   * Run-out warning (added 2026-12-13, optional): while a print runs, the soonest slot whose spool
   * may not hold what is still to print. Never prices, names or serials.
   */
  runout?: TvRunout;
}

export interface TvRunout {
  /** The spool that may run out, "S-0066". */
  spoolCode: string;
  /** The slot it sits in, as the printer's slots are labelled ("A2", "Ext"). */
  slotLabel: string;
  /** 1..100: the percent of the print where it may run out; 100 = near the end. */
  atPercent: number;
  /** Ready to draw: "S-0066 may run out around 70 %". */
  text: string;
}

export interface TvLowStockItem {
  productName: string;
  material: string;
  type?: string;
  colorName: string;
  hex: string | null;
  spoolsLeft: number;
  totalRemainingG: number;
  /** An any-brand staple (type + color across brands); productName reads "PLA Matte Charcoal · any brand". */
  anyBrand?: true;
}

export interface TvAlert {
  kind: (typeof TV_ALERT_KINDS)[number];
  message: string;
}

export const TV_MAINTENANCE_STATES = ["due_soon", "overdue"] as const;

/** A maintenance job due soon or overdue (contract: maintenance[]). */
export interface TvMaintenanceItem {
  /** The job, e.g. "Clean the carbon rods". */
  title: string;
  /** What it is for: the printer's name, or the hotend / plate ("0.4 mm hardened steel hotend (spare)"). */
  target: string;
  state: (typeof TV_MAINTENANCE_STATES)[number];
  /** due_soon only: print hours left before it is due (1 decimal). */
  hoursLeft?: number;
  /** overdue only: print hours past the interval (1 decimal, 0 when it just became due). */
  hoursOver?: number;
}

export const TV_ACCESSORY_KINDS = ["hotend", "build_plate"] as const;

/** A hotend or build plate spec below its reorder minimum (contract: accessoryLowStock[]). */
export interface TvAccessoryLowStockItem {
  kind: (typeof TV_ACCESSORY_KINDS)[number];
  /** specTitle, capitalized: "0.4 mm hardened steel hotend", "Textured PEI" (the TV adds "Hotend" / "Build plate" from kind). */
  title: string;
  /** Spares in stock (installed ones don't count). */
  inStock: number;
  /** The reorder minimum. */
  minInStock: number;
}

export interface TvDashboard {
  generatedAt: number;
  refreshMs: number;
  printers: TvPrinter[];
  lowStock: TvLowStockItem[];
  alerts: TvAlert[];
  maintenance: TvMaintenanceItem[];
  accessoryLowStock: TvAccessoryLowStockItem[];
}

/** At most this many maintenance jobs go to the TV (it shows a few and "+N more"). */
export const TV_MAINTENANCE_MAX = 20;

/** How often the TV fetches again (the TV clamps to 5 s - 10 min). */
export const DASHBOARD_REFRESH_MS = 15_000;
/**
 * A live picture counts as fresh while its newest report is this recent. A printing or paused
 * printer reports every second or two, so 5 minutes of silence means the picture is frozen. An
 * idle printer reports only when something changes (not measured on real printers: possibly not for
 * hours), so its picture also stays fresh for as long as the subscription that delivered it has run
 * unbroken (the transport's continuousSince): Bambu Cloud's broker sends client.disconnected when a
 * printer drops, which flips the live flag and ends it at once. IDLE_FRESH_MS only covers a report
 * from before a reconnect that may have hidden that event.
 */
export const BUSY_FRESH_MS = 5 * 60_000;
export const IDLE_FRESH_MS = 30 * 60_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** "#rrggbb", "RRGGBB" or AMS "#RRGGBBAA" -> "#RRGGBB"; anything else -> null (never a guess). */
export function tvHex(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const m = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(value.trim());
  return m ? `#${m[1].toUpperCase()}` : null;
}

function shortId(prefix: string, value: string): string {
  return `${prefix}_${createHash("sha256").update(value, "utf8").digest("hex").slice(0, 10)}`;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function clampPct(n: number | null | undefined): number | undefined {
  if (typeof n !== "number" || !Number.isFinite(n)) return undefined;
  return Math.min(100, Math.max(0, round1(n)));
}

function wholeOrUndefined(n: number | null | undefined): number | undefined {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
}

/** Product hexes the way the web app's swatch picks them (pickerSwatchHex), uppercase or null. */
function spoolColors(item: Pick<SpoolListItem, "storeHex" | "colorHexes">): { hex: string | null; colors?: string[] } {
  const colors = (item.colorHexes ?? []).map(tvHex).filter((h): h is string => h !== null);
  const store = tvHex(item.storeHex);
  if (colors.length >= 2) return { hex: store ?? colors[0], colors };
  return { hex: store ?? colors[0] ?? null };
}

/** A SPOOLROOM spool as the contract's `spool` (also used by the Home Assistant feed, src/lib/ha). */
export function tvSpool(item: SpoolListItem): TvSpool {
  const source: TvSpool["source"] = item.remainingSource === "weigh_in" ? "weighed" : item.remainingSource === "ams" ? "ams" : "estimate";
  return {
    code: item.code,
    brand: item.brandName ?? "",
    line: item.line?.trim() ?? "",
    material: item.material ?? "",
    type: filamentType(item.material ?? "", item.line),
    colorName: item.colorName ?? "",
    ...spoolColors(item),
    remainingG: round1(Math.max(0, item.remainingG)),
    remainingPct: percentRemaining(item.remainingG, item.initialNetG),
    source,
  };
}

/** AMS 0..3 -> A..D, AMS HT 128.. -> A.. (as Bambu Studio and Handy letter them). */
function unitLetter(unit: number): string {
  const i = unit >= 128 ? unit - 128 : unit;
  return i >= 0 && i < 26 ? String.fromCharCode(65 + i) : String(i + 1);
}

function unitLabel(u: UnitView): string {
  return u.kind === "ams_ht" ? `AMS HT ${unitLetter(u.unit)}` : `AMS ${unitLetter(u.unit)}`;
}

function slotLabel(u: UnitView, tray: number): string {
  if (u.kind === "ams_ht") return `HT-${unitLetter(u.unit)}`;
  return u.slots.length > 1 || tray > 0 ? `${unitLetter(u.unit)}${tray + 1}` : unitLetter(u.unit);
}

/**
 * One slot. `feeding`: the printer is printing or paused, so the slot the toolhead is fed from is
 * `active`; an idle, finished or offline printer has no active slot.
 */
function tvSlot(s: SlotView, index: number, label: string, items: Map<number, SpoolListItem>, feeding: boolean, pictures: Map<number, PictureRef>): TvSlot {
  const active = feeding && (s.active || s.loaded);
  const item = s.spool ? items.get(s.spool.id) : undefined;
  if (item) {
    const slot: TvSlot = { index, label, state: "spool", active, spool: tvSpool(item) };
    const pic = pictures.get(item.productId);
    if (pic) slot.picture = { key: pic.key, url: tvPictureUrl(pic.key) };
    return slot;
  }
  const r = s.reading;
  if (r?.occupied === false) return { index, label, state: "empty", active: false };
  // Read: the AMS reports a spool and has finished reading it, or already knows its material/color.
  if (r?.occupied === true && (r.settled || r.type || r.hex)) {
    return {
      index,
      label,
      state: "unknown",
      active,
      unclaimed: {
        material: r.type?.trim() ?? "",
        type: filamentType(r.type ?? "", r.subBrands),
        colorName: r.catalogColorName?.trim() ?? "",
        hex: tvHex(r.hex),
      },
    };
  }
  // Not reported yet, or still being read.
  return { index, label, state: "unknown", active };
}

function modelText(card: PrinterCardView): string {
  const product = card.productName?.trim();
  if (!product) return "Bambu Lab printer";
  return /^bambu/i.test(product) ? product : `Bambu Lab ${product}`;
}

function printerState(online: boolean, card: PrinterCardView): TvPrinterState {
  if (!online) return "offline";
  const g = card.print?.gcodeState?.toUpperCase() ?? null;
  if (g === "PAUSE") return "paused";
  if (g === "RUNNING" || g === "PREPARE" || (!g && card.print?.active)) return "printing";
  if (g === "FINISH") return "finished";
  if (g === "FAILED") return "failed";
  return "idle";
}

interface SyncHealth {
  /** Printer sync can see the printers right now (so their online flags and state mean something). */
  live: boolean;
  /** The transport's continuousSince while connected (see isPrinterOnline), else null. */
  unbrokenSince: number | null;
  alerts: TvAlert[];
}

/** Why printers read offline while the worker isn't connected (the phases a specific alert above doesn't cover). */
const PHASE_ALERTS: Partial<Record<SyncPhase, TvAlert>> = {
  idle: { kind: "info", message: "Printer sync is starting. Printers show offline until it connects." },
  not_connected: { kind: "info", message: "Printer sync is starting. Printers show offline until it connects." },
  connecting: { kind: "info", message: "Connecting to Bambu Cloud. Printers show offline until it connects." },
  waiting: { kind: "warning", message: "Lost the connection to Bambu Cloud. SPOOLROOM tries again by itself." },
  error: { kind: "error", message: "Printer sync stopped with an error. Check SPOOLROOM Settings › Printers." },
  no_printers: { kind: "warning", message: "No printers are bound to the Bambu account. Check Bambu Handy, then Settings › Printers." },
  off: { kind: "info", message: "Printer sync is turned off on the server." },
};

export const NO_ACCOUNT_ALERT: TvAlert = {
  kind: "warning",
  message: "No Bambu account is connected, so printers show offline. Connect it in SPOOLROOM Settings › Printers.",
};

function syncHealth(db: Db, now: number, env: Record<string, string | undefined>, hasPrinters: boolean): SyncHealth {
  const account = getAccountSummary(db, now);
  const alerts: TvAlert[] = [];
  if (!account) {
    // Printers linked earlier stay on the TV (their slots), all offline: say why.
    if (hasPrinters) alerts.push(NO_ACCOUNT_ALERT);
    return { live: false, unbrokenSince: null, alerts };
  }
  const runtime = syncRuntime();
  const phase = runtime.phase;
  const disabled = isPrinterSyncDisabledByEnv(env);
  const keyProblem = secretsKeyProblem(env);
  let live = true;
  /** An alert above already says why printers read offline. */
  let explained = false;

  if (account.rejected || account.expired || phase === "token_rejected" || phase === "token_expired" || phase === "token_unreadable") {
    live = false;
    explained = true;
    alerts.push({
      kind: "error",
      message: account.expired || phase === "token_expired" ? "Bambu sign-in expired. Reconnect in SPOOLROOM Settings › Printers." : "Printer sync needs a reconnect in SPOOLROOM Settings › Printers.",
    });
  } else if (account.expiringSoon) {
    const days = account.daysLeft;
    alerts.push({
      kind: "warning",
      message: days <= 0 ? "Bambu sign-in expires today. Reconnect in Settings › Printers." : `Bambu sign-in expires in ${days} ${days === 1 ? "day" : "days"}. Reconnect in Settings › Printers.`,
    });
  }
  if (disabled) {
    live = false;
    explained = true;
    alerts.push({ kind: "info", message: "Printer sync is turned off on the server." });
  } else if (keyProblem || phase === "key_missing" || phase === "key_invalid") {
    live = false;
    explained = true;
    alerts.push({ kind: "error", message: "Printer sync can't start on the server (secrets key)." });
  }
  const cooldown = getBambuHttpClient(db).cooldown;
  if (cooldown && cooldown.kind === "blocked" && cooldown.until > now) {
    live = false;
    explained = true;
    alerts.push({ kind: "warning", message: "Bambu Cloud is blocking printer sync for now. SPOOLROOM retries by itself." });
  }
  // Only a connected worker sees the printers: waiting / error / connecting / idle mean the picture is old.
  if (phase !== "connected") {
    live = false;
    const alert = PHASE_ALERTS[phase];
    if (!explained && hasPrinters && alert) alerts.push(alert);
  }
  const transport = runtime.transport?.() ?? null;
  const unbrokenSince = transport?.state === "connected" ? transport.continuousSince : null;
  return { live: live && hasPrinters, unbrokenSince, alerts };
}

function busy(card: PrinterCardView): boolean {
  const g = card.print?.gcodeState?.toUpperCase() ?? null;
  return g === "RUNNING" || g === "PREPARE" || g === "PAUSE" || (!g && Boolean(card.print?.active));
}

/**
 * Online only with sync connected (`live`) and a live, fresh picture from this process: a saved
 * picture (restored after a restart, or kept while sync is down) never counts, whatever its flag.
 * A busy printer must have reported within BUSY_FRESH_MS. A quiet one (idle, finished, failed)
 * stays online while its last report came during the current unbroken subscription
 * (`unbrokenSince`, the transport's continuousSince): the broker's client.disconnected would have
 * set its flag to false. Otherwise IDLE_FRESH_MS applies.
 */
export function isPrinterOnline(card: PrinterCardView, live: boolean, now: number, unbrokenSince: number | null = null): boolean {
  if (!live || card.source !== "live" || card.online === false || card.lastMessageAt === null) return false;
  const age = now - card.lastMessageAt;
  // A report "from the future" beyond a minute of clock skew is not trusted either.
  if (age < -60_000) return false;
  if (busy(card)) return age <= BUSY_FRESH_MS;
  return age <= IDLE_FRESH_MS || (unbrokenSince !== null && card.lastMessageAt >= unbrokenSince);
}

function tvPrinter(card: PrinterCardView, health: SyncHealth, now: number, items: Map<number, SpoolListItem>, pictures: Map<number, PictureRef>): TvPrinter {
  const id = shortId("prn", card.serial);
  const online = isPrinterOnline(card, health.live, now, health.unbrokenSince);
  const state = printerState(online, card);
  const feeding = state === "printing" || state === "paused";
  const printer: TvPrinter = { id, name: card.name, model: modelText(card), online, state, amsUnits: [] };

  const print = card.print;
  if (print && state !== "offline" && state !== "idle") {
    const name = print.name?.trim();
    if (name) printer.jobName = name;
    const english = name ? print.nameEnglish?.trim() : undefined;
    if (english) printer.jobNameEnglish = english;
    const pct = clampPct(state === "finished" ? (print.percent ?? 100) : print.percent);
    if (pct !== undefined) printer.progressPct = pct;
    if (state === "printing" || state === "paused") {
      const left = wholeOrUndefined(print.remainingMin);
      if (left !== undefined) printer.remainingMin = left;
    }
    const layer = wholeOrUndefined(print.layer);
    const total = wholeOrUndefined(print.totalLayers);
    if (layer !== undefined && total !== undefined && total > 0) {
      printer.layer = Math.min(layer, total);
      printer.totalLayers = total;
    }
  }

  for (const u of card.units) {
    if (u.unit === EXTERNAL_UNIT_INDEX || u.kind === "external") {
      // The main holder (tray 0). A dual-nozzle printer's second holder isn't in the contract.
      const main = u.slots.find((s) => s.tray === 0) ?? u.slots[0];
      if (main) printer.externalSpool = tvSlot(main, EXTERNAL_UNIT_INDEX, "Ext", items, feeding, pictures);
      continue;
    }
    const unit: TvAmsUnit = {
      id: `${id}_ams${u.unit}`,
      label: unitLabel(u),
      model: u.kind,
      slots: u.slots.map((s) => tvSlot(s, s.tray, slotLabel(u, s.tray), items, feeding, pictures)),
    };
    if (typeof u.humidityPct === "number" && Number.isFinite(u.humidityPct) && u.humidityPct >= 0) unit.humidityPct = Math.round(u.humidityPct);
    if (typeof u.tempC === "number" && Number.isFinite(u.tempC)) unit.tempC = round1(u.tempC);
    printer.amsUnits.push(unit);
  }
  if (feeding && print) {
    const w = [...(print.runoutWarnings ?? [])].sort((a, b) => a.atPercent - b.atPercent)[0];
    if (w) {
      const own = [...printer.amsUnits.flatMap((u) => u.slots), ...(printer.externalSpool ? [printer.externalSpool] : [])].find((s) => s.spool?.code === w.spoolCode);
      printer.runout = {
        spoolCode: w.spoolCode,
        slotLabel: (own?.label ?? w.slotLabel).slice(0, 40),
        atPercent: Math.min(100, Math.max(1, Math.round(w.atPercent))),
        text: w.text,
      };
    }
  }
  return printer;
}

// ---------------------------------------------------------------------------
// The snapshot
// ---------------------------------------------------------------------------

/**
 * The synced printers (as the contract's `printers`) and the sync-health alerts, most urgent first.
 * `pictures: false` leaves slot pictures out (the Home Assistant feed, src/lib/ha, has no picture route).
 */
export function tvPrintersAndAlerts(
  db: Db,
  now: number,
  opts: { env?: Record<string, string | undefined>; pictures?: boolean } = {},
): { printers: TvPrinter[]; alerts: TvAlert[] } {
  const env = opts.env ?? process.env;
  const cards = listPrinterCards(db);
  const health = syncHealth(db, now, env, cards.length > 0);

  const { items, pictures } = slotSpools(db, cards, opts.pictures !== false);
  const printers = cards.map((c) => tvPrinter(c, health, now, items, pictures));

  const alerts = [...health.alerts];
  if (health.live) {
    for (const p of printers) if (!p.online) alerts.push({ kind: "info", message: `${p.name} is offline.` });
  }
  const rank = { error: 0, warning: 1, info: 2 } as const;
  alerts.sort((a, b) => rank[a.kind] - rank[b.kind]);
  return { printers, alerts };
}

export function buildDashboard(db: Db, now: number = Date.now(), opts: { env?: Record<string, string | undefined> } = {}): TvDashboard {
  const { printers, alerts } = tvPrintersAndAlerts(db, now, opts);

  const lowStock: TvLowStockItem[] = listLowStock(db, now).map((l) => ({
    productName: l.label,
    material: l.material,
    type: filamentType(l.material, l.line),
    colorName: l.colorName,
    hex: spoolColors(l).hex,
    spoolsLeft: l.sealed + l.inUse,
    totalRemainingG: round1(Math.max(0, l.remainingG)),
  }));
  // Any-brand staples are their own rows after the product staples (as in alerts), with the swatch
  // of the product bought last (the shopping item's suggestion).
  for (const g of listLowStapleGroups(db, now)) {
    const sw = g.suggested?.swatchHex ?? null;
    lowStock.push({
      productName: g.label,
      material: g.typeLabel.split(" ")[0] ?? g.typeLabel,
      type: g.typeLabel,
      colorName: g.colorLabel,
      hex: tvHex(typeof sw === "string" ? sw : (sw?.[0] ?? null)),
      spoolsLeft: g.sealed + g.inUse,
      totalRemainingG: round1(Math.max(0, g.remainingG)),
      anyBrand: true,
    });
  }

  return {
    generatedAt: now,
    refreshMs: DASHBOARD_REFRESH_MS,
    printers,
    lowStock,
    alerts,
    maintenance: tvMaintenance(db, now),
    accessoryLowStock: tvAccessoryLowStock(db, now),
  };
}

/** The spools in the printers' slots and their products' pictures (own over official). */
function slotSpools(db: Db, cards: PrinterCardView[], withPictures = true): { items: Map<number, SpoolListItem>; pictures: Map<number, PictureRef> } {
  const spoolIds = [...new Set(cards.flatMap((c) => c.units.flatMap((u) => u.slots.map((s) => s.spool?.id).filter((x): x is number => typeof x === "number"))))];
  const items = new Map(spoolIds.length ? selectSpoolItems(db, inArray(spools.id, spoolIds)).map((s) => [s.id, s]) : []);
  const pictures = withPictures && items.size ? productPictures(db, [...items.values()].map((i) => i.productId)) : new Map<number, PictureRef>();
  return { items, pictures };
}

/**
 * The picture keys the dashboard can show right now: those of the spools in the printers' slots
 * (what tvSlot attaches). GET /api/tv/pictures/<key> serves only these, so a TV token can't browse
 * other pictures.
 */
export function tvSlotPictureKeys(db: Db): Set<string> {
  const { items, pictures } = slotSpools(db, listPrinterCards(db));
  const keys = new Set<string>();
  for (const item of items.values()) {
    const pic = pictures.get(item.productId);
    if (pic) keys.add(pic.key);
  }
  return keys;
}

/** Home's upkeep card, for the TV: due and overdue jobs, most urgent first (dueSummary's order). */
export function tvMaintenance(db: Db, now: number): TvMaintenanceItem[] {
  const out: TvMaintenanceItem[] = [];
  for (const t of dueSummary(db, now).items) {
    if (out.length >= TV_MAINTENANCE_MAX) break;
    if (t.state === "overdue") out.push({ title: t.title, target: t.targetName, state: "overdue", hoursOver: round1(Math.max(0, t.usedHours - t.intervalHours)) });
    else if (t.state === "due_soon") out.push({ title: t.title, target: t.targetName, state: "due_soon", hoursLeft: round1(Math.max(0, t.intervalHours - t.usedHours)) });
  }
  return out;
}

/** Home's "Reorder:" line, for the TV: hotend and plate specs below their minimum. */
export function tvAccessoryLowStock(db: Db, now: number): TvAccessoryLowStockItem[] {
  return reorderAlerts(db, now).map((g) => ({
    kind: g.kind,
    title: g.title.charAt(0).toUpperCase() + g.title.slice(1),
    inStock: g.inStock.length,
    minInStock: g.minInStock ?? 0,
  }));
}
