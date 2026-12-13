/**
 * Hotends and build plates (server-only, synchronous, db first, InventoryError for anything the owner
 * should read). Each physical item is a row, so it carries its own print hours.
 *
 * Rules
 * - An item is in stock (at a location, or no place set) or installed on one printer, never both.
 * - A printer holds at most one hotend and one build plate. Installing puts the one it replaces back
 *   in stock at the location given (nothing is archived), in the same transaction.
 * - Installing on a printer the item isn't marked to fit is refused (fits list empty = fits all).
 * - Archived items can't be installed; an installed item can't be archived (take it off first).
 * - Hours: start hours + the printer's recorded print time while installed (hours.ts).
 * - Reorder: a rule per spec ("0.4 mm hardened steel hotend") fires when fewer spares than its
 *   minimum are in stock (not installed, not archived).
 */
import "server-only";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import {
  accessories,
  accessoryInstalls,
  accessoryStockRules,
  printerMaintenance,
  type AccessoryKind,
  type AccessoryRow,
  type NozzleMaterial,
  type PlateType,
} from "@/db/schema/accessories";
import { locations, printers } from "@/db/schema/inventory";
import { accessoryCatalogItems } from "@/db/schema/pictures";
import type { DbLike } from "@/lib/inventory/db";
import { parseInput } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { locationOptions } from "@/lib/inventory/locations";
import { accessoryWindowHours, installWindows, PrintTime, printerStartHours } from "./hours";
import {
  accessoryCreateSchema,
  accessoryUpdateSchema,
  installSchema,
  printerStartHoursSchema,
  removeSchema,
  stockRuleSchema,
  type AccessoryCreateInput,
  type AccessoryUpdateInput,
  type InstallInput,
  type RemoveInput,
  type StockRuleInput,
} from "./schemas";
import { fitsPrinter, specKey, specTitle, type AccessorySpec } from "./spec";

export interface AccessoryView {
  id: number;
  kind: AccessoryKind;
  label: string | null;
  nozzleDiameterMm: number | null;
  nozzleMaterial: NozzleMaterial | null;
  plateType: PlateType | null;
  specKey: string;
  /** "0.4 mm hardened steel hotend". */
  title: string;
  fitsModels: string[];
  locationId: number | null;
  locationName: string | null;
  installedPrinterId: number | null;
  installedPrinterName: string | null;
  /** Start of the current install period. */
  installedAt: number | null;
  startHours: number;
  /** startHours + recorded print hours while installed. */
  hours: number;
  notes: string | null;
  /** The build plate / hotend catalog row it was picked from (accessory_catalog_items.ref), else null. */
  catalogRef: string | null;
  archivedAt: number | null;
  createdByMemberId: number | null;
  createdAt: number;
}

export interface InstallHistoryItem {
  id: number;
  printerId: number;
  printerName: string;
  installedAt: number;
  removedAt: number | null;
  hours: number;
  installedByMemberId: number | null;
  removedByMemberId: number | null;
}

export interface StockGroup {
  specKey: string;
  kind: AccessoryKind;
  title: string;
  spec: AccessorySpec;
  inStock: AccessoryView[];
  installed: AccessoryView[];
  /** Reorder minimum (null = no rule). */
  minInStock: number | null;
  low: boolean;
}

export interface PrinterInstalledView {
  printerId: number;
  name: string;
  model: string;
  /** Linked Bambu serial (printer sync), if any. */
  serial: string | null;
  hotend: AccessoryView | null;
  plate: AccessoryView | null;
  startHours: number;
  /** startHours + recorded print hours. */
  hours: number;
}

function specOf(r: Pick<AccessoryRow, "kind" | "nozzleDiameterMm" | "nozzleMaterial" | "plateType">): AccessorySpec {
  return { kind: r.kind, nozzleDiameterMm: r.nozzleDiameterMm, nozzleMaterial: r.nozzleMaterial, plateType: r.plateType };
}

