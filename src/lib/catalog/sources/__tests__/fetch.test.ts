import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchSource, SOURCE_META } from "../index";
import { CATALOG_USER_AGENT, conditionalGet } from "../fetch";

const FIX = path.resolve(import.meta.dirname, "../__fixtures__");
const fixture = (name: string) => readFileSync(path.join(FIX, name));

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

function mockFetch(handler: Handler) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: { ...(init?.headers as Record<string, string>) } });
    return handler(url, init ?? {});
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

const ofdIndex = JSON.stringify({ version: "2099.01.01", commit: "abcdef0123456789abcdef0123456789abcdef01", license: "MIT" });

afterEach(() => {
  vi.useRealTimers();
});

describe("fetchSource over HTTP (mocked)", () => {
  it("sends a generic User-Agent and conditional headers, and maps 304 to notModified", async () => {
    const { impl, calls } = mockFetch(() => new Response(null, { status: 304, headers: { etag: '"abc"' } }));
    const res = await fetchSource("bambustudio", { etag: '"abc"', lastModified: "Wed, 01 Jan 2099 00:00:00 GMT", version: '"abc"' }, { fetchImpl: impl });
    expect(res).toMatchObject({ source: "bambustudio", notModified: true, records: [], etag: '"abc"', version: '"abc"' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(SOURCE_META.bambustudio.url);
    expect(calls[0].headers).toMatchObject({
      "User-Agent": CATALOG_USER_AGENT,
      "If-None-Match": '"abc"',
      "If-Modified-Since": "Wed, 01 Jan 2099 00:00:00 GMT",
    });
    expect(JSON.stringify(calls[0].headers)).not.toMatch(/robin|cookie|authorization/i);
  });

  it("parses a 200 and reports the ETag as the version", async () => {
    const { impl, calls } = mockFetch(
      () => new Response(fixture("bambustudio.sample.json"), { status: 200, headers: { etag: '"v2"', "last-modified": "Thu, 02 Jan 2099 00:00:00 GMT" } }),
    );
    const res = await fetchSource("bambustudio", null, { fetchImpl: impl });
    expect(res).toMatchObject({ notModified: false, etag: '"v2"', lastModified: "Thu, 02 Jan 2099 00:00:00 GMT", version: '"v2"' });
    expect(res.records.map((r) => r.sourceRef)).toContain("99001");
    expect(res.warnings.length).toBeGreaterThan(0);
    expect(calls[0].headers["If-None-Match"]).toBeUndefined();
  });

  it("decodes the gzip OFD export and versions it from index.json", async () => {
    const gz = gzipSync(fixture("ofd.sample.json"));
    const { impl, calls } = mockFetch((url) =>
      url.endsWith("index.json")
        ? new Response(ofdIndex, { status: 200 })
        : new Response(gz, { status: 200, headers: { "content-type": "application/gzip", etag: '"ofd1"' } }),
    );
    const res = await fetchSource("ofd", null, { fetchImpl: impl });
    expect(calls.map((c) => c.url)).toEqual([
      "https://api.openfilamentdatabase.org/api/v1/index.json",
      "https://api.openfilamentdatabase.org/json/all.json.gz",
    ]);
    expect(res).toMatchObject({ notModified: false, version: "2099.01.01@abcdef0", etag: '"ofd1"' });
    expect(res.records.some((r) => r.colorName === "Test Ochre")).toBe(true);
  });

  it("skips the OFD download when index.json says the imported version is current", async () => {
    const { impl, calls } = mockFetch(() => new Response(ofdIndex, { status: 200 }));
    const res = await fetchSource("ofd", { etag: '"ofd1"', lastModified: null, version: "2099.01.01@abcdef0" }, { fetchImpl: impl });
    expect(res).toMatchObject({ notModified: true, records: [], etag: '"ofd1"' });
    expect(calls).toHaveLength(1);
  });

  it("still fetches OFD when index.json fails, with a warning", async () => {
    const { impl } = mockFetch((url) =>
      url.endsWith("index.json") ? new Response("nope", { status: 503 }) : new Response(fixture("ofd.sample.json"), { status: 200, headers: { etag: '"x"' } }),
    );
    const res = await fetchSource("ofd", null, { fetchImpl: impl });
    expect(res.version).toBe('"x"');
    expect(res.warnings[0]).toMatch(/dataset version.*HTTP 503/);
  });

  it("throws a safe message on HTTP errors and on bad JSON", async () => {
    const err = mockFetch(() => new Response("secret body", { status: 500 }));
    await expect(fetchSource("spoolmandb", null, { fetchImpl: err.impl })).rejects.toThrow("spoolmandb: donkie.github.io answered HTTP 500.");
    const bad = mockFetch(() => new Response("{not json", { status: 200 }));
    await expect(fetchSource("spoolmandb", null, { fetchImpl: bad.impl })).rejects.toThrow("spoolmandb: the download is not valid JSON.");
    const net = mockFetch(() => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }) });
    });
    await expect(fetchSource("spoolmandb", null, { fetchImpl: net.impl })).rejects.toThrow("spoolmandb: could not reach donkie.github.io (ENOTFOUND).");
  });

  it("times out", async () => {
    vi.useFakeTimers();
    const { impl } = mockFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const p = fetchSource("spoolmandb", null, { fetchImpl: impl });
    const assertion = expect(p).rejects.toThrow("spoolmandb: donkie.github.io did not answer within 60 s.");
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;
  });

  it("caps the body size", async () => {
    const { impl } = mockFetch(() => new Response("x".repeat(2048), { status: 200 }));
    await expect(conditionalGet("https://example.invalid/f.json", null, { fetchImpl: impl, label: "test", maxBytes: 1024 })).rejects.toThrow(
      "test: download is larger than 1 KB.",
    );
  });
});

describe("fetchSource in fixture mode", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it("reads <dir>/<source>.json, versions it by content and honours the previous ETag", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "spoolroom-catalog-"));
    writeFileSync(path.join(dir, "spoolmandb.json"), fixture("spoolmandb.sample.json"));
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const first = await fetchSource("spoolmandb", null, { fixtureDir: dir, fetchImpl });
    expect(first.notModified).toBe(false);
    expect(first.records.length).toBeGreaterThan(0);
    expect(first.etag).toMatch(/^"fixture-[0-9a-f]{16}"$/);
    const second = await fetchSource("spoolmandb", { etag: first.etag, lastModified: null, version: first.version }, { fixtureDir: dir, fetchImpl });
    expect(second).toMatchObject({ notModified: true, records: [] });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns no records and a warning when the fixture file is missing", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "spoolroom-catalog-"));
    const res = await fetchSource("ofd", null, { fixtureDir: dir });
    expect(res).toMatchObject({ notModified: false, records: [] });
    expect(res.warnings[0]).toMatch(/ofd\.json not found/);
  });
});
