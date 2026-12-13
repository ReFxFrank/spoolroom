// Household members and invites. Pure functions over a Db handle (no Next), like owner.ts.
//
// Members get their own sign-in (passkey and/or password) and can do everything except admin.
// The owner invites someone by name; the invite is a one-time link (32 random bytes, only the
// SHA-256 stored) valid for 24 hours. Removing a member signs them out at once: their sessions,
// known devices and passkeys are deleted and the row is stamped removed (never hard-deleted, so
// "by <name>" attribution keeps working).
import { and, asc, count, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { alertReads, pushSubscriptions } from "@/db/schema/alerts";
import {
  householdInvites,
  householdMembers,
  knownDevices,
  sessions,
  webauthnCredentials,
  type HouseholdInvite,
  type HouseholdMember,
  type WebauthnCredential,
} from "@/db/schema/auth";
import {
  DISPLAY_NAME_MAX_LENGTH,
  INVITE_TTL_MS,
  LOGIN_NAME_MAX_LENGTH,
  LOGIN_NAME_MIN_LENGTH,
  MAX_PENDING_INVITES,
} from "./constants";
import { getOwnerDisplayName, setOwnerDisplayName } from "@/lib/inventory/settings";
import { savePasskey } from "./passkeys";
import { constantTimeEqual, generateToken, hashToken } from "./tokens";

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/**
 * Login names a member can't take. "spoolroom" and "owner" typed in the sign-in form's Name field
 * mean the owner (password managers saved the owner's login under "spoolroom" before members
 * existed), so they can never name a member.
 */
export const RESERVED_LOGIN_NAMES: ReadonlySet<string> = new Set(["owner", "spoolroom", "admin", "root"]);

/** Name-field values that sign in the owner: blank (the default) or a reserved owner alias. */
export function isOwnerLoginName(name: string): boolean {
  const n = name.trim().toLowerCase();
  return n === "" || n === "spoolroom" || n === "owner";
}

export const displayNameSchema = z
  .string({ error: "Enter a name." })
  .trim()
  .min(1, "Enter a name.")
  .max(DISPLAY_NAME_MAX_LENGTH, `Keep the name to ${DISPLAY_NAME_MAX_LENGTH} characters or fewer.`)
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), "Use letters, digits, spaces and punctuation only.");

export const loginNameSchema = z.preprocess(
  (v) => (typeof v === "string" ? v.trim().toLowerCase() : v),
  z
    .string({ error: "Pick a sign-in name." })
    .min(LOGIN_NAME_MIN_LENGTH, `Use at least ${LOGIN_NAME_MIN_LENGTH} characters.`)
    .max(LOGIN_NAME_MAX_LENGTH, `Use at most ${LOGIN_NAME_MAX_LENGTH} characters.`)
    .regex(/^[a-z0-9]+$/, "Use lowercase letters and digits only, no spaces.")
    .refine((v) => !RESERVED_LOGIN_NAMES.has(v), "That name is reserved. Pick another."),
);

/** A user-facing problem with a household request; `field` names the form field when there is one. */
export class HouseholdError extends Error {
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "HouseholdError";
  }
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

export function getMember(db: Db, id: number): HouseholdMember | undefined {
  if (!Number.isSafeInteger(id) || id < 1) return undefined;
  return db.select().from(householdMembers).where(eq(householdMembers.id, id)).get();
}

/** A member who has not been removed. */
export function getActiveMember(db: Db, id: number): HouseholdMember | undefined {
  const m = getMember(db, id);
  return m && m.removedAt === null ? m : undefined;
}

export function findActiveMemberByLoginName(db: Db, loginName: string): HouseholdMember | undefined {
  const name = loginName.trim().toLowerCase();
  if (!name || name.length > LOGIN_NAME_MAX_LENGTH) return undefined;
  return db
    .select()
    .from(householdMembers)
    .where(and(sql`${householdMembers.loginName} = ${name} collate nocase`, isNull(householdMembers.removedAt)))
    .get();
}

