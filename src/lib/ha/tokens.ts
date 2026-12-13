/**
 * Home Assistant tokens (server-only, synchronous, db first). Contract: docs/home-assistant.md.
 *
 * The owner makes a named token in Settings › Home Assistant: "spha_" + 32 random bytes
 * (base64url). The plaintext is returned once, to that action, and never stored, logged or shown
 * again; the row keeps its SHA-256. A token opens GET /api/ha/v1/state and nothing else: it is not a
 * session and carries no owner or member identity. Revoking sets revoked_at; the token stops
 * working at once. At most MAX_HA_TOKENS live tokens.
 */
import "server-only";
import { randomBytes } from "node:crypto";
import { and, count, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { haTokens, type HaTokenRow } from "@/db/schema/home-assistant";
import { hashToken } from "@/lib/auth/tokens";
import { HA_TOKEN_PREFIX, isHaTokenFormat } from "./format";

/** Live tokens at most (one Home Assistant needs one; a few for testing or a second install). */
export const MAX_HA_TOKENS = 10;
/** last_used_at / last_ip are written at most this often per token. */
export const HA_LAST_USED_THROTTLE_MS = 60_000;

export type HaTokenErrorCode = "invalid" | "not_found" | "limit";

export class HaTokenError extends Error {
  constructor(
    readonly code: HaTokenErrorCode,
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "HaTokenError";
  }
}

/** Control characters become spaces, runs of spaces collapse: names are shown on screens. */
function cleanText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
}

export const haTokenNameSchema = z
  .string({ error: "Enter a name for the token." })
  .transform(cleanText)
  .refine((v) => v.length >= 1, "Enter a name for the token.")
  .refine((v) => v.length <= 60, "Keep the name under 60 characters.");

/** What Settings shows: never the token or its hash. */
export interface HaTokenSummary {
  id: number;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

function summary(row: HaTokenRow): HaTokenSummary {
  return { id: row.id, name: row.name, createdAt: row.createdAt, lastUsedAt: row.lastUsedAt };
}

function parseName(name: unknown): string {
  const parsed = haTokenNameSchema.safeParse(name);
  if (!parsed.success) throw new HaTokenError("invalid", parsed.error.issues[0]?.message ?? "Enter a name for the token.", "name");
  return parsed.data;
}

/** Live (not revoked) tokens, newest first. */
export function listHaTokens(db: Db): HaTokenSummary[] {
  return db.select().from(haTokens).where(isNull(haTokens.revokedAt)).orderBy(desc(haTokens.createdAt), desc(haTokens.id)).all().map(summary);
}

/**
 * "Make a token": the new row plus the plaintext token, which exists only in this return value.
 * Refused past MAX_HA_TOKENS live tokens.
 */
export function createHaToken(db: Db, name: unknown, now: number = Date.now()): { token: string; summary: HaTokenSummary } {
  const clean = parseName(name);
  return db.transaction((tx) => {
    const live = tx.select({ n: count() }).from(haTokens).where(isNull(haTokens.revokedAt)).get()?.n ?? 0;
    if (live >= MAX_HA_TOKENS) {
      throw new HaTokenError("limit", `You have ${MAX_HA_TOKENS} tokens already. Revoke one you no longer use first.`);
    }
    const token = `${HA_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const row = tx.insert(haTokens).values({ name: clean, tokenHash: hashToken(token), createdAt: now }).returning().get();
    return { token, summary: summary(row) };
  });
}

function liveToken(db: Db, id: unknown): HaTokenRow {
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) throw new HaTokenError("not_found", "That token was already revoked.");
  const row = db.select().from(haTokens).where(and(eq(haTokens.id, id), isNull(haTokens.revokedAt))).get();
  if (!row) throw new HaTokenError("not_found", "That token was already revoked.");
  return row;
}

export function renameHaToken(db: Db, id: unknown, name: unknown): HaTokenSummary {
  const row = liveToken(db, id);
  const clean = parseName(name);
  return summary(db.update(haTokens).set({ name: clean }).where(eq(haTokens.id, row.id)).returning().get()!);
}

/** "Revoke": the token stops working at once (its next request gets 401). */
export function revokeHaToken(db: Db, id: unknown, now: number = Date.now()): HaTokenSummary {
  const row = liveToken(db, id);
  db.update(haTokens).set({ revokedAt: now }).where(and(eq(haTokens.id, row.id), isNull(haTokens.revokedAt))).run();
  return summary(row);
}

/** The token's SHA-256 when it has the right shape (rate-limit keys); null otherwise. */
export function haTokenKey(token: unknown): string | null {
  return isHaTokenFormat(token) ? hashToken(token) : null;
}

/**
 * The live token row for a bearer token, or null (401). Bumps last_used_at / last_ip at most once a
 * minute: the only write the API ever makes. Lookup is an indexed equality on the SHA-256.
 */
export function authenticateHaToken(db: Db, token: unknown, opts: { now?: number; ip?: string | null } = {}): HaTokenRow | null {
  const now = opts.now ?? Date.now();
  if (!isHaTokenFormat(token)) return null;
  const row = db
    .select()
    .from(haTokens)
    .where(and(eq(haTokens.tokenHash, hashToken(token)), isNull(haTokens.revokedAt)))
    .get();
  if (!row) return null;
  if (row.lastUsedAt === null || now - row.lastUsedAt >= HA_LAST_USED_THROTTLE_MS) {
    const lastIp = opts.ip ?? row.lastIp;
    db.update(haTokens).set({ lastUsedAt: now, lastIp }).where(eq(haTokens.id, row.id)).run();
    return { ...row, lastUsedAt: now, lastIp };
  }
  return row;
}
