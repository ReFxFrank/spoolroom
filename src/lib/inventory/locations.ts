// Locations (shelves, dry boxes, AMS slots) and printers with their AMS units.
import "server-only";
import { and, asc, count, eq, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import {
  amsUnits,
  locations,
  printers,
  spools,
  type AmsUnit,
  type AmsUnitKind,
  type Location,
  type LocationType,
  type Printer,
} from "@/db/schema/inventory";
import { definedOnly, parseInput, type DbLike } from "./db";
import { InventoryError, isUniqueViolation } from "./errors";
import { locationPathMap, selectSpoolItems, type SpoolListItem } from "./queries";
import {
  amsUnitInputSchema,
  locationInputSchema,
  locationUpdateSchema,
  printerInputSchema,
  printerUpdateSchema,
  type AmsUnitInput,
  type LocationInput,
  type LocationUpdateInput,
  type PrinterInput,
  type PrinterUpdateInput,
} from "./schemas";

// ---------------------------------------------------------------------------
// Location tree
// ---------------------------------------------------------------------------

export interface LocationNode extends Location {
  /** Full path label. */
  label: string;
  /** Non-archived spools directly in this location. */
  spoolCount: number;
  /** Non-archived spools here and in every descendant. */
  totalSpoolCount: number;
  children: LocationNode[];
}

function activeSpoolCounts(db: DbLike): Map<number, number> {
  return new Map(
    db
      .select({ locationId: spools.locationId, n: count() })
      .from(spools)
      .where(and(isNotNull(spools.locationId), ne(spools.status, "archived")))
      .groupBy(spools.locationId)
      .all()
      .map((r) => [r.locationId!, r.n]),
  );
}

/**
 * Shelves, dry boxes and other hand-made locations as a tree (AMS slots are listed under their
 * printer by listPrinters, so they're left out unless `includeSlots`).
 */
export function listLocationTree(
  db: DbLike,
  opts: { includeArchived?: boolean; includeSlots?: boolean } = {},
): LocationNode[] {
  const rows = db
    .select()
    .from(locations)
    .orderBy(asc(locations.sortOrder), asc(locations.name), asc(locations.id))
    .all()
    .filter((l) => (opts.includeArchived || !l.archivedAt) && (opts.includeSlots || l.amsUnitId === null));
  const counts = activeSpoolCounts(db);
  const paths = locationPathMap(db);
  const nodes = new Map<number, LocationNode>(
    rows.map((l) => [
      l.id,
      { ...l, label: paths.get(l.id)?.label ?? l.name, spoolCount: counts.get(l.id) ?? 0, totalSpoolCount: 0, children: [] },
    ]),
  );
  const roots: LocationNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId !== null ? nodes.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const total = (n: LocationNode, seen: Set<number>): number => {
    if (seen.has(n.id)) return 0;
    seen.add(n.id);
    n.totalSpoolCount = n.spoolCount + n.children.reduce((sum, c) => sum + total(c, seen), 0);
    return n.totalSpoolCount;
  };
  const seen = new Set<number>();
  for (const r of roots) total(r, seen);
  return roots;
}

export interface LocationOption {
  id: number;
  /** Full path, e.g. "Garage › Dry box 2" or "P1S · AMS 1 · Slot 2". */
  label: string;
  type: LocationType;
  printerId: number | null;
}

/** Every non-archived location for pickers: hand-made locations in tree order, then printer slots. */
export function locationOptions(db: DbLike): LocationOption[] {
  const paths = locationPathMap(db);
  const active = [...paths.values()].filter((l) => !l.archivedAt);
  const manual = active.filter((l) => l.amsUnitId === null).sort((a, b) => a.label.localeCompare(b.label));
  const unitOrder = new Map(
    db
      .select({ id: amsUnits.id, printerId: amsUnits.printerId, unitIndex: amsUnits.unitIndex })
      .from(amsUnits)
      .all()
      .map((u) => [u.id, u]),
  );
  const archivedPrinters = new Set(
    db.select({ id: printers.id }).from(printers).where(isNotNull(printers.archivedAt)).all().map((p) => p.id),
  );
  const slots = active
    .filter((l) => l.amsUnitId !== null && !(l.printerId !== null && archivedPrinters.has(l.printerId)))
    .sort((a, b) => {
      const ua = unitOrder.get(a.amsUnitId!);
      const ub = unitOrder.get(b.amsUnitId!);
      return (
        (ua?.printerId ?? 0) - (ub?.printerId ?? 0) ||
        (ua?.unitIndex ?? 0) - (ub?.unitIndex ?? 0) ||
        (a.trayIndex ?? 0) - (b.trayIndex ?? 0)
      );
    });
  return [...manual, ...slots].map((l) => ({ id: l.id, label: l.label, type: l.type, printerId: l.printerId }));
}

export function getLocation(db: DbLike, id: number): Location | null {
  return db.select().from(locations).where(eq(locations.id, id)).get() ?? null;
}

function requireLocation(db: DbLike, id: number): Location {
  const loc = getLocation(db, id);
  if (!loc) throw new InventoryError("not_found", "That location doesn't exist.");
  return loc;
}

function checkParent(db: DbLike, parentId: number | null | undefined, selfId?: number): void {
  if (parentId === null || parentId === undefined) return;
  const parent = getLocation(db, parentId);
  if (!parent) throw new InventoryError("invalid", "The parent location doesn't exist.", "parentId");
  if (parent.amsUnitId !== null) {
    throw new InventoryError("invalid", "An AMS slot can't contain other locations.", "parentId");
  }
  if (selfId === undefined) return;
  // Walk up from the new parent: reaching selfId means a cycle.
  const seen = new Set<number>();
  for (let cur: Location | null = parent; cur; cur = cur.parentId !== null ? getLocation(db, cur.parentId) : null) {
    if (cur.id === selfId) {
      throw new InventoryError("invalid", "A location can't be inside itself or one of its own children.", "parentId");
    }
    if (seen.has(cur.id)) break;
    seen.add(cur.id);
  }
}

export function createLocation(db: DbLike, input: LocationInput): Location {
  const v = parseInput(locationInputSchema, input);
  checkParent(db, v.parentId);
  return db
    .insert(locations)
    .values({
      name: v.name,
      type: v.type,
      parentId: v.parentId ?? null,
      sortOrder: v.sortOrder ?? 0,
      notes: v.notes ?? null,
    })
    .returning()
    .get();
}

export function updateLocation(db: DbLike, id: number, input: LocationUpdateInput): Location {
  const current = requireLocation(db, id);
  const v = parseInput(locationUpdateSchema, input);
  const isSlot = current.amsUnitId !== null;
  if (isSlot) {
    if (v.type !== undefined && v.type !== current.type) {
      throw new InventoryError("invalid", "AMS slots keep their type.", "type");
    }
    if (v.parentId !== undefined && v.parentId !== null) {
      throw new InventoryError("invalid", "AMS slots belong to their printer, not another location.", "parentId");
    }
  } else if (v.type === "ams_slot") {
    throw new InventoryError("invalid", "AMS slots are added with their AMS unit.", "type");
  }
  if (v.parentId !== undefined) checkParent(db, v.parentId, id);
  const patch = definedOnly({
    name: v.name,
    type: v.type,
    parentId: isSlot ? undefined : v.parentId,
    sortOrder: v.sortOrder === null ? 0 : v.sortOrder,
    notes: v.notes,
  });
  if (Object.keys(patch).length === 0) return current;
  return db.update(locations).set(patch).where(eq(locations.id, id)).returning().get()!;
}

/** Archives a location. Refused while non-archived spools or child locations are still in it. */
export function archiveLocation(db: DbLike, id: number, now = new Date()): Location {
  const current = requireLocation(db, id);
  if (current.archivedAt) return current;
  const spoolCount = activeSpoolCounts(db).get(id) ?? 0;
  if (spoolCount > 0) {
    throw new InventoryError(
      "restricted",
      `Move the ${spoolCount} spool${spoolCount === 1 ? "" : "s"} out of ${current.name} first.`,
    );
  }
  const children =
    db
      .select({ n: count() })
      .from(locations)
      .where(and(eq(locations.parentId, id), isNull(locations.archivedAt)))
      .get()?.n ?? 0;
  if (children > 0) throw new InventoryError("restricted", `Move or archive the locations inside ${current.name} first.`);
  return db.update(locations).set({ archivedAt: now }).where(eq(locations.id, id)).returning().get()!;
}

export function unarchiveLocation(db: DbLike, id: number): Location {
  requireLocation(db, id);
  return db.update(locations).set({ archivedAt: null }).where(eq(locations.id, id)).returning().get()!;
}

/** True delete for a hand-made location nothing points at (no spools of any status, no children). */
export function deleteLocationIfUnused(db: DbLike, id: number): void {
  const current = requireLocation(db, id);
  if (current.amsUnitId !== null) {
    throw new InventoryError("restricted", "AMS slots are removed with their AMS unit.");
  }
  const used =
    db
      .select({ n: count() })
      .from(spools)
      .where(or(eq(spools.locationId, id), eq(spools.lastSlotLocationId, id)))
      .get()?.n ?? 0;
  if (used > 0) throw new InventoryError("restricted", `${current.name} has spools on record. Archive it instead.`);
  const children = db.select({ n: count() }).from(locations).where(eq(locations.parentId, id)).get()?.n ?? 0;
  if (children > 0) throw new InventoryError("restricted", `${current.name} has locations inside it. Archive it instead.`);
  db.delete(locations).where(eq(locations.id, id)).run();
}

// ---------------------------------------------------------------------------
// Printers and AMS units
// ---------------------------------------------------------------------------

export const AMS_TRAY_COUNT: Readonly<Record<AmsUnitKind, number>> = {
  ams: 4,
  ams2_pro: 4,
  ams_lite: 4,
  ams_ht: 1,
  external: 1,
};

export const AMS_KIND_LABEL: Readonly<Record<AmsUnitKind, string>> = {
  ams: "AMS",
  ams2_pro: "AMS 2 Pro",
  ams_lite: "AMS lite",
  ams_ht: "AMS HT",
  external: "External spool",
};

/**
 * Default unit index per kind, mirroring how Bambu printers number trays in their reports
 * (AMS units from 0, AMS HT from 128, the external holder 254). Phase 5 reconciles these with
 * what the printer actually reports; they only need to be unique per printer now.
 */
const UNIT_INDEX_BASE: Readonly<Record<AmsUnitKind, number>> = {
  ams: 0,
  ams2_pro: 0,
  ams_lite: 0,
  ams_ht: 128,
  external: 254,
};

function defaultUnitName(kind: AmsUnitKind, unitIndex: number): string {
  switch (kind) {
    case "ams":
      return `AMS ${unitIndex + 1}`;
    case "ams2_pro":
      return `AMS 2 Pro ${unitIndex + 1}`;
    case "ams_lite":
      return "AMS lite";
    case "ams_ht":
      return `AMS HT ${unitIndex >= 128 ? unitIndex - 127 : unitIndex + 1}`;
    case "external":
      return "External";
  }
}

export function slotName(printerName: string, unitName: string, trayIndex: number, trayCount: number): string {
  return trayCount > 1 ? `${printerName} · ${unitName} · Slot ${trayIndex + 1}` : `${printerName} · ${unitName}`;
}

export interface SlotView {
  location: Location;
  trayIndex: number;
  /** Non-archived spools in the slot (normally zero or one), most recently updated first. */
  spools: SpoolListItem[];
  /** First of `spools`, or null when the slot is empty. */
  spool: SpoolListItem | null;
}

export interface AmsUnitView extends AmsUnit {
  displayName: string;
  slots: SlotView[];
}

export interface PrinterView extends Printer {
  units: AmsUnitView[];
}

export function listPrinters(db: DbLike, opts: { includeArchived?: boolean } = {}): PrinterView[] {
  const printerRows = db
    .select()
    .from(printers)
    .where(opts.includeArchived ? undefined : isNull(printers.archivedAt))
    .orderBy(asc(printers.name), asc(printers.id))
    .all();
  if (printerRows.length === 0) return [];
  const ids = printerRows.map((p) => p.id);
  const units = db
    .select()
    .from(amsUnits)
    .where(inArray(amsUnits.printerId, ids))
    .orderBy(asc(amsUnits.unitIndex))
    .all();
  const slotRows = db
    .select()
    .from(locations)
    .where(and(inArray(locations.printerId, ids), isNotNull(locations.amsUnitId)))
    .orderBy(asc(locations.trayIndex))
    .all();
  const slotIds = slotRows.map((l) => l.id);
  const slotSpools = slotIds.length
    ? selectSpoolItems(db, and(inArray(spools.locationId, slotIds), ne(spools.status, "archived")))
    : [];
  slotSpools.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id - a.id);

  return printerRows.map((p) => ({
    ...p,
    units: units
      .filter((u) => u.printerId === p.id)
      .map((u) => ({
        ...u,
        displayName: u.name ?? defaultUnitName(u.kind, u.unitIndex),
        slots: slotRows
          .filter((l) => l.amsUnitId === u.id)
          .map((l) => {
            const inSlot = slotSpools.filter((s) => s.locationId === l.id);
            return { location: l, trayIndex: l.trayIndex ?? 0, spools: inSlot, spool: inSlot[0] ?? null };
          }),
      })),
  }));
}

