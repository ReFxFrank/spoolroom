"use server";

import { revalidatePath } from "next/cache";
import { afterStockChange } from "@/lib/alerts/hooks";
import { unstable_rethrow } from "next/navigation";
import { actionFail, actionOk, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { formatGrams } from "@/lib/format";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { createSpools } from "@/lib/inventory/spools";
import {
  assignSpoolToSlot,
  clearSlot,
  confirmClaim,
  confirmClaimWithNewSpool,
  confirmPrinterSetup,
  dismissPrompt,
} from "@/lib/printer-sync/claims";
import { getPrinterSyncDomain } from "@/lib/printer-sync/domain";
import { reopenPrinterSetup } from "@/lib/printer-sync/setup-reopen";
import { acceptAmsValue, bookUnbookedSlot, dismissPrintJob, requeuePrintLookup } from "@/lib/printer-sync/usage";

/**
 * Printers screen Server Actions: answer the sync questions (printer setup, RFID claims, "This slot
 * holds ...", print reviews) and the AMS cross-check. Every action checks the session and uses
 * getDb(); the services validate ids and throw InventoryError with a message for the owner. Nothing here
 * talks to a printer. These are everyday actions, open to household members (requireSession); the
 * Bambu account connection is owner-only and lives in settings/printers/actions.ts. Writers that
 * create spools or usage events pass actorMemberId(session.actor) for "by <name>".
 */

function fail(e: unknown): ActionState {
  unstable_rethrow(e);
  if (isInventoryError(e)) return actionFail(e.message, e.fieldErrors);
  logUnexpectedError("printers", e);
  return actionFail("Something went wrong and nothing was changed. Try again.");
}

function done(message: string): ActionState {
  afterStockChange();
  revalidatePath("/", "layout");
  return actionOk(message);
}

/** A positive integer id, or null (the services re-check that the row exists). */
function id(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,9}$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 && n < 1e9 ? n : null;
}

function index(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 255 ? v : null;
}

const NOT_FOUND = "That item doesn't exist any more. Reload the page.";

// ---------------------------------------------------------------------------
// Printer setup
// ---------------------------------------------------------------------------

/** "Set up": link the reported printer to one of the owner's printers (printerId) or add a new one (name). */
export async function confirmPrinterSetupAction(input: { promptId: number; printerId: number | null; name?: string }): Promise<ActionState> {
  await requireSession();
  const promptId = id(input?.promptId);
  if (promptId === null) return actionFail(NOT_FOUND);
  const printerId = input?.printerId === null ? null : id(input?.printerId);
  const name = typeof input?.name === "string" ? input.name.trim().slice(0, 80) : null;
  try {
    const printer = confirmPrinterSetup(getDb(), { promptId, printerId, name: name || null });
    return done(`${printer.name} is set up. Its AMS slots fill in from the printer's reports.`);
  } catch (e) {
    return fail(e);
  }
}

/** "Set up this printer" after a "Not now": reopens its setup question. */
export async function reopenPrinterSetupAction(input: { serial: string }): Promise<ActionState> {
  await requireSession();
  const serial = typeof input?.serial === "string" ? input.serial.trim().toUpperCase() : "";
  if (!/^[0-9A-Z]{6,32}$/.test(serial)) return actionFail(NOT_FOUND);
  try {
    reopenPrinterSetup(getDb(), serial);
    return done("Answer the setup question at the top of the page");
  } catch (e) {
    return fail(e);
  }
}

