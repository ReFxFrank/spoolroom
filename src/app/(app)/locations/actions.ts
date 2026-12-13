"use server";

import { redirect } from "next/navigation";
import { actionFail, actionOk, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { AMS_UNIT_KINDS, type AmsUnitKind } from "@/db/schema/inventory";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { InventoryError } from "@/lib/inventory/errors";
import {
  AMS_KIND_LABEL,
  addAmsUnit,
  archiveLocation,
  archivePrinter,
  createLocation,
  createPrinter,
  deleteLocationIfUnused,
  getLocation,
  removeAmsUnit,
  unarchiveLocation,
  unarchivePrinter,
  updateLocation,
  updatePrinter,
} from "@/lib/inventory/locations";
import { formDataToObject } from "@/lib/inventory/schemas";
import { changeSpoolStatus, getSpool, moveSpool, spoolsInLocation } from "@/lib/inventory/spools";
import { canTransition } from "@/lib/inventory/status";
import { failure, idFrom, refreshEverything } from "./_lib/action-helpers";

// ---------------------------------------------------------------------------
// Locations (shelves, dry boxes, holders)
// ---------------------------------------------------------------------------

function locationFields(formData: FormData) {
  const raw = formDataToObject(formData);
  return { name: raw.name, type: raw.type, parentId: raw.parentId ?? "", notes: raw.notes ?? "" };
}

export async function createLocationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  try {
    createLocation(getDb(), locationFields(formData));
  } catch (e) {
    return failure(e, formData);
  }
  refreshEverything();
  redirect("/locations");
}

export async function updateLocationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That location doesn't exist.");
  try {
    updateLocation(getDb(), id, locationFields(formData));
  } catch (e) {
    return failure(e, formData);
  }
  refreshEverything();
  redirect("/locations");
}

export async function archiveLocationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That location doesn't exist.");
  try {
    const loc = archiveLocation(getDb(), id);
    refreshEverything();
    return actionOk(`${loc.name} archived. It's hidden from pickers but kept on record.`);
  } catch (e) {
    return failure(e);
  }
}

export async function unarchiveLocationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That location doesn't exist.");
  try {
    const loc = unarchiveLocation(getDb(), id);
    refreshEverything();
    return actionOk(`${loc.name} is back in use.`);
  } catch (e) {
    return failure(e);
  }
}

export async function deleteLocationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That location doesn't exist.");
  try {
    deleteLocationIfUnused(getDb(), id);
  } catch (e) {
    return failure(e);
  }
  refreshEverything();
  redirect("/locations");
}

// ---------------------------------------------------------------------------
// Printers and AMS units
// ---------------------------------------------------------------------------

function amsKindFrom(value: FormDataEntryValue | null): AmsUnitKind | null {
  return typeof value === "string" && (AMS_UNIT_KINDS as readonly string[]).includes(value) ? (value as AmsUnitKind) : null;
}

export async function createPrinterAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const raw = formDataToObject(formData);
  const amsKind = amsKindFrom(formData.get("amsKind"));
  const withExternal = formData.get("external") === "on";
  let printerId: number;
  try {
    const db = getDb();
    printerId = db.transaction((tx) => {
      const printer = createPrinter(tx, { name: raw.name, model: raw.model, serial: raw.serial, notes: raw.notes });
      if (amsKind && amsKind !== "external") addAmsUnit(tx, { printerId: printer.id, kind: amsKind });
      if (withExternal) addAmsUnit(tx, { printerId: printer.id, kind: "external" });
      return printer.id;
    });
  } catch (e) {
    return failure(e, formData);
  }
  refreshEverything();
  redirect(`/locations/printers/${printerId}`);
}

export async function updatePrinterAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That printer doesn't exist.");
  const raw = formDataToObject(formData);
  try {
    updatePrinter(getDb(), id, { name: raw.name, model: raw.model, serial: raw.serial ?? "", notes: raw.notes ?? "" });
  } catch (e) {
    return failure(e, formData);
  }
  refreshEverything();
  return actionOk("Printer saved.");
}

