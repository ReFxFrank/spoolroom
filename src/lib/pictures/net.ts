/**
 * Polite, guarded HTTP for pictures (server-only).
 *
 * - https only, public hosts only: every URL (and every redirect target) passes `checkFetchUrl`, and
 *   the socket's DNS lookup refuses any answer that isn't a public address (`isPublicAddress`), so
 *   DNS rebinding can't reach the server's own network.
 * - Redirects are followed by hand (at most 3), each re-checked.
 * - An honest User-Agent, no cookies, no Referer, nothing about the owner. A timeout on the whole
 *   exchange, a byte cap on the body (also after gzip / brotli decoding).
 * - Fixture mode (`SPOOLROOM_IMAGES_FIXTURES=<dir>`, e2e): URLs are answered from local files listed
 *   in `<dir>/map.json` ({ "<url>": "<file>" }, or "status:<code>" for an HTTP error) and nothing
 *   touches the network. Honored outside production, and in production only with SPOOLROOM_E2E=1
 *   and a plain-http loopback APP_URL (same rule as the label photo fake), so the live site can never
 *   be switched to it. The price watch (src/lib/sale-watch) uses the same fetcher, queue and rules
 *   with its own fixture folder (SPOOLROOM_SALE_FIXTURES) and user agent.
 * - One request at a time (`networkTurn`): every caller waits its turn, at least its gap after the
 *   previous request, pictures and price checks alike.
 */
import "server-only";
import dns from "node:dns";
import fs from "node:fs/promises";
import https from "node:https";
import type { LookupAddress } from "node:dns";
import path from "node:path";
import zlib from "node:zlib";
import { checkFetchUrl, isPublicAddress, PictureUrlError } from "./address";

export const PICTURE_USER_AGENT = "SPOOLROOM picture fetch (personal filament inventory; one request at a time)";
export const FETCH_TIMEOUT_MS = 20_000;
export const MAX_REDIRECTS = 3;

export interface FetchedBody {
  /** The final URL after redirects. */
  url: string;
  status: number;
  /** Lowercase media type without parameters ("text/html", "image/jpeg"). */
  contentType: string;
  headers: Record<string, string | undefined>;
  body: Buffer;
}

export interface FetchOptions {
  accept: string;
  maxBytes: number;
  timeoutMs?: number;
  /** Honest identity of the caller (default: the picture fetch's). */
  userAgent?: string;
}

export type PictureFetcher = (url: string, opts: FetchOptions) => Promise<FetchedBody>;

export class PictureFetchError extends Error {
  /** The HTTP status when the site answered with an error (429, 403, 404, ...); undefined otherwise. */
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "PictureFetchError";
    this.status = status;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "the site";
  }
}

function megabytes(n: number): string {
  return `${Math.round((n / 1024 / 1024) * 10) / 10} MB`;
}

