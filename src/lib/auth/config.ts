// Environment-derived auth configuration. Every function takes the env explicitly (defaulting to
// process.env) so the rules are unit-testable without Next.

export type AuthEnv = Readonly<Record<string, string | undefined>>;

/** Origins accepted in development in addition to APP_URL. */
export const DEV_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"] as const;

export function isProduction(env: AuthEnv = process.env): boolean {
  return env.NODE_ENV === "production";
}

/** Origin of APP_URL (scheme://host[:port]) or null when unset or malformed. */
export function getAppOrigin(env: AuthEnv = process.env): string | null {
  const raw = env.APP_URL?.trim();
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/** Origins allowed to make state-changing auth requests and to complete WebAuthn ceremonies. */
export function getAllowedOrigins(env: AuthEnv = process.env): string[] {
  const origins = new Set<string>();
  const app = getAppOrigin(env);
  if (app) origins.add(app);
  if (!isProduction(env)) for (const o of DEV_ORIGINS) origins.add(o);
  return [...origins];
}

export type RelyingParty = {
  rpID: string;
  rpName: string;
  /** The single origin the ceremony must have happened on. */
  origin: string;
};

/**
 * Resolves the WebAuthn relying party for a request. Production always uses WEBAUTHN_RP_ID (or the
 * APP_URL host) and APP_URL's origin. Outside production a request from http://localhost:3000 gets
 * rpID "localhost" so passkeys can be exercised locally; WebAuthn does not allow IP-address RP IDs,
 * so 127.0.0.1 cannot do passkeys and must use the password form.
 * Returns null when no usable relying party can be derived (misconfiguration or foreign origin).
 */
export function getRelyingParty(requestOrigin: string | null, env: AuthEnv = process.env): RelyingParty | null {
  const rpName = env.WEBAUTHN_RP_NAME?.trim() || "SPOOLROOM";
  if (!isProduction(env) && requestOrigin && getAllowedOrigins(env).includes(requestOrigin)) {
    const host = new URL(requestOrigin).hostname;
    if (host === "localhost") return { rpID: "localhost", rpName, origin: requestOrigin };
  }
  const appOrigin = getAppOrigin(env);
  if (!appOrigin) return null;
  const rpID = env.WEBAUTHN_RP_ID?.trim() || new URL(appOrigin).hostname;
  return { rpID, rpName, origin: appOrigin };
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Multi-label public suffixes a browser refuses as an RP ID (a small built-in subset of the Public
 * Suffix List: common country second-levels and shared hosting domains). Single-label suffixes such
 * as "gg" or "com" are already rejected because a parent RP ID must contain a dot.
 */
const MULTI_LABEL_PUBLIC_SUFFIXES = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "ltd.uk", "plc.uk",
  "com.au", "net.au", "org.au", "edu.au", "gov.au",
  "co.nz", "org.nz", "net.nz",
  "co.jp", "ne.jp", "or.jp",
  "co.za", "co.in", "co.kr", "co.il",
  "com.br", "com.cn", "com.mx", "com.tr", "com.sg", "com.hk", "com.tw", "com.ar",
  "github.io", "pages.dev", "workers.dev", "vercel.app", "netlify.app", "herokuapp.com", "web.app", "firebaseapp.com",
]);

/**
 * Production startup checks (run by src/instrumentation.ts). Returns human-readable problems; an
 * empty list means the config is usable.
 * - APP_URL must be set, parse, and use https. http is accepted only for a loopback host
 *   (localhost / 127.0.0.1 / [::1]), which browsers treat as a secure context: the CI smoke test
 *   and local `next start` runs use that.
 * - WEBAUTHN_RP_ID (when set) must equal the APP_URL host or be a registrable parent domain of it
 *   (at least two labels, not an IP), or every passkey ceremony fails.
 */
export function validateProductionConfig(env: AuthEnv = process.env): string[] {
  const problems: string[] = [];
  const raw = env.APP_URL?.trim();
  if (!raw) return ["APP_URL is not set. Set it to the public https:// address SPOOLROOM is served at."];
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return [`APP_URL is not a valid URL: ${JSON.stringify(raw)}.`];
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK_HOSTS.has(host))) {
    problems.push(`APP_URL must use https:// (got ${JSON.stringify(url.origin)}). Passkeys and Secure cookies need it.`);
  }
  const rpId = env.WEBAUTHN_RP_ID?.trim().toLowerCase();
  if (rpId) {
    const bareHost = host.replace(/^\[|\]$/g, "");
    const isIpLiteral = /^\d{1,3}(\.\d{1,3}){3}$/.test(rpId) || rpId.includes(":");
    const matches =
      rpId === bareHost ||
      (bareHost.endsWith(`.${rpId}`) && rpId.includes(".") && !isIpLiteral && !MULTI_LABEL_PUBLIC_SUFFIXES.has(rpId));
    if (!matches || isIpLiteral) {
      problems.push(
        `WEBAUTHN_RP_ID ${JSON.stringify(rpId)} must equal the APP_URL host ${JSON.stringify(bareHost)} or a registrable parent domain of it.`,
      );
    }
  }
  return problems;
}