export async function archivePrinterAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That printer doesn't exist.");
  try {
    const printer = archivePrinter(getDb(), id);
    refreshEverything();
    return actionOk(`${printer.name} archived. Its slots no longer show in pickers.`);
  } catch (e) {
    return failure(e);
  }
}

export async function unarchivePrinterAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That printer doesn't exist.");
  try {
    const printer = unarchivePrinter(getDb(), id);
    refreshEverything();
    return actionOk(`${printer.name} is back in use.`);
  } catch (e) {
    return failure(e);
  }
}

export async function addAmsUnitAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const raw = formDataToObject(formData);
  try {
    const { unit, slots } = addAmsUnit(getDb(), { printerId: raw.printerId, kind: raw.kind, name: raw.name ?? "" });
    refreshEverything();
    return actionOk(
      slots.length > 1 ? `Added ${unit.name ?? AMS_KIND_LABEL[unit.kind]} with ${slots.length} slots.` : `Added ${unit.name ?? AMS_KIND_LABEL[unit.kind]}.`,
    );
  } catch (e) {
    return failure(e, formData);
  }
}

export async function removeAmsUnitAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "unitId");
  if (!id) return actionFail("That AMS unit doesn't exist.");
  try {
    removeAmsUnit(getDb(), id);
    refreshEverything();
    return actionOk("Unit removed.");
  } catch (e) {
    return failure(e);
  }
}

// ---------------------------------------------------------------------------
// Manual slot assignment (works for any brand, alongside Bambu printer sync)
// ---------------------------------------------------------------------------

export async function loadSpoolIntoSlotAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  const spoolId = idFrom(formData, "spoolId");
  const locationId = idFrom(formData, "locationId");
  if (!spoolId || !locationId) return actionFail("Pick a spool to load.");
  try {
    const db = getDb();
    const code = db.transaction((tx) => {
      const slot = getLocation(tx, locationId);
      if (!slot || slot.amsUnitId === null) throw new InventoryError("invalid", "That slot doesn't exist anymore.");
      const spool = getSpool(tx, spoolId);
      if (!spool) throw new InventoryError("not_found", "That spool doesn't exist.");
      if (spool.locationId === slot.id) return spool.code;
      if (spool.status !== "loaded" && !canTransition(spool.status, "loaded")) {
        throw new InventoryError("invalid", `${spool.code} is ${spool.status}, so it can't be loaded.`);
      }
      const occupant = spoolsInLocation(tx, slot.id, spool.id)[0];
      if (occupant) {
        throw new InventoryError("conflict", `${occupant.code} is already in ${slot.name}. Unload it first.`);
      }
      // moveSpool marks a sealed or open spool loaded when it enters a slot.
      const moved = moveSpool(tx, spool.id, slot.id);
      if (moved.status !== "loaded" && canTransition(moved.status, "loaded")) changeSpoolStatus(tx, spool.id, "loaded", new Date(), actorMemberId(session.actor));
      return spool.code;
    });
    refreshEverything();
    return actionOk(`${code} loaded.`);
  } catch (e) {
    return failure(e);
  }
}

export async function unloadSpoolAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const spoolId = idFrom(formData, "spoolId");
  if (!spoolId) return actionFail("That spool doesn't exist.");
  try {
    const db = getDb();
    const spool = getSpool(db, spoolId);
    if (!spool) throw new InventoryError("not_found", "That spool doesn't exist.");
    const slot = spool.locationId !== null ? getLocation(db, spool.locationId) : null;
    if (!slot || slot.amsUnitId === null) throw new InventoryError("invalid", `${spool.code} isn't in a printer slot.`);
    // Leaving a slot for no location marks a loaded spool open.
    const moved = moveSpool(db, spool.id, null);
    refreshEverything();
    return actionOk(`${spool.code} unloaded${moved.status === "open" ? " and marked open" : ""}.`);
  } catch (e) {
    return failure(e);
  }
}