function activeMemberWithDisplayName(db: Db, displayName: string): HouseholdMember | undefined {
  return db
    .select()
    .from(householdMembers)
    .where(and(sql`${householdMembers.displayName} = ${displayName} collate nocase`, isNull(householdMembers.removedAt)))
    .get();
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** True once anybody has ever joined (removed members count): attribution is shown from then on. */
export function hasEverHadMembers(db: Db): boolean {
  return db.select({ id: householdMembers.id }).from(householdMembers).limit(1).get() !== undefined;
}

export type MemberSummary = {
  id: number;
  displayName: string;
  loginName: string;
  passkeyCount: number;
  hasPassword: boolean;
  createdAt: string;
  lastSeenAt: string | null;
};

/** Current members, oldest first, for Settings > People. */
export function listMembers(db: Db): MemberSummary[] {
  const rows = db
    .select({
      id: householdMembers.id,
      displayName: householdMembers.displayName,
      loginName: householdMembers.loginName,
      hasPassword: sql<number>`${householdMembers.passwordHash} is not null`,
      createdAt: householdMembers.createdAt,
      lastSeenAt: householdMembers.lastSeenAt,
      passkeyCount: sql<number>`(select count(*) from ${webauthnCredentials} where ${webauthnCredentials.memberId} = ${householdMembers.id})`,
    })
    .from(householdMembers)
    .where(isNull(householdMembers.removedAt))
    .orderBy(asc(householdMembers.createdAt), asc(householdMembers.id))
    .all();
  return rows.map((r) => ({
    id: r.id,
    displayName: r.displayName,
    loginName: r.loginName,
    passkeyCount: Number(r.passkeyCount),
    hasPassword: Boolean(r.hasPassword),
    createdAt: r.createdAt.toISOString(),
    lastSeenAt: r.lastSeenAt ? r.lastSeenAt.toISOString() : null,
  }));
}

/**
 * Removes a member: stamps removed_at, clears their password and deletes their sessions, known
 * devices and passkeys in one transaction, so they are signed out on their next request (the proxy
 * and getSession() both look the session up). Returns false for an unknown or already removed id.
 */
export function removeMember(db: Db, id: number, now: Date = new Date()): boolean {
  return db.transaction((tx) => {
    const member = tx.select().from(householdMembers).where(eq(householdMembers.id, id)).get();
    if (!member || member.removedAt !== null) return false;
    tx.update(householdMembers).set({ removedAt: now, passwordHash: null }).where(eq(householdMembers.id, id)).run();
    tx.delete(sessions).where(eq(sessions.memberId, id)).run();
    tx.delete(knownDevices).where(eq(knownDevices.memberId, id)).run();
    tx.delete(webauthnCredentials).where(eq(webauthnCredentials.memberId, id)).run();
    // Their phones stop getting alert notifications (Phase 6).
    tx.delete(pushSubscriptions).where(eq(pushSubscriptions.memberId, id)).run();
    // Their per-person alert read state goes too.
    tx.delete(alertReads).where(eq(alertReads.memberId, id)).run();
    return true;
  });
}

/** Sets or changes a member's password and forgets their known devices (like the owner's change). */
export function setMemberPassword(db: Db, memberId: number, passwordHash: string): void {
  db.transaction((tx) => {
    const changed = tx
      .update(householdMembers)
      .set({ passwordHash })
      .where(and(eq(householdMembers.id, memberId), isNull(householdMembers.removedAt)))
      .run().changes;
    if (changed !== 1) throw new HouseholdError("That account no longer exists.");
    tx.delete(knownDevices).where(eq(knownDevices.memberId, memberId)).run();
  });
}

/**
 * A member may delete a passkey unless it is their last way in: they need a password or another
 * passkey. (The owner always has a password.)
 */
export function canDeleteMemberPasskey(db: Db, memberId: number): boolean {
  const member = getActiveMember(db, memberId);
  if (!member) return false;
  if (member.passwordHash) return true;
  const n = db.select({ n: count() }).from(webauthnCredentials).where(eq(webauthnCredentials.memberId, memberId)).get()?.n ?? 0;
  return n > 1;
}

// ---------------------------------------------------------------------------
// Invites
// ---------------------------------------------------------------------------

export type InviteSummary = { id: number; displayName: string; createdAt: string; expiresAt: string };

function toInviteSummary(row: HouseholdInvite): InviteSummary {
  return {
    id: row.id,
    displayName: row.displayName,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}

/** SQL condition: unused, unrevoked and unexpired. */
function pendingCondition(now: Date) {
  return and(isNull(householdInvites.usedAt), isNull(householdInvites.revokedAt), gt(householdInvites.expiresAt, now));
}

function openInviteWithDisplayName(db: Db, displayName: string, now: Date): HouseholdInvite | undefined {
  return db
    .select()
    .from(householdInvites)
    .where(and(pendingCondition(now), sql`${householdInvites.displayName} = ${displayName.trim()} collate nocase`))
    .get();
}

/**
 * Why this invite's person can't join under its name right now, or null: a current member or the
 * owner already goes by that name. Checked by /api/auth/join/options before the browser creates a
 * passkey (so a refusal never leaves an orphaned passkey on the device) and again inside the join
 * transaction.
 */
export function inviteNameConflict(db: Db, invite: Pick<HouseholdInvite, "displayName">): string | null {
  if (activeMemberWithDisplayName(db, invite.displayName) || sameName(getOwnerDisplayName(db), invite.displayName)) {
    return `Someone called ${invite.displayName} already has an account. Ask for a new invite.`;
  }
  return null;
}

/**
 * Saves the owner's "Your name" (Settings > People), refusing a name a current member or an open
 * invite already has. Throws HouseholdError or InventoryError (field "ownerName").
 */
export function saveOwnerDisplayName(db: Db, name: unknown, now: Date = new Date()): string {
  if (typeof name === "string" && name.trim() !== "") {
    if (activeMemberWithDisplayName(db, name.trim()) || openInviteWithDisplayName(db, name, now)) {
      throw new HouseholdError(`${name.trim()} is already someone else's name here. Pick another.`, "ownerName");
    }
  }
  return setOwnerDisplayName(db, name);
}

/** Invites that can still be used, newest first. */
export function listPendingInvites(db: Db, now: Date = new Date()): InviteSummary[] {
  return db
    .select()
    .from(householdInvites)
    .where(pendingCondition(now))
    .orderBy(sql`${householdInvites.createdAt} desc`, sql`${householdInvites.id} desc`)
    .all()
    .map(toInviteSummary);
}

/**
 * Creates a one-time invite for a named person and returns the raw token exactly once (only its
 * SHA-256 is stored). Refuses a name a current member, the owner ("Your name") or another open invite
 * already has (case-insensitive), so "by <name>" stays unambiguous and a second link for the same
 * person can't be left dead once the first is used; and more than MAX_PENDING_INVITES open invites.
 * Throws HouseholdError (field "displayName").
 */
export function createInvite(
  db: Db,
  opts: { displayName: unknown; now?: Date; createdByMemberId?: number | null },
): { token: string; invite: InviteSummary } {
  const now = opts.now ?? new Date();
  const parsed = displayNameSchema.safeParse(opts.displayName);
  if (!parsed.success) throw new HouseholdError(parsed.error.issues[0]?.message ?? "Enter a name.", "displayName");
  const displayName = parsed.data;
  return db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      if (activeMemberWithDisplayName(t, displayName)) {
        throw new HouseholdError(`${displayName} already has an account.`, "displayName");
      }
      if (sameName(getOwnerDisplayName(t), displayName)) {
        throw new HouseholdError(`${displayName} is your own name here. Pick another, so “by …” stays clear.`, "displayName");
      }
      if (openInviteWithDisplayName(t, displayName, now)) {
        throw new HouseholdError(`${displayName} already has an open invite. Use “New link” on it instead.`, "displayName");
      }
      const pending = tx.select({ n: count() }).from(householdInvites).where(pendingCondition(now)).get()?.n ?? 0;
      if (pending >= MAX_PENDING_INVITES) {
        throw new HouseholdError(`You have ${pending} open invites. Revoke one first.`, "displayName");
      }
      const token = generateToken(32);
      const row = tx
        .insert(householdInvites)
        .values({
          tokenHash: hashToken(token),
          displayName,
          webauthnUserId: generateToken(32),
          createdAt: now,
          createdByMemberId: opts.createdByMemberId ?? null,
          expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
        })
        .returning()
        .get();
      return { token, invite: toInviteSummary(row) };
    },
    { behavior: "immediate" },
  );
}