/** dns.lookup that refuses every non-public answer (used for the socket itself). */
function guardedLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
): void {
  dns.lookup(hostname, { ...options, all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err, "", 4);
    const list = addresses as LookupAddress[];
    if (list.length === 0 || list.some((a) => !isPublicAddress(a.address))) {
      const e = new Error(`${hostname} resolves to a private network address.`) as NodeJS.ErrnoException;
      e.code = "EPRIVATE";
      return callback(e, "", 4);
    }
    if (options.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

function decoderFor(encoding: string | undefined): zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null {
  switch ((encoding ?? "").trim().toLowerCase()) {
    case "gzip":
    case "x-gzip":
      return zlib.createGunzip();
    case "deflate":
      return zlib.createInflate();
    case "br":
      return zlib.createBrotliDecompress();
    default:
      return null;
  }
}

function mediaType(header: string | undefined): string {
  return (header ?? "").split(";")[0].trim().toLowerCase();
}

/** One GET without following redirects. */
function getOnce(url: URL, opts: FetchOptions, deadline: number): Promise<FetchedBody & { location?: string }> {
  return new Promise((resolve, reject) => {
    const remaining = Math.max(1, deadline - Date.now());
    const req = https.request(
      url,
      {
        method: "GET",
        lookup: guardedLookup as unknown as typeof dns.lookup,
        headers: {
          "User-Agent": opts.userAgent ?? PICTURE_USER_AGENT,
          Accept: opts.accept,
          "Accept-Encoding": "gzip, deflate, br",
          "Accept-Language": "en-US,en;q=0.8",
        },
        timeout: remaining,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const headers: Record<string, string | undefined> = {};
        for (const [k, v] of Object.entries(res.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
        if (status >= 300 && status < 400 && headers.location) {
          res.resume();
          resolve({ url: url.toString(), status, contentType: "", headers, body: Buffer.alloc(0), location: headers.location });
          return;
        }
        const declared = Number(headers["content-length"]);
        if (!headers["content-encoding"] && Number.isFinite(declared) && declared > opts.maxBytes) {
          res.destroy();
          reject(new PictureFetchError(`${url.host} sent more than ${megabytes(opts.maxBytes)}.`));
          return;
        }
        const decoder = decoderFor(headers["content-encoding"]);
        const stream = decoder ? res.pipe(decoder) : res;
        const chunks: Buffer[] = [];
        let total = 0;
        stream.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > opts.maxBytes) {
            res.destroy();
            decoder?.destroy();
            reject(new PictureFetchError(`${url.host} sent more than ${megabytes(opts.maxBytes)}.`));
            return;
          }
          chunks.push(chunk);
        });
        stream.on("end", () =>
          resolve({ url: url.toString(), status, contentType: mediaType(headers["content-type"]), headers, body: Buffer.concat(chunks, total) }),
        );
        stream.on("error", () => reject(new PictureFetchError(`${url.host} sent a broken answer.`)));
        res.on("error", () => reject(new PictureFetchError(`${url.host} stopped answering.`)));
      },
    );
    req.on("timeout", () => req.destroy(new PictureFetchError(`${url.host} did not answer in time.`)));
    req.on("error", (e: NodeJS.ErrnoException) => {
      if (e instanceof PictureFetchError) return reject(e);
      if (e.code === "EPRIVATE") return reject(new PictureFetchError(`${url.host} points at a private network.`));
      const code = typeof e.code === "string" && /^[A-Z_]+$/.test(e.code) ? ` (${e.code})` : "";
      reject(new PictureFetchError(`Could not reach ${url.host}${code}.`));
    });
    req.end();
  });
}

/** GET with the SSRF guard, manual redirects, a timeout and a byte cap. Non-2xx throws. */
export const networkFetcher: PictureFetcher = async (raw, opts) => {
  const deadline = Date.now() + (opts.timeoutMs ?? FETCH_TIMEOUT_MS);
  let url: URL;
  try {
    url = checkFetchUrl(raw);
  } catch (e) {
    throw new PictureFetchError(e instanceof PictureUrlError ? e.message : "That isn't a web address.");
  }
  for (let hop = 0; ; hop++) {
    const res = await getOnce(url, opts, deadline);
    if (res.location) {
      if (hop >= MAX_REDIRECTS) throw new PictureFetchError(`${url.host} redirected too many times.`);
      try {
        url = checkFetchUrl(new URL(res.location, url).toString());
      } catch (e) {
        throw new PictureFetchError(e instanceof PictureUrlError ? `${url.host} redirected: ${e.message}` : `${url.host} redirected somewhere odd.`);
      }
      continue;
    }
    if (res.status < 200 || res.status >= 300) throw new PictureFetchError(`${hostOf(res.url)} answered HTTP ${res.status}.`, res.status);
    return res;
  }
};

// ---------------------------------------------------------------------------
// One network request at a time, spaced out (pictures and price checks share it)
// ---------------------------------------------------------------------------

const net = globalThis as unknown as { __spoolroomPictureQueue?: { tail: Promise<unknown>; lastAt: number } };

function queueState() {
  net.__spoolroomPictureQueue ??= { tail: Promise.resolve(), lastAt: 0 };
  return net.__spoolroomPictureQueue;
}

/** Runs `fn` after every earlier network turn, at least `gapMs` after the previous one. */
export async function networkTurn<T>(gapMs: number, fn: () => Promise<T>): Promise<T> {
  const q = queueState();
  const run = q.tail.then(async () => {
    const wait = q.lastAt + gapMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      return await fn();
    } finally {
      q.lastAt = Date.now();
    }
  });
  q.tail = run.catch(() => undefined);
  return run;
}

/** Test hook: forget the queue (and when its last request ran). */
export function resetNetworkQueueForTests(): void {
  net.__spoolroomPictureQueue = undefined;
}

// ---------------------------------------------------------------------------
// Fixture mode (e2e, tests)
// ---------------------------------------------------------------------------

type Env = Record<string, string | undefined>;

function isLoopbackHttp(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

const warned = new Set<string>();

/**
 * The fixture folder named by env `key` when fixture mode is set and allowed, else null: honored
 * outside production, and in production only with SPOOLROOM_E2E=1 and a plain-http loopback APP_URL.
 */
export function fixturesDirFor(key: string, scope: string, env: Env = process.env, warn: (m: string) => void = (m) => console.warn(m)): string | null {
  const dir = env[key]?.trim();
  if (!dir) return null;
  if (env.NODE_ENV !== "production") return dir;
  if (env.SPOOLROOM_E2E === "1" && isLoopbackHttp(env.APP_URL)) return dir;
  if (!warned.has(key)) {
    warned.add(key);
    warn(`[${scope}] ${key} is ignored in production (only the e2e server may use it).`);
  }
  return null;
}

/** The picture fixture folder when fixture mode is set and allowed, else null. */
export function pictureFixturesDir(env: Env = process.env, warn: (m: string) => void = (m) => console.warn(m)): string | null {
  return fixturesDirFor("SPOOLROOM_IMAGES_FIXTURES", "pictures", env, warn);
}

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".htm": "text/html",
  ".json": "application/json",
  ".js": "application/json",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".gif": "image/gif",
};

/**
 * Answers URLs from `<dir>/map.json`; an unlisted URL is a 404, and an entry "status:<code>" answers
 * that HTTP error (429, 403, ...). Never touches the network.
 */
export function fixtureFetcher(dir: string): PictureFetcher {
  return async (url, opts) => {
    let map: Record<string, string>;
    try {
      map = JSON.parse(await fs.readFile(path.join(/* turbopackIgnore: true */ dir, "map.json"), "utf8")) as Record<string, string>;
    } catch {
      throw new PictureFetchError("The picture fixtures have no map.json.");
    }
    const file = map[url];
    const status = typeof file === "string" ? /^status:(\d{3})$/.exec(file) : null;
    if (status) throw new PictureFetchError(`${hostOf(url)} answered HTTP ${status[1]}.`, Number(status[1]));
    if (!file || file.includes("..") || path.isAbsolute(file)) throw new PictureFetchError(`${hostOf(url)} answered HTTP 404.`, 404);
    const body = await fs.readFile(path.join(/* turbopackIgnore: true */ dir, file));
    if (body.length > opts.maxBytes) throw new PictureFetchError(`${hostOf(url)} sent more than ${megabytes(opts.maxBytes)}.`);
    const contentType = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    return { url, status: 200, contentType, headers: { "content-type": contentType }, body };
  };
}

/** The fetcher for this process: fixtures when allowed, else the guarded network. */
export function defaultFetcher(env: Env = process.env): { fetcher: PictureFetcher; fixtures: boolean } {
  const dir = pictureFixturesDir(env);
  return dir ? { fetcher: fixtureFetcher(dir), fixtures: true } : { fetcher: networkFetcher, fixtures: false };
}
