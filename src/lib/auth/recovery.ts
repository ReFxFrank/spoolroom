// Owner account recovery: checking and using a /recover/<token> link. Pure functions over a Db
// handle (no Next), like household.ts.
//
// Links are made only on the server, by ops/docker/recover-owner.mjs (run inside the app
// container), so starting a recovery takes shell access to the server, the same access that
// already holds the database and the .env. There is no email or web way to ask for one. The token
// is 32 random bytes; only its SHA-256 is stored. A link works once, for 30 minutes. Using it sets
// a new owner password and, in the same IMMEDIATE transaction, uses the link up, revokes every other
// unused link, signs every owner session out, forgets the owner's known devices and deletes the
// owner's web-push subscriptions, so a lost or stolen phone stops getting alert notifications
// (optionally the owner's passkeys go too). Household members are untouched. The used row stays, so Settings can say
// "Account recovered on <date>" and a recovery is never silent.
import { and, desc, eq, gt, isNotNull, isNull } from "drizzle-orm";
import type { Db } from "@/db/client";
import { pushSubscriptions } from "@/db/schema/alerts";
import { knownDevices, owner, ownerRecoveries, sessions, webauthnCredentials, type OwnerRecovery } from "@/db/schema/auth";
import { DAY_MS, MINUTE_MS } from "./constants";
import type { RateLimitPolicy } from "./rate-limit";
import { constantTimeEqual, hashToken } from "./tokens";

/** How long a link works. Mirrored by RECOVERY_TTL_MS in ops/docker/recover-owner.mjs. */
export const RECOVERY_TTL_MS = 30 * MINUTE_MS;

/**
 * /recover is public, so its Server Action is rate limited per IP like invites: 5 bad tokens per
 * 15 minutes, under its own "recover" kind (so link probing can't block anybody's sign-in, and
 * sign-in typos can't block a recovery). A valid token flips the attempt to a success. The page
 * itself only reads the limit (a GET must not write). No global cap: tokens are 256-bit, so a
 * global cap would only let a flood block the owner's real recovery.
 */
export const RECOVER_RATE_LIMIT: RateLimitPolicy = {
  windowMs: 15 * MINUTE_MS,
  perIpMaxFailures: 5,
  globalMaxFailures: Number.MAX_SAFE_INTEGER,
  globalKinds: [],
};

/** The one answer for an unknown, used, revoked or expired link. */
export const INVALID_RECOVERY_MESSAGE =
  "This recovery link doesn't work. It may have been used, replaced by a newer one or expired. Make a new one on the server.";

/** Raw tokens are 32 random bytes in base64url: exactly 43 characters. */
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * The recovery a token opens, when it is unused, unrevoked and unexpired; null otherwise (one answer
 * for every failure). Found by the token's SHA-256, the stored hash compared in constant time.
 */
export function findUsableRecovery(db: Db, token: unknown, now: Date = new Date()): OwnerRecovery | null {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const hash = hashToken(token);
  const row = db.select().from(ownerRecoveries).where(eq(ownerRecoveries.tokenHash, hash)).get();
  if (!row || !constantTimeEqual(row.tokenHash, hash)) return null;
  if (row.usedAt !== null || row.revokedAt !== null || row.expiresAt.getTime() <= now.getTime()) return null;
  return row;
}

export type RecoveryResult = { ok: true; passkeysRemoved: number } | { ok: false; reason: "invalid_link" | "no_owner" };

/**
 * Uses a recovery link: in one IMMEDIATE transaction the link is re-checked (two racing tabs can't
 * both use it), the owner's password is replaced, the link is used up, every other unused link is
 * revoked, every owner session is deleted, the owner's known devices are forgotten and the owner's
 * web-push subscriptions are deleted (a lost phone must stop getting alerts; the owner turns
 * notifications on again per device); with `removePasskeys` the owner's passkeys go too. Members'
 * sessions, devices, passkeys and push subscriptions are never touched. The caller then starts a fresh owner session for this browser (startSession).
 */
export function completeOwnerRecovery(
  db: Db,
  opts: { token: string; passwordHash: string; removePasskeys: boolean; now?: Date },
): RecoveryResult {
  const now = opts.now ?? new Date();
  return db.transaction(
    (tx) => {
      const link = findUsableRecovery(tx as unknown as Db, opts.token, now);
      if (!link) return { ok: false, reason: "invalid_link" } as const;
      const updated = tx.update(owner).set({ passwordHash: opts.passwordHash, updatedAt: now }).where(eq(owner.id, 1)).run();
      if (updated.changes !== 1) return { ok: false, reason: "no_owner" } as const;

      let passkeysRemoved = 0;
      if (opts.removePasskeys) {
        passkeysRemoved = tx.delete(webauthnCredentials).where(isNull(webauthnCredentials.memberId)).run().changes;
      }
      tx.update(ownerRecoveries).set({ usedAt: now, passkeysRemoved }).where(eq(ownerRecoveries.id, link.id)).run();
      tx.update(ownerRecoveries)
        .set({ revokedAt: now })
        .where(and(isNull(ownerRecoveries.usedAt), isNull(ownerRecoveries.revokedAt), gt(ownerRecoveries.expiresAt, now)))
        .run();
      tx.delete(sessions).where(isNull(sessions.memberId)).run();
      tx.delete(knownDevices).where(isNull(knownDevices.memberId)).run();
      tx.delete(pushSubscriptions).where(isNull(pushSubscriptions.memberId)).run();
      return { ok: true, passkeysRemoved } as const;
    },
    { behavior: "immediate" },
  );
}

/** How long Settings › Password shows "Account recovered on <date>". */
export const RECOVERY_NOTICE_MS = 30 * DAY_MS;

/**
 * The most recent used recovery (optionally only one used after `since`), for the "Account
 * recovered on <date>" notice in Settings.
 */
export function lastOwnerRecovery(db: Db, opts: { since?: Date } = {}): { usedAt: Date; passkeysRemoved: number } | null {
  const row = db
    .select({ usedAt: ownerRecoveries.usedAt, passkeysRemoved: ownerRecoveries.passkeysRemoved })
    .from(ownerRecoveries)
    .where(opts.since ? gt(ownerRecoveries.usedAt, opts.since) : isNotNull(ownerRecoveries.usedAt))
    .orderBy(desc(ownerRecoveries.usedAt))
    .limit(1)
    .get();
  return row?.usedAt ? { usedAt: row.usedAt, passkeysRemoved: row.passkeysRemoved ?? 0 } : null;
}