/** "Not now" on any question. */
export async function dismissPromptAction(input: { promptId: number }): Promise<ActionState> {
  await requireSession();
  const promptId = id(input?.promptId);
  if (promptId === null) return actionFail(NOT_FOUND);
  try {
    dismissPrompt(getDb(), promptId);
    return done("Okay, not now");
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------------------
// RFID claims
// ---------------------------------------------------------------------------

/** "Yes, it's S-0042": links the RFID spool to that spool and moves it into the slot. */
export async function confirmClaimAction(input: { promptId: number; spoolId: number }): Promise<ActionState> {
  const session = await requireSession();
  const promptId = id(input?.promptId);
  const spoolId = id(input?.spoolId);
  if (promptId === null || spoolId === null) return actionFail(NOT_FOUND);
  try {
    const spool = confirmClaim(getDb(), { promptId, spoolId }, Date.now(), actorMemberId(session.actor));
    return done(`Linked ${spool.code} to the RFID spool`);
  } catch (e) {
    return fail(e);
  }
}

/** "New spool": adds the spool from a catalog color or one of the owner's products, linked and in the slot. */
export async function claimNewSpoolAction(input: { promptId: number; catalogItemId?: number | null; productId?: number | null }): Promise<ActionState> {
  const session = await requireSession();
  const promptId = id(input?.promptId);
  if (promptId === null) return actionFail(NOT_FOUND);
  const catalogItemId = input?.catalogItemId ? id(input.catalogItemId) : null;
  const productId = input?.productId ? id(input.productId) : null;
  if (catalogItemId === null && productId === null) return actionFail("Pick a color or a product.");
  try {
    const spool = confirmClaimWithNewSpool(getDb(), { promptId, catalogItemId, productId }, Date.now(), actorMemberId(session.actor));
    return done(`Added ${spool.code}, linked to the RFID spool`);
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------------------
// Slots ("This slot holds ...")
// ---------------------------------------------------------------------------

/** Puts a spool into a printer slot (sticky for third-party spools until the tray's type or color changes). */
export async function assignSlotAction(input: { locationId: number; spoolId: number }): Promise<ActionState> {
  const session = await requireSession();
  const locationId = id(input?.locationId);
  const spoolId = id(input?.spoolId);
  if (locationId === null || spoolId === null) return actionFail(NOT_FOUND);
  try {
    const r = assignSpoolToSlot(getDb(), { locationId, spoolId }, Date.now(), actorMemberId(session.actor));
    return done(`${r.spool.code} is in this slot`);
  } catch (e) {
    return fail(e);
  }
}

/** The spool in the slot isn't in SPOOLROOM yet: adds one of a product (from the catalog picker) right into the slot. */
export async function addSpoolToSlotAction(input: { locationId: number; productId: number }): Promise<ActionState> {
  const session = await requireSession();
  const locationId = id(input?.locationId);
  const productId = id(input?.productId);
  if (locationId === null || productId === null) return actionFail(NOT_FOUND);
  try {
    const db = getDb();
    const actor = actorMemberId(session.actor);
    const code = db.transaction((tx) => {
      const now = Date.now();
      const [spool] = createSpools(tx, { productId, quantity: 1, status: "open" }, new Date(now), actor);
      return assignSpoolToSlot(tx, { locationId, spoolId: spool.id }, now, actor).spool.code;
    });
    return done(`Added ${code} in this slot. It starts full; weigh it if it isn't.`);
  } catch (e) {
    return fail(e);
  }
}

/** "Empty this slot": the spool leaves (open, last slot remembered). */
export async function clearSlotAction(input: { locationId: number }): Promise<ActionState> {
  await requireSession();
  const locationId = id(input?.locationId);
  if (locationId === null) return actionFail(NOT_FOUND);
  try {
    const moved = clearSlot(getDb(), locationId);
    return done(moved.length ? `${moved.map((s) => s.code).join(", ")} left the slot` : "The slot is empty");
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------------------
// Print review
// ---------------------------------------------------------------------------

/** Books an unbooked slot of a print to the spool the owner picks. */
export async function bookUnbookedSlotAction(input: { jobId: number; unit: number; tray: number; spoolId: number }): Promise<ActionState> {
  const session = await requireSession();
  const jobId = id(input?.jobId);
  const spoolId = id(input?.spoolId);
  const unit = index(input?.unit);
  const tray = index(input?.tray);
  if (jobId === null || spoolId === null || unit === null || tray === null) return actionFail(NOT_FOUND);
  try {
    const row = bookUnbookedSlot(getDb(), { jobId, unit, tray, spoolId }, Date.now(), actorMemberId(session.actor));
    return done(row.status === "booked" ? `Booked ${formatGrams(row.grams)} to the spool` : "Skipped: that spool was weighed after the print started");
  } catch (e) {
    return fail(e);
  }
}

/** "Dismiss": nothing more to book (booked slots stay booked). */
export async function dismissPrintJobAction(input: { jobId: number }): Promise<ActionState> {
  await requireSession();
  const jobId = id(input?.jobId);
  if (jobId === null) return actionFail(NOT_FOUND);
  try {
    dismissPrintJob(getDb(), jobId);
    return done("Print dismissed");
  } catch (e) {
    return fail(e);
  }
}

/** "Look it up again": one more bounded round of Bambu Cloud lookups, the first try now. */
export async function lookupPrintAgainAction(input: { jobId: number }): Promise<ActionState> {
  await requireSession();
  const jobId = id(input?.jobId);
  if (jobId === null) return actionFail(NOT_FOUND);
  try {
    const domain = getPrinterSyncDomain();
    if (!domain) {
      requeuePrintLookup(getDb(), jobId);
      return done("Queued. Printer sync isn't running on this server right now, so it's looked up after the next start.");
    }
    const outcome = await domain.lookupAgain(jobId);
    switch (outcome.kind) {
      case "booked":
        return done("Found it in Bambu Cloud and booked the grams");
      case "retry":
        return done("Bambu Cloud doesn't list it yet. SPOOLROOM tries again in a few minutes.");
      case "needs_review":
        return done(outcome.reason);
      default:
        return done("Looked it up");
    }
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------------------
// AMS cross-check
// ---------------------------------------------------------------------------

/** "Use AMS value": remaining becomes what the AMS reports (an ams_sync usage event). The owner's choice only. */
export async function acceptAmsValueAction(input: { spoolId: number }): Promise<ActionState> {
  const session = await requireSession();
  const spoolId = id(input?.spoolId);
  if (spoolId === null) return actionFail(NOT_FOUND);
  try {
    const c = acceptAmsValue(getDb(), spoolId, Date.now(), actorMemberId(session.actor));
    return done(`Remaining set to ${Math.round(c.amsG)} g from the AMS`);
  } catch (e) {
    return fail(e);
  }
}
