/**
 * Printer sync, slot side (server-only, synchronous, db first, throws InventoryError): what sits in
 * each printer slot, mapped onto the owner's spools.
 *
 * - Tray readings: the last identity / remain the printer reported per slot (printer_sync_trays).
 * - Printer setup ("ask once"): the first report from a printer opens a prompt listing the AMS units
 *   it reported. Confirming links (or creates) the SPOOLROOM printer and its units and slot
 *   locations, then replays the current readings. Nothing is created without that confirmation.
 * - RFID trays (non-zero tray_uuid): a spool already linked to the uuid moves into the slot by
 *   itself. An unknown uuid opens a claim prompt with ranked candidates; it is never linked
 *   silently. Confirming links tray_uuid / tag_uid, moves the spool into the slot (loaded) and
 *   learns the product's ams_hex from tray_color when it has none. "New spool" materializes the
 *   catalog color and adds a spool at what the AMS reads (else its net weight). Linking a tag to an
 *   existing spool takes the AMS reading as its remaining unless a person weighed or set it
 *   (ams-follow.ts); a linked spool read again follows the AMS by the same rules.
 * - Third-party trays (no tag): the owner says "This slot holds ..." (assignSpoolToSlot). The assignment
 *   is sticky until the tray's type / color fingerprint changes; then the spool leaves the slot and
 *   The owner is asked again, with the old spool offered first. Pulling the spool out and putting it back
 *   (same fingerprint) puts the same spool back without a question. A spool the owner already put in the
 *   slot by hand is adopted.
 * - An unknown RFID spool read where SPOOLROOM had a tag-less spool: that spool leaves the slot when
 *   its assignment fingerprint or material disagrees with the tray (else it stays, as the most likely
 *   claim candidate).
 * - Removal: the spool leaves the slot (open), its last slot is remembered (moveSpool); a third-party
 *   assignment is kept as memory for the reinsertion.
 *
 * Every spool move goes through moveSpool / changeSpoolStatus (status rules, one spool per slot).
 */
