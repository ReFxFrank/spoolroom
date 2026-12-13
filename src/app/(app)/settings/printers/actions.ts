"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { getDb } from "@/db/client";
import { requireOwner, requireSession } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import {
  completeCodeLogin,
  disconnectBambuAccount,
  isPrinterSyncError,
  refreshBoundDevices,
  sendLoginCode,
} from "@/lib/printer-sync/auth";
import { listDevices, setStatusRequestsEnabled } from "@/lib/printer-sync/store";
import { describeRefreshResult, requestPrinterRefresh, restartPrinterSync } from "@/lib/printer-sync/worker";
import type { PrinterSyncActionResult } from "./connect-types";

/**
 * Settings > Printers. Every action checks the session and passes getDb() (never a transaction) to
 * the printer sync services. The Bambu account connection is owner-only (the owner, household design):
 * sending and entering the email code, disconnecting, re-reading the printer list and the status
 * request switch call requireOwner(); household members see "Ask <owner> to ..." instead.
 * "Refresh from printer" stays open to members (requireSession): it only asks the allowlisted,
 * per-printer rate-limited requester, which does nothing unless the owner turned the switch on. The Bambu password is never asked for: the account connects with the
 * code Bambu emails. After connect, disconnect and refresh-printers the worker restarts so it picks
 * up the new token / printer list.
 */

function fail(e: unknown): PrinterSyncActionResult {
  unstable_rethrow(e);
  if (isPrinterSyncError(e)) {
    const field = e.field === "email" || e.field === "code" ? e.field : undefined;
    return { ok: false, message: e.message, field, reason: e.reason, resendAfter: e.retryAt ?? undefined };
  }
  if (isInventoryError(e)) return { ok: false, message: e.message };
  logUnexpectedError("printer-sync", e);
  return { ok: false, message: "Something went wrong. Nothing was changed. Try again." };
}

function refreshPages(): void {
  revalidatePath("/", "layout");
}

function text(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** Connect step 1: Bambu emails a sign-in code. */
export async function sendBambuCodeAction(input: { email: string }): Promise<PrinterSyncActionResult> {
  await requireOwner();
  try {
    const r = await sendLoginCode(getDb(), { email: text(input?.email) });
    return { ok: true, email: r.email, resendAfter: r.resendAfter, message: `Bambu sent a code to ${r.email}.` };
  } catch (e) {
    return fail(e);
  }
}

/** Connect step 2: the code from the email; stores the encrypted token and the printer list. */
export async function connectBambuAction(input: { email: string; code: string }): Promise<PrinterSyncActionResult> {
  await requireOwner();
  let message: string;
  try {
    const r = await completeCodeLogin(getDb(), { email: text(input?.email), code: text(input?.code) });
    const n = r.devices.length;
    message = n === 0 ? "Bambu account connected. It has no printers bound yet." : `Bambu account connected with ${n} ${n === 1 ? "printer" : "printers"}.`;
  } catch (e) {
    return fail(e);
  }
  await restartWorker();
  refreshPages();
  return { ok: true, message };
}

/** Deletes the saved Bambu sign-in and the printer list. Spools, printers and slots stay. */
export async function disconnectBambuAction(): Promise<PrinterSyncActionResult> {
  await requireOwner();
  try {
    disconnectBambuAccount(getDb());
  } catch (e) {
    return fail(e);
  }
  await restartWorker();
  refreshPages();
  return { ok: true, message: "Bambu account disconnected. The saved sign-in was deleted." };
}

/**
 * Re-reads the printers bound to the account (at most every 5 minutes). The MQTT connection is
 * restarted only when the set of printers changed: a healthy connection (or the backoff during a
 * broker outage) is left alone otherwise.
 */
export async function refreshBambuPrintersAction(): Promise<PrinterSyncActionResult> {
  await requireOwner();
  let message: string;
  let changed: boolean;
  try {
    const db = getDb();
    const before = serialSet(listDevices(db).map((d) => d.serial));
    const devices = await refreshBoundDevices(db, { manual: true });
    changed = serialSet(devices.map((d) => d.serial)) !== before;
    message = devices.length === 1 ? "Found 1 printer." : `Found ${devices.length} printers.`;
  } catch (e) {
    return fail(e);
  }
  if (changed) await restartWorker();
  refreshPages();
  return { ok: true, message };
}

function serialSet(serials: readonly string[]): string {
  return [...new Set(serials)].sort().join(",");
}

/** "Ask printers for a full status" switch (default off). Read fresh by the worker on every request. */
export async function setStatusRequestsAction(input: { enabled: boolean }): Promise<PrinterSyncActionResult> {
  await requireOwner();
  try {
    const s = setStatusRequestsEnabled(getDb(), input?.enabled === true);
    refreshPages();
    return {
      ok: true,
      message: s.statusRequestsEnabled
        ? "Status requests are on. SPOOLROOM asks each printer for its full status after it connects."
        : "Status requests are off. SPOOLROOM only listens.",
    };
  } catch (e) {
    return fail(e);
  }
}

/** "Refresh from printer": the one allowlisted status request (switch on, rate-limited per printer). */
export async function refreshFromPrinterAction(input: { serial: string }): Promise<PrinterSyncActionResult> {
  await requireSession();
  const serial = text(input?.serial).trim().toUpperCase();
  if (!/^[0-9A-Z]{6,32}$/.test(serial)) return { ok: false, message: "That printer doesn't exist." };
  try {
    const r = requestPrinterRefresh(serial);
    return { ok: r.sent, message: describeRefreshResult(r) };
  } catch (e) {
    return fail(e);
  }
}

async function restartWorker(): Promise<void> {
  try {
    await restartPrinterSync();
  } catch (e) {
    // The worker never throws by design; a failure here must not undo a saved connect.
    logUnexpectedError("printer-sync", e);
  }
}
