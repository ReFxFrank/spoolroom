/**
 * The SSRF guard's address rules (pure). A picture fetch may only go to a public https host:
 * no credentials, port 443, no IP literal or name for a private, loopback, link-local, CGNAT,
 * documentation, multicast or reserved range (IPv4, IPv6, and IPv4 wrapped in IPv6), and no
 * local-only names (localhost, *.local, *.internal, ...). net.ts applies the same address check to
 * every DNS answer at connect time, so a public name that resolves to a private address (or is
 * re-pointed between check and connect) is refused too.
 */
import { isIP } from "node:net";

export class PictureUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PictureUrlError";
  }
}

function v4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

const V4_BLOCKED: readonly [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function v4Public(ip: string): boolean {
  const n = v4ToInt(ip);
  if (n === null) return false;
  for (const [base, bits] of V4_BLOCKED) {
    const b = v4ToInt(base)!;
    const size = 2 ** (32 - bits);
    if (n >= b && n < b + size) return false;
  }
  return true;
}

/** Expands an IPv6 address to 8 hextets (embedded IPv4 converted), or null. */
function v6Hextets(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) {
    const n = v4ToInt(v4[1]);
    if (n === null) return null;
    s = `${s.slice(0, -v4[1].length)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  const out: number[] = [];
  for (const h of all) {
    if (!/^[0-9a-f]{1,4}$/.test(h)) return null;
    out.push(parseInt(h, 16));
  }
  return out.length === 8 ? out : null;
}

function v6Public(ip: string): boolean {
  const h = v6Hextets(ip);
  if (!h) return false;
  const embeddedV4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  if (h.every((x) => x === 0)) return false; // ::
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return false; // ::1
  if (h.slice(0, 5).every((x) => x === 0) && (h[5] === 0xffff || h[5] === 0)) return v4Public(embeddedV4(h[6], h[7])); // ::ffff:a.b.c.d, ::a.b.c.d
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) return v4Public(embeddedV4(h[6], h[7])); // NAT64
  if (h[0] === 0x2002) return v4Public(embeddedV4(h[1], h[2])); // 6to4
  if ((h[0] & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((h[0] & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((h[0] & 0xffc0) === 0xfec0) return false; // fec0::/10 site-local (deprecated)
  if ((h[0] & 0xff00) === 0xff00) return false; // multicast
  if (h[0] === 0x2001 && h[1] === 0x0db8) return false; // documentation
  if (h[0] === 0x0100 && h.slice(1, 4).every((x) => x === 0)) return false; // discard-only
  if (h[0] === 0x2001 && h[1] < 0x0200) return false; // 2001::/23 IETF protocol assignments (Teredo, ORCHID, ...)
  return true;
}

/** True only for a public unicast IPv4 or IPv6 address. */
export function isPublicAddress(ip: string): boolean {
  const kind = isIP(ip.replace(/^\[|\]$/g, "").split("%")[0]);
  if (kind === 4) return v4Public(ip);
  if (kind === 6) return v6Public(ip.replace(/^\[|\]$/g, ""));
  return false;
}

const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home", ".corp", ".intranet", ".home.arpa", ".test", ".example", ".invalid"];

/**
 * Parses and checks a URL to fetch: https, no user/password, port 443, a host name with a dot (or
 * a public IP literal), never a local-only name. Throws PictureUrlError with a short reason.
 */
export function checkFetchUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new PictureUrlError("That isn't a web address.");
  }
  if (u.protocol !== "https:") throw new PictureUrlError("Only https:// addresses are fetched.");
  if (u.username || u.password) throw new PictureUrlError("Addresses with a user name or password aren't fetched.");
  if (u.port && u.port !== "443") throw new PictureUrlError("Only the standard https port is fetched.");
  if (raw.length > 2048) throw new PictureUrlError("That address is too long.");
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(host)) {
    if (!isPublicAddress(host)) throw new PictureUrlError("That address points at a private network.");
    return u;
  }
  if (!host.includes(".") || host === "localhost" || LOCAL_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new PictureUrlError("That address points at a private network.");
  }
  return u;
}
