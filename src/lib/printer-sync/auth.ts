/**
 * Bambu account connect / disconnect (server-only). Email-code login only: SPOOLROOM never asks
 * for, receives or stores the Bambu password (docs/how-it-works.md, Phase 5).
 *
 * Flow (Settings > Printers, Server Actions call these after requireSession()):
 *   1. sendLoginCode(db, { email })          POST /v1/user-service/user/sendemail/code
 *   2. completeCodeLogin(db, { email, code }) POST /v1/user-service/user/login {account, code}
 *        -> GET /v1/design-user-service/my/preference (uid)
 *        -> GET /v1/iot-service/api/user/bind (printers: serial, name, model)
 *        -> token encrypted (AES-256-GCM) into printer_sync_account; expiry = now + expiresIn
 *      then the caller restarts the worker (restartPrinterSync()).
 *   3. disconnectBambuAccount(db) deletes the token row; the caller restarts (= stops) the worker.
 *
 * - The secrets key is checked before any request, so the owner never burns a code on a server that
 *   can't store the token.
 * - loginType "tfa" (authenticator 2FA on the account): Bambu's 2FA step lives on its website
 *   behind a CSRF check that outside apps can't pass, so it is not attempted. The error says so
 *   plainly (TODO(robin): the first real connect settles whether the code login triggers it).
 * - Tokens last ~90 days and can't be refreshed: Settings warns 7 days ahead and the owner reconnects.
 */
import "server-only";
import { z } from "zod";
import { InventoryError } from "@/lib/inventory/errors";
import type { DbLike } from "@/lib/inventory/db";
import { BambuCloudError, BambuHttpClient, isBambuCloudError, resolveApiBase, type BoundDevice } from "./cloud-http";
import { decryptSecret, encryptSecret, loadSecretsKey, secretsKeyMessage, secretsKeyProblem, SecretDecryptError, TOKEN_AAD } from "./crypto";
import {
  appendSyncLog,
  dbLedger,
  deleteAccount,
  getAccountRow,
  markAuthRejected,
  replaceDevices,
  saveAccount,
  setDevicesFetchedAt,
} from "./store";
import type { BambuRegion } from "@/db/schema/printer-sync";

/** Bambu's documented token lifetime (expiresIn 7776000 s); used when the answer omits it. */
export const DEFAULT_TOKEN_LIFETIME_S = 7_776_000;
/** Settings warns this long before the token expires. */
export const TOKEN_WARNING_MS = 7 * 24 * 60 * 60 * 1000;
/** Minimum time between two "Send code" taps. */
export const RESEND_MIN_MS = 60 * 1000;
/** "Refresh printers" re-reads the printer list at most this often. */
export const MANUAL_DEVICE_REFRESH_MIN_MS = 5 * 60 * 1000;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type PrinterSyncErrorReason =
  | "secrets_key"
  | "invalid_email"
  | "invalid_code"
  | "code_expired"
  | "code_wrong"
  | "tfa_required"
  | "resend_too_soon"
  | "refresh_too_soon"
  | "login_failed"
  | "not_connected"
  | "token_unreadable"
  | "token_expired"
  | "token_rejected"
  | "cloud";

/** A user-facing printer sync failure. Extends InventoryError so existing action plumbing shows it. */
export class PrinterSyncError extends InventoryError {
  readonly reason: PrinterSyncErrorReason;
  /** Set for "cloud": what Bambu Cloud did. */
  readonly cloudKind: BambuCloudError["kind"] | null;
  /** When trying again makes sense (cooldowns, resend spacing). */
  readonly retryAt: number | null;

  constructor(
    reason: PrinterSyncErrorReason,
    message: string,
    opts: { field?: string; cloudKind?: BambuCloudError["kind"]; retryAt?: number | null } = {},
  ) {
    super(reason === "invalid_email" || reason === "invalid_code" || reason === "code_wrong" || reason === "code_expired" ? "invalid" : "restricted", message, opts.field);
    this.name = "PrinterSyncError";
    this.reason = reason;
    this.cloudKind = opts.cloudKind ?? null;
    this.retryAt = opts.retryAt ?? null;
  }
}

export function isPrinterSyncError(e: unknown): e is PrinterSyncError {
  return e instanceof PrinterSyncError;
}

export const TFA_MESSAGE =
  "Your Bambu account asked for its authenticator (two-factor) code. Bambu only offers that step on its own website and apps, so outside apps like SPOOLROOM can't complete it. The only known way to connect is to turn off two-factor authentication in your Bambu account settings and then send a new code here. That's up to you: everything except printer sync works without it.";