export function getPrinter(db: DbLike, id: number): PrinterView | null {
  return listPrinters(db, { includeArchived: true }).find((p) => p.id === id) ?? null;
}

function requirePrinter(db: DbLike, id: number): Printer {
  const p = db.select().from(printers).where(eq(printers.id, id)).get();
  if (!p) throw new InventoryError("not_found", "That printer doesn't exist.");
  return p;
}

function serialTaken(): InventoryError {
  return new InventoryError("conflict", "Another printer already has that serial number.", "serial");
}

export function createPrinter(db: DbLike, input: PrinterInput): Printer {
  const v = parseInput(printerInputSchema, input);
  try {
    return db
      .insert(printers)
      .values({ name: v.name, model: v.model, serial: v.serial ?? null, notes: v.notes ?? null })
      .returning()
      .get();
  } catch (e) {
    if (isUniqueViolation(e)) throw serialTaken();
    throw e;
  }
}

/** Renaming a printer renames its slot locations too (their names start with the printer name). */
export function updatePrinter(db: DbLike, id: number, input: PrinterUpdateInput): Printer {
  const current = requirePrinter(db, id);
  const v = parseInput(printerUpdateSchema, input);
  const patch = definedOnly({ name: v.name, model: v.model, serial: v.serial, notes: v.notes });
  if (Object.keys(patch).length === 0) return current;
  try {
    return db.transaction((tx) => {
      const updated = tx.update(printers).set(patch).where(eq(printers.id, id)).returning().get()!;
      if (v.name !== undefined && v.name !== current.name) renameSlots(tx, updated);
      return updated;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw serialTaken();
    throw e;
  }
}

function renameSlots(db: DbLike, printer: Printer): void {
  const units = db.select().from(amsUnits).where(eq(amsUnits.printerId, printer.id)).all();
  for (const u of units) {
    const unitName = u.name ?? defaultUnitName(u.kind, u.unitIndex);
    const slots = db.select().from(locations).where(eq(locations.amsUnitId, u.id)).all();
    for (const s of slots) {
      db.update(locations)
        .set({ name: slotName(printer.name, unitName, s.trayIndex ?? 0, u.trayCount) })
        .where(eq(locations.id, s.id))
        .run();
    }
  }
}

export function archivePrinter(db: DbLike, id: number, now = new Date()): Printer {
  const current = requirePrinter(db, id);
  if (current.archivedAt) return current;
  return db.update(printers).set({ archivedAt: now }).where(eq(printers.id, id)).returning().get()!;
}

export function unarchivePrinter(db: DbLike, id: number): Printer {
  requirePrinter(db, id);
  return db.update(printers).set({ archivedAt: null }).where(eq(printers.id, id)).returning().get()!;
}

/** Adds an AMS unit (or external holder) and one slot location per tray. */
export function addAmsUnit(db: DbLike, input: AmsUnitInput): { unit: AmsUnit; slots: Location[] } {
  const v = parseInput(amsUnitInputSchema, input);
  return db.transaction((tx) => {
    const printer = tx.select().from(printers).where(eq(printers.id, v.printerId)).get();
    if (!printer) throw new InventoryError("invalid", "That printer doesn't exist.", "printerId");
    const used = new Set(
      tx
        .select({ unitIndex: amsUnits.unitIndex })
        .from(amsUnits)
        .where(eq(amsUnits.printerId, printer.id))
        .all()
        .map((u) => u.unitIndex),
    );
    let unitIndex: number;
    if (v.unitIndex !== null && v.unitIndex !== undefined) {
      if (used.has(v.unitIndex)) {
        throw new InventoryError("conflict", `${printer.name} already has a unit with index ${v.unitIndex}.`, "unitIndex");
      }
      unitIndex = v.unitIndex;
    } else {
      unitIndex = UNIT_INDEX_BASE[v.kind];
      while (used.has(unitIndex) && unitIndex < 255) unitIndex++;
      if (used.has(unitIndex)) throw new InventoryError("conflict", "No free unit index left on this printer.", "unitIndex");
    }
    const trayCount = AMS_TRAY_COUNT[v.kind];
    const unit = tx
      .insert(amsUnits)
      .values({ printerId: printer.id, unitIndex, kind: v.kind, trayCount, name: v.name ?? null })
      .returning()
      .get();
    const unitName = unit.name ?? defaultUnitName(unit.kind, unit.unitIndex);
    const slotType: LocationType = v.kind === "external" ? "external_holder" : "ams_slot";
    const slots = Array.from({ length: trayCount }, (_, trayIndex) =>
      tx
        .insert(locations)
        .values({
          name: slotName(printer.name, unitName, trayIndex, trayCount),
          type: slotType,
          printerId: printer.id,
          amsUnitId: unit.id,
          trayIndex,
          sortOrder: trayIndex,
        })
        .returning()
        .get(),
    );
    return { unit, slots };
  });
}

/** Removes an AMS unit and its slot locations; refused while any spool sits in one of its slots. */
export function removeAmsUnit(db: DbLike, unitId: number): void {
  db.transaction((tx) => {
    const unit = tx.select().from(amsUnits).where(eq(amsUnits.id, unitId)).get();
    if (!unit) throw new InventoryError("not_found", "That AMS unit doesn't exist.");
    const slotIds = tx
      .select({ id: locations.id })
      .from(locations)
      .where(eq(locations.amsUnitId, unitId))
      .all()
      .map((l) => l.id);
    if (slotIds.length) {
      const inSlots = tx.select({ n: count() }).from(spools).where(inArray(spools.locationId, slotIds)).get()?.n ?? 0;
      if (inSlots > 0) {
        throw new InventoryError(
          "restricted",
          `Move the ${inSlots} spool${inSlots === 1 ? "" : "s"} out of this unit's slots first.`,
        );
      }
    }
    // Slot locations cascade with the unit; spools' lastSlotLocationId is set to null.
    tx.delete(amsUnits).where(eq(amsUnits.id, unitId)).run();
  });
}

// ---------------------------------------------------------------------------
// Printer sync (Phase 5): finding a printer and its slots from what a printer reports
// ---------------------------------------------------------------------------

/**
 * The SPOOLROOM printer for a Bambu serial: the one linked to it (cloud_device_id), else the one
 * whose serial matches. Archived printers are ignored (their slots don't take reports).
 */
export function findPrinterBySerial(db: DbLike, serial: string): Printer | null {
  const rows = db
    .select()
    .from(printers)
    .where(and(isNull(printers.archivedAt), or(eq(printers.cloudDeviceId, serial), eq(printers.serial, serial))))
    .all();
  return rows.find((p) => p.cloudDeviceId === serial) ?? rows[0] ?? null;
}

/** The slot location of (printer, unit index as reported, tray index), or null. Archived slots count as missing. */
export function findSlotLocation(db: DbLike, printerId: number, unitIndex: number, trayIndex: number): Location | null {
  const row = db
    .select({ location: locations })
    .from(locations)
    .innerJoin(amsUnits, eq(locations.amsUnitId, amsUnits.id))
    .where(and(eq(amsUnits.printerId, printerId), eq(amsUnits.unitIndex, unitIndex), eq(locations.trayIndex, trayIndex)))
    .get();
  return row && !row.location.archivedAt ? row.location : null;
}

/** Every slot of a printer with its unit index (for print snapshots and reconciling). */
export function printerSlotLocations(db: DbLike, printerId: number): { location: Location; unitIndex: number; trayIndex: number }[] {
  return db
    .select({ location: locations, unitIndex: amsUnits.unitIndex })
    .from(locations)
    .innerJoin(amsUnits, eq(locations.amsUnitId, amsUnits.id))
    .where(eq(amsUnits.printerId, printerId))
    .orderBy(asc(amsUnits.unitIndex), asc(locations.trayIndex))
    .all()
    .map((r) => ({ location: r.location, unitIndex: r.unitIndex, trayIndex: r.location.trayIndex ?? 0 }));
}

/** The printer, unit index and tray index of a slot location (null for hand-made locations). */
export function slotAddress(
  db: DbLike,
  locationId: number,
): { location: Location; printer: Printer; unitIndex: number; trayIndex: number } | null {
  const row = db
    .select({ location: locations, printer: printers, unitIndex: amsUnits.unitIndex })
    .from(locations)
    .innerJoin(amsUnits, eq(locations.amsUnitId, amsUnits.id))
    .innerJoin(printers, eq(amsUnits.printerId, printers.id))
    .where(eq(locations.id, locationId))
    .get();
  return row ? { location: row.location, printer: row.printer, unitIndex: row.unitIndex, trayIndex: row.location.trayIndex ?? 0 } : null;
}

/**
 * Corrects an AMS unit's kind to what the printer reports (Phase 1 guessed "AMS" for an AMS 2 Pro).
 * Only between kinds with the same tray count, so the slot locations stay valid.
 */
export function setAmsUnitKind(db: DbLike, unitId: number, kind: AmsUnitKind): AmsUnit {
  const unit = db.select().from(amsUnits).where(eq(amsUnits.id, unitId)).get();
  if (!unit) throw new InventoryError("not_found", "That AMS unit doesn't exist.");
  if (unit.kind === kind) return unit;
  if (AMS_TRAY_COUNT[kind] !== unit.trayCount) {
    throw new InventoryError("invalid", `A ${AMS_KIND_LABEL[kind]} has ${AMS_TRAY_COUNT[kind]} slots; this unit has ${unit.trayCount}.`, "kind");
  }
  return db.update(amsUnits).set({ kind }).where(eq(amsUnits.id, unitId)).returning().get()!;
}