/** Builds views for rows, computing hours from one PrintTime. */
function toViews(db: DbLike, rows: AccessoryRow[], time: PrintTime): AccessoryView[] {
  if (rows.length === 0) return [];
  const locNames = new Map(locationOptions(db).map((l) => [l.id, l.label]));
  // Archived locations still have names.
  for (const l of db.select({ id: locations.id, name: locations.name }).from(locations).all()) if (!locNames.has(l.id)) locNames.set(l.id, l.name);
  const printerNames = new Map(db.select({ id: printers.id, name: printers.name }).from(printers).all().map((p) => [p.id, p.name]));
  const windows = installWindows(db, rows.map((r) => r.id), time.now);
  return rows.map((r) => {
    const w = windows.get(r.id) ?? [];
    const open = w.filter((x) => x.open);
    const spec = specOf(r);
    return {
      id: r.id,
      kind: r.kind,
      label: r.label,
      nozzleDiameterMm: r.nozzleDiameterMm,
      nozzleMaterial: r.nozzleMaterial,
      plateType: r.plateType,
      specKey: specKey(spec),
      title: specTitle(spec),
      fitsModels: r.fitsModels,
      locationId: r.locationId,
      locationName: r.locationId !== null ? (locNames.get(r.locationId) ?? null) : null,
      installedPrinterId: r.installedPrinterId,
      installedPrinterName: r.installedPrinterId !== null ? (printerNames.get(r.installedPrinterId) ?? null) : null,
      installedAt: open.length ? Math.max(...open.map((x) => x.from)) : null,
      startHours: r.startHours,
      hours: r.startHours + accessoryWindowHours(time, w),
      notes: r.notes,
      catalogRef: r.catalogRef,
      archivedAt: r.archivedAt,
      createdByMemberId: r.createdByMemberId,
      createdAt: r.createdAt,
    };
  });
}

function sortRows(rows: AccessoryRow[]): AccessoryRow[] {
  return rows.sort(
    (a, b) =>
      a.kind.localeCompare(b.kind) ||
      specKey(specOf(a)).localeCompare(specKey(specOf(b))) ||
      (a.label ?? "").localeCompare(b.label ?? "") ||
      a.id - b.id,
  );
}

export function listAccessories(db: DbLike, opts: { includeArchived?: boolean; now?: number } = {}): AccessoryView[] {
  const now = opts.now ?? Date.now();
  const rows = db
    .select()
    .from(accessories)
    .where(opts.includeArchived ? undefined : isNull(accessories.archivedAt))
    .all();
  return toViews(db, sortRows(rows), new PrintTime(db, now));
}

export function getAccessory(db: DbLike, id: number, now = Date.now()): AccessoryView | null {
  const row = db.select().from(accessories).where(eq(accessories.id, id)).get();
  return row ? toViews(db, [row], new PrintTime(db, now))[0] : null;
}