function cloudError(e: BambuCloudError): PrinterSyncError {
  return new PrinterSyncError("cloud", e.message, { cloudKind: e.kind, retryAt: e.retryAt });
}

function assertKeyUsable(env: Record<string, string | undefined>): Buffer {
  const problem = secretsKeyProblem(env);
  if (problem) throw new PrinterSyncError("secrets_key", secretsKeyMessage(problem));
  return loadSecretsKey(env)!;
}

// ---------------------------------------------------------------------------
// Shared HTTP client
// ---------------------------------------------------------------------------

const globalForHttp = globalThis as unknown as { __spoolroomBambuHttp?: { db: DbLike; client: BambuHttpClient } };

/**
 * The process-wide Bambu Cloud client (hourly cap kept in printer_sync_log, cooldown in
 * printer_sync_settings, so neither resets with a restart).
 * Pass the Db itself, not a transaction: the client is kept per database handle (one in
 * production; tests open several).
 */
export function getBambuHttpClient(db: DbLike, region: BambuRegion = "us"): BambuHttpClient {
  const cur = globalForHttp.__spoolroomBambuHttp;
  if (cur && cur.db === db) return cur.client;
  const client = new BambuHttpClient({ baseUrl: resolveApiBase(region), ledger: dbLedger(db) });
  globalForHttp.__spoolroomBambuHttp = { db, client };
  return client;
}

export interface AuthDeps {
  http?: BambuHttpClient;
  env?: Record<string, string | undefined>;
  now?: () => number;
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

const emailSchema = z.preprocess(
  (v) => (typeof v === "string" ? v.trim() : v),
  z.email({ error: "Enter the email address of your Bambu Lab account." }).max(254, "That email address is too long."),
);
const codeSchema = z.preprocess(
  (v) => (typeof v === "string" ? v.replace(/[\s-]/g, "") : v),
  z.string({ error: "Enter the code from Bambu's email." }).regex(/^\d{4,8}$/, "Enter the code from Bambu's email (digits only)."),
);

function parseEmail(v: unknown): string {
  const r = emailSchema.safeParse(v);
  if (!r.success) throw new PrinterSyncError("invalid_email", r.error.issues[0]?.message ?? "Enter your Bambu email.", { field: "email" });
  return r.data;
}

function parseCode(v: unknown): string {
  const r = codeSchema.safeParse(v);
  if (!r.success) throw new PrinterSyncError("invalid_code", r.error.issues[0]?.message ?? "Enter the code.", { field: "code" });
  return r.data;
}

// ---------------------------------------------------------------------------
// Connect
// ---------------------------------------------------------------------------

const globalForPending = globalThis as unknown as { __spoolroomBambuCodeSentAt?: number };

export interface SendCodeResult {
  email: string;
  sentAt: number;
  /** "Send a new code" is accepted again from this time. */
  resendAfter: number;
}

/** Step 1: Bambu emails a sign-in code. Refuses before any request when the secrets key is unusable. */
export async function sendLoginCode(db: DbLike, input: { email: unknown }, deps: AuthDeps = {}): Promise<SendCodeResult> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  assertKeyUsable(env);
  const email = parseEmail(input.email);
  const last = globalForPending.__spoolroomBambuCodeSentAt;
  if (last && now() - last < RESEND_MIN_MS) {
    const retryAt = last + RESEND_MIN_MS;
    throw new PrinterSyncError("resend_too_soon", `Bambu just sent a code. You can ask for a new one in ${Math.ceil((retryAt - now()) / 1000)} seconds.`, {
      retryAt,
    });
  }
  const http = deps.http ?? getBambuHttpClient(db);
  try {
    await http.sendEmailCode(email);
  } catch (e) {
    if (isBambuCloudError(e)) {
      if (e.kind === "client_error") {
        throw new PrinterSyncError("login_failed", "Bambu couldn't send a code to that address. Check that it's the email of your Bambu Lab account.", {
          field: "email",
        });
      }
      throw cloudError(e);
    }
    throw e;
  }
  const sentAt = now();
  globalForPending.__spoolroomBambuCodeSentAt = sentAt;
  return { email, sentAt, resendAfter: sentAt + RESEND_MIN_MS };
}

export interface ConnectResult {
  devices: BoundDevice[];
  expiresAt: number;
}

