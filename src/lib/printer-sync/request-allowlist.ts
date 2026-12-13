/**
 * THE ONLY MODULE ALLOWED TO PUBLISH TO A PRINTER (the owner's decision, Phase 5).
 *
 * SPOOLROOM only subscribes, except for one full-status request per printer:
 *   {"pushing":{"sequence_id":"0","command":"pushall"}}   (always)
 *   {"info":{"sequence_id":"0","command":"get_version"}}   (only right after a (re)connect)
 * sent to device/<serial>/request
 *   - after the MQTT connection (re)connects,
 *   - after the printer reports {"event":{"event":"client.connected"}} (it came online),
 *   - when the owner taps "Refresh from printer",
 * at most once per printer per 5 minutes (10 minutes for the P1 series, which OpenBambuAPI warns
 * lags under frequent pushall), persisted (device row and sync log) so a restart, a disconnect or a
 * changed printer list can't bypass it, and only while the Settings switch "Ask printers for a full
 * status" is on. It is OFF by default. When Bambu's broker dropped the connection right after a
 * request, requests pause (worker.ts) until the owner turns the switch off and on again.
 *
 * "sequence_id" is the protocol envelope field every client sends with these commands
 * (ha-bambulab commands.py, OpenBambuAPI mqtt.md); no other key is ever added.
 *
 * Guarantees, each enforced by a test (src/lib/printer-sync/__tests__/readonly-guard.test.ts and
 * transport.test.ts) and an ESLint rule:
 *   - No other file calls `.publish(` or names a device request topic.
 *   - The transport never exposes publish; it hands its client only to this module.
 *   - Nothing but the two frozen payloads below can leave, to a validated serial's topic.
 *   - With the switch off, zero publishes reach the broker (aedes authorizePublish assertion).
 */
import { SERIAL_RE } from "./cloud-http";

/** The only payloads SPOOLROOM may ever publish. Frozen; compared byte for byte in tests. */
export const STATUS_REQUEST_PAYLOADS = Object.freeze({
  pushall: '{"pushing":{"sequence_id":"0","command":"pushall"}}',
  getVersion: '{"info":{"sequence_id":"0","command":"get_version"}}',
} as const);

export const ALLOWED_PAYLOADS: readonly string[] = Object.freeze(Object.values(STATUS_REQUEST_PAYLOADS));

/** Minimum time between two status requests to one printer. */
export const STATUS_REQUEST_MIN_INTERVAL_MS = 5 * 60 * 1000;
/** P1 series (P1P / P1S): pushall is heavy there. */
export const STATUS_REQUEST_MIN_INTERVAL_P1_MS = 10 * 60 * 1000;

/** The request topic for a validated serial, or null. */
export function statusRequestTopic(serial: string): string | null {
  return SERIAL_RE.test(serial) ? `device/${serial}/request` : null;
}

/** Rate limit for a printer: 10 minutes for the P1 series, else 5 minutes. */
export function minIntervalFor(device: { productName?: string | null; modelCode?: string | null } | null): number {
  const name = `${device?.productName ?? ""} ${device?.modelCode ?? ""}`.toUpperCase();
  // P1P / P1S product names, and Bambu's internal codes for them (C11 = P1P, C12 = P1S).
  return /\bP1[PS]?\b|\bC1[12]\b/.test(name) ? STATUS_REQUEST_MIN_INTERVAL_P1_MS : STATUS_REQUEST_MIN_INTERVAL_MS;
}

/** The narrow slice of an MQTT client this module uses. */
export interface StatusRequestChannel {
  readonly connected: boolean;
  publish(topic: string, message: string, opts: { qos: 0; retain: false }, callback?: (error?: Error) => void): unknown;
}

export type StatusRequestReason = "connect" | "printer_online" | "manual";

export type StatusRequestResult =
  | { sent: true; at: number }
  | { sent: false; reason: StatusRequestSkip; retryAt?: number };

export type StatusRequestSkip = "disabled" | "paused" | "not_connected" | "rate_limited" | "unknown_printer";

export interface StatusRequesterDeps {
  /** The Settings switch (read fresh on every request). */
  isEnabled(): boolean;
  /** An active pause (the broker dropped the connection after a request): until when, or null. */
  pausedUntil?(): number | null;
  /** Printer facts for the rate limit, or null when the serial isn't a bound printer. */
  device(serial: string): { productName?: string | null; modelCode?: string | null; lastStatusRequestAt: number | null } | null;
  /** Persists the send time (rate limit across restarts) and logs it. */
  recordSent(serial: string, at: number, reason: StatusRequestReason): void;
  /** Logs a skipped automatic request (optional). */
  recordSkipped?(serial: string, at: number, reason: StatusRequestReason, why: string): void;
  now?: () => number;
}

export interface StatusRequester {
  /** Called by the transport with each new client; the channel never leaves this module. */
  attach(channel: StatusRequestChannel): void;
  detach(): void;
  request(serial: string, reason: StatusRequestReason): StatusRequestResult;
}

export function createStatusRequester(deps: StatusRequesterDeps): StatusRequester {
  const now = deps.now ?? Date.now;
  let channel: StatusRequestChannel | null = null;
  /** In-memory guard on top of the persisted time (two triggers in the same tick). */
  const lastSent = new Map<string, number>();

  return {
    attach(c) {
      channel = c;
    },
    detach() {
      channel = null;
    },
    request(serial, reason) {
      const at = now();
      const skip = (why: StatusRequestSkip, retryAt?: number): StatusRequestResult => {
        if (reason !== "manual" && why !== "disabled" && why !== "paused") {
          try {
            deps.recordSkipped?.(serial, at, reason, why);
          } catch {
            // logging must never break the connection
          }
        }
        return retryAt === undefined ? { sent: false, reason: why } : { sent: false, reason: why, retryAt };
      };

      if (!deps.isEnabled()) return skip("disabled");
      const pausedUntil = deps.pausedUntil?.() ?? null;
      if (pausedUntil !== null && pausedUntil > at) return skip("paused", pausedUntil);
      const topic = statusRequestTopic(serial);
      const device = topic ? deps.device(serial) : null;
      if (!topic || !device) return skip("unknown_printer");
      if (!channel || !channel.connected) return skip("not_connected");

      const last = Math.max(device.lastStatusRequestAt ?? 0, lastSent.get(serial) ?? 0);
      const interval = minIntervalFor(device);
      if (last && at - last < interval) return skip("rate_limited", last + interval);

      lastSent.set(serial, at);
      const opts = { qos: 0, retain: false } as const;
      const onError = (error?: Error) => {
        if (error) console.warn(`[printer-sync] status request to a printer failed: ${error.message.slice(0, 120)}`);
      };
      try {
        if (reason === "connect") channel.publish(topic, STATUS_REQUEST_PAYLOADS.getVersion, opts, onError);
        channel.publish(topic, STATUS_REQUEST_PAYLOADS.pushall, opts, onError);
      } catch (e) {
        onError(e instanceof Error ? e : new Error("publish threw"));
      }
      try {
        deps.recordSent(serial, at, reason);
      } catch (e) {
        console.error(`[printer-sync] could not record a status request: ${e instanceof Error ? e.name : "error"}`);
      }
      return { sent: true, at };
    },
  };
}