export function accessoryInstallHistory(db: DbLike, accessoryId: number, now = Date.now()): InstallHistoryItem[] {
  const time = new PrintTime(db, now);
  const printerNames = new Map(db.select({ id: printers.id, name: printers.name }).from(printers).all().map((p) => [p.id, p.name]));
  return db
    .select()
    .from(accessoryInstalls)
    .where(eq(accessoryInstalls.accessoryId, accessoryId))
    .orderBy(desc(accessoryInstalls.installedAt), desc(accessoryInstalls.id))
    .all()
    .map((r) => ({
      id: r.id,
      printerId: r.printerId,
      printerName: printerNames.get(r.printerId) ?? "A removed printer",
      installedAt: r.installedAt,
      removedAt: r.removedAt,
      hours: time.printerHours(r.printerId, r.installedAt, r.removedAt ?? now),
      installedByMemberId: r.installedByMemberId,
      removedByMemberId: r.removedByMemberId,
    }));
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

function requireRow(db: DbLike, id: number): AccessoryRow {
  const row = db.select().from(accessories).where(eq(accessories.id, id)).get();
  if (!row) throw new InventoryError("not_found", "That hotend or plate doesn't exist.");
  return row;
}

function requireActivePrinter(db: DbLike, id: number) {
  const p = db.select().from(printers).where(eq(printers.id, id)).get();
  if (!p) throw new InventoryError("not_found", "That printer doesn't exist.", "printerId");
  if (p.archivedAt) throw new InventoryError("invalid", `${p.name} is archived. Restore it under Locations first.`, "printerId");
  return p;
}

/** A shelf / dry box / other place for stock (not an AMS slot or a spool holder). */
function checkStockLocation(db: DbLike, id: number | null | undefined, field: string): number | null {
  if (id === null || id === undefined) return null;
  const loc = db.select().from(locations).where(eq(locations.id, id)).get();
  if (!loc || loc.archivedAt) throw new InventoryError("invalid", "Pick a location that exists.", field);
  if (loc.type === "ams_slot" || loc.type === "external_holder" || loc.amsUnitId !== null) {
    throw new InventoryError("invalid", "Pick a shelf or box, not a filament slot.", field);
  }
  return id;
}

function itemName(row: AccessoryRow): string {
  const title = specTitle(specOf(row));
  return row.label ? `${title} (${row.label})` : title;
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export interface CreateResult {
  created: AccessoryView[];
  /** The item put back in stock when the new one was installed right away. */
  replaced: AccessoryView | null;
}

/** Adds `quantity` identical items; with installOnPrinterId (quantity 1) installs it right away. */
export function createAccessories(db: DbLike, input: AccessoryCreateInput, memberId: number | null, now = Date.now()): CreateResult {
  const v = parseInput(accessoryCreateSchema, input);
  return db.transaction((tx) => {
    if (v.catalogRef) {
      const item = tx
        .select({ kind: accessoryCatalogItems.kind })
        .from(accessoryCatalogItems)
        .where(and(eq(accessoryCatalogItems.ref, v.catalogRef), isNull(accessoryCatalogItems.staleAt)))
        .get();
      if (!item || item.kind !== v.kind) throw new InventoryError("invalid", "That catalog item isn't available. Pick it again or fill in the details yourself.", "catalogRef");
    }
    const locationId = v.installOnPrinterId ? null : checkStockLocation(tx, v.locationId, "locationId");
    const ids: number[] = [];
    for (let i = 0; i < v.quantity; i++) {
      const row = tx
        .insert(accessories)
        .values({
          kind: v.kind,
          label: v.label ?? null,
          nozzleDiameterMm: v.kind === "hotend" ? v.nozzleDiameterMm! : null,
          nozzleMaterial: v.kind === "hotend" ? v.nozzleMaterial! : null,
          plateType: v.kind === "build_plate" ? v.plateType! : null,
          fitsModels: v.fitsModels,
          locationId,
          startHours: v.startHours,
          notes: v.notes ?? null,
          catalogRef: v.catalogRef ?? null,
          createdByMemberId: memberId,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: accessories.id })
        .get();
      ids.push(row.id);
    }
    let replaced: AccessoryView | null = null;
    if (v.installOnPrinterId) {
      replaced = installAccessory(tx, { accessoryId: ids[0], printerId: v.installOnPrinterId, previousLocationId: v.previousLocationId ?? null }, memberId, now).replaced;
    }
    const rows = tx.select().from(accessories).where(inArray(accessories.id, ids)).all();
    return { created: toViews(tx, sortRows(rows), new PrintTime(tx, now)), replaced };
  });
}

export function updateAccessory(db: DbLike, id: number, input: AccessoryUpdateInput, now = Date.now()): AccessoryView {
  const v = parseInput(accessoryUpdateSchema, input);
  return db.transaction((tx) => {
    const row = requireRow(tx, id);
    const set: Partial<typeof accessories.$inferInsert> = { updatedAt: now };
    if (v.label !== undefined) set.label = v.label;
    if (v.notes !== undefined) set.notes = v.notes;
    if (v.startHours !== undefined) set.startHours = v.startHours;
    if (v.fitsModels !== undefined) set.fitsModels = v.fitsModels;
    if (row.kind === "hotend") {
      if (v.nozzleDiameterMm !== undefined) set.nozzleDiameterMm = v.nozzleDiameterMm;
      if (v.nozzleMaterial !== undefined) set.nozzleMaterial = v.nozzleMaterial;
    } else if (v.plateType !== undefined) {
      set.plateType = v.plateType;
    }
    if (v.locationId !== undefined) {
      if (row.installedPrinterId !== null && v.locationId !== null) {
        throw new InventoryError("invalid", "It's on a printer. Take it off the printer to put it somewhere.", "locationId");
      }
      if (row.installedPrinterId === null) set.locationId = checkStockLocation(tx, v.locationId, "locationId");
    }
    const fits = set.fitsModels ?? row.fitsModels;
    if (row.installedPrinterId !== null) {
      const p = tx.select().from(printers).where(eq(printers.id, row.installedPrinterId)).get();
      if (p && !fitsPrinter(fits, p.model)) {
        throw new InventoryError("invalid", `It's installed on ${p.name} (${p.model}), so it has to fit that model.`, "fitsModels");
      }
    }
    tx.update(accessories).set(set).where(eq(accessories.id, id)).run();
    return getAccessory(tx, id, now)!;
  });
}

export interface InstallResult {
  installed: AccessoryView;
  /** The item of the same kind that was on the printer and went back in stock. */
  replaced: AccessoryView | null;
}

/**
 * Installs an item on a printer. If the printer had one of the same kind it goes back in stock at
 * previousLocationId (or no place set). If the item was on another printer it moves.
 */
export function installAccessory(db: DbLike, input: InstallInput, memberId: number | null, now = Date.now()): InstallResult {
  const v = parseInput(installSchema, input);
  return db.transaction((tx) => {
    const row = requireRow(tx, v.accessoryId);
    const printer = requireActivePrinter(tx, v.printerId);
    if (row.archivedAt) throw new InventoryError("invalid", `${itemName(row)} is archived. Restore it first.`);
    if (row.installedPrinterId === printer.id) throw new InventoryError("conflict", `${itemName(row)} is already on ${printer.name}.`);
    if (!fitsPrinter(row.fitsModels, printer.model)) {
      throw new InventoryError(
        "invalid",
        `${itemName(row)} is marked for ${row.fitsModels.join(", ")}; ${printer.name} is a ${printer.model}. Edit what it fits if that's wrong.`,
        "printerId",
      );
    }
    const previousLocationId = checkStockLocation(tx, v.previousLocationId, "previousLocationId");

    // The one it replaces goes back in stock.
    const current = tx
      .select()
      .from(accessories)
      .where(and(eq(accessories.installedPrinterId, printer.id), eq(accessories.kind, row.kind)))
      .get();
    if (current) takeOff(tx, current.id, previousLocationId, memberId, now);
    // Moving from another printer: close that period first.
    if (row.installedPrinterId !== null) takeOff(tx, row.id, null, memberId, now);

    tx.update(accessories).set({ installedPrinterId: printer.id, locationId: null, updatedAt: now }).where(eq(accessories.id, row.id)).run();
    tx.insert(accessoryInstalls).values({ accessoryId: row.id, printerId: printer.id, installedAt: now, installedByMemberId: memberId }).run();
    return {
      installed: getAccessory(tx, row.id, now)!,
      replaced: current ? getAccessory(tx, current.id, now) : null,
    };
  });
}

function takeOff(tx: DbLike, accessoryId: number, locationId: number | null, memberId: number | null, now: number): void {
  tx.update(accessoryInstalls)
    .set({ removedAt: now, removedByMemberId: memberId })
    .where(and(eq(accessoryInstalls.accessoryId, accessoryId), isNull(accessoryInstalls.removedAt)))
    .run();
  tx.update(accessories).set({ installedPrinterId: null, locationId, updatedAt: now }).where(eq(accessories.id, accessoryId)).run();
}

/** Takes an item off its printer and puts it in stock at `locationId` (or no place set). */
export function removeAccessory(db: DbLike, input: RemoveInput, memberId: number | null, now = Date.now()): AccessoryView {
  const v = parseInput(removeSchema, input);
  return db.transaction((tx) => {
    const row = requireRow(tx, v.accessoryId);
    if (row.installedPrinterId === null) throw new InventoryError("conflict", `${itemName(row)} isn't on a printer.`);
    takeOff(tx, row.id, checkStockLocation(tx, v.locationId, "locationId"), memberId, now);
    return getAccessory(tx, row.id, now)!;
  });
}

export function archiveAccessory(db: DbLike, id: number, now = Date.now()): AccessoryView {
  return db.transaction((tx) => {
    const row = requireRow(tx, id);
    if (row.installedPrinterId !== null) throw new InventoryError("invalid", "It's on a printer. Take it off before archiving it.");
    if (row.archivedAt === null) tx.update(accessories).set({ archivedAt: now, updatedAt: now }).where(eq(accessories.id, id)).run();
    return getAccessory(tx, id, now)!;
  });
}

export function unarchiveAccessory(db: DbLike, id: number, now = Date.now()): AccessoryView {
  return db.transaction((tx) => {
    requireRow(tx, id);
    tx.update(accessories).set({ archivedAt: null, updatedAt: now }).where(eq(accessories.id, id)).run();
    return getAccessory(tx, id, now)!;
  });
}

// ---------------------------------------------------------------------------
// Stock and reorder
// ---------------------------------------------------------------------------

/** Sets (or with 0 removes) the reorder minimum for one spec. */
export function setStockRule(db: DbLike, input: StockRuleInput, now = Date.now()): { specKey: string; minInStock: number | null } {
  const v = parseInput(stockRuleSchema, input);
  const spec: AccessorySpec = {
    kind: v.kind,
    nozzleDiameterMm: v.kind === "hotend" ? v.nozzleDiameterMm! : null,
    nozzleMaterial: v.kind === "hotend" ? v.nozzleMaterial! : null,
    plateType: v.kind === "build_plate" ? v.plateType! : null,
  };
  const key = specKey(spec);
  return db.transaction((tx) => {
    if (v.minInStock === 0) {
      tx.delete(accessoryStockRules).where(eq(accessoryStockRules.specKey, key)).run();
      return { specKey: key, minInStock: null };
    }
    tx.insert(accessoryStockRules)
      .values({ specKey: key, ...spec, minInStock: v.minInStock, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: accessoryStockRules.specKey, set: { minInStock: v.minInStock, updatedAt: now } })
      .run();
    return { specKey: key, minInStock: v.minInStock };
  });
}

/** Every spec that has items or a rule, hotends first, with spares in stock and what's installed. */
export function accessoryStock(db: DbLike, now = Date.now()): StockGroup[] {
  const items = listAccessories(db, { now });
  const rules = db.select().from(accessoryStockRules).all();
  const groups = new Map<string, StockGroup>();
  const group = (key: string, spec: AccessorySpec): StockGroup => {
    let g = groups.get(key);
    if (!g) {
      g = { specKey: key, kind: spec.kind, title: specTitle(spec), spec, inStock: [], installed: [], minInStock: null, low: false };
      groups.set(key, g);
    }
    return g;
  };
  for (const it of items) {
    const g = group(it.specKey, { kind: it.kind, nozzleDiameterMm: it.nozzleDiameterMm, nozzleMaterial: it.nozzleMaterial, plateType: it.plateType });
    (it.installedPrinterId !== null ? g.installed : g.inStock).push(it);
  }
  for (const r of rules) {
    const g = group(r.specKey, { kind: r.kind, nozzleDiameterMm: r.nozzleDiameterMm, nozzleMaterial: r.nozzleMaterial, plateType: r.plateType });
    g.minInStock = r.minInStock;
  }
  for (const g of groups.values()) g.low = g.minInStock !== null && g.inStock.length < g.minInStock;
  return [...groups.values()].sort((a, b) => (a.kind === b.kind ? a.specKey.localeCompare(b.specKey, "en", { numeric: true }) : a.kind === "hotend" ? -1 : 1));
}

export function reorderAlerts(db: DbLike, now = Date.now()): StockGroup[] {
  return accessoryStock(db, now).filter((g) => g.low);
}

// ---------------------------------------------------------------------------
// Printers
// ---------------------------------------------------------------------------

/** Every active printer with its installed hotend and plate and its hours. */
export function installedOnPrinters(db: DbLike, now = Date.now()): PrinterInstalledView[] {
  const rows = db.select().from(printers).where(isNull(printers.archivedAt)).orderBy(asc(printers.name), asc(printers.id)).all();
  if (rows.length === 0) return [];
  const time = new PrintTime(db, now);
  const installed = db
    .select()
    .from(accessories)
    .where(inArray(accessories.installedPrinterId, rows.map((p) => p.id)))
    .all();
  const views = toViews(db, installed, time);
  const start = printerStartHours(db, rows.map((p) => p.id));
  return rows.map((p) => {
    const s = start.get(p.id) ?? 0;
    return {
      printerId: p.id,
      name: p.name,
      model: p.model,
      serial: p.cloudDeviceId ?? p.serial,
      hotend: views.find((a) => a.installedPrinterId === p.id && a.kind === "hotend") ?? null,
      plate: views.find((a) => a.installedPrinterId === p.id && a.kind === "build_plate") ?? null,
      startHours: s,
      hours: s + time.printerHours(p.id),
    };
  });
}

/** Sets the hours a printer had before SPOOLROOM recorded its prints. */
export function setPrinterStartHours(db: DbLike, input: { printerId?: unknown; startHours?: unknown }, now = Date.now()): number {
  const v = parseInput(printerStartHoursSchema, input);
  return db.transaction((tx) => {
    const p = tx.select().from(printers).where(eq(printers.id, v.printerId)).get();
    if (!p) throw new InventoryError("not_found", "That printer doesn't exist.");
    tx.insert(printerMaintenance)
      .values({ printerId: v.printerId, startHours: v.startHours, updatedAt: now })
      .onConflictDoUpdate({ target: printerMaintenance.printerId, set: { startHours: v.startHours, updatedAt: now } })
      .run();
    return v.startHours;
  });
}

/** Printer models for the "fits" choices: the known list plus every printer's model. */
export function fitsModelOptions(db: DbLike, known: readonly string[]): string[] {
  const out: string[] = [];
  const add = (m: string) => {
    const t = m.trim();
    if (t && t.toLowerCase() !== "other" && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  };
  for (const m of known) add(m);
  for (const p of db.select({ model: printers.model }).from(printers).where(isNull(printers.archivedAt)).all()) add(p.model);
  return out;
}

/** Stock items that could go on a printer (not archived, fit its model), hotends or plates. */
export function installCandidates(db: DbLike, printerId: number, kind: AccessoryKind, now = Date.now()): AccessoryView[] {
  const p = db.select().from(printers).where(eq(printers.id, printerId)).get();
  if (!p) return [];
  return listAccessories(db, { now }).filter((a) => a.kind === kind && a.installedPrinterId !== printerId && fitsPrinter(a.fitsModels, p.model));
}

/** Shelves, dry boxes and other places an accessory can be stored (no filament slots). */
export function stockLocationOptions(db: DbLike): { id: number; label: string }[] {
  return locationOptions(db)
    .filter((l) => l.printerId === null && l.type !== "ams_slot" && l.type !== "external_holder")
    .map((l) => ({ id: l.id, label: l.label }));
}