/** Step 2: code login, uid, printers; stores the encrypted token. Restart the worker afterwards. */
export async function completeCodeLogin(db: DbLike, input: { email: unknown; code: unknown }, deps: AuthDeps = {}): Promise<ConnectResult> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const key = assertKeyUsable(env);
  const email = parseEmail(input.email);
  const code = parseCode(input.code);
  const http = deps.http ?? getBambuHttpClient(db);

  try {
    const login = await http.loginWithCode(email, code);
    switch (login.kind) {
      case "expired":
        throw new PrinterSyncError("code_expired", 'That code has expired. Tap "Send a new code" and use the newest email.', { field: "code" });
      case "wrong":
        throw new PrinterSyncError("code_wrong", "That code isn't right. Check the newest email from Bambu Lab and try again.", { field: "code" });
      case "tfa":
        appendSyncLog(db, { at: now(), kind: "account", detail: "Code login answered with the authenticator (2FA) step; not attempted" });
        throw new PrinterSyncError("tfa_required", TFA_MESSAGE);
      case "unexpected":
        appendSyncLog(db, { at: now(), kind: "error", detail: `Code login: unexpected answer, ${login.detail}` });
        throw new PrinterSyncError("login_failed", "Bambu didn't accept the sign-in, and its answer wasn't one SPOOLROOM knows. Send a new code and try again.");
      case "token":
        break;
    }
    const token = login.accessToken;
    const obtainedAt = now();
    const expiresAt = obtainedAt + (login.expiresInS ?? DEFAULT_TOKEN_LIFETIME_S) * 1000;
    const uid = await http.getUid(token, true);
    const devices = await http.getBoundDevices(token, true);

    const tokenCiphertext = encryptSecret(token, key, TOKEN_AAD);
    db.transaction((tx) => {
      saveAccount(tx, { email, uid, tokenCiphertext, tokenObtainedAt: obtainedAt, tokenExpiresAt: expiresAt, devicesFetchedAt: obtainedAt });
      replaceDevices(tx, devices);
      appendSyncLog(tx, {
        at: obtainedAt,
        kind: "account",
        detail: `Bambu account connected (${devices.length} printer${devices.length === 1 ? "" : "s"}); token valid until ${new Date(expiresAt).toISOString().slice(0, 10)}`,
      });
    });
    globalForPending.__spoolroomBambuCodeSentAt = undefined;
    return { devices, expiresAt };
  } catch (e) {
    if (isBambuCloudError(e)) {
      appendSyncLog(db, { at: now(), kind: "error", detail: `Connect failed: ${e.kind}${e.status ? ` (${e.status})` : ""}` });
      throw cloudError(e);
    }
    throw e;
  }
}

/** Disconnect: deletes the token and the bound printer list. Restart the worker afterwards. */
export function disconnectBambuAccount(db: DbLike, now: number = Date.now()): void {
  db.transaction((tx) => {
    const had = getAccountRow(tx) !== null;
    deleteAccount(tx);
    if (had) appendSyncLog(tx, { at: now, kind: "account", detail: "Bambu account disconnected; token deleted" });
  });
}

// ---------------------------------------------------------------------------
// Credentials for the worker and the usage module
// ---------------------------------------------------------------------------

export type CredentialProblem = "not_connected" | "key_missing" | "key_invalid" | "token_unreadable" | "token_expired" | "token_rejected";

export type CredentialsResult =
  | { ok: true; uid: string; token: string; region: BambuRegion; expiresAt: number }
  | { ok: false; problem: CredentialProblem; message: string };

export const CREDENTIAL_MESSAGES: Record<Exclude<CredentialProblem, "key_missing" | "key_invalid">, string> = {
  not_connected: "No Bambu account is connected.",
  token_unreadable: "The stored Bambu sign-in can't be read with the current SPOOLROOM_SECRETS_KEY (was the key changed?). Connect your Bambu account again.",
  token_expired: "Your Bambu sign-in expired (they last about 90 days). Connect your Bambu account again with a new email code.",
  token_rejected: "Bambu no longer accepts SPOOLROOM's sign-in. Connect your Bambu account again with a new email code.",
};

/** Decrypts the token for a connection. Never throws for a missing/odd setup; says why instead. */
export function loadCredentials(db: DbLike, env: Record<string, string | undefined> = process.env, now: number = Date.now()): CredentialsResult {
  const row = getAccountRow(db);
  if (!row) return { ok: false, problem: "not_connected", message: CREDENTIAL_MESSAGES.not_connected };
  const keyProblem = secretsKeyProblem(env);
  if (keyProblem) return { ok: false, problem: keyProblem === "missing" ? "key_missing" : "key_invalid", message: secretsKeyMessage(keyProblem) };
  if (row.authState === "rejected") return { ok: false, problem: "token_rejected", message: CREDENTIAL_MESSAGES.token_rejected };
  if (row.tokenExpiresAt <= now) return { ok: false, problem: "token_expired", message: CREDENTIAL_MESSAGES.token_expired };
  try {
    const token = decryptSecret(row.tokenCiphertext, loadSecretsKey(env)!, TOKEN_AAD);
    return { ok: true, uid: row.uid, token, region: row.region, expiresAt: row.tokenExpiresAt };
  } catch (e) {
    if (e instanceof SecretDecryptError) return { ok: false, problem: "token_unreadable", message: CREDENTIAL_MESSAGES.token_unreadable };
    throw e;
  }
}

