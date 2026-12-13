/**
 * Bambu Cloud MQTT transport: subscribe-only, one connection per account (server-only).
 *
 * - mqtt.js (MIT) to mqtts://us.mqtt.bambulab.com:8883, MQTT 3.1.1, clean session, username
 *   u_<uid>, password = access token, Node's TLS defaults with certificate verification ON.
 * - Persisted client id (printer_sync_settings), subscribes to device/<serial>/report per printer.
 * - mqtt.js reconnect is OFF (reconnectPeriod 0); this module runs ONE reconnect loop of its own:
 *   5 s, doubling, capped at 5 min, with jitter; reset after a connection stayed up a minute. That
 *   keeps SPOOLROOM far below Bambu's 50-connection ban threshold (which would break Handy).
 * - CONNACK 4 (bad username/password) or 5 (not authorized) stops every attempt until the owner
 *   reconnects the account (onEvent "auth_rejected").
 * - Past the token's known expiry no CONNECT is ever sent again (onEvent "credentials_expired"),
 *   whatever way Bambu ends the connection: a dead token must not turn into a reconnect loop.
 * - A silence watchdog only reconnects; it never sends anything. When reconnecting doesn't bring
 *   any message (printers switched off overnight), its threshold doubles each time, up to 8x.
 * - `continuousSince` says since when the report topics have stayed subscribed without a gap that
 *   could have hidden a broker presence event (client.disconnected): a reconnect within
 *   RECONNECT_GRACE_MS (the watchdog's, a network blip) keeps it; a longer gap, a new transport or
 *   a refused subscription starts it again. The TV dashboard uses it for quiet idle printers.
 * - This module exposes NO publish. It hands each new client to the status requester
 *   (request-allowlist.ts, the only module allowed to publish) and to nobody else.
 * - Every handler is wrapped: nothing thrown here can reach the web server's event loop.
 */
import "server-only";
import { connect as mqttConnect, type IClientOptions, type MqttClient } from "mqtt";
import { SERIAL_RE } from "./cloud-http";
import type { StatusRequester } from "./request-allowlist";

export interface BackoffConfig {
  initialMs: number;
  maxMs: number;
  factor: number;
  /** 0..1: each delay is scaled by a random factor in [1 - jitter, 1 + jitter]. */
  jitter: number;
}

export const DEFAULT_BACKOFF: Readonly<BackoffConfig> = Object.freeze({ initialMs: 5_000, maxMs: 5 * 60_000, factor: 2, jitter: 0.2 });
/** A connection that stayed up this long resets the backoff. */
export const STABLE_CONNECTION_MS = 60_000;
/** No message at all for this long while connected: reconnect (never publish). */
export const DEFAULT_WATCHDOG_MS = 30 * 60_000;
/** The watchdog threshold doubles after each silent reconnect, up to this factor. */
export const WATCHDOG_MAX_FACTOR = 8;
export const CONNECT_TIMEOUT_MS = 30_000;
/**
 * A reconnect this soon after the drop keeps `continuousSince` (the first retry after a stable
 * connection comes 5 s +/- 20 % later, the watchdog's included); a longer gap could have hidden a
 * presence event.
 */
export const RECONNECT_GRACE_MS = 2 * 60_000;
export const KEEPALIVE_S = 60;
/** Larger messages are dropped (a full P2S frame is ~10-30 kB). */
export const MAX_MESSAGE_BYTES = 1024 * 1024;

const REPORT_TOPIC_RE = /^device\/([0-9A-Z]{6,32})\/report$/;

export type ReportHandler = (serial: string, payload: unknown, receivedAt: number) => void;

export type TransportEvent =
  | { type: "connecting"; at: number; attempt: number }
  | { type: "connected"; at: number }
  | { type: "disconnected"; at: number; reason: string; wasConnectedMs: number | null }
  | { type: "retry_scheduled"; at: number; retryAt: number; attempt: number }
  | { type: "auth_rejected"; at: number; code: number }
  | { type: "credentials_expired"; at: number }
  | { type: "watchdog"; at: number; silentMs: number }
  | { type: "subscribe_failed"; at: number; topics: string[] }
  | { type: "invalid_message"; at: number; serial: string | null; why: string };