import "server-only";
import { and, asc, desc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import {
  amsUnits,
  printers,
  products,
  spools,
  type AmsUnitKind,
  type Location,
  type Printer,
  type Product,
  type Spool,
} from "@/db/schema/inventory";
import { catalogItems } from "@/db/schema/catalog";
import {
  printerSyncPrompts,
  printerSyncRfidTags,
  printerSyncSlotAssignments,
  printerSyncTrays,
  type PrinterSyncPromptRow,
  type PrinterSyncSlotAssignmentRow,
  type PrinterSyncTrayRow,
  type SyncPromptKind,
  type SyncPromptStatus,
} from "@/db/schema/printer-sync";
import { materializeCatalogItem } from "@/lib/catalog/materialize";
import { assertId, type DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import {
  addAmsUnit,
  AMS_TRAY_COUNT,
  createPrinter,
  findPrinterBySerial,
  findSlotLocation,
  setAmsUnitKind,
  slotAddress,
} from "@/lib/inventory/locations";
import { selectSpoolItems, type SpoolListItem } from "@/lib/inventory/queries";
import { changeSpoolStatus, createSpools, getSpool, moveSpool, setInitialRemainingFromAms, spoolsInLocation, type EventAuthor } from "@/lib/inventory/spools";
import { amsGramsOf, applyAmsAtLink, followAmsReading } from "./ams-follow";
import { amsColorRgb, normalizeTagId, slotLabel, splitTrayIdName, type SlotRef } from "./ams-model";
import { trayFingerprint, type TrayIdentity } from "./state";
import { getDevice } from "./store";

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/** "AMS 1 slot 2", "AMS HT 1", "External spool": pure, lives in ams-model.ts (print history uses it too). */
export { slotLabel };

// ---------------------------------------------------------------------------
// Tray readings
// ---------------------------------------------------------------------------

/** What the domain needs from a parser tray (TrayState / snapshot) to record a reading. */
export interface TrayReadingInput extends TrayIdentity {
  slot: SlotRef;
  occupied: boolean | null;
  settled: boolean;
  remainPct: number | null;
  remainG: number | null;
  weightG: number | null;
}

/** A tray reading as stored, with typed fields. */
export type TrayReading = PrinterSyncTrayRow;

function cleanUuid(v: string | null | undefined): string | null {
  const id = normalizeTagId(v ?? null);
  return id && id.length >= 8 ? id : null;
}

/** Stores the latest reading of a slot (one row per serial + unit + tray). Empty slots keep no identity. */
export function upsertTrayReading(db: DbLike, serial: string, t: TrayReadingInput, at: number): TrayReading {
  const occupied = t.occupied;
  const empty = occupied === false;
  const values = {
    serial,
    unitIndex: t.slot.unit,
    trayIndex: t.slot.tray,
    occupied,
    settled: !empty && t.settled,
    trayUuid: empty ? null : cleanUuid(t.trayUuid),
    tagUid: empty ? null : normalizeTagId(t.tagUid),
    filamentId: empty ? null : t.filamentId,
    trayIdName: empty ? null : t.trayIdName,
    trayType: empty ? null : t.type,
    subBrands: empty ? null : t.subBrands,
    color: empty ? null : t.color,
    colors: empty ? [] : [...t.colors],
    remainPct: empty || t.remainPct === null || t.remainPct < 0 ? null : t.remainPct,
    remainG: empty || t.remainG === null || t.remainG < 0 ? null : t.remainG,
    weightG: empty || t.weightG === null || t.weightG <= 0 ? null : t.weightG,
    fingerprint: empty ? null : trayFingerprint(t),
    observedAt: at,
  };
  const prev = getTrayReading(db, serial, t.slot);
  const remainMoved = !prev || prev.remainPct !== values.remainPct || prev.remainG !== values.remainG || prev.trayUuid !== values.trayUuid;
  const row = { ...values, remainChangedAt: remainMoved ? at : (prev.remainChangedAt ?? prev.observedAt) };
  return db
    .insert(printerSyncTrays)
    .values(row)
    .onConflictDoUpdate({ target: [printerSyncTrays.serial, printerSyncTrays.unitIndex, printerSyncTrays.trayIndex], set: row })
    .returning()
    .get();
}

export function getTrayReading(db: DbLike, serial: string, slot: SlotRef): TrayReading | null {
  return (
    db
      .select()
      .from(printerSyncTrays)
      .where(and(eq(printerSyncTrays.serial, serial), eq(printerSyncTrays.unitIndex, slot.unit), eq(printerSyncTrays.trayIndex, slot.tray)))
      .get() ?? null
  );
}

export function listTrayReadings(db: DbLike, serial?: string): TrayReading[] {
  return db
    .select()
    .from(printerSyncTrays)
    .where(serial ? eq(printerSyncTrays.serial, serial) : undefined)
    .orderBy(asc(printerSyncTrays.serial), asc(printerSyncTrays.unitIndex), asc(printerSyncTrays.trayIndex))
    .all();
}

/** The newest reading of an RFID spool anywhere (for the AMS cross-check). */
export function latestReadingForUuid(db: DbLike, trayUuid: string): TrayReading | null {
  return db.select().from(printerSyncTrays).where(eq(printerSyncTrays.trayUuid, trayUuid)).orderBy(desc(printerSyncTrays.observedAt)).get() ?? null;
}

function readingIdentity(r: TrayReading) {
  return {
    trayUuid: r.trayUuid,
    tagUid: r.tagUid,
    filamentId: r.filamentId,
    trayIdName: r.trayIdName,
    type: r.trayType,
    subBrands: r.subBrands,
    color: r.color,
    colors: r.colors,
  };
}

// ---------------------------------------------------------------------------
// Prompts (questions for the owner)
// ---------------------------------------------------------------------------

export type SyncPrompt = PrinterSyncPromptRow;

interface OpenPromptInput {
  kind: SyncPromptKind;
  dedupeKey: string;
  serial?: string | null;
  slot?: SlotRef | null;
  locationId?: number | null;
  printJobId?: number | null;
  payload: Record<string, unknown>;
}

/** Opens a prompt, or refreshes the open one with the same dedupe key. */
export function openPrompt(db: DbLike, input: OpenPromptInput): SyncPrompt {
  const values = {
    kind: input.kind,
    serial: input.serial ?? null,
    unitIndex: input.slot?.unit ?? null,
    trayIndex: input.slot?.tray ?? null,
    locationId: input.locationId ?? null,
    printJobId: input.printJobId ?? null,
    dedupeKey: input.dedupeKey,
    payload: input.payload,
  };
  const existing = db
    .select()
    .from(printerSyncPrompts)
    .where(and(eq(printerSyncPrompts.dedupeKey, input.dedupeKey), eq(printerSyncPrompts.status, "open")))
    .get();
  if (existing) {
    return db.update(printerSyncPrompts).set(values).where(eq(printerSyncPrompts.id, existing.id)).returning().get()!;
  }
  return db.insert(printerSyncPrompts).values(values).returning().get();
}

export function getPrompt(db: DbLike, id: number): SyncPrompt | null {
  return db.select().from(printerSyncPrompts).where(eq(printerSyncPrompts.id, id)).get() ?? null;
}

export function requireOpenPrompt(db: DbLike, id: number, kind?: SyncPromptKind): SyncPrompt {
  assertId(id, "Question");
  const p = getPrompt(db, id);
  if (!p || (kind && p.kind !== kind)) throw new InventoryError("not_found", "That question doesn't exist.");
  if (p.status !== "open") throw new InventoryError("conflict", "That question was already answered.");
  return p;
}

export function closePrompt(db: DbLike, id: number, status: Exclude<SyncPromptStatus, "open">, resolution: string, at: number): void {
  db.update(printerSyncPrompts)
    .set({ status, resolution: resolution.slice(0, 300), resolvedAt: at })
    .where(and(eq(printerSyncPrompts.id, id), eq(printerSyncPrompts.status, "open")))
    .run();
}

/** Expires open prompts of the given kinds for one slot. */
function expireSlotPrompts(db: DbLike, serial: string, slot: SlotRef, kinds: SyncPromptKind[], resolution: string, at: number, exceptId?: number): void {
  const rows = db
    .select({ id: printerSyncPrompts.id })
    .from(printerSyncPrompts)
    .where(
      and(
        eq(printerSyncPrompts.status, "open"),
        inArray(printerSyncPrompts.kind, kinds),
        eq(printerSyncPrompts.serial, serial),
        eq(printerSyncPrompts.unitIndex, slot.unit),
        eq(printerSyncPrompts.trayIndex, slot.tray),
      ),
    )
    .all();
  for (const r of rows) if (r.id !== exceptId) closePrompt(db, r.id, "expired", resolution, at);
}

/** Open prompts, oldest first (optionally one kind or one printer). */
export function listOpenPrompts(db: DbLike, opts: { kind?: SyncPromptKind; serial?: string } = {}): SyncPrompt[] {
  const conds = [eq(printerSyncPrompts.status, "open")];
  if (opts.kind) conds.push(eq(printerSyncPrompts.kind, opts.kind));
  if (opts.serial) conds.push(eq(printerSyncPrompts.serial, opts.serial));
  return db.select().from(printerSyncPrompts).where(and(...conds)).orderBy(asc(printerSyncPrompts.id)).all();
}

/** "Not now" / "Ignore": closes a prompt without doing anything. */
export function dismissPrompt(db: DbLike, id: number, now: number = Date.now()): void {
  const p = requireOpenPrompt(db, id);
  closePrompt(db, p.id, "dismissed", "Dismissed", now);
}

// ---------------------------------------------------------------------------
// Printer setup ("ask once")
// ---------------------------------------------------------------------------

export interface DetectedUnit {
  unit: number;
  kind: AmsUnitKind;
  trayCount: number;
}

export interface PrinterSetupPayload {
  serial: string;
  deviceName: string | null;
  productName: string | null;
  units: DetectedUnit[];
  /** SPOOLROOM printer already linked to this serial (setup then only adds missing units). */
  printerId: number | null;
  /** Units the linked printer doesn't have yet. */
  missingUnits: DetectedUnit[];
}

function detectedUnitsKey(units: DetectedUnit[]): string {
  return units.map((u) => `${u.unit}:${u.kind}:${u.trayCount}`).join(",");
}

/** Units SPOOLROOM can create slots for (external deputy holders are folded into the one external unit). */
function usableUnits(units: readonly DetectedUnit[]): DetectedUnit[] {
  const out = new Map<number, DetectedUnit>();
  for (const u of units) {
    if (!Number.isInteger(u.unit) || u.unit < 0 || u.unit > 255) continue;
    const trayCount = u.kind === "external" ? AMS_TRAY_COUNT.external : Math.max(1, Math.min(u.trayCount, 16));
    out.set(u.unit, { unit: u.unit, kind: u.kind, trayCount });
  }
  return [...out.values()].sort((a, b) => a.unit - b.unit);
}

/**
 * Called when a printer reports its AMS units. Opens (or refreshes) the setup prompt while the
 * printer isn't linked or lacks a reported unit; expires it once everything exists. Returns the
 * open prompt or null.
 */
export function syncPrinterSetupPrompt(db: DbLike, serial: string, reported: readonly DetectedUnit[], at: number): SyncPrompt | null {
  const units = usableUnits(reported);
  if (!units.length) return null;
  const printer = findPrinterBySerial(db, serial);
  const linked = printer && printer.cloudDeviceId === serial ? printer : null;
  let missing = units;
  if (linked) {
    const have = new Set(
      db
        .select({ unitIndex: amsUnits.unitIndex })
        .from(amsUnits)
        .where(eq(amsUnits.printerId, linked.id))
        .all()
        .map((u) => u.unitIndex),
    );
    missing = units.filter((u) => !have.has(u.unit));
  }
  const key = `setup:${serial}`;
  if (linked && missing.length === 0) {
    const open = db
      .select({ id: printerSyncPrompts.id })
      .from(printerSyncPrompts)
      .where(and(eq(printerSyncPrompts.dedupeKey, key), eq(printerSyncPrompts.status, "open")))
      .get();
    if (open) closePrompt(db, open.id, "expired", "Printer already set up", at);
    return null;
  }
  // Don't nag: a dismissed setup for the same units stays dismissed until the units change.
  const dismissed = db
    .select()
    .from(printerSyncPrompts)
    .where(and(eq(printerSyncPrompts.dedupeKey, key), eq(printerSyncPrompts.status, "dismissed")))
    .orderBy(desc(printerSyncPrompts.id))
    .get();
  if (dismissed && detectedUnitsKey(((dismissed.payload as unknown as PrinterSetupPayload).units ?? []) as DetectedUnit[]) === detectedUnitsKey(units)) {
    return null;
  }
  const device = getDevice(db, serial);
  const payload: PrinterSetupPayload = {
    serial,
    deviceName: device?.name ?? null,
    productName: device?.productName ?? null,
    units,
    printerId: linked?.id ?? null,
    missingUnits: missing,
  };
  return openPrompt(db, { kind: "printer_setup", dedupeKey: key, serial, payload: payload as unknown as Record<string, unknown> });
}

export interface PrinterSetupOptions {
  /** SPOOLROOM printers that could be this one (same serial, or not linked to any Bambu printer). */
  printers: { id: number; name: string; model: string; serial: string | null; linkedSerial: string | null; recommended: boolean }[];
  payload: PrinterSetupPayload;
}

export function getPrinterSetupOptions(db: DbLike, promptId: number): PrinterSetupOptions {
  const p = requireOpenPrompt(db, promptId, "printer_setup");
  const payload = p.payload as unknown as PrinterSetupPayload;
  const rows = db.select().from(printers).where(isNull(printers.archivedAt)).orderBy(asc(printers.name)).all();
  return {
    payload,
    printers: rows
      .filter((r) => r.cloudDeviceId === null || r.cloudDeviceId === payload.serial)
      .map((r) => ({
        id: r.id,
        name: r.name,
        model: r.model,
        serial: r.serial,
        linkedSerial: r.cloudDeviceId,
        recommended:
          r.cloudDeviceId === payload.serial ||
          r.serial === payload.serial ||
          (payload.productName !== null && r.model.toLowerCase() === payload.productName.toLowerCase()),
      })),
  };
}

/**
 * The owner confirmed a printer's setup: link it to an existing SPOOLROOM printer (printerId) or create
 * one (name defaults to the Handy name), set its serial / cloud device id, add every reported unit it
 * lacks (with the unit index the printer uses), and correct a unit kind Phase 1 guessed (AMS vs AMS 2
 * Pro, same slot count). Then the current tray readings are replayed onto the new slots.
 */
export function confirmPrinterSetup(
  db: DbLike,
  input: { promptId: number; printerId?: number | null; name?: string | null },
  now: number = Date.now(),
): Printer {
  const printer = db.transaction((tx) => {
    const p = requireOpenPrompt(tx, input.promptId, "printer_setup");
    const payload = p.payload as unknown as PrinterSetupPayload;
    const serial = payload.serial;
    let printer: Printer;
    if (input.printerId) {
      assertId(input.printerId, "Printer");
      const row = tx.select().from(printers).where(eq(printers.id, input.printerId)).get();
      if (!row) throw new InventoryError("not_found", "That printer doesn't exist.", "printerId");
      if (row.cloudDeviceId && row.cloudDeviceId !== serial) {
        throw new InventoryError("conflict", `${row.name} is already linked to another Bambu printer.`, "printerId");
      }
      printer = row;
    } else {
      const existing = findPrinterBySerial(tx, serial);
      printer =
        existing ??
        createPrinter(tx, {
          name: (input.name ?? payload.deviceName ?? payload.productName ?? serial).trim().slice(0, 80) || serial,
          model: payload.productName ?? "other",
          serial,
        });
    }
    const other = tx
      .select({ id: printers.id, name: printers.name })
      .from(printers)
      .where(and(ne(printers.id, printer.id), or(eq(printers.serial, serial), eq(printers.cloudDeviceId, serial))))
      .get();
    if (other) throw new InventoryError("conflict", `${other.name} already has this printer's serial number.`, "printerId");
    printer = tx
      .update(printers)
      .set({ cloudDeviceId: serial, serial: printer.serial ?? serial })
      .where(eq(printers.id, printer.id))
      .returning()
      .get()!;

    const existingUnits = tx.select().from(amsUnits).where(eq(amsUnits.printerId, printer.id)).all();
    for (const u of usableUnits(payload.units)) {
      const have = existingUnits.find((e) => e.unitIndex === u.unit);
      if (!have) {
        addAmsUnit(tx, { printerId: printer.id, kind: u.kind, unitIndex: u.unit });
      } else if (have.kind !== u.kind && AMS_TRAY_COUNT[u.kind] === have.trayCount) {
        setAmsUnitKind(tx, have.id, u.kind);
      }
    }
    closePrompt(tx, p.id, "resolved", `Linked to ${printer.name}`, now);
    return printer;
  });
  reconcileSlots(db, printer.cloudDeviceId!, now);
  return printer;
}

// ---------------------------------------------------------------------------
// Slot context
// ---------------------------------------------------------------------------

export interface SlotContext {
  printer: Printer;
  location: Location;
  slot: SlotRef;
  serial: string;
}

/** The SPOOLROOM slot for a reported slot, or null while the printer isn't set up (or lacks that unit). */
export function slotContext(db: DbLike, serial: string, slot: SlotRef): SlotContext | null {
  const printer = findPrinterBySerial(db, serial);
  if (!printer || printer.cloudDeviceId !== serial) return null;
  const location = findSlotLocation(db, printer.id, slot.unit, slot.tray);
  return location ? { printer, location, slot, serial } : null;
}

function assignmentFor(db: DbLike, locationId: number): PrinterSyncSlotAssignmentRow | null {
  return db.select().from(printerSyncSlotAssignments).where(eq(printerSyncSlotAssignments.locationId, locationId)).get() ?? null;
}

function occupantsOf(db: DbLike, locationId: number, exceptId?: number): Spool[] {
  const ids = spoolsInLocation(db, locationId, exceptId).map((s) => s.id);
  return ids.map((id) => getSpool(db, id)!).filter(Boolean);
}

/**
 * Moves every spool out of a slot (status open, last slot remembered) and drops its assignment,
 * unless `keepAssignment` (a removal the printer reported: the assignment stays as memory, so the
 * same third-party spool put back is recognised).
 */
function emptySlot(db: DbLike, locationId: number, now: Date, opts: { keepAssignment?: boolean } = {}): Spool[] {
  const moved = occupantsOf(db, locationId);
  for (const s of moved) moveSpool(db, s.id, null, now);
  if (!opts.keepAssignment) db.delete(printerSyncSlotAssignments).where(eq(printerSyncSlotAssignments.locationId, locationId)).run();
  return moved;
}

/** Base material of a slicer / tray / product type: "PLA Basic" and "PLA+" are PLA, "PETG-HF" is PETG. */
export function baseMaterial(s: string): string {
  return (s.trim().toUpperCase().split(/[\s-]+/)[0] ?? "").replace(/[^A-Z0-9]/g, "");
}

/** Both known and different base materials. */
export function materialsDiffer(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const x = baseMaterial(a);
  const y = baseMaterial(b);
  return Boolean(x && y && x !== y);
}

function productMaterial(db: DbLike, productId: number): string | null {
  return db.select({ material: products.material }).from(products).where(eq(products.id, productId)).get()?.material ?? null;
}

/**
 * An RFID uuid still linked to an archived spool: when the owner links the tag to another spool, the
 * archived one lets go of it (uuid and its chip records), so the new link can be made.
 */
function releaseArchivedHolder(db: DbLike, trayUuid: string, spoolId: number): void {
  const holder = db.select({ id: spools.id, status: spools.status }).from(spools).where(eq(spools.bambuTrayUuid, trayUuid)).get();
  if (!holder || holder.id === spoolId || holder.status !== "archived") return;
  db.update(spools).set({ bambuTrayUuid: null, tagUid: null }).where(eq(spools.id, holder.id)).run();
  db.delete(printerSyncRfidTags).where(eq(printerSyncRfidTags.spoolId, holder.id)).run();
}

/**
 * Puts a spool into a printer slot the printer says it is in: whatever else SPOOLROOM had there
 * leaves first, an "empty" spool is reopened (the printer just proved it isn't), an ordered one is
 * opened, and moveSpool marks it loaded. Assignments of other slots pointing at it are dropped.
 * `author` attributes the usage event a reopen writes: "printer" when the printer's own report
 * put it there, else the person who answered (household member id, null = the owner).
 */
export function placeSpoolInSlot(db: DbLike, spoolId: number, location: Location, now: Date, author: EventAuthor): Spool {
  return db.transaction((tx) => {
    let spool = getSpool(tx, spoolId);
    if (!spool) throw new InventoryError("not_found", "That spool doesn't exist.");
    if (spool.status === "archived") {
      throw new InventoryError("invalid", `${spool.code} is archived. Restore it before putting it in a printer.`, "spoolId");
    }
    emptySlotExcept(tx, location.id, spool.id, now);
    tx.delete(printerSyncSlotAssignments)
      .where(and(eq(printerSyncSlotAssignments.spoolId, spool.id), ne(printerSyncSlotAssignments.locationId, location.id)))
      .run();
    if (spool.status === "empty" || spool.status === "ordered") spool = changeSpoolStatus(tx, spool.id, "open", now, author);
    return moveSpool(tx, spool.id, location.id, now);
  });
}

function emptySlotExcept(db: DbLike, locationId: number, spoolId: number, now: Date): void {
  for (const s of occupantsOf(db, locationId, spoolId)) moveSpool(db, s.id, null, now);
  const asg = assignmentFor(db, locationId);
  if (asg && asg.spoolId !== spoolId) db.delete(printerSyncSlotAssignments).where(eq(printerSyncSlotAssignments.locationId, locationId)).run();
}

/** Remembers an RFID chip UID for a spool (a Bambu spool has two tags) and fills spools.tag_uid once. */
export function recordTag(db: DbLike, spoolId: number, tagUid: string | null, trayUuid: string | null, at: number): void {
  const tag = normalizeTagId(tagUid);
  if (!tag || tag.length < 4) return;
  db.insert(printerSyncRfidTags)
    .values({ tagUid: tag, spoolId, trayUuid, firstSeenAt: at, lastSeenAt: at })
    .onConflictDoUpdate({ target: printerSyncRfidTags.tagUid, set: { spoolId, trayUuid, lastSeenAt: at } })
    .run();
  db.update(spools).set({ tagUid: tag }).where(and(eq(spools.id, spoolId), isNull(spools.tagUid))).run();
}

// ---------------------------------------------------------------------------
// Reacting to tray events
// ---------------------------------------------------------------------------

export type SlotOutcome =
  | { kind: "not_set_up" }
  | { kind: "auto_linked"; spoolId: number }
  | { kind: "claim_prompt"; promptId: number }
  | { kind: "assign_prompt"; promptId: number }
  | { kind: "kept"; spoolId: number }
  | { kind: "restored"; spoolId: number }
  | { kind: "adopted"; spoolId: number }
  | { kind: "linked_archived"; promptId: number }
  | { kind: "ignored" };

/**
 * A slot holds a settled spool (RFID read finished, AMS idle): link, claim, keep or ask. Call after
 * upsertTrayReading. Safe to call repeatedly with the same reading (idempotent).
 */
export function handleSettledTray(db: DbLike, serial: string, reading: TrayReading, at: number): SlotOutcome {
  if (reading.occupied !== true) return { kind: "ignored" };
  const slot = { unit: reading.unitIndex, tray: reading.trayIndex };
  const ctx = slotContext(db, serial, slot);
  if (!ctx) return { kind: "not_set_up" };
  const now = new Date(at);
  return db.transaction((tx) => (reading.trayUuid ? handleRfidTray(tx, ctx, reading, now) : handleThirdPartyTray(tx, ctx, reading, now)));
}

function claimPayload(reading: TrayReading, ctx: SlotContext, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    printerName: ctx.printer.name,
    slotLabel: slotLabel(ctx.slot),
    identity: readingIdentity(reading),
    remainPct: reading.remainPct,
    remainG: reading.remainG,
    weightG: reading.weightG,
    ...extra,
  };
}

function handleRfidTray(db: DbLike, ctx: SlotContext, reading: TrayReading, now: Date): SlotOutcome {
  const at = now.getTime();
  const uuid = reading.trayUuid!;
  expireSlotPrompts(db, ctx.serial, ctx.slot, ["assign"], "An RFID spool was read in this slot", at);
  // A spool SPOOLROOM had here that is linked to another tag is definitely not in this slot any more.
  // A tag-less one whose assignment fingerprint or material disagrees with what was read isn't either
  // (a third-party spool swapped for an RFID one while SPOOLROOM wasn't looking). A tag-less one that
  // agrees stays: it is most likely this very spool, offered first in the claim.
  const asg = assignmentFor(db, ctx.location.id);
  for (const s of occupantsOf(db, ctx.location.id)) {
    const otherTag = Boolean(s.bambuTrayUuid && s.bambuTrayUuid !== uuid);
    const disagrees =
      !s.bambuTrayUuid &&
      ((asg !== null && asg.spoolId === s.id && asg.fingerprint !== null && asg.fingerprint !== reading.fingerprint) ||
        materialsDiffer(productMaterial(db, s.productId), reading.trayType));
    if (otherTag || disagrees) {
      moveSpool(db, s.id, null, now);
      db.delete(printerSyncSlotAssignments).where(eq(printerSyncSlotAssignments.locationId, ctx.location.id)).run();
    }
  }
  const linked = db.select().from(spools).where(eq(spools.bambuTrayUuid, uuid)).get();
  if (linked) {
    if (linked.status === "archived") {
      const p = openPrompt(db, {
        kind: "claim",
        dedupeKey: `claim:${uuid}`,
        serial: ctx.serial,
        slot: ctx.slot,
        locationId: ctx.location.id,
        payload: claimPayload(reading, ctx, { linkedSpoolId: linked.id, archived: true }),
      });
      expireSlotPrompts(db, ctx.serial, ctx.slot, ["claim"], "Another spool is in this slot now", at, p.id);
      return { kind: "linked_archived", promptId: p.id };
    }
    placeSpoolInSlot(db, linked.id, ctx.location, now, "printer");
    db.delete(printerSyncSlotAssignments).where(eq(printerSyncSlotAssignments.locationId, ctx.location.id)).run();
    recordTag(db, linked.id, reading.tagUid, uuid, at);
    followAmsReading(db, linked.id, at);
    expireSlotPrompts(db, ctx.serial, ctx.slot, ["claim"], `${linked.code} is linked to this RFID spool`, at);
    closeClaimsForUuid(db, uuid, `${linked.code} is linked to this RFID spool`, at);
    return { kind: "auto_linked", spoolId: linked.id };
  }
  const p = openPrompt(db, {
    kind: "claim",
    dedupeKey: `claim:${uuid}`,
    serial: ctx.serial,
    slot: ctx.slot,
    locationId: ctx.location.id,
    payload: claimPayload(reading, ctx),
  });
  expireSlotPrompts(db, ctx.serial, ctx.slot, ["claim"], "Another spool is in this slot now", at, p.id);
  return { kind: "claim_prompt", promptId: p.id };
}

function closeClaimsForUuid(db: DbLike, uuid: string, resolution: string, at: number): void {
  const open = db
    .select({ id: printerSyncPrompts.id })
    .from(printerSyncPrompts)
    .where(and(eq(printerSyncPrompts.dedupeKey, `claim:${uuid}`), eq(printerSyncPrompts.status, "open")))
    .all();
  for (const r of open) closePrompt(db, r.id, "resolved", resolution, at);
}

function assignPrompt(db: DbLike, ctx: SlotContext, reading: TrayReading, previousSpoolId: number | null): SyncPrompt {
  const p = openPrompt(db, {
    kind: "assign",
    dedupeKey: `assign:${ctx.serial}:${ctx.slot.unit}:${ctx.slot.tray}`,
    serial: ctx.serial,
    slot: ctx.slot,
    locationId: ctx.location.id,
    payload: {
      printerName: ctx.printer.name,
      slotLabel: slotLabel(ctx.slot),
      fingerprint: reading.fingerprint,
      filamentId: reading.filamentId,
      type: reading.trayType,
      color: reading.color,
      previousSpoolId,
    },
  });
  return p;
}

function handleThirdPartyTray(db: DbLike, ctx: SlotContext, reading: TrayReading, now: Date): SlotOutcome {
  const at = now.getTime();
  expireSlotPrompts(db, ctx.serial, ctx.slot, ["claim"], "The slot now holds a spool without an RFID tag", at);
  const fp = reading.fingerprint;
  const asg = assignmentFor(db, ctx.location.id);
  const occupant = occupantsOf(db, ctx.location.id)[0] ?? null;

  // An RFID spool would have been read: the linked spool SPOOLROOM had here has left. Ask, with it
  // offered first (one tap if its tag just didn't read).
  if (occupant && occupant.bambuTrayUuid) {
    emptySlot(db, ctx.location.id, now);
    const p = assignPrompt(db, ctx, reading, occupant.id);
    return { kind: "assign_prompt", promptId: p.id };
  }

  if (asg) {
    if (occupant && occupant.id === asg.spoolId) {
      if (asg.fingerprint === null) {
        db.update(printerSyncSlotAssignments).set({ fingerprint: fp }).where(eq(printerSyncSlotAssignments.locationId, ctx.location.id)).run();
        return { kind: "kept", spoolId: occupant.id };
      }
      if (asg.fingerprint === fp) return { kind: "kept", spoolId: occupant.id };
      // Type or color changed: a different spool (or new settings). The old one leaves; ask again.
      emptySlot(db, ctx.location.id, now);
      const p = assignPrompt(db, ctx, reading, occupant.id);
      return { kind: "assign_prompt", promptId: p.id };
    }
    if (!occupant) {
      // The slot was emptied (the assignment stayed as memory) and a spool is back.
      const prev = getSpool(db, asg.spoolId);
      const free = prev !== null && (prev.status === "open" || prev.status === "sealed") && prev.locationId === null && !prev.bambuTrayUuid;
      if (free && asg.fingerprint !== null && asg.fingerprint === fp) {
        // Same type and color: the same spool went back in (sticky until the fingerprint changes).
        placeSpoolInSlot(db, prev.id, ctx.location, now, "printer");
        expireSlotPrompts(db, ctx.serial, ctx.slot, ["assign"], `${prev.code} is back in this slot`, at);
        return { kind: "restored", spoolId: prev.id };
      }
      db.delete(printerSyncSlotAssignments).where(eq(printerSyncSlotAssignments.locationId, ctx.location.id)).run();
      const p = assignPrompt(db, ctx, reading, prev && prev.status !== "archived" ? prev.id : null);
      return { kind: "assign_prompt", promptId: p.id };
    }
    // The owner moved spools by hand since: the slot's current occupant wins.
    db.delete(printerSyncSlotAssignments).where(eq(printerSyncSlotAssignments.locationId, ctx.location.id)).run();
  }
  if (occupant && occupant.bambuTrayUuid === null) {
    db.insert(printerSyncSlotAssignments)
      .values({ locationId: ctx.location.id, spoolId: occupant.id, fingerprint: fp, source: "adopted", assignedAt: at })
      .onConflictDoUpdate({ target: printerSyncSlotAssignments.locationId, set: { spoolId: occupant.id, fingerprint: fp, source: "adopted", assignedAt: at } })
      .run();
    expireSlotPrompts(db, ctx.serial, ctx.slot, ["assign"], `${occupant.code} is in this slot`, at);
    return { kind: "adopted", spoolId: occupant.id };
  }
  const p = assignPrompt(db, ctx, reading, null);
  return { kind: "assign_prompt", promptId: p.id };
}

/**
 * The printer says a slot is empty now: its spool leaves (open, last slot kept) and open questions
 * expire. A third-party assignment stays as memory: the same spool put back is recognised.
 */
export function handleTrayRemoved(db: DbLike, serial: string, slot: SlotRef, at: number): Spool[] {
  const ctx = slotContext(db, serial, slot);
  if (!ctx) return [];
  return db.transaction((tx) => {
    const moved = emptySlot(tx, ctx.location.id, new Date(at), { keepAssignment: true });
    expireSlotPrompts(tx, serial, slot, ["claim", "assign"], "The spool was removed", at);
    return moved;
  });
}

/** Replays the stored readings of a printer onto its slots (after setup). Returns the outcomes. */
export function reconcileSlots(db: DbLike, serial: string, at: number): SlotOutcome[] {
  const out: SlotOutcome[] = [];
  for (const r of listTrayReadings(db, serial)) {
    if (r.occupied === true && r.settled) out.push(handleSettledTray(db, serial, r, at));
    else if (r.occupied === false) handleTrayRemoved(db, serial, { unit: r.unitIndex, tray: r.trayIndex }, at);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Claims: candidates and confirmation
// ---------------------------------------------------------------------------

export interface ClaimIdentity {
  trayUuid: string;
  tagUid: string | null;
  filamentId: string | null;
  trayIdName: string | null;
  type: string | null;
  subBrands: string | null;
  color: string | null;
  colors: string[];
}

function claimIdentity(p: SyncPrompt): ClaimIdentity {
  const id = (p.payload as { identity?: Partial<ClaimIdentity> }).identity ?? {};
  if (!id.trayUuid) throw new InventoryError("invalid", "That question has no RFID spool.");
  return {
    trayUuid: id.trayUuid,
    tagUid: id.tagUid ?? null,
    filamentId: id.filamentId ?? null,
    trayIdName: id.trayIdName ?? null,
    type: id.type ?? null,
    subBrands: id.subBrands ?? null,
    color: id.color ?? null,
    colors: Array.isArray(id.colors) ? id.colors : [],
  };
}

/**
 * The 5-digit Bambu color code of an RFID tray, from tray_id_name ("A00-W1") and the catalog's
 * BambuStudio rows (filament id + tag color code). Null when the catalog can't say (never guessed).
 */
export function deriveBambuColorCode(db: DbLike, filamentId: string | null, trayIdName: string | null): string | null {
  const split = splitTrayIdName(trayIdName);
  if (!split) return null;
  const fila = `GF${split.filamentSuffix}`;
  if (filamentId && filamentId.toUpperCase() !== fila) return null;
  const rows = db
    .select({ code: catalogItems.makerCode })
    .from(catalogItems)
    .where(
      and(
        eq(catalogItems.source, "bambustudio"),
        eq(catalogItems.bambuFilamentId, fila),
        eq(catalogItems.tagColorCode, split.colorCode),
        isNull(catalogItems.staleAt),
      ),
    )
    .all()
    .filter((r) => r.code && /^\d{5}$/.test(r.code));
  const codes = [...new Set(rows.map((r) => r.code!))];
  return codes.length === 1 ? codes[0] : null;
}

function rgbKey(hex: string | null | undefined): string | null {
  if (!hex) return null;
  const h = hex.toUpperCase();
  return /^#[0-9A-F]{6}([0-9A-F]{2})?$/.test(h) ? h.slice(0, 7) : null;
}

export type ClaimMatch = "color_code" | "ams_hex" | "store_hex" | "in_slot";

export interface ClaimCandidate {
  spool: SpoolListItem;
  match: ClaimMatch;
  /** Plain-language reason shown under the spool. */
  reason: string;
}

export interface CatalogSuggestion {
  catalogItemId: number;
  brandName: string;
  line: string | null;
  material: string;
  colorName: string;
  hex: string | null;
  makerCode: string | null;
  defaultNetWeightG: number | null;
}

export interface ClaimOptions {
  prompt: SyncPrompt;
  identity: ClaimIdentity;
  /** 5-digit code derived from tray_id_name via the catalog, or null. */
  colorCode: string | null;
  /** Ranked: the slot's current spool, then exact code matches, AMS hex, store hex; opened before sealed, oldest first. */
  candidates: ClaimCandidate[];
  /** Catalog colors for "New spool" (exact code first). */
  catalog: CatalogSuggestion[];
  /** Set when the uuid is linked to an archived spool. */
  linkedArchivedSpoolId: number | null;
}

/**
 * Candidates for an RFID claim: unlinked spools (no tray uuid) that are sealed, open or loaded,
 * whose product has the tray's filament id and the tray's 5-digit color code (when derivable),
 * else the same AMS hex, else the same store hex. Spools of the same filament id with a different
 * known color code are left out. The spool SPOOLROOM already has in that slot (if unlinked) comes
 * first whatever it is, since it is most likely the same physical spool.
 */
export function getClaimOptions(db: DbLike, promptId: number): ClaimOptions {
  const prompt = requireOpenPrompt(db, promptId, "claim");
  const identity = claimIdentity(prompt);
  const colorCode = deriveBambuColorCode(db, identity.filamentId, identity.trayIdName);
  const trayRgb = rgbKey(identity.color);
  const fila = identity.filamentId?.toUpperCase() ?? null;

  const items = selectSpoolItems(db, and(isNull(spools.bambuTrayUuid), inArray(spools.status, ["sealed", "open", "loaded"])));
  const productIds = [...new Set(items.map((s) => s.productId))];
  const productRows = productIds.length ? db.select().from(products).where(inArray(products.id, productIds)).all() : [];
  const byId = new Map(productRows.map((p) => [p.id, p]));
  const occupantId = prompt.locationId !== null ? (spoolsInLocation(db, prompt.locationId)[0]?.id ?? null) : null;

  const rank: Record<ClaimMatch, number> = { in_slot: 0, color_code: 1, ams_hex: 2, store_hex: 3 };
  const out: ClaimCandidate[] = [];
  for (const s of items) {
    const p = byId.get(s.productId);
    if (!p) continue;
    if (s.id === occupantId) {
      out.push({ spool: s, match: "in_slot", reason: "SPOOLROOM has this spool in that slot" });
      continue;
    }
    // Spools sitting in another printer slot are in use elsewhere.
    if (s.status === "loaded") continue;
    const m = matchProduct(p, fila, colorCode, trayRgb);
    if (m) out.push({ spool: s, match: m.match, reason: m.reason });
  }
  out.sort(
    (a, b) =>
      rank[a.match] - rank[b.match] ||
      statusRank(a.spool.status) - statusRank(b.spool.status) ||
      a.spool.seq - b.spool.seq,
  );

  const linkedArchived = db.select({ id: spools.id }).from(spools).where(and(eq(spools.bambuTrayUuid, identity.trayUuid), eq(spools.status, "archived"))).get();
  return { prompt, identity, colorCode, candidates: out, catalog: catalogSuggestions(db, fila, colorCode, identity.trayIdName, trayRgb), linkedArchivedSpoolId: linkedArchived?.id ?? null };
}

function statusRank(s: Spool["status"]): number {
  return s === "open" ? 0 : s === "loaded" ? 1 : 2;
}

function matchProduct(p: Product, fila: string | null, colorCode: string | null, trayRgb: string | null): { match: ClaimMatch; reason: string } | null {
  if (!fila || p.bambuFilamentId?.toUpperCase() !== fila) return null;
  if (colorCode && p.bambuColorCode) {
    return p.bambuColorCode === colorCode ? { match: "color_code", reason: `Same filament and color code ${colorCode}` } : null;
  }
  if (trayRgb && rgbKey(p.amsHex) === trayRgb) return { match: "ams_hex", reason: "Same filament and AMS color" };
  if (trayRgb && rgbKey(p.storeHex) === trayRgb) return { match: "store_hex", reason: "Same filament and color" };
  return null;
}

function catalogSuggestions(db: DbLike, fila: string | null, colorCode: string | null, trayIdName: string | null, trayRgb: string | null): CatalogSuggestion[] {
  if (!fila) return [];
  const rows = db
    .select()
    .from(catalogItems)
    .where(and(eq(catalogItems.bambuFilamentId, fila), isNull(catalogItems.staleAt)))
    .all();
  const code = colorCode;
  const split = splitTrayIdName(trayIdName);
  const picked = rows.filter((r) => (code ? r.makerCode === code : split && r.tagColorCode === split.colorCode) || (!code && trayRgb && rgbKey(r.hex) === trayRgb));
  return picked.slice(0, 10).map((r) => ({
    catalogItemId: r.id,
    brandName: r.brandName,
    line: r.line,
    material: r.material,
    colorName: r.colorName,
    hex: r.hex,
    makerCode: r.makerCode,
    defaultNetWeightG: r.defaultNetWeightG,
  }));
}

/** The tray currently reported for a prompt's slot still holds this uuid (the spool wasn't removed meanwhile). */
function slotStillHolds(db: DbLike, prompt: SyncPrompt, uuid: string): boolean {
  if (!prompt.serial || prompt.unitIndex === null || prompt.trayIndex === null) return false;
  const r = getTrayReading(db, prompt.serial, { unit: prompt.unitIndex, tray: prompt.trayIndex });
  return Boolean(r && r.occupied === true && r.trayUuid === uuid);
}

/** Learns facts the AMS reported for a product the owner confirmed: ams_hex from tray_color when it has none. */
function learnProductFacts(db: DbLike, productId: number, identity: ClaimIdentity, now: Date): void {
  const p = db.select().from(products).where(eq(products.id, productId)).get();
  if (!p || p.amsHex || !identity.color || !/^#[0-9A-F]{8}$/.test(identity.color)) return;
  db.update(products)
    .set({ amsHex: identity.color, ...(p.dataSource !== "manual" ? { locallyEditedAt: now } : {}) })
    .where(eq(products.id, productId))
    .run();
}

function linkUuid(db: DbLike, spool: Spool, identity: ClaimIdentity, at: number): void {
  if (spool.bambuTrayUuid && spool.bambuTrayUuid !== identity.trayUuid) {
    throw new InventoryError("conflict", `${spool.code} is already linked to another RFID spool.`, "spoolId");
  }
  const holder = db.select({ id: spools.id, code: spools.code }).from(spools).where(eq(spools.bambuTrayUuid, identity.trayUuid)).get();
  if (holder && holder.id !== spool.id) {
    throw new InventoryError("conflict", `This RFID spool is already linked to ${holder.code}.`, "spoolId");
  }
  db.update(spools).set({ bambuTrayUuid: identity.trayUuid }).where(eq(spools.id, spool.id)).run();
  recordTag(db, spool.id, identity.tagUid, identity.trayUuid, at);
}

/**
 * "Link to S-0042": links the tray uuid and tag to the spool, moves it into the slot (if the slot
 * still holds that RFID spool), learns the product's AMS hex, and closes the prompt. Remaining
 * becomes what the AMS reads (an ams_sync event by the printer) unless the spool has a weigh-in or a
 * remaining set by hand, which wins. `actorMemberId` is who answered (null = the owner), for the
 * usage event a reopen writes.
 */
export function confirmClaim(
  db: DbLike,
  input: { promptId: number; spoolId: number },
  now: number = Date.now(),
  actorMemberId: number | null = null,
): Spool {
  return db.transaction((tx) => {
    const prompt = requireOpenPrompt(tx, input.promptId, "claim");
    const identity = claimIdentity(prompt);
    assertId(input.spoolId, "Spool");
    const spool = getSpool(tx, input.spoolId);
    if (!spool) throw new InventoryError("not_found", "That spool doesn't exist.", "spoolId");
    if (spool.status === "archived") throw new InventoryError("invalid", `${spool.code} is archived. Restore it first.`, "spoolId");
    releaseArchivedHolder(tx, identity.trayUuid, spool.id);
    linkUuid(tx, spool, identity, now);
    learnProductFacts(tx, spool.productId, identity, new Date(now));
    let result = getSpool(tx, spool.id)!;
    if (prompt.locationId !== null && slotStillHolds(tx, prompt, identity.trayUuid)) {
      const loc = slotAddress(tx, prompt.locationId);
      if (loc) result = placeSpoolInSlot(tx, spool.id, loc.location, new Date(now), actorMemberId);
    }
    if (applyAmsAtLink(tx, spool.id, now)) result = getSpool(tx, spool.id)!;
    closePrompt(tx, prompt.id, "resolved", `Linked to ${spool.code}`, now);
    return result;
  });
}

/**
 * "New spool": the spool in the AMS isn't in SPOOLROOM yet. Creates it from a catalog color
 * (materialized into a product on first use) or one of the owner's products, in the slot (loaded), linked
 * to the tray. It starts at what the AMS reads (remain_g, else remain % of the net weight; source
 * "ams", noted on its first event), else at the product's net weight (an estimate).
 * The spool and its first event are attributed to `actorMemberId` (who answered; null = the owner).
 */
export function confirmClaimWithNewSpool(
  db: DbLike,
  input: { promptId: number; catalogItemId?: number | null; productId?: number | null; format?: "spool" | "refill"; netWeightG?: number | null },
  now: number = Date.now(),
  actorMemberId: number | null = null,
): Spool {
  return db.transaction((tx) => {
    const prompt = requireOpenPrompt(tx, input.promptId, "claim");
    const identity = claimIdentity(prompt);
    const at = new Date(now);
    let product: Product;
    if (input.productId) {
      assertId(input.productId, "Product");
      const p = tx.select().from(products).where(eq(products.id, input.productId)).get();
      if (!p) throw new InventoryError("not_found", "That product doesn't exist.", "productId");
      product = p;
    } else if (input.catalogItemId) {
      const tagNet = (prompt.payload as { weightG?: number | null }).weightG ?? null;
      product = materializeCatalogItem(
        tx,
        { catalogItemId: input.catalogItemId, format: input.format ?? "spool", netWeightG: input.netWeightG ?? (tagNet && tagNet > 0 ? tagNet : null) },
        at,
      );
    } else {
      throw new InventoryError("invalid", "Pick a color or a product.", "catalogItemId");
    }
    if (product.archivedAt) throw new InventoryError("invalid", "That product is archived. Unarchive it first.", "productId");

    const inSlot = prompt.locationId !== null && slotStillHolds(tx, prompt, identity.trayUuid);
    if (inSlot) emptySlot(tx, prompt.locationId!, at);
    const [spool] = createSpools(
      tx,
      { productId: product.id, quantity: 1, status: "open", locationId: inSlot ? prompt.locationId : null },
      at,
      actorMemberId,
    );
    releaseArchivedHolder(tx, identity.trayUuid, spool.id);
    linkUuid(tx, spool, identity, now);
    learnProductFacts(tx, product.id, identity, at);
    startFromAmsReading(tx, spool, prompt, identity.trayUuid, at);
    closePrompt(tx, prompt.id, "resolved", `Added ${spool.code}`, now);
    return getSpool(tx, spool.id)!;
  });
}

/** A new spool from a claim starts at the AMS reading: the tray's current one, else the prompt's. */
function startFromAmsReading(db: DbLike, spool: Spool, prompt: SyncPrompt, trayUuid: string, at: Date): void {
  const reading = latestReadingForUuid(db, trayUuid);
  const payload = prompt.payload as { remainPct?: unknown; remainG?: unknown; weightG?: unknown };
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const source = reading && reading.occupied === true ? reading : { remainPct: num(payload.remainPct), remainG: num(payload.remainG), weightG: num(payload.weightG) };
  const g = amsGramsOf(source, spool);
  if (!g) return;
  const text = g.basis === "remain_g" ? `${Math.round(g.amsG)} g` : `${Math.round(g.amsPercent)}%`;
  setInitialRemainingFromAms(db, { spoolId: spool.id, remainingG: g.amsG, amsPercent: g.amsPercent, note: `From the AMS reading (${text})` }, at);
}

// ---------------------------------------------------------------------------
// Third-party slots: "This slot holds ..."
// ---------------------------------------------------------------------------

export interface SlotAssignmentResult {
  spool: Spool;
  /** Fingerprint the assignment sticks to (null until the printer reports the slot). */
  fingerprint: string | null;
}

/**
 * The owner says which spool is in a printer slot (third-party spools, or any spool when printer sync
 * is off). Whatever else was in the slot leaves; the spool becomes loaded there. The assignment
 * sticks to the tray's current type / color fingerprint. If the printer reports an RFID spool there,
 * the spool is linked to it like a claim (and takes the AMS reading the same way). `actorMemberId` is who said so (null = the owner).
 */
export function assignSpoolToSlot(
  db: DbLike,
  input: { locationId: number; spoolId: number },
  now: number = Date.now(),
  actorMemberId: number | null = null,
): SlotAssignmentResult {
  assertId(input.locationId, "Slot");
  assertId(input.spoolId, "Spool");
  return db.transaction((tx) => {
    const addr = slotAddress(tx, input.locationId);
    if (!addr) throw new InventoryError("invalid", "That isn't a printer slot.", "locationId");
    const spool = getSpool(tx, input.spoolId);
    if (!spool) throw new InventoryError("not_found", "That spool doesn't exist.", "spoolId");
    const serial = addr.printer.cloudDeviceId;
    const slot = { unit: addr.unitIndex, tray: addr.trayIndex };
    const reading = serial ? getTrayReading(tx, serial, slot) : null;
    const at = new Date(now);
    if (reading?.occupied === true && reading.trayUuid) {
      releaseArchivedHolder(tx, reading.trayUuid, spool.id);
      linkUuid(tx, spool, readingIdentity(reading) as ClaimIdentity, now);
      learnProductFacts(tx, spool.productId, readingIdentity(reading) as ClaimIdentity, at);
      closeClaimsForUuid(tx, reading.trayUuid, `Linked to ${spool.code}`, now);
    }
    let placed = placeSpoolInSlot(tx, spool.id, addr.location, at, actorMemberId);
    if (reading?.occupied === true && reading.trayUuid && applyAmsAtLink(tx, spool.id, now)) placed = getSpool(tx, spool.id)!;
    const fingerprint = reading?.occupied === true && !reading.trayUuid ? reading.fingerprint : null;
    if (!(reading?.occupied === true && reading.trayUuid)) {
      tx.insert(printerSyncSlotAssignments)
        .values({ locationId: addr.location.id, spoolId: spool.id, fingerprint, source: "manual", assignedAt: now })
        .onConflictDoUpdate({ target: printerSyncSlotAssignments.locationId, set: { spoolId: spool.id, fingerprint, source: "manual", assignedAt: now } })
        .run();
    }
    if (serial) expireSlotPrompts(tx, serial, slot, ["assign"], `${spool.code} is in this slot`, now);
    return { spool: placed, fingerprint };
  });
}

/** "Nothing / unload": the slot's spool leaves (open, last slot kept) and its assignment is dropped. */
export function clearSlot(db: DbLike, locationId: number, now: number = Date.now()): Spool[] {
  assertId(locationId, "Slot");
  return db.transaction((tx) => {
    const addr = slotAddress(tx, locationId);
    if (!addr) throw new InventoryError("invalid", "That isn't a printer slot.", "locationId");
    const moved = emptySlot(tx, locationId, new Date(now));
    if (addr.printer.cloudDeviceId) {
      expireSlotPrompts(tx, addr.printer.cloudDeviceId, { unit: addr.unitIndex, tray: addr.trayIndex }, ["assign"], "Slot cleared", now);
    }
    return moved;
  });
}

export function getSlotAssignment(db: DbLike, locationId: number): PrinterSyncSlotAssignmentRow | null {
  return assignmentFor(db, locationId);
}

export interface SlotSpoolCandidate {
  spool: SpoolListItem;
  /** Material (and color) agree with what the printer reports for the slot. */
  matches: boolean;
  reason: string | null;
}

/**
 * Spools for "This slot holds ...": sealed, open and loaded spools (not archived, empty or ordered),
 * those whose material and color agree with the slot's reported tray first, then opened before
 * sealed, then by code. Spools in other printer slots are included (the owner may move one over).
 */
export function listSlotSpoolCandidates(db: DbLike, locationId: number): SlotSpoolCandidate[] {
  assertId(locationId, "Slot");
  const addr = slotAddress(db, locationId);
  if (!addr) throw new InventoryError("invalid", "That isn't a printer slot.", "locationId");
  const serial = addr.printer.cloudDeviceId;
  const reading = serial ? getTrayReading(db, serial, { unit: addr.unitIndex, tray: addr.trayIndex }) : null;
  const type = reading?.occupied ? reading.trayType?.toUpperCase() ?? null : null;
  const rgb = reading?.occupied ? rgbKey(amsColorRgb(reading.color)) : null;
  const items = selectSpoolItems(db, inArray(spools.status, ["sealed", "open", "loaded"]));
  const scored = items.map((s) => {
    const sameType = type !== null && s.material.toUpperCase() === type;
    const sameColor = sameType && rgb !== null && rgbKey(s.storeHex) === rgb;
    const reason = sameColor ? `${s.material}, same color as the AMS reports` : sameType ? `${s.material}, as the AMS reports` : null;
    return { candidate: { spool: s, matches: sameType, reason } satisfies SlotSpoolCandidate, score: sameColor ? 0 : sameType ? 1 : 2 };
  });
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      Number(b.candidate.spool.locationId === locationId) - Number(a.candidate.spool.locationId === locationId) ||
      statusRank(a.candidate.spool.status) - statusRank(b.candidate.spool.status) ||
      a.candidate.spool.seq - b.candidate.spool.seq,
  );
  return scored.map((x) => x.candidate);
}
