import { isIP } from "node:net";

/** Shared bucket for requests whose address is missing or unparseable (fails closed). */
export const UNKNOWN_IP = "unknown";

/**
 * Expands an IPv6 address (no zone id) to its eight 16-bit groups, or null if malformed.
 * Handles "::" compression and a trailing dotted IPv4 part ("::ffff:1.2.3.4", "64:ff9b::1.2.3.4").
 */
function expandIpv6(address: string): number[] | null {
  let text = address.toLowerCase();
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    if (isIP(tail) !== 4) return null;
    const [a, b, c, d] = tail.split(".").map(Number);
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part === "" ? [] : part.split(":").map((g) => Number.parseInt(g, 16)));
  const head = parse(halves[0]);
  const rest = halves.length === 2 ? parse(halves[1]) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const groups = [...head, ...Array<number>(halves.length === 2 ? missing : 0).fill(0), ...rest];
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  return groups;
}

/**
 * Normalises an address into a rate-limit key:
 * - IPv4 stays as is;
 * - IPv4-mapped IPv6 (::ffff:a.b.c.d, in either notation) becomes the plain IPv4 address, so one
 *   client can't get two buckets depending on the socket family;
 * - any other IPv6 address becomes its /64 prefix ("2001:db8:1:2::/64"), because a single
 *   subscriber is normally handed a whole /64 and could otherwise rotate through 2^64 buckets;
 * - anything unparseable becomes the shared "unknown" bucket.
 * Brackets, a zone id ("%eth0") and an IPv4 ":port" suffix are tolerated.
 */
export function normalizeIpKey(raw: string | null | undefined): string {
  let value = (raw ?? "").trim();
  if (!value || value.length > 100) return UNKNOWN_IP;
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(value);
  if (bracketed) value = bracketed[1];
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(value)) value = value.slice(0, value.lastIndexOf(":"));
  value = value.replace(/%.*$/, "");

  const family = isIP(value);
  if (family === 4) return value;
  if (family !== 6) return UNKNOWN_IP;

  const groups = expandIpv6(value);
  if (!groups) return UNKNOWN_IP;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join(".");
  }
  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(":")}::/64`;
}

/**
 * Best-effort client IP key for rate limiting. In production the app sits behind Caddy, which
 * appends the peer address to X-Forwarded-For and trusts no upstream proxies, so the right-most
 * entry is the one Caddy added and a client cannot spoof it by sending its own header. Falls back
 * to X-Real-IP, then the shared "unknown" bucket. The result is normalised by normalizeIpKey.
 */
/**
 * Wider network block for a normalized IP key: IPv6 "/64" keys become their /48, IPv4 becomes its /24.
 * One end user or VPS commonly controls a whole /48 (or many IPv4s in a /24), so per-network caps
 * stop a single attacker from rotating addresses inside their own block.
 */
export function ipGroupKey(ipKey: string): string {
  const v6 = /^([0-9a-f]{1,4}):([0-9a-f]{1,4}):([0-9a-f]{1,4}):[0-9a-f]{1,4}::\/64$/.exec(ipKey);
  if (v6) return `${v6[1]}:${v6[2]}:${v6[3]}::/48`;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(ipKey);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  return ipKey;
}

export function getClientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const last = forwarded
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean)
      .at(-1);
    if (last) return normalizeIpKey(last);
  }
  const real = headers.get("x-real-ip")?.trim();
  if (real) return normalizeIpKey(real);
  return UNKNOWN_IP;
}