export type TransportState = "idle" | "connecting" | "connected" | "waiting" | "auth_rejected" | "credentials_expired" | "stopped";

export interface TransportSnapshot {
  state: TransportState;
  connectedSince: number | null;
  /**
   * Since when every report topic has stayed subscribed with no gap longer than
   * RECONNECT_GRACE_MS, so no broker presence event (client.connected / client.disconnected) can
   * have been missed since then. null after a refused subscription or stop(). Only meaningful
   * while `state` is "connected".
   */
  continuousSince: number | null;
  lastConnectAttemptAt: number | null;
  nextRetryAt: number | null;
  /** Failed attempts since the last stable connection. */
  attempts: number;
  lastMessageAt: number | null;
  lastDisconnectAt: number | null;
  lastError: string | null;
}

export interface ReportTransportOptions {
  url: string;
  username: string;
  password: string;
  clientId: string;
  /** When the password (access token) expires (epoch ms); no connect is attempted after it. */
  credentialsExpireAt?: number | null;
  serials: readonly string[];
  onReport: ReportHandler;
  onEvent?: (event: TransportEvent) => void;
  /** The allowlisted status requester (gets each client; may be null for strict mode). */
  requester?: StatusRequester | null;
  backoff?: Partial<BackoffConfig>;
  stableMs?: number;
  watchdogMs?: number;
  /** How often the watchdog looks (default: a quarter of watchdogMs, at most a minute). */
  watchdogCheckMs?: number;
  connectTimeoutMs?: number;
  keepaliveS?: number;
  /** Injected for tests. */
  connect?: (url: string, options: IClientOptions) => MqttClient;
  now?: () => number;
  random?: () => number;
}

export interface ReportTransport {
  start(): void;
  /** Ends the connection and every timer. Safe to call twice. */
  stop(): Promise<void>;
  snapshot(): TransportSnapshot;
  /** Drop the connection and reconnect through the normal backoff (never publishes). */
  reconnect(reason: string): void;
}

/** Error text without credentials (mqtt.js messages carry none, but cut and flatten anyway). */
function describe(e: unknown): string {
  if (!(e instanceof Error)) return "unknown error";
  const code = (e as { code?: unknown }).code;
  return `${e.message.split(/\r?\n/)[0].slice(0, 160)}${typeof code === "string" || typeof code === "number" ? ` (${code})` : ""}`;
}

