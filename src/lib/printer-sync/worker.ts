/**
 * Printer sync worker: runs in the web server process (started from src/instrumentation.ts after
 * the migrations), never blocks startup and never crashes the server.
 *
 * Lifecycle
 * - startPrinterSync(): once per process (globalThis guard). Off with SPOOLROOM_PRINTER_SYNC=0
 *   (vitest and CI set it). Skipped during `next build` by the caller.
 * - restartPrinterSync(): after the owner connects or reconnects the account, or changes the printer
 *   list; it stops the running connection and starts again from the stored setup (which also
 *   means "stop" after a disconnect). Calls are serialized.
 * - stopPrinterSync(): ends the connection (tests, restore).
 *
 * Per start: load the encrypted token (refuses with a clear phase when the key is missing, the
 * token expired or Bambu refused it), re-read the printer list when it is over a day old (the
 * only automatic bind call), then open ONE MQTT connection for all printers.
 *
 * Raw messages go to every listener registered with addReportListener(serial, payload,
 * receivedAt) (the AMS parser). The worker itself only counts frames, logs full frames, printer
 * online/offline and tray insert/remove/RFID changes (timestamps and slot only) for the
 * Settings > Printers "Sync log", and triggers the allowlisted status request when it is enabled.
 */
import "server-only";
import type { DbLike } from "@/lib/inventory/db";
import { describeUnexpectedError } from "@/lib/inventory/errors";
import { CREDENTIAL_MESSAGES, loadCredentials, markTokenRejected, refreshBoundDevices, type AuthDeps } from "./auth";
import { resolveMqttUrl, type BambuHttpClient } from "./cloud-http";
import { createStatusRequester, type StatusRequester, type StatusRequestReason, type StatusRequestResult } from "./request-allowlist";
import {
  classifyReport,
  emitPrinterSyncChange,
  isPrinterSyncDisabledByEnv,
  printerRuntime,
  setSyncPhase,
  syncRuntime,
  type SyncPhase,
} from "./status";
import {
  appendSyncLog,
  getAccountRow,
  getDevice,
  getSyncSettings,
  lastStatusRequestAt,
  listDevices,
  pauseStatusRequests,
  setDeviceOnline,
  setLastStatusRequestAt,
  statusRequestPause,
  STATUS_REQUEST_SENT_PREFIX,
} from "./store";
import { createReportTransport, type ReportHandler, type ReportTransport, type ReportTransportOptions, type TransportEvent } from "./transport";

/** The printer list is re-read automatically when older than this (at most once per start). */
export const DEVICE_REFRESH_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Full frames are logged at most this often per printer. */
export const FULL_FRAME_LOG_INTERVAL_MS = 60 * 1000;
/**
 * A connection that ends this soon after a status request was published counts as the broker
 * refusing it: status requests then pause for STATUS_REQUEST_PAUSE_MS (or until the owner turns the
 * switch off and on), so a refusing broker can't turn into a disconnect every 5-10 minutes.
 */
export const STATUS_REQUEST_DROP_WINDOW_MS = 5_000;
export const STATUS_REQUEST_PAUSE_MS = 24 * 60 * 60 * 1000;

export type ReportListener = ReportHandler;

export interface WorkerConfig {
  getDb?: () => DbLike;
  env?: Record<string, string | undefined>;
  http?: BambuHttpClient;
  now?: () => number;
  /** Transport overrides for tests (connect impl, backoff, watchdog). */
  transport?: Partial<Pick<ReportTransportOptions, "connect" | "backoff" | "stableMs" | "watchdogMs" | "watchdogCheckMs" | "connectTimeoutMs" | "keepaliveS" | "random">>;
}

interface WorkerGlobals {
  worker: PrinterSyncWorker | null;
  started: boolean;
  chain: Promise<void>;
  listeners: Set<ReportListener>;
  config: WorkerConfig;
}

const globalForWorker = globalThis as unknown as { __spoolroomPrinterSync?: WorkerGlobals };

function globals(): WorkerGlobals {
  return (globalForWorker.__spoolroomPrinterSync ??= {
    worker: null,
    started: false,
    chain: Promise.resolve(),
    listeners: new Set(),
    config: {},
  });
}

// ---------------------------------------------------------------------------
// Tray change detection for the sync log (the parser does the real ingestion)
// ---------------------------------------------------------------------------

