/**
 * Bambu Cloud HTTP client (server-only). The only module that talks to api.bambulab.com.
 *
 * Etiquette (Bambu's 2026-11-12 postmortem: monitoring is allowed "within reasonable usage
 * limits" with the integration's own identity):
 * - Honest identity on every request: User-Agent "SPOOLROOM/<version>" and X-BBL-Client-Name
 *   "SPOOLROOM". Never a slicer, Handy or browser identity; no cloudscraper-style tricks.
 * - 10 s timeout, and an hourly cap over every call (HttpLedger; the worker's ledger lives in
 *   printer_sync_log so a restart loop can't reset it).
 * - A Cloudflare challenge, a 429 or an outage puts automatic callers into a cooldown (no retry
 *   storms). A person tapping a button (manual: true) may still try, within the cap.
 * - 401 / 403 without Cloudflare = the token was refused (kind "unauthorized"); the caller marks
 *   the account so Settings shows the reconnect banner.
 * - Nothing here logs a token, password, email or response body.
 *
 * Endpoints (OpenBambuAPI cloud-http.md; ha-bambulab, MIT): email code, code login, the uid from
 * /my/preference, the bound printers from /iot-service/api/user/bind and the task history
 * /user-service/my/tasks (once per print FINISH/FAILED with bounded retries, and, the owner's decision
 * 2026-12-13, at most 3 times in the first ~2 minutes after a print starts for the run-out warning;
 * never on a timer otherwise).
 */
import "server-only";
import { z } from "zod";
import packageJson from "../../../package.json";
import type { BambuRegion } from "@/db/schema/printer-sync";

export const SPOOLROOM_VERSION: string = packageJson.version;
export const SPOOLROOM_USER_AGENT = `SPOOLROOM/${SPOOLROOM_VERSION}`;
export const SPOOLROOM_CLIENT_NAME = "SPOOLROOM";

export const HTTP_TIMEOUT_MS = 10_000;
/** Bambu Cloud HTTP calls per rolling hour, all callers together. */
export const HTTP_HOURLY_CAP = 60;
/** Largest response body read (the task list is the biggest; it is asked with a small limit). */
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** Cooldowns for automatic callers after a failure. */
export const COOLDOWN = {
  /** Cloudflare challenge (403 / cf-mitigated): sync is "blocked" for hours. */
  blockedMs: 6 * 60 * 60 * 1000,
  /** Cloudflare 429. */
  cloudflareRateLimitMs: 60 * 60 * 1000,
  /** Plain 429 without Retry-After: start, doubled per failure, capped. */
  rateLimitedMs: 5 * 60 * 1000,
  /** Timeouts and 5xx: start, doubled per failure, capped. */
  unavailableMs: 30 * 1000,
  maxMs: 60 * 60 * 1000,
} as const;

const API_BASE: Record<BambuRegion, string> = { us: "https://api.bambulab.com" };
const MQTT_URL: Record<BambuRegion, string> = { us: "mqtts://us.mqtt.bambulab.com:8883" };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * A test/e2e override (SPOOLROOM_BAMBU_API_URL / SPOOLROOM_BAMBU_MQTT_URL) is honoured only when it
 * points at this machine, so a typo or a planted .env line can never send the token elsewhere.
 */
function localOverride(value: string | undefined, protocols: readonly string[], name: string): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (protocols.includes(url.protocol) && LOCAL_HOSTS.has(url.hostname)) return url.toString().replace(/\/$/, "");
  } catch {
    // fall through
  }
  console.warn(`[printer-sync] ignoring ${name}: only a localhost URL is accepted`);
  return null;
}

export function resolveApiBase(region: BambuRegion, env: Record<string, string | undefined> = process.env): string {
  return localOverride(env.SPOOLROOM_BAMBU_API_URL, ["http:", "https:"], "SPOOLROOM_BAMBU_API_URL") ?? API_BASE[region];
}

