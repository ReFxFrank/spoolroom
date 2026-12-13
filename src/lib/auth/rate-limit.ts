// Sign-in rate limiting backed by the login_attempts table.
import { and, asc, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import type { Db } from "@/db/client";
import { loginAttempts, type AttemptKind } from "@/db/schema/auth";
import { DAY_MS, MINUTE_MS } from "./constants";
import { hashToken } from "./tokens";

export type RateLimitPolicy = {
  windowMs: number;
  /**
   * Failures allowed per IP, kind and target inside the window. A success clears only earlier
   * failures from the same IP with the same kind and target (see checkRateLimit).
   */
  perIpMaxFailures: number;
  /** Failures allowed across all IPs inside the window, for the guessable password only. */
  globalMaxFailures: number;
  /**
   * Kinds counted toward (and subject to) the global cap. Only "password":
   * - passkey failures are not guessable, and keeping them out means a password-spraying flood
   *   cannot lock the owner out of passkeys;
   * - SETUP_TOKEN is 256 bits, so the per-IP limit is plenty and a global cap would only let anyone
   *   block first-run setup.
   */
  globalKinds: readonly AttemptKind[];
};

export const DEFAULT_RATE_LIMIT: RateLimitPolicy = {
  windowMs: 15 * MINUTE_MS,
  perIpMaxFailures: 5,
  globalMaxFailures: 50,
  globalKinds: ["password"],
};

/** Attempts are kept a day for after-the-fact review, then pruned. */
const RETENTION_MS = DAY_MS;

export type RateLimitDecision = { allowed: true } | { allowed: false; retryAfterMs: number };

/** Given failure timestamps (ascending) inside the window, decide whether one more is allowed. */
export function decideFromFailures(failureTimes: readonly number[], limit: number, windowMs: number, now: number): RateLimitDecision {
  const n = failureTimes.length;
  if (n < limit) return { allowed: true };
  // The (n - limit)-th oldest failure has to age out before the count drops below the limit.
  const freesAt = failureTimes[n - limit] + windowMs;
  return { allowed: false, retryAfterMs: Math.max(1000, freesAt - now) };
}

/**
 * The account a password attempt is for, stored in login_attempts.target: "owner", "member:<id>",
 * or "name:<sha256>" for a sign-in name nobody has (so every typed name gets its own bucket and the
 * limiter's answers can't tell which names exist). Passkey, setup and join attempts use null.
 */
export function ownerAttemptTarget(): string {
  return "owner";
}
export function memberAttemptTarget(memberId: number): string {
  return `member:${memberId}`;
}
export function unknownNameAttemptTarget(name: string): string {
  return `name:${hashToken(name.trim().toLowerCase()).slice(0, 32)}`;
}

export type AttemptScope = {
  ip: string;
  kind: AttemptKind;
  /** See the target helpers above. Null/undefined for attempts not tied to an account. */
  target?: string | null;
};

function sameScope(scope: AttemptScope) {
  const target = scope.target ?? null;
  return and(
    eq(loginAttempts.ip, scope.ip),
    eq(loginAttempts.kind, scope.kind),
    target === null ? isNull(loginAttempts.target) : eq(loginAttempts.target, target),
  );
}

/**
 * Decides whether one more attempt is allowed.
 *
 * Per IP, failures are counted separately for each kind and target, and a success clears only the
 * earlier failures of that same kind and target. So a household member's own successful sign-in
 * can't reset failures against the owner's password, a member's typos can't block the owner's
 * passkey, and invite-link probing can't block anybody's sign-in.
 *
 * `knownDevice` (the request carried a valid known-device cookie that belongs to the account being
 * signed into, see known-device.ts) skips the global cap, never the per-IP limit.
 */
export function checkRateLimit(
  db: Db,
  opts: AttemptScope & { knownDevice?: boolean; now?: Date },
  policy: RateLimitPolicy = DEFAULT_RATE_LIMIT,
): RateLimitDecision {
  const now = (opts.now ?? new Date()).getTime();
  const windowStart = new Date(now - policy.windowMs);

  // A success from this IP for the same kind and account clears its earlier failures.
  const lastSuccess = db
    .select({ at: loginAttempts.at })
    .from(loginAttempts)
    .where(and(sameScope(opts), eq(loginAttempts.success, true), gt(loginAttempts.at, windowStart)))
    .orderBy(desc(loginAttempts.at))
    .limit(1)
    .get()?.at;
  const ipSince = lastSuccess ?? windowStart;

  const ipFailures = db
    .select({ at: loginAttempts.at })
    .from(loginAttempts)
    .where(and(sameScope(opts), eq(loginAttempts.success, false), gt(loginAttempts.at, ipSince)))
    .orderBy(asc(loginAttempts.at))
    .all()
    .map((r) => r.at.getTime());
  const perIp = decideFromFailures(ipFailures, policy.perIpMaxFailures, policy.windowMs, now);
  if (!perIp.allowed) return perIp;

  if (!opts.knownDevice && policy.globalKinds.includes(opts.kind)) {
    const globalFailures = db
      .select({ at: loginAttempts.at })
      .from(loginAttempts)
      .where(
        and(
          eq(loginAttempts.success, false),
          inArray(loginAttempts.kind, [...policy.globalKinds]),
          gt(loginAttempts.at, windowStart),
        ),
      )
      .orderBy(asc(loginAttempts.at))
      .all()
      .map((r) => r.at.getTime());
    const global = decideFromFailures(globalFailures, policy.globalMaxFailures, policy.windowMs, now);
    if (!global.allowed) return global;
  }
  return { allowed: true };
}

/** Records an attempt and returns its row id. */
export function recordAttempt(db: Db, opts: AttemptScope & { success: boolean; now?: Date }): number {
  const now = opts.now ?? new Date();
  db.delete(loginAttempts).where(lt(loginAttempts.at, new Date(now.getTime() - RETENTION_MS))).run();
  return db
    .insert(loginAttempts)
    .values({ ip: opts.ip, kind: opts.kind, target: opts.target ?? null, success: opts.success, at: now })
    .returning({ id: loginAttempts.id })
    .get().id;
}

export type AttemptGate = { allowed: true; attemptId: number } | { allowed: false; retryAfterMs: number };

/**
 * Check-and-record in one synchronous step, BEFORE any await (argon2, WebAuthn verify). The attempt
 * is stored as a failure up front, so N concurrent requests can't all pass the check before any of
 * them is counted; call markAttemptSucceeded() once the credential checks out.
 */
export function beginAttempt(
  db: Db,
  opts: AttemptScope & { knownDevice?: boolean; now?: Date },
  policy: RateLimitPolicy = DEFAULT_RATE_LIMIT,
): AttemptGate {
  const decision = checkRateLimit(db, opts, policy);
  if (!decision.allowed) return decision;
  return { allowed: true, attemptId: recordAttempt(db, { ip: opts.ip, kind: opts.kind, target: opts.target, success: false, now: opts.now }) };
}

/** Flips a pending (failure) attempt to a success. */
export function markAttemptSucceeded(db: Db, attemptId: number): void {
  db.update(loginAttempts).set({ success: true }).where(eq(loginAttempts.id, attemptId)).run();
}

/** Human-friendly wait, e.g. "3 minutes". */
export function formatRetryAfter(ms: number): string {
  const minutes = Math.ceil(ms / MINUTE_MS);
  return minutes <= 1 ? "a minute" : `${minutes} minutes`;
}
