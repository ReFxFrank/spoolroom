import type { SyncLogKind } from "@/db/schema/printer-sync";

/** Sync log kinds in plain words (Settings > Printers). */
export const LOG_KIND_LABEL: Readonly<Record<SyncLogKind, string>> = {
  account: "Account",
  connect: "Connected",
  disconnect: "Disconnected",
  auth_rejected: "Sign-in refused",
  full_frame: "Full status",
  tray_change: "Tray change",
  printer_online: "Printer online",
  printer_offline: "Printer offline",
  status_request: "Status request",
  http: "Bambu Cloud call",
  watchdog: "Watchdog",
  error: "Error",
};