export interface TrayMemory {
  existBits: bigint | null;
  /** "<ams>/<tray>" -> identity signature (tray_uuid|tray_type|tray_color). */
  trays: Map<string, string>;
}

export function newTrayMemory(): TrayMemory {
  return { existBits: null, trays: new Map() };
}

function amsLabel(amsId: number): string {
  return amsId >= 128 ? `AMS HT ${amsId - 127}` : `AMS ${amsId + 1}`;
}

function parseBits(v: unknown): bigint | null {
  if (typeof v !== "string" || !/^[0-9a-fA-F]{1,32}$/.test(v)) return null;
  try {
    return BigInt(`0x${v}`);
  } catch {
    return null;
  }
}

const ZERO_UUID = /^0+$/;

/**
 * Lines for the sync log when a report shows a tray inserted or removed (tray_exist_bits) or a
 * tray's identity changed (tray_uuid / tray_type / tray_color present and different). The first
 * report only sets the baseline. Slot labels only: no tag ids or uuids are logged.
 */
export function trayChanges(memory: TrayMemory, payload: unknown): string[] {
  const out: string[] = [];
  const ams = (payload as { print?: { ams?: unknown } } | null)?.print?.ams;
  if (!ams || typeof ams !== "object") return out;
  const block = ams as { ams?: unknown; tray_exist_bits?: unknown };

  const bits = parseBits(block.tray_exist_bits);
  if (bits !== null) {
    if (memory.existBits !== null && bits !== memory.existBits) {
      for (let i = 0; i < 64; i++) {
        const b = BigInt(1) << BigInt(i);
        const was = (memory.existBits & b) !== BigInt(0);
        const is = (bits & b) !== BigInt(0);
        if (was !== is) out.push(`${amsLabel(Math.floor(i / 4))} slot ${(i % 4) + 1}: spool ${is ? "inserted" : "removed"}`);
      }
    }
    memory.existBits = bits;
  }

  if (Array.isArray(block.ams)) {
    for (const unit of block.ams) {
      if (!unit || typeof unit !== "object") continue;
      const amsId = Number((unit as { id?: unknown }).id);
      const trays = (unit as { tray?: unknown }).tray;
      if (!Number.isInteger(amsId) || !Array.isArray(trays)) continue;
      for (const tray of trays) {
        if (!tray || typeof tray !== "object") continue;
        const t = tray as Record<string, unknown>;
        const trayId = Number(t.id);
        if (!Number.isInteger(trayId)) continue;
        if (!("tray_uuid" in t) && !("tray_type" in t) && !("tray_color" in t)) continue;
        const uuid = typeof t.tray_uuid === "string" ? t.tray_uuid : "";
        const rfid = uuid !== "" && !ZERO_UUID.test(uuid);
        const sig = `${uuid}|${String(t.tray_type ?? "")}|${String(t.tray_color ?? "")}`;
        const key = `${amsId}/${trayId}`;
        const prev = memory.trays.get(key);
        memory.trays.set(key, sig);
        if (prev !== undefined && prev !== sig) {
          const type = typeof t.tray_type === "string" && t.tray_type ? ` ${t.tray_type.slice(0, 20)}` : "";
          out.push(`${amsLabel(amsId)} slot ${trayId + 1}: ${rfid ? "RFID spool read" : "tray settings changed"}${type}`);
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

const REQUEST_REASON_TEXT: Record<StatusRequestReason, string> = {
  connect: "after (re)connect",
  printer_online: "printer came online",
  manual: "Refresh from printer",
};

class PrinterSyncWorker {
  private transport: ReportTransport | null = null;
  private requester: StatusRequester | null = null;
  private stopped = false;
  private readonly trayMemory = new Map<string, TrayMemory>();
  private readonly lastFullLogged = new Map<string, number>();
  private lastInvalidLogged = 0;
  /** When this worker last published a status request (broker-drop detection). */
  private lastRequestSentAt: number | null = null;

  constructor(
    private readonly db: DbLike,
    private readonly config: WorkerConfig,
  ) {}

  private get env() {
    return this.config.env ?? process.env;
  }

  private now(): number {
    return (this.config.now ?? Date.now)();
  }

  private log(kind: Parameters<typeof appendSyncLog>[1]["kind"], detail: string, serial: string | null = null): void {
    try {
      const at = this.now();
      appendSyncLog(this.db, { at, kind, serial, detail });
      emitPrinterSyncChange({ type: "log", serial, kind, at });
    } catch (e) {
      console.error(`[printer-sync] could not write the sync log: ${describeUnexpectedError(e)}`);
    }
  }

  private phase(p: SyncPhase, message?: string | null): void {
    if (this.stopped) return;
    setSyncPhase(p, message);
  }

  async start(): Promise<void> {
    const rt = syncRuntime();
    rt.startedAt = this.now();
    const creds = loadCredentials(this.db, this.env, this.now());
    if (!creds.ok) {
      this.phase(creds.problem, creds.message);
      return;
    }

    // The only automatic bind call: when the stored list is over a day old (or was never read).
    const account = getAccountRow(this.db);
    const fetchedAt = account?.devicesFetchedAt ?? null;
    if (fetchedAt === null || this.now() - fetchedAt > DEVICE_REFRESH_MAX_AGE_MS) {
      try {
        const deps: AuthDeps = { env: this.env, now: this.config.now };
        if (this.config.http) deps.http = this.config.http;
        await refreshBoundDevices(this.db, deps);
      } catch (e) {
        this.log("error", `Printer list not refreshed: ${e instanceof Error ? e.message.slice(0, 200) : "unknown error"}`);
        // A refused token was marked by withCloudAccess: stop here with the reconnect message.
        const again = loadCredentials(this.db, this.env, this.now());
        if (!again.ok) {
          this.phase(again.problem, again.message);
          return;
        }
      }
    }
    if (this.stopped) return;

    const devices = listDevices(this.db);
    if (!devices.length) {
      this.phase("no_printers");
      return;
    }
    const settings = getSyncSettings(this.db);

    this.requester = createStatusRequester({
      isEnabled: () => getSyncSettings(this.db).statusRequestsEnabled,
      pausedUntil: () => statusRequestPause(this.db, this.now())?.until ?? null,
      device: (serial) => {
        const d = getDevice(this.db, serial);
        return d ? { ...d, lastStatusRequestAt: lastStatusRequestAt(this.db, serial, d.lastStatusRequestAt) } : null;
      },
      recordSent: (serial, at, reason) => {
        this.lastRequestSentAt = at;
        setLastStatusRequestAt(this.db, serial, at);
        this.log("status_request", `${STATUS_REQUEST_SENT_PREFIX} (${REQUEST_REASON_TEXT[reason]})`, serial);
      },
      recordSkipped: (serial, _at, reason, why) => {
        if (why === "rate_limited") this.log("status_request", `Status request skipped (${REQUEST_REASON_TEXT[reason]}): rate limit`, serial);
      },
      now: () => this.now(),
    });

    this.transport = createReportTransport({
      url: resolveMqttUrl(creds.region, this.env),
      username: `u_${creds.uid}`,
      password: creds.token,
      credentialsExpireAt: creds.expiresAt,
      clientId: settings.mqttClientId,
      serials: devices.map((d) => d.serial),
      onReport: (serial, payload, receivedAt) => this.handleReport(serial, payload, receivedAt),
      onEvent: (event) => this.handleEvent(event),
      requester: this.requester,
      now: this.config.now,
      ...this.config.transport,
    });
    const transport = this.transport;
    rt.transport = () => transport.snapshot();
    this.phase("connecting");
    transport.start();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const t = this.transport;
    this.transport = null;
    this.requester = null;
    if (t) await t.stop();
    const rt = syncRuntime();
    rt.transport = null;
  }

  requestRefresh(serial: string): StatusRequestResult {
    if (!this.requester) return { sent: false, reason: "not_connected" };
    return this.requester.request(serial, "manual");
  }

  private handleEvent(event: TransportEvent): void {
    try {
      switch (event.type) {
        case "connecting":
          if (event.attempt === 1) this.phase("connecting");
          break;
        case "connected": {
          this.phase("connected", null);
          const devices = listDevices(this.db);
          this.log("connect", `Connected to Bambu Cloud (${devices.length} printer${devices.length === 1 ? "" : "s"})`);
          for (const d of devices) this.requester?.request(d.serial, "connect");
          break;
        }
        case "disconnected": {
          this.log(
            "disconnect",
            event.wasConnectedMs === null ? `Connection attempt failed: ${event.reason}` : `Disconnected after ${Math.round(event.wasConnectedMs / 1000)} s: ${event.reason}`,
          );
          const sent = this.lastRequestSentAt;
          if (sent !== null && event.at - sent <= STATUS_REQUEST_DROP_WINDOW_MS && event.wasConnectedMs !== null) {
            this.lastRequestSentAt = null;
            pauseStatusRequests(
              this.db,
              event.at + STATUS_REQUEST_PAUSE_MS,
              "Bambu's broker closed the connection right after a status request. SPOOLROOM only listens for 24 hours, or until you turn the switch off and on again.",
              event.at,
            );
            emitPrinterSyncChange({ type: "log", serial: null, kind: "status_request", at: event.at });
          }
          break;
        }
        case "credentials_expired":
          this.log("account", "The Bambu sign-in expired; not reconnecting until you connect again");
          this.phase("token_expired", CREDENTIAL_MESSAGES.token_expired);
          break;
        case "retry_scheduled":
          this.phase("waiting");
          break;
        case "auth_rejected":
          markTokenRejected(this.db, `The Bambu MQTT broker refused the token (CONNACK ${event.code})`, event.at);
          this.phase("token_rejected");
          void this.stop();
          break;
        case "watchdog":
          this.log("watchdog", `No message for ${Math.round(event.silentMs / 60_000)} min; reconnecting`);
          break;
        case "subscribe_failed":
          this.log("error", `Bambu refused the subscription for ${event.topics.length} printer${event.topics.length === 1 ? "" : "s"}`);
          break;
        case "invalid_message": {
          if (event.serial) printerRuntime(event.serial).counts.invalid += 1;
          if (event.at - this.lastInvalidLogged > 10 * 60_000) {
            this.lastInvalidLogged = event.at;
            this.log("error", `Ignored a message: ${event.why}`, event.serial);
          }
          break;
        }
      }
    } catch (e) {
      console.error(`[printer-sync] event handling failed: ${describeUnexpectedError(e)}`);
    }
  }

  private handleReport(serial: string, payload: unknown, receivedAt: number): void {
    const kind = classifyReport(payload);
    const p = printerRuntime(serial);
    p.lastMessageAt = receivedAt;
    p.counts[kind] += 1;
    if (kind === "full") p.lastFullAt = receivedAt;
    if (kind === "delta") p.lastDeltaAt = receivedAt;

    try {
      if (kind === "full") {
        const last = this.lastFullLogged.get(serial) ?? 0;
        if (receivedAt - last >= FULL_FRAME_LOG_INTERVAL_MS) {
          this.lastFullLogged.set(serial, receivedAt);
          this.log("full_frame", "Full status frame received", serial);
        }
      }
      if (kind === "event") {
        const ev = (payload as { event?: { event?: unknown } }).event?.event;
        if (ev === "client.connected") {
          setDeviceOnline(this.db, serial, true);
          this.log("printer_online", "Printer came online", serial);
          this.requester?.request(serial, "printer_online");
        } else if (ev === "client.disconnected") {
          setDeviceOnline(this.db, serial, false);
          this.log("printer_offline", "Printer went offline", serial);
        }
      }
      if (kind === "full" || kind === "delta") {
        let mem = this.trayMemory.get(serial);
        if (!mem) this.trayMemory.set(serial, (mem = newTrayMemory()));
        for (const line of trayChanges(mem, payload)) this.log("tray_change", line, serial);
      }
    } catch (e) {
      console.error(`[printer-sync] report bookkeeping failed: ${describeUnexpectedError(e)}`);
    }

    for (const listener of globals().listeners) {
      try {
        listener(serial, payload, receivedAt);
      } catch (e) {
        console.error(`[printer-sync] report listener failed: ${describeUnexpectedError(e)}`);
      }
    }
    emitPrinterSyncChange({ type: "report", serial, kind, at: receivedAt });
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Registers a raw-report listener: (serial, payload: unknown, receivedAt epoch ms). Called for
 * every parsed JSON message on device/<serial>/report, synchronously, in arrival order. Errors are
 * caught and logged. Returns the unregister function. Register before or after start.
 */
export function addReportListener(listener: ReportListener): () => void {
  const g = globals();
  g.listeners.add(listener);
  return () => g.listeners.delete(listener);
}

function enqueue(task: () => Promise<void>): Promise<void> {
  const g = globals();
  const next = g.chain.then(task).catch((e) => {
    console.error(`[printer-sync] worker lifecycle failed: ${describeUnexpectedError(e)}`);
    try {
      setSyncPhase("error", "Printer sync stopped after an unexpected error. It starts again with the next server start or reconnect.");
    } catch {
      // ignore
    }
  });
  g.chain = next;
  return next;
}

async function stopCurrent(): Promise<void> {
  const g = globals();
  const w = g.worker;
  g.worker = null;
  if (w) await w.stop();
}

async function startNew(): Promise<void> {
  const g = globals();
  const env = g.config.env ?? process.env;
  if (isPrinterSyncDisabledByEnv(env)) {
    setSyncPhase("off");
    return;
  }
  const db = g.config.getDb ? g.config.getDb() : (await import("@/db/client")).getDb();
  const w = new PrinterSyncWorker(db, g.config);
  g.worker = w;
  await w.start();
}

/**
 * Starts the worker once per process. Never throws and never blocks: the connection opens in the
 * background. SPOOLROOM_PRINTER_SYNC=0 turns it off.
 */
export function startPrinterSync(config: WorkerConfig = {}): void {
  try {
    const g = globals();
    const env = config.env ?? process.env;
    if (isPrinterSyncDisabledByEnv(env)) return;
    if (g.started) return;
    g.started = true;
    g.config = config;
    void enqueue(startNew);
  } catch (e) {
    console.error(`[printer-sync] could not start: ${describeUnexpectedError(e)}`);
  }
}

/**
 * Stops the running connection and starts again from the stored setup: call after connecting or
 * reconnecting the account, after a disconnect (it then stays stopped) and after the printer list
 * changed. Resolves when the new start has run (the connection itself opens in the background).
 */
export function restartPrinterSync(config?: WorkerConfig): Promise<void> {
  const g = globals();
  if (config) g.config = config;
  g.started = true;
  return enqueue(async () => {
    await stopCurrent();
    await startNew();
  });
}

/** Ends the connection; restartPrinterSync() or a server start brings it back. */
export function stopPrinterSync(): Promise<void> {
  return enqueue(async () => {
    await stopCurrent();
    setSyncPhase("idle");
  });
}

/** Waits for queued start/stop/restart steps (tests). */
export function printerSyncSettled(): Promise<void> {
  return globals().chain;
}

/** Forgets the process-wide worker state (tests only; stop first). */
export function resetPrinterSyncForTests(): void {
  globalForWorker.__spoolroomPrinterSync = undefined;
}

/**
 * "Refresh from printer": one allowlisted status request, if the Settings switch is on, the
 * connection is up and the rate limit allows it. The result says what happened.
 */
export function requestPrinterRefresh(serial: string): StatusRequestResult {
  const w = globals().worker;
  if (!w) return { sent: false, reason: "not_connected" };
  try {
    return w.requestRefresh(serial);
  } catch (e) {
    console.error(`[printer-sync] status request failed: ${describeUnexpectedError(e)}`);
    return { sent: false, reason: "not_connected" };
  }
}

/** Plain-language text for a StatusRequestResult (for the button's toast). */
export function describeRefreshResult(r: StatusRequestResult): string {
  if (r.sent) return "Asked the printer for its full status. The AMS updates in a few seconds.";
  switch (r.reason) {
    case "disabled":
      return 'Status requests are off. Turn on "Ask printers for a full status" in Settings > Printers first.';
    case "paused":
      return "Status requests are paused because Bambu's broker closed the connection after the last one. Turn the switch in Settings > Printers off and on to try again.";
    case "not_connected":
      return "SPOOLROOM isn't connected to Bambu Cloud right now.";
    case "unknown_printer":
      return "That printer isn't bound to the connected Bambu account.";
    case "rate_limited": {
      const mins = r.retryAt ? Math.max(1, Math.ceil((r.retryAt - Date.now()) / 60_000)) : null;
      return `The printer was asked recently. Try again${mins ? ` in ${mins} min` : " later"}.`;
    }
  }
}
