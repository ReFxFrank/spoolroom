/**
 * Home Assistant token format and API paths (pure, client-safe). Contract: docs/home-assistant.md.
 */

/** Token: "spha_" + 32 random bytes base64url (43 characters). */
export const HA_TOKEN_PREFIX = "spha_";

const HA_TOKEN_RE = /^spha_[A-Za-z0-9_-]{43}$/;

export function isHaTokenFormat(value: unknown): value is string {
  return typeof value === "string" && HA_TOKEN_RE.test(value);
}

/** The API's version: raised only for a change an existing Home Assistant setup can't read. */
export const HA_API_VERSION = 1;

/** The one route a token opens. */
export const HA_STATE_PATH = "/api/ha/v1/state";