/** Revokes an open invite. Returns false when it is unknown, used, expired or already revoked. */
export function revokeInvite(db: Db, id: number, now: Date = new Date()): boolean {
  if (!Number.isSafeInteger(id) || id < 1) return false;
  return (
    db
      .update(householdInvites)
      .set({ revokedAt: now })
      .where(and(eq(householdInvites.id, id), pendingCondition(now)))
      .run().changes === 1
  );
}

/**
 * A fresh link for an open invite: the old one is revoked and a new one is made for the same name
 * (only hashes are stored, so an old link can't be shown again).
 */
export function reissueInvite(db: Db, id: number, now: Date = new Date()): { token: string; invite: InviteSummary } {
  return db.transaction(
    (tx) => {
      const old = tx.select().from(householdInvites).where(and(eq(householdInvites.id, id), pendingCondition(now))).get();
      if (!old) throw new HouseholdError("That invite was already used, revoked or has expired.");
      tx.update(householdInvites).set({ revokedAt: now }).where(eq(householdInvites.id, id)).run();
      return createInvite(tx as unknown as Db, { displayName: old.displayName, now, createdByMemberId: old.createdByMemberId });
    },
    { behavior: "immediate" },
  );
}

/** Raw invite tokens are 32 random bytes in base64url: exactly 43 characters. */
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * The invite a token opens, when it is unused, unrevoked and unexpired; null otherwise (one answer
 * for every failure). The row is found by the token's SHA-256 and the stored hash is compared in
 * constant time, so neither lookup nor comparison leaks anything about other tokens.
 */
