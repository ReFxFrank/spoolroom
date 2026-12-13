// Login and session tables. The owner row is created once through /setup; household members join
// through a one-time invite link the owner creates (Settings > People). A null `member_id` on
// webauthn_credentials, sessions and known_devices means the owner.
//
// Migrations here must stay additive: new tables, CREATE INDEX and nullable ADD COLUMN only. The
// member_id columns on existing tables deliberately carry no REFERENCES clause (drizzle-kit would
// rebuild the table to add one). Members are never hard-deleted, and removing one deletes their
// sessions, known devices and passkeys in code (src/lib/auth/household.ts).
import { sql } from "drizzle-orm";
import { blob, check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** The one owner account. `id` is pinned to 1 by a CHECK constraint so a second row can never exist. */
export const owner = sqliteTable(
  "owner",
  {
    id: integer("id").primaryKey(),
    /** argon2id PHC string from @node-rs/argon2. */
    passwordHash: text("password_hash").notNull(),
    /** Stable WebAuthn user handle (base64url, 32 random bytes) so every passkey maps to the same account. */
    webauthnUserId: text("webauthn_user_id").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [check("owner_singleton", sql`${t.id} = 1`)],
);

export const webauthnCredentials = sqliteTable(
  "webauthn_credentials",
  {
    /** Credential ID, base64url, exactly as the authenticator reports it. */
    id: text("id").primaryKey(),
    publicKey: blob("public_key", { mode: "buffer" }).notNull(),
    counter: integer("counter").notNull().default(0),
    /** AuthenticatorTransport strings, e.g. ["internal","hybrid"]. */
    transports: text("transports", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
    /** "singleDevice" | "multiDevice" (synced passkey). */
    deviceType: text("device_type", { enum: ["singleDevice", "multiDevice"] }).notNull(),
    backedUp: integer("backed_up", { mode: "boolean" }).notNull().default(false),
    nickname: text("nickname").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    /** Household member who owns this passkey; null = the owner. Decides whom a passkey signs in. */
    memberId: integer("member_id"),
  },
  (t) => [index("webauthn_credentials_member_idx").on(t.memberId)],
);

export const sessions = sqliteTable(
  "sessions",
  {
    /** SHA-256 hex of the cookie token. The raw token is never stored. */
    id: text("id").primaryKey(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).notNull(),
    userAgent: text("user_agent"),
    /** Signed-in household member; null = the owner. */
    memberId: integer("member_id"),
  },
  (t) => [index("sessions_expires_at_idx").on(t.expiresAt), index("sessions_member_idx").on(t.memberId)],
);

/**
 * Single-use WebAuthn challenges. The browser holds only the row id in a short-lived httpOnly
 * cookie; verifying deletes the row, so a challenge can never be replayed.
 */
export const authChallenges = sqliteTable(
  "auth_challenges",
  {
    id: text("id").primaryKey(),
    challenge: text("challenge").notNull(),
    purpose: text("purpose", { enum: ["register", "authenticate"] }).notNull(),
    /** Normalised client IP key (src/lib/auth/client-ip.ts), for the per-IP pending-challenge cap. */
    ip: text("ip").notNull(),
    /** Wider network block of `ip` (IPv6 /48, IPv4 /24), for the per-network pending-challenge cap. */
    ipGroup: text("ip_group").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("auth_challenges_expires_at_idx").on(t.expiresAt),
    index("auth_challenges_ip_expires_at_idx").on(t.ip, t.expiresAt),
    index("auth_challenges_ip_group_expires_at_idx").on(t.ipGroup, t.expiresAt),
  ],
);

/**
 * Browsers that have signed in successfully before. The browser holds a random 32-byte token in a
 * long-lived httpOnly cookie; only its SHA-256 is stored. A valid known-device token exempts a
 * request from the global password-failure cap (never from the per-IP limit), so a password-spraying
 * flood cannot lock the owner out of their own devices. A password change revokes the changer's own
 * devices; removing a member revokes theirs.
 */
export const knownDevices = sqliteTable(
  "known_devices",
  {
    /** SHA-256 hex of the cookie token. The raw token is never stored. */
    id: text("id").primaryKey(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    userAgent: text("user_agent"),
    /** Who last signed in on this browser; null = the owner. */
    memberId: integer("member_id"),
  },
  (t) => [index("known_devices_expires_at_idx").on(t.expiresAt), index("known_devices_member_idx").on(t.memberId)],
);

/** Sign-in attempts, used for rate limiting. Rows older than the window are pruned. */
export const loginAttempts = sqliteTable(
  "login_attempts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    ip: text("ip").notNull(),
    /**
     * Which door was knocked on: password login, passkey login, the setup token, an invite link,
     * a wrong TV pairing code typed in Settings › People › TVs ("tv_pair", src/lib/tv/pairing.ts),
     * or an owner recovery link ("recover", src/lib/auth/recovery.ts).
     * TypeScript-only enum: the column has no CHECK, so a new kind needs no migration.
     */
    kind: text("kind", { enum: ["password", "passkey", "setup", "join", "tv_pair", "recover"] }).notNull(),
    at: integer("at", { mode: "timestamp_ms" }).notNull(),
    success: integer("success", { mode: "boolean" }).notNull(),
    /**
     * Which account a password attempt was for: "owner", "member:<id>", or "name:<hash>" for a
     * sign-in name nobody has. Null for passkey, setup and join attempts and for rows written before
     * household members existed. Per-IP limits count, and a success clears, only attempts with the
     * same kind and target (src/lib/auth/rate-limit.ts).
     */
    target: text("target"),
  },
  (t) => [index("login_attempts_ip_at_idx").on(t.ip, t.at), index("login_attempts_at_idx").on(t.at)],
);

/**
 * Household members: people the owner invited. They can do everything except admin (people,
 * printer connection, label-photo settings, backups, other people's sign-in methods, setup).
 * Never hard-deleted: removal stamps `removed_at` and deletes their sessions, known devices and
 * passkeys, so spool and usage attribution keeps their name.
 */
export const householdMembers = sqliteTable(
  "household_members",
  {
    id: integer("id").primaryKey(),
    displayName: text("display_name").notNull(),
    /** Password sign-in name: lowercase letters and digits, 3-32 characters. */
    loginName: text("login_name").notNull(),
    /** argon2id PHC string, or null for a passkey-only member. */
    passwordHash: text("password_hash"),
    /** Stable WebAuthn user handle (base64url, 32 random bytes), taken over from the invite. */
    webauthnUserId: text("webauthn_user_id").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    /** Who invited them; null = the owner (only the owner can invite). */
    createdByMemberId: integer("created_by_member_id"),
    /** Last sign-in or session activity (bumped at most hourly, with the session). */
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }),
    removedAt: integer("removed_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    // Unique among current members only, so a removed member's names can be given out again.
    uniqueIndex("household_members_display_name_uq")
      .on(sql`${sql.identifier("display_name")} collate nocase`)
      .where(sql`${sql.identifier("removed_at")} is null`),
    uniqueIndex("household_members_login_name_uq")
      .on(sql`${sql.identifier("login_name")} collate nocase`)
      .where(sql`${sql.identifier("removed_at")} is null`),
    uniqueIndex("household_members_webauthn_user_uq").on(t.webauthnUserId),
    check("household_members_display_name_chk", sql`length(trim("display_name")) between 1 and 40`),
    check("household_members_login_name_chk", sql`length("login_name") between 3 and 32 and "login_name" not glob '*[^a-z0-9]*'`),
  ],
);

/**
 * One-time invite links. Only the SHA-256 of the 32-byte token is stored; the raw link is shown to
 * the owner when it is made. Usable once, for 24 hours, unless revoked first.
 */
export const householdInvites = sqliteTable(
  "household_invites",
  {
    id: integer("id").primaryKey(),
    tokenHash: text("token_hash").notNull(),
    /** The name the owner gave the person; it becomes the member's display name. */
    displayName: text("display_name").notNull(),
    /**
     * WebAuthn user handle for the member-to-be, fixed when the invite is made, so a passkey
     * created on the join page (before the member row exists) already carries the right handle.
     */
    webauthnUserId: text("webauthn_user_id").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    /** Null = the owner. */
    createdByMemberId: integer("created_by_member_id"),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    usedAt: integer("used_at", { mode: "timestamp_ms" }),
    usedByMemberId: integer("used_by_member_id").references(() => householdMembers.id, { onDelete: "set null" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("household_invites_token_hash_uq").on(t.tokenHash),
    uniqueIndex("household_invites_webauthn_user_uq").on(t.webauthnUserId),
    index("household_invites_expires_at_idx").on(t.expiresAt),
    check("household_invites_display_name_chk", sql`length(trim("display_name")) between 1 and 40`),
  ],
);

/**
 * Owner account recovery links (`/recover/<token>`). Made ONLY by a command run on the server
 * (`node /app/ops/recover-owner.mjs` inside the app container, ops/docker/recover-owner.mjs), never
 * by the app and never by email: whoever can run it already holds the database. Only the SHA-256 of
 * the 32-byte token is stored; the raw link is printed once to that terminal. Usable once, for 30
 * minutes; making a new link revokes the older unused ones. A used row stays as the record behind
 * "Account recovered on <date>" in Settings. Not in the JSON backup (BACKUP_TABLES is an explicit
 * list), like every auth table. Migration: CREATE TABLE / CREATE INDEX only.
 */
export const ownerRecoveries = sqliteTable(
  "owner_recoveries",
  {
    id: integer("id").primaryKey(),
    /** SHA-256 hex of the link token. The raw token is never stored. */
    tokenHash: text("token_hash").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    /** The owner set a new password through it (it can't be used again). */
    usedAt: integer("used_at", { mode: "timestamp_ms" }),
    /** A newer link was made, the link was cancelled on the server, or another link was used. */
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    /** How many of the owner's passkeys the recovery removed (null until used). */
    passkeysRemoved: integer("passkeys_removed"),
  },
  (t) => [
    uniqueIndex("owner_recoveries_token_hash_uq").on(t.tokenHash),
    index("owner_recoveries_used_at_idx").on(t.usedAt),
    check("owner_recoveries_token_hash_chk", sql`length("token_hash") = 64 and "token_hash" not glob '*[^0-9a-f]*'`),
    check("owner_recoveries_expiry_chk", sql`"expires_at" > "created_at"`),
  ],
);

export type Owner = typeof owner.$inferSelect;
export type WebauthnCredential = typeof webauthnCredentials.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type AuthChallenge = typeof authChallenges.$inferSelect;
export type KnownDevice = typeof knownDevices.$inferSelect;
export type LoginAttempt = typeof loginAttempts.$inferSelect;
export type AttemptKind = LoginAttempt["kind"];
export type HouseholdMember = typeof householdMembers.$inferSelect;
export type HouseholdInvite = typeof householdInvites.$inferSelect;
export type OwnerRecovery = typeof ownerRecoveries.$inferSelect;