export function resolveMqttUrl(region: BambuRegion, env: Record<string, string | undefined> = process.env): string {
  return localOverride(env.SPOOLROOM_BAMBU_MQTT_URL, ["mqtt:", "mqtts:"], "SPOOLROOM_BAMBU_MQTT_URL") ?? MQTT_URL[region];
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type CloudErrorKind =
  /** Cloudflare challenge: Bambu's edge is blocking us. */
  | "blocked"
  /** The token (or sign-in) was refused. */
  | "unauthorized"
  /** 429 (Bambu or Cloudflare). */
  | "rate_limited"
  /** Timeout, network error or 5xx. */
  | "unavailable"
  /** 2xx without the JSON shape we expect. */
  | "bad_response"
  /** Other 4xx. */
  | "client_error"
  /** The hourly cap is used up; nothing was sent. */
  | "cap_reached"
  /** An automatic call during a cooldown; nothing was sent. */
  | "cooling_down";

const KIND_MESSAGES: Record<CloudErrorKind, string> = {
  blocked:
    "Bambu Cloud is blocking SPOOLROOM's requests right now (a Cloudflare check). Printer sync is paused; your inventory keeps working. SPOOLROOM won't try to get around the block.",
  unauthorized: "Bambu refused the sign-in. Connect your Bambu account again.",
  rate_limited: "Bambu Cloud asked SPOOLROOM to slow down. It will try again later.",
  unavailable: "Bambu Cloud didn't answer. Try again in a few minutes.",
  bad_response: "Bambu Cloud sent an answer SPOOLROOM doesn't understand.",
  client_error: "Bambu Cloud didn't accept the request.",
  cap_reached: `SPOOLROOM already talked to Bambu Cloud ${HTTP_HOURLY_CAP} times in the last hour. Try again later.`,
  cooling_down: "Printer sync is pausing after an earlier Bambu Cloud failure.",
};

export class BambuCloudError extends Error {
  readonly kind: CloudErrorKind;
  readonly status: number | null;
  /** When automatic calls may try again (cooldowns, Retry-After). */
  readonly retryAt: number | null;

  constructor(kind: CloudErrorKind, opts: { status?: number | null; retryAt?: number | null; message?: string } = {}) {
    super(opts.message ?? KIND_MESSAGES[kind]);
    this.name = "BambuCloudError";
    this.kind = kind;
    this.status = opts.status ?? null;
    this.retryAt = opts.retryAt ?? null;
  }
}

export function isBambuCloudError(e: unknown): e is BambuCloudError {
  return e instanceof BambuCloudError;
}

// ---------------------------------------------------------------------------
// Ledger (hourly cap) and cooldown
// ---------------------------------------------------------------------------

export interface HttpLedgerEntry {
  at: number;
  method: string;
  /** Path only (no query string, no host). */
  path: string;
  status: number | null;
  outcome: "ok" | CloudErrorKind;
}

export interface HttpLedger {
  /** Calls recorded at or after `sinceMs`. */
  countSince(sinceMs: number): number;
  record(entry: HttpLedgerEntry): void;
  /** The persisted cooldown (so a restart can't skip a Cloudflare pause), when the ledger keeps one. */
  loadCooldown?(): CloudCooldown | null;
  saveCooldown?(cooldown: CloudCooldown | null): void;
}

/** In-memory ledger (tests, and a fallback when the DB isn't available). */
export function memoryLedger(): HttpLedger & { entries: HttpLedgerEntry[] } {
  const entries: HttpLedgerEntry[] = [];
  return {
    entries,
    countSince: (since) => entries.filter((e) => e.at >= since).length,
    record: (e) => {
      entries.push(e);
      if (entries.length > 1000) entries.splice(0, entries.length - 1000);
    },
  };
}

export interface CloudCooldown {
  kind: CloudErrorKind;
  until: number;
  failures: number;
  message: string;
}

/** Cloudflare challenge pages: the cf-mitigated header, or an HTML/Cloudflare body on 403/429/503. */
export function looksLikeCloudflare(status: number, headers: Headers, body: string): boolean {
  if ((headers.get("cf-mitigated") ?? "").toLowerCase() === "challenge") return true;
  if (status !== 403 && status !== 429 && status !== 503) return false;
  const type = (headers.get("content-type") ?? "").toLowerCase();
  const snippet = body.slice(0, 20_000).toLowerCase();
  if (/cloudflare|cf-chl|cf_chl|just a moment|attention required|challenge-platform/.test(snippet)) return true;
  return type.includes("text/html") && (headers.get("server") ?? "").toLowerCase().includes("cloudflare");
}

function retryAfterMs(headers: Headers, now: number): number | null {
  const raw = headers.get("retry-after");
  if (!raw) return null;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface BambuHttpOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  ledger?: HttpLedger;
  now?: () => number;
  timeoutMs?: number;
  hourlyCap?: number;
}

export interface RequestOptions {
  token?: string;
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  /** A person asked for this (button tap): ignores the automatic cooldown, not the cap. */
  manual?: boolean;
  /** Statuses returned to the caller instead of thrown (e.g. 400 for the code login). */
  allowStatus?: readonly number[];
}

export interface CloudResponse {
  status: number;
  json: unknown;
}

export interface BoundDevice {
  serial: string;
  name: string;
  modelCode: string | null;
  productName: string | null;
  online: boolean | null;
}

export type CodeLoginResult =
  | { kind: "token"; accessToken: string; expiresInS: number | null }
  /** The account wants its authenticator (2FA) step, which outside apps can't complete. */
  | { kind: "tfa" }
  | { kind: "expired" }
  | { kind: "wrong" }
  | { kind: "unexpected"; detail: string };

export const SERIAL_RE = /^[0-9A-Z]{6,32}$/;

const deviceSchema = z.object({
  dev_id: z.string(),
  name: z.string().nullish(),
  online: z.boolean().nullish(),
  dev_model_name: z.string().nullish(),
  dev_product_name: z.string().nullish(),
});

export class BambuHttpClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly ledger: HttpLedger;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly hourlyCap: number;
  private cool: CloudCooldown | null = null;

  constructor(opts: BambuHttpOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, "");
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.ledger = opts.ledger ?? memoryLedger();
    this.now = opts.now ?? Date.now;
    this.timeoutMs = opts.timeoutMs ?? HTTP_TIMEOUT_MS;
    this.hourlyCap = opts.hourlyCap ?? HTTP_HOURLY_CAP;
    try {
      this.cool = this.ledger.loadCooldown?.() ?? null;
    } catch (e) {
      console.error(`[printer-sync] could not read the Bambu Cloud cooldown: ${e instanceof Error ? e.name : "error"}`);
    }
  }

  private setCooldown(c: CloudCooldown | null): void {
    if (c === null && this.cool === null) return;
    this.cool = c;
    try {
      this.ledger.saveCooldown?.(c);
    } catch (e) {
      console.error(`[printer-sync] could not save the Bambu Cloud cooldown: ${e instanceof Error ? e.name : "error"}`);
    }
  }

  /** The active cooldown (automatic calls are refused until `until`), or null. */
  get cooldown(): CloudCooldown | null {
    if (this.cool && this.cool.until <= this.now()) {
      // Keep the failure count so the next failure backs off further; just stop refusing.
      return null;
    }
    return this.cool;
  }

  /** Calls in the last hour and the cap (for the status snapshot). */
  usage(): { lastHour: number; cap: number } {
    return { lastHour: this.ledger.countSince(this.now() - 60 * 60 * 1000), cap: this.hourlyCap };
  }

  private fail(kind: CloudErrorKind, status: number | null, baseMs: number, fixedMs?: number | null): BambuCloudError {
    const failures = (this.cool?.failures ?? 0) + 1;
    const wait = fixedMs ?? Math.min(COOLDOWN.maxMs, baseMs * 2 ** (failures - 1));
    const until = this.now() + wait;
    const err = new BambuCloudError(kind, { status, retryAt: until });
    this.setCooldown({ kind, until, failures, message: err.message });
    return err;
  }

  async request(method: "GET" | "POST", path: string, opts: RequestOptions = {}): Promise<CloudResponse> {
    const now = this.now();
    const active = this.cooldown;
    if (active && !opts.manual) {
      throw new BambuCloudError("cooling_down", { retryAt: active.until, message: active.message });
    }
    if (this.ledger.countSince(now - 60 * 60 * 1000) >= this.hourlyCap) {
      throw new BambuCloudError("cap_reached", {
        message: `SPOOLROOM already talked to Bambu Cloud ${this.hourlyCap} times in the last hour. Try again later.`,
      });
    }

    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = {
      "User-Agent": SPOOLROOM_USER_AGENT,
      "X-BBL-Client-Name": SPOOLROOM_CLIENT_NAME,
      "X-BBL-Client-Version": SPOOLROOM_VERSION,
      "X-BBL-Language": "en-US",
      Accept: "application/json",
    };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;

    const record = (status: number | null, outcome: HttpLedgerEntry["outcome"]) => {
      try {
        this.ledger.record({ at: now, method, path, status, outcome });
      } catch (e) {
        console.error(`[printer-sync] could not record a Bambu Cloud call: ${e instanceof Error ? e.name : "error"}`);
      }
    };

    let res: Response;
    let text: string;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "manual",
        cache: "no-store",
      });
      text = await res.text();
    } catch {
      record(null, "unavailable");
      throw this.fail("unavailable", null, COOLDOWN.unavailableMs);
    }
    if (text.length > MAX_RESPONSE_BYTES) {
      record(res.status, "bad_response");
      throw new BambuCloudError("bad_response", { status: res.status });
    }

    const status = res.status;
    const parse = (): unknown => {
      try {
        return text ? JSON.parse(text) : null;
      } catch {
        return undefined;
      }
    };

    if (looksLikeCloudflare(status, res.headers, text)) {
      if (status === 429) {
        record(status, "rate_limited");
        throw this.fail("rate_limited", status, COOLDOWN.cloudflareRateLimitMs, COOLDOWN.cloudflareRateLimitMs);
      }
      record(status, "blocked");
      console.error(`[printer-sync] Bambu Cloud answered ${method} ${path} with a Cloudflare challenge (${status}); sync is paused`);
      throw this.fail("blocked", status, COOLDOWN.blockedMs, COOLDOWN.blockedMs);
    }

    if (status >= 200 && status < 300) {
      const json = parse();
      if (json === undefined) {
        record(status, "bad_response");
        throw new BambuCloudError("bad_response", { status });
      }
      record(status, "ok");
      this.setCooldown(null);
      return { status, json };
    }

    if (opts.allowStatus?.includes(status)) {
      record(status, "ok");
      return { status, json: parse() ?? null };
    }

    if (status === 401 || status === 403) {
      record(status, "unauthorized");
      throw new BambuCloudError("unauthorized", { status });
    }
    if (status === 429) {
      record(status, "rate_limited");
      throw this.fail("rate_limited", status, COOLDOWN.rateLimitedMs, retryAfterMs(res.headers, now));
    }
    if (status >= 500 || (status >= 300 && status < 400)) {
      record(status, "unavailable");
      throw this.fail("unavailable", status, COOLDOWN.unavailableMs);
    }
    record(status, "client_error");
    throw new BambuCloudError("client_error", { status });
  }

  // -------------------------------------------------------------------------
  // Endpoints
  // -------------------------------------------------------------------------

  /** Asks Bambu to email a sign-in code. Always a person's tap. */
  async sendEmailCode(email: string): Promise<void> {
    await this.request("POST", "/v1/user-service/user/sendemail/code", {
      body: { email, type: "codeLogin" },
      manual: true,
    });
  }

  /** Code login (no password). 400 code 1 = expired, 2 = wrong (ha-bambulab). */
  async loginWithCode(email: string, code: string): Promise<CodeLoginResult> {
    const res = await this.request("POST", "/v1/user-service/user/login", {
      body: { account: email, code },
      manual: true,
      allowStatus: [400],
    });
    const json = (res.json && typeof res.json === "object" ? res.json : {}) as Record<string, unknown>;
    if (res.status === 400) {
      const apiCode = Number(json.code);
      if (apiCode === 1) return { kind: "expired" };
      if (apiCode === 2) return { kind: "wrong" };
      return { kind: "unexpected", detail: `400 (code ${Number.isFinite(apiCode) ? apiCode : "none"})` };
    }
    const token = typeof json.accessToken === "string" ? json.accessToken.trim() : "";
    if (token) {
      const exp = Number(json.expiresIn);
      return { kind: "token", accessToken: token, expiresInS: Number.isFinite(exp) && exp > 0 ? exp : null };
    }
    if (json.loginType === "tfa") return { kind: "tfa" };
    return { kind: "unexpected", detail: `no token (loginType ${JSON.stringify(String(json.loginType ?? "")).slice(0, 40)})` };
  }

  /** The numeric account id (MQTT username u_<uid>). The token itself is never decoded. */
  async getUid(token: string, manual = false): Promise<string> {
    const res = await this.request("GET", "/v1/design-user-service/my/preference", { token, manual });
    const uid = (res.json as { uid?: unknown } | null)?.uid;
    const s = typeof uid === "number" && Number.isSafeInteger(uid) ? String(uid) : typeof uid === "string" ? uid.trim() : "";
    if (!/^\d{1,32}$/.test(s)) throw new BambuCloudError("bad_response", { status: res.status, message: "Bambu Cloud didn't return the account id." });
    return s;
  }

  /** Printers bound to the account: serial, name, model and online flag only (access codes are dropped). */
  async getBoundDevices(token: string, manual = false): Promise<BoundDevice[]> {
    const res = await this.request("GET", "/v1/iot-service/api/user/bind", { token, manual });
    const list = (res.json as { devices?: unknown } | null)?.devices;
    if (!Array.isArray(list)) throw new BambuCloudError("bad_response", { status: res.status, message: "Bambu Cloud didn't return a printer list." });
    const out: BoundDevice[] = [];
    for (const raw of list) {
      const parsed = deviceSchema.safeParse(raw);
      if (!parsed.success) continue;
      const serial = parsed.data.dev_id.trim().toUpperCase();
      if (!SERIAL_RE.test(serial)) continue;
      const clean = (v: string | null | undefined, max = 80) => (v && v.trim() ? v.trim().slice(0, max) : null);
      out.push({
        serial,
        name: clean(parsed.data.name) ?? serial,
        modelCode: clean(parsed.data.dev_model_name, 40),
        productName: clean(parsed.data.dev_product_name, 40),
        online: parsed.data.online ?? null,
      });
    }
    return out;
  }

  /**
   * Task history (raw hits; the usage module parses them). Call once per print FINISH/FAILED
   * transition (plus its bounded retries), and at most 3 times in the first ~2 minutes after a print
   * starts (runout-plan.ts, the owner's decision 2026-12-13); never on a timer otherwise.
   */
  async getTasks(token: string, opts: { deviceId?: string; limit?: number; after?: string } = {}): Promise<unknown[]> {
    const limit = Math.max(1, Math.min(opts.limit ?? 10, 50));
    const res = await this.request("GET", "/v1/user-service/my/tasks", {
      token,
      query: { deviceId: opts.deviceId, limit, after: opts.after },
    });
    const hits = (res.json as { hits?: unknown } | null)?.hits;
    return Array.isArray(hits) ? hits : [];
  }
}