export function findUsableInvite(db: Db, token: unknown, now: Date = new Date()): HouseholdInvite | null {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const hash = hashToken(token);
  const row = db.select().from(householdInvites).where(eq(householdInvites.tokenHash, hash)).get();
  if (!row || !constantTimeEqual(row.tokenHash, hash)) return null;
  if (row.usedAt !== null || row.revokedAt !== null || row.expiresAt.getTime() <= now.getTime()) return null;
  return row;
}

/** The join link for a token: `<APP_URL origin>/join/<token>`. */
export function inviteUrl(appOrigin: string, token: string): string {
  return `${appOrigin.replace(/\/+$/, "")}/join/${token}`;
}

// ---------------------------------------------------------------------------
// Joining
// ---------------------------------------------------------------------------

/** A passkey already verified by SimpleWebAuthn (see webauthn.ts checkRegistrationResponse). */
export type VerifiedPasskey = {
  id: string;
  publicKey: Uint8Array;
  counter: number;
  transports: string[];
  deviceType: WebauthnCredential["deviceType"];
  backedUp: boolean;
  nickname: string;
};

export type JoinResult =
  | { ok: true; member: HouseholdMember }
  /** The invite is unknown, used, revoked or expired. One generic message for all of them. */
  | { ok: false; reason: "invalid_invite" }
  | { ok: false; reason: "field"; field: "loginName" | "password" | "passkey" | "displayName"; message: string };

class JoinRollback extends Error {
  constructor(readonly result: Extract<JoinResult, { ok: false }>) {
    super("join rolled back");
  }
}