/** Records that Bambu refused the token (MQTT CONNACK 4/5 or HTTP 401/403). */
export function markTokenRejected(db: DbLike, detail: string, now: number = Date.now()): void {
  if (!getAccountRow(db)) return;
  markAuthRejected(db, detail, now);
  appendSyncLog(db, { at: now, kind: "auth_rejected", detail });
}

/**
 * Runs `fn` with the shared client and a decrypted token (for the device list and the per-print
 * task lookup). A refused token marks the account; Cloudflare/cooldown errors pass through as
 * BambuCloudError so callers can back off. Throws PrinterSyncError when there is no usable token.
 */
export async function withCloudAccess<T>(
  db: DbLike,
  fn: (http: BambuHttpClient, token: string) => Promise<T>,
  deps: AuthDeps = {},
): Promise<T> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const creds = loadCredentials(db, env, now());
  if (!creds.ok) {
    const reason: PrinterSyncErrorReason =
      creds.problem === "key_missing" || creds.problem === "key_invalid" ? "secrets_key" : creds.problem === "not_connected" ? "not_connected" : creds.problem;
    throw new PrinterSyncError(reason, creds.message);
  }
  const http = deps.http ?? getBambuHttpClient(db, creds.region);
  try {
    return await fn(http, creds.token);
  } catch (e) {
    if (isBambuCloudError(e) && e.kind === "unauthorized") {
      markTokenRejected(db, `Bambu Cloud refused the token (HTTP ${e.status ?? "?"})`, now());
    }
    throw e;
  }
}

/** Re-reads the printer list ("Refresh printers" or the worker's daily check). */
export async function refreshBoundDevices(db: DbLike, opts: { manual?: boolean } & AuthDeps = {}): Promise<BoundDevice[]> {
  const now = opts.now ?? Date.now;
  if (opts.manual) {
    const fetchedAt = getAccountRow(db)?.devicesFetchedAt ?? null;
    if (fetchedAt !== null && now() - fetchedAt < MANUAL_DEVICE_REFRESH_MIN_MS && now() >= fetchedAt) {
      const retryAt = fetchedAt + MANUAL_DEVICE_REFRESH_MIN_MS;
      const mins = Math.max(1, Math.ceil((retryAt - now()) / 60_000));
      throw new PrinterSyncError("refresh_too_soon", `The printer list was read moments ago. Try again in ${mins} min.`, { retryAt });
    }
  }
  try {
    return await withCloudAccess(
      db,
      async (http, token) => {
        const devices = await http.getBoundDevices(token, opts.manual === true);
        const at = now();
        db.transaction((tx) => {
          replaceDevices(tx, devices);
          setDevicesFetchedAt(tx, at);
          appendSyncLog(tx, { at, kind: "account", detail: `Printer list refreshed (${devices.length} printer${devices.length === 1 ? "" : "s"})` });
        });
        return devices;
      },
      opts,
    );
  } catch (e) {
    if (isBambuCloudError(e)) throw cloudError(e);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Summary for Settings (no token, ever)
// ---------------------------------------------------------------------------

export interface AccountSummary {
  email: string;
  region: BambuRegion;
  obtainedAt: number;
  expiresAt: number;
  /** Whole days until expiry (0 when expired). */
  daysLeft: number;
  /** Less than 7 days left (show the reconnect banner). */
  expiringSoon: boolean;
  expired: boolean;
  /** Bambu refused the token: show the "reconnect" banner. */
  rejected: boolean;
  authError: string | null;
  authErrorAt: number | null;
  devicesFetchedAt: number | null;
}

export function getAccountSummary(db: DbLike, now: number = Date.now()): AccountSummary | null {
  const row = getAccountRow(db);
  if (!row) return null;
  const left = row.tokenExpiresAt - now;
  return {
    email: row.email,
    region: row.region,
    obtainedAt: row.tokenObtainedAt,
    expiresAt: row.tokenExpiresAt,
    daysLeft: Math.max(0, Math.floor(left / (24 * 60 * 60 * 1000))),
    expiringSoon: left > 0 && left <= TOKEN_WARNING_MS,
    expired: left <= 0,
    rejected: row.authState === "rejected",
    authError: row.authError,
    authErrorAt: row.authErrorAt,
    devicesFetchedAt: row.devicesFetchedAt,
  };
}
