import "server-only";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

const gunzipAsync = promisify(gunzip);

// Polite HTTP for the catalog importers: conditional GET (If-None-Match / If-Modified-Since), a
// generic User-Agent with no personal data, a timeout, a body size cap and gzip handling for
// all.json.gz. Error messages name the host and the status only, never headers or bodies.

export const CATALOG_USER_AGENT = "SPOOLROOM catalog import";
export const DEFAULT_TIMEOUT_MS = 60_000;
export const MAX_BODY_BYTES = 50 * 1024 * 1024;
/**
 * Cap on the decompressed size of a gzip body. all.json is ~15 MB today; the parsed objects take
 * many times the JSON size on the web server's heap, so a hostile or broken gzip that inflates
 * to hundreds of MB could abort the process (an uncatchable heap OOM). 64 MB leaves 4x headroom.
 */
export const MAX_INFLATED_BYTES = 64 * 1024 * 1024;

export interface ConditionalPrev {
  etag: string | null;
  lastModified: string | null;
}

export interface GetOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
  /** Label used in error messages ("ofd", "bambustudio"). */
  label: string;
}

export type GetResult =
  | { notModified: true; etag: string | null; lastModified: string | null }
  | { notModified: false; etag: string | null; lastModified: string | null; body: Buffer };

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "the source";
  }
}

function formatLimit(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Reads a response body with a byte cap (the Content-Length header may be absent or wrong). */
async function readCapped(res: Response, maxBytes: number, label: string): Promise<Buffer> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`${label}: download is larger than ${formatLimit(maxBytes)}.`);
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`${label}: download is larger than ${formatLimit(maxBytes)}.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

/**
 * GET with conditional headers. 304 -> notModified. Any other non-2xx throws. The timeout covers
 * the whole exchange, body included.
 */
export async function conditionalGet(url: string, prev: ConditionalPrev | null, opts: GetOptions): Promise<GetResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort();
    else opts.signal.addEventListener("abort", onAbort, { once: true });
  }
  const headers: Record<string, string> = { "User-Agent": CATALOG_USER_AGENT, Accept: "application/json, application/gzip;q=0.9, */*;q=0.1" };
  if (prev?.etag) headers["If-None-Match"] = prev.etag;
  if (prev?.lastModified) headers["If-Modified-Since"] = prev.lastModified;
  const host = hostOf(url);

  try {
    let res: Response;
    try {
      res = await fetchImpl(url, { headers, signal: controller.signal, redirect: "follow", cache: "no-store" });
    } catch (e) {
      throw describeFailure(e, timedOut, opts, host, timeoutMs);
    }
    const etag = res.headers.get("etag");
    const lastModified = res.headers.get("last-modified");
    if (res.status === 304) {
      await res.body?.cancel().catch(() => undefined);
      return { notModified: true, etag: etag ?? prev?.etag ?? null, lastModified: lastModified ?? prev?.lastModified ?? null };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`${opts.label}: ${host} answered HTTP ${res.status}.`);
    }
    let body: Buffer;
    try {
      body = await readCapped(res, opts.maxBytes ?? MAX_BODY_BYTES, opts.label);
    } catch (e) {
      if (e instanceof Error && e.message.startsWith(`${opts.label}:`)) throw e;
      throw describeFailure(e, timedOut, opts, host, timeoutMs);
    }
    return { notModified: false, etag, lastModified, body };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}

function describeFailure(e: unknown, timedOut: boolean, opts: GetOptions, host: string, timeoutMs: number): Error {
  if (timedOut) return new Error(`${opts.label}: ${host} did not answer within ${Math.round(timeoutMs / 1000)} s.`);
  if (opts.signal?.aborted) return new Error(`${opts.label}: cancelled.`);
  const cause = e instanceof Error ? (e.cause as { code?: unknown } | undefined)?.code : undefined;
  const detail = typeof cause === "string" && /^[A-Z_]+$/.test(cause) ? ` (${cause})` : "";
  return new Error(`${opts.label}: could not reach ${host}${detail}.`);
}

/**
 * Inflates a gzip body (magic bytes 1f 8b) off the event loop (zlib's thread pool), capped at
 * MAX_INFLATED_BYTES; anything else is returned as is.
 */
export async function maybeGunzip(body: Buffer, label: string): Promise<Buffer> {
  if (body.length >= 2 && body[0] === 0x1f && body[1] === 0x8b) {
    try {
      return await gunzipAsync(body, { maxOutputLength: MAX_INFLATED_BYTES });
    } catch {
      throw new Error(`${label}: the gzip download is corrupt or too large.`);
    }
  }
  return body;
}

/** Parses a JSON body (UTF-8, optional BOM). */
export function parseJsonBody(body: Buffer, label: string): unknown {
  let s = body.toString("utf8");
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  try {
    return JSON.parse(s) as unknown;
  } catch {
    throw new Error(`${label}: the download is not valid JSON.`);
  }
}