/**
 * Turns an invite into a member, in one IMMEDIATE transaction: the invite is re-checked (so two
 * racing joins can't both use it), the login name must be free among current members, at least one
 * credential (password hash and/or verified passkey) is required, the member is inserted with the
 * invite's WebAuthn user handle, the passkey is stored as theirs and the invite is marked used
 * (other open invites for the same name are revoked).
 * Any refusal rolls everything back.
 */
export function joinHousehold(
  db: Db,
  input: { token: string; loginName: string; passwordHash: string | null; passkey: VerifiedPasskey | null; now?: Date },
): JoinResult {
  const now = input.now ?? new Date();
  const login = loginNameSchema.safeParse(input.loginName);
  try {
    return db.transaction(
      (tx) => {
        const t = tx as unknown as Db;
        const invite = findUsableInvite(t, input.token, now);
        if (!invite) throw new JoinRollback({ ok: false, reason: "invalid_invite" });
        if (!login.success) {
          throw new JoinRollback({ ok: false, reason: "field", field: "loginName", message: login.error.issues[0]?.message ?? "Pick a sign-in name." });
        }
        if (!input.passwordHash && !input.passkey) {
          throw new JoinRollback({ ok: false, reason: "field", field: "password", message: "Create a passkey or a password (or both)." });
        }
        if (findActiveMemberByLoginName(t, login.data)) {
          throw new JoinRollback({ ok: false, reason: "field", field: "loginName", message: "That sign-in name is taken. Pick another." });
        }
        const conflict = inviteNameConflict(t, invite);
        if (conflict) throw new JoinRollback({ ok: false, reason: "field", field: "displayName", message: conflict });
        const member = tx
          .insert(householdMembers)
          .values({
            displayName: invite.displayName,
            loginName: login.data,
            passwordHash: input.passwordHash,
            webauthnUserId: invite.webauthnUserId,
            createdAt: now,
            createdByMemberId: invite.createdByMemberId,
            lastSeenAt: now,
          })
          .returning()
          .get();
        if (input.passkey) {
          const saved = savePasskey(t, { ...input.passkey, memberId: member.id, now });
          if (!saved) {
            throw new JoinRollback({ ok: false, reason: "field", field: "passkey", message: "That passkey is already registered." });
          }
        }
        tx.update(householdInvites).set({ usedAt: now, usedByMemberId: member.id }).where(eq(householdInvites.id, invite.id)).run();
        // Any other open invite for the same name (made before duplicates were refused) can never
        // work now: revoke it so it doesn't sit under "Open invites".
        tx.update(householdInvites)
          .set({ revokedAt: now })
          .where(
            and(
              pendingCondition(now),
              ne(householdInvites.id, invite.id),
              sql`${householdInvites.displayName} = ${invite.displayName} collate nocase`,
            ),
          )
          .run();
        return { ok: true as const, member };
      },
      { behavior: "immediate" },
    );
  } catch (e) {
    if (e instanceof JoinRollback) return e.result;
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Attribution names
// ---------------------------------------------------------------------------

/** Who to name in "by <name>": the owner's display name for null, else the member's (removed too). */
export type AttributionNames = {
  /** False while nobody has ever joined, so a single-person household isn't told "by Owner" everywhere. */
  show: boolean;
  ownerName: string;
  members: ReadonlyMap<number, string>;
};

export function attributionNames(db: Db, ownerName: string): AttributionNames {
  const rows = db.select({ id: householdMembers.id, name: householdMembers.displayName }).from(householdMembers).all();
  return { show: rows.length > 0, ownerName, members: new Map(rows.map((r) => [r.id, r.name])) };
}

/** The name for an attribution column value (null = the owner). Unknown ids (e.g. after restoring
 *  a backup from another household) read "a former member". */
export function attributionName(names: AttributionNames, memberId: number | null): string {
  if (memberId === null) return names.ownerName;
  return names.members.get(memberId) ?? "a former member";
}