export function createReportTransport(opts: ReportTransportOptions): ReportTransport {
  const now = opts.now ?? Date.now;
  const random = opts.random ?? Math.random;
  const backoff: BackoffConfig = { ...DEFAULT_BACKOFF, ...opts.backoff };
  const stableMs = opts.stableMs ?? STABLE_CONNECTION_MS;
  const watchdogMs = opts.watchdogMs ?? DEFAULT_WATCHDOG_MS;
  const watchdogCheckMs = opts.watchdogCheckMs ?? Math.min(60_000, Math.max(1_000, Math.floor(watchdogMs / 4)));
  const connectImpl = opts.connect ?? mqttConnect;
  const serials = [...new Set(opts.serials.filter((s) => SERIAL_RE.test(s)))];
  const topics = serials.map((s) => `device/${s}/report`);

  let client: MqttClient | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let watchdogTimer: ReturnType<typeof setInterval> | null = null;
  /** Current watchdog threshold: watchdogMs, doubled after each reconnect that brought no message. */
  let watchdogThreshold = watchdogMs;
  const snap: TransportSnapshot = {
    state: "idle",
    connectedSince: null,
    continuousSince: null,
    lastConnectAttemptAt: null,
    nextRetryAt: null,
    attempts: 0,
    lastMessageAt: null,
    lastDisconnectAt: null,
    lastError: null,
  };

  const emit = (event: TransportEvent) => {
    try {
      opts.onEvent?.(event);
    } catch (e) {
      console.error(`[printer-sync] transport event handler failed: ${describe(e)}`);
    }
  };

  const clearRetry = () => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    snap.nextRetryAt = null;
  };

  const halted = () => snap.state === "stopped" || snap.state === "auth_rejected" || snap.state === "credentials_expired";

  /** True (and the transport halted) when the token is past its known expiry. */
  const expired = (): boolean => {
    if (opts.credentialsExpireAt === undefined || opts.credentialsExpireAt === null || now() < opts.credentialsExpireAt) return false;
    if (snap.state !== "credentials_expired") {
      snap.state = "credentials_expired";
      snap.lastError = "The Bambu sign-in expired";
      clearRetry();
      stopWatchdog();
      emit({ type: "credentials_expired", at: now() });
    }
    return true;
  };

  const scheduleRetry = () => {
    if (halted() || retryTimer || expired()) return;
    snap.attempts += 1;
    const base = Math.min(backoff.maxMs, backoff.initialMs * backoff.factor ** (snap.attempts - 1));
    const delay = Math.max(0, Math.round(base * (1 - backoff.jitter + 2 * backoff.jitter * random())));
    snap.state = "waiting";
    snap.nextRetryAt = now() + delay;
    emit({ type: "retry_scheduled", at: now(), retryAt: snap.nextRetryAt, attempt: snap.attempts });
    retryTimer = setTimeout(() => {
      retryTimer = null;
      snap.nextRetryAt = null;
      connectOnce();
    }, delay);
    retryTimer.unref?.();
  };

  const handleMessage = (topic: string, payload: Buffer) => {
    const receivedAt = now();
    snap.lastMessageAt = receivedAt;
    watchdogThreshold = watchdogMs;
    const m = REPORT_TOPIC_RE.exec(topic);
    if (!m || !serials.includes(m[1])) {
      emit({ type: "invalid_message", at: receivedAt, serial: null, why: "unexpected topic" });
      return;
    }
    const serial = m[1];
    if (payload.length > MAX_MESSAGE_BYTES) {
      emit({ type: "invalid_message", at: receivedAt, serial, why: `too large (${payload.length} bytes)` });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload.toString("utf8"));
    } catch {
      emit({ type: "invalid_message", at: receivedAt, serial, why: "not JSON" });
      return;
    }
    try {
      opts.onReport(serial, parsed, receivedAt);
    } catch (e) {
      console.error(`[printer-sync] report handler failed: ${describe(e)}`);
    }
  };

  function connectOnce(): void {
    if (halted() || expired()) return;
    const at = now();
    snap.state = "connecting";
    snap.lastConnectAttemptAt = at;
    emit({ type: "connecting", at, attempt: snap.attempts + 1 });

    let c: MqttClient;
    try {
      c = connectImpl(opts.url, {
        clientId: opts.clientId,
        username: opts.username,
        password: opts.password,
        protocolVersion: 4,
        clean: true,
        reconnectPeriod: 0,
        connectTimeout: opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS,
        keepalive: opts.keepaliveS ?? KEEPALIVE_S,
        rejectUnauthorized: true,
        resubscribe: false,
        // Never buffer an outgoing message while offline.
        queueQoSZero: false,
      });
    } catch (e) {
      snap.lastError = describe(e);
      scheduleRetry();
      return;
    }
    client = c;
    let authRejected = false;
    let closed = false;
    let connectedAt: number | null = null;

    c.on("connect", () => {
      try {
        if (client !== c) return;
        connectedAt = now();
        snap.state = "connected";
        snap.connectedSince = connectedAt;
        // Bridge a short gap (watchdog, blip); after a longer one a presence event may have been lost.
        const bridged = snap.continuousSince !== null && snap.lastDisconnectAt !== null && connectedAt - snap.lastDisconnectAt <= RECONNECT_GRACE_MS;
        if (!bridged) snap.continuousSince = connectedAt;
        snap.lastError = null;
        if (topics.length) {
          c.subscribe(topics, { qos: 0 }, (err, granted) => {
            try {
              const failed = err ? topics : (granted ?? []).filter((g) => g.qos === 128).map((g) => g.topic);
              if (failed.length) {
                // A topic that isn't subscribed delivers no presence events either.
                snap.continuousSince = null;
                emit({ type: "subscribe_failed", at: now(), topics: failed });
              }
            } catch (e) {
              console.error(`[printer-sync] subscribe callback failed: ${describe(e)}`);
            }
          });
        }
        opts.requester?.attach(c);
        emit({ type: "connected", at: connectedAt });
      } catch (e) {
        console.error(`[printer-sync] connect handler failed: ${describe(e)}`);
      }
    });

    c.on("message", (topic, payload) => {
      try {
        if (client === c) handleMessage(topic, payload);
      } catch (e) {
        console.error(`[printer-sync] message handler failed: ${describe(e)}`);
      }
    });

    c.on("error", (err) => {
      try {
        const code = (err as { code?: unknown }).code;
        if (code === 4 || code === 5) {
          authRejected = true;
          snap.lastError = code === 4 ? "Bambu refused the sign-in (bad username or password)" : "Bambu refused the sign-in (not authorized)";
        } else {
          snap.lastError = describe(err);
        }
      } catch {
        // never rethrow from an error handler
      }
    });

    c.on("close", () => {
      try {
        if (closed) return;
        closed = true;
        if (client === c) client = null;
        opts.requester?.detach();
        const at2 = now();
        const upMs = connectedAt === null ? null : at2 - connectedAt;
        if (snap.state === "stopped") return;
        snap.connectedSince = null;
        snap.lastDisconnectAt = at2;
        if (upMs !== null && upMs >= stableMs) snap.attempts = 0;
        emit({ type: "disconnected", at: at2, reason: snap.lastError ?? "connection closed", wasConnectedMs: upMs });
        if (authRejected) {
          snap.state = "auth_rejected";
          clearRetry();
          stopWatchdog();
          emit({ type: "auth_rejected", at: at2, code: snap.lastError?.includes("not authorized") ? 5 : 4 });
          return;
        }
        scheduleRetry();
      } catch (e) {
        console.error(`[printer-sync] close handler failed: ${describe(e)}`);
      }
    });
  }

  function forceClose(reason: string): void {
    const c = client;
    if (!c) return;
    snap.lastError = reason;
    try {
      c.end(true);
    } catch (e) {
      console.error(`[printer-sync] closing the connection failed: ${describe(e)}`);
    }
  }

  function startWatchdog(): void {
    if (watchdogTimer || watchdogMs <= 0) return;
    watchdogTimer = setInterval(() => {
      try {
        if (snap.state !== "connected" || !snap.connectedSince) return;
        const last = Math.max(snap.lastMessageAt ?? 0, snap.connectedSince);
        const silent = now() - last;
        if (silent >= watchdogThreshold) {
          // The next silent stretch has to be twice as long before another reconnect.
          watchdogThreshold = Math.min(watchdogMs * WATCHDOG_MAX_FACTOR, watchdogThreshold * 2);
          emit({ type: "watchdog", at: now(), silentMs: silent });
          forceClose(`no message for ${Math.round(silent / 60_000)} min (watchdog)`);
        }
      } catch (e) {
        console.error(`[printer-sync] watchdog failed: ${describe(e)}`);
      }
    }, watchdogCheckMs);
    watchdogTimer.unref?.();
  }

  function stopWatchdog(): void {
    if (watchdogTimer) clearInterval(watchdogTimer);
    watchdogTimer = null;
  }

  return {
    start() {
      if (snap.state !== "idle") return;
      startWatchdog();
      connectOnce();
    },
    async stop() {
      if (snap.state === "stopped") return;
      snap.state = "stopped";
      clearRetry();
      stopWatchdog();
      opts.requester?.detach();
      const c = client;
      client = null;
      snap.connectedSince = null;
      snap.continuousSince = null;
      if (!c) return;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 2_000);
        t.unref?.();
        try {
          c.end(true, {}, () => {
            clearTimeout(t);
            resolve();
          });
        } catch {
          clearTimeout(t);
          resolve();
        }
      });
    },
    snapshot() {
      return { ...snap };
    },
    reconnect(reason) {
      if (halted()) return;
      if (client) forceClose(reason);
      else if (snap.state === "waiting") {
        clearRetry();
        connectOnce();
      }
    },
  };
}
