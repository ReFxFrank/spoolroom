// Auth constants shared by the proxy, route handlers and server code.
// Keep this file free of Node-only imports: src/proxy.ts imports it.
// Cookie names depend on the environment; resolve them with the helpers in ./cookies.ts.

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** Sliding session lifetime. */
export const SESSION_TTL_MS = 30 * DAY_MS;
/** last_seen_at / expires_at are bumped at most this often per session. */
export const SESSION_BUMP_INTERVAL_MS = HOUR_MS;

export const CHALLENGE_TTL_MS = 5 * MINUTE_MS;

/** Known-device cookie and row lifetime (browsers cap cookie Max-Age at 400 days). */
export const KNOWN_DEVICE_TTL_MS = 365 * DAY_MS;

export const PASSWORD_MIN_LENGTH = 12;
/** Upper bound keeps argon2 work bounded for absurd inputs. */
export const PASSWORD_MAX_LENGTH = 256;

export const PASSKEY_NICKNAME_MAX_LENGTH = 64;

/** Invite links work once, for this long. */
export const INVITE_TTL_MS = 24 * HOUR_MS;
/** Unused, unexpired invites the owner can have out at once. */
export const MAX_PENDING_INVITES = 10;
/** Household member login names: lowercase letters and digits. */
export const LOGIN_NAME_MIN_LENGTH = 3;
export const LOGIN_NAME_MAX_LENGTH = 32;
/** Display names (members and the owner). */
export const DISPLAY_NAME_MAX_LENGTH = 40;
