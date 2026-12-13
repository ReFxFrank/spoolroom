// Server-side helpers for passkeys (list / rename / delete / store). Every person (the owner, or a
// household member by id) only ever sees and changes their own: `memberId` null = the owner.
import { and, asc, count, eq, isNull, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { webauthnCredentials, type WebauthnCredential } from "@/db/schema/auth";
import { PASSKEY_NICKNAME_MAX_LENGTH } from "./constants";
import type { PasskeySummary } from "./types";

export const passkeyNicknameSchema = z
  .string()
  .trim()
  .min(1, "Give the passkey a name.")
  .max(PASSKEY_NICKNAME_MAX_LENGTH, `Keep it under ${PASSKEY_NICKNAME_MAX_LENGTH} characters.`);

export function toPasskeySummary(row: WebauthnCredential): PasskeySummary {
  return {
    id: row.id,
    nickname: row.nickname,
    deviceType: row.deviceType,
    backedUp: row.backedUp,
    transports: row.transports,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
  };
}

/** SQL condition: the passkey belongs to this person (`memberId` null = the owner). */
function ownedBy(memberId: number | null): SQL {
  return memberId === null ? isNull(webauthnCredentials.memberId) : eq(webauthnCredentials.memberId, memberId);
}

/** One person's passkeys, oldest first. `memberId` null = the owner. */
export function listPasskeys(db: Db, memberId: number | null = null): PasskeySummary[] {
  return db
    .select()
    .from(webauthnCredentials)
    .where(ownedBy(memberId))
    .orderBy(asc(webauthnCredentials.createdAt))
    .all()
    .map(toPasskeySummary);
}

export function countPasskeys(db: Db, memberId: number | null = null): number {
  return db.select({ n: count() }).from(webauthnCredentials).where(ownedBy(memberId)).get()?.n ?? 0;
}

export function getCredential(db: Db, id: string): WebauthnCredential | undefined {
  if (!id || id.length > 1024) return undefined;
  return db.select().from(webauthnCredentials).where(eq(webauthnCredentials.id, id)).get();
}

export function savePasskey(
  db: Db,
  input: {
    id: string;
    publicKey: Uint8Array;
    counter: number;
    transports: string[];
    deviceType: WebauthnCredential["deviceType"];
    backedUp: boolean;
    nickname: string;
    /** Null or absent = the owner. */
    memberId?: number | null;
    now?: Date;
  },
): PasskeySummary | null {
  // ON CONFLICT DO NOTHING: a duplicate (e.g. two racing registrations of one credential) yields
  // no row instead of a UNIQUE-constraint 500.
  const row = db
    .insert(webauthnCredentials)
    .values({
      id: input.id,
      publicKey: Buffer.from(input.publicKey),
      counter: input.counter,
      transports: input.transports,
      deviceType: input.deviceType,
      backedUp: input.backedUp,
      nickname: input.nickname,
      createdAt: input.now ?? new Date(),
      lastUsedAt: null,
      memberId: input.memberId ?? null,
    })
    .onConflictDoNothing()
    .returning()
    .get();
  return row ? toPasskeySummary(row) : null;
}

export function recordPasskeyUse(db: Db, id: string, opts: { counter: number; backedUp: boolean; now?: Date }): void {
  db.update(webauthnCredentials)
    .set({ counter: opts.counter, backedUp: opts.backedUp, lastUsedAt: opts.now ?? new Date() })
    .where(eq(webauthnCredentials.id, id))
    .run();
}

/** Renames one of this person's passkeys. Null when the id is unknown or someone else's. */
export function renamePasskey(db: Db, id: string, nickname: string, memberId: number | null = null): PasskeySummary | null {
  const row = db
    .update(webauthnCredentials)
    .set({ nickname })
    .where(and(eq(webauthnCredentials.id, id), ownedBy(memberId)))
    .returning()
    .get();
  return row ? toPasskeySummary(row) : null;
}

/**
 * Deletes one of this person's passkeys. Returns false when the id is unknown or someone else's.
 * The owner's password always exists, so the owner can never lock themselves out; whether a member
 * may delete their last passkey is the caller's check (see household.ts canDeleteMemberPasskey).
 */
export function deletePasskey(db: Db, id: string, memberId: number | null = null): boolean {
  return db.delete(webauthnCredentials).where(and(eq(webauthnCredentials.id, id), ownedBy(memberId))).run().changes === 1;
}

/** Default label from the registering browser, e.g. "iPhone passkey". */
export function defaultPasskeyNickname(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const device = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Macintosh|Mac OS X/.test(ua)
          ? "Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : /Linux|CrOS/.test(ua)
              ? "Linux"
              : null;
  return device ? `${device} passkey` : "Passkey";
}
