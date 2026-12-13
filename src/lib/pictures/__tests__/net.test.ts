// The network fetcher's guards that work without the network (DNS is mocked: a name that
// resolves to a private address never gets a socket), and the fixture mode's gate.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const dnsAnswers = vi.hoisted(() => new Map<string, { address: string; family: number }[]>());
vi.mock("node:dns", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:dns")>();
  const lookup = (hostname: string, _opts: unknown, cb: (err: Error | null, addresses: unknown) => void) => {
    const answer = dnsAnswers.get(hostname);
    if (!answer) return cb(Object.assign(new Error("not found"), { code: "ENOTFOUND" }), []);
    cb(null, answer);
  };
  return { ...real, default: { ...real, lookup }, lookup };
});

const { fixtureFetcher, networkFetcher, pictureFixturesDir, PICTURE_USER_AGENT, PictureFetchError } = await import("../net");

const OPTS = { accept: "image/*", maxBytes: 1024 };

describe("networkFetcher", () => {
  it.each([
    ["127.0.0.1", 4],
    ["10.0.0.8", 4],
    ["169.254.169.254", 4],
    ["::1", 6],
    ["fd00::5", 6],
  ])("refuses a public-looking name that resolves to %s (DNS rebinding)", async (address, family) => {
    dnsAnswers.set("rebind.example.com", [{ address, family }]);
    await expect(networkFetcher("https://rebind.example.com/pic.jpg", OPTS)).rejects.toThrow(/private network/);
  });

  it("refuses when any of several answers is private", async () => {
    dnsAnswers.set("mixed.example.com", [
      { address: "93.184.216.34", family: 4 },
      { address: "192.168.0.10", family: 4 },
    ]);
    await expect(networkFetcher("https://mixed.example.com/pic.jpg", OPTS)).rejects.toThrow(/private network/);
  });

  it("refuses bad URLs before any lookup", async () => {
    for (const url of ["http://shop.example.com/a.jpg", "https://localhost/a.jpg", "https://10.0.0.1/a.jpg", "https://shop.example.com:444/a.jpg"]) {
      await expect(networkFetcher(url, OPTS)).rejects.toThrow();
    }
  });

  it("says who it is", () => {
    expect(PICTURE_USER_AGENT).toMatch(/^SPOOLROOM/);
  });
});

describe("fixture mode", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-pic-fix-"));
  fs.writeFileSync(path.join(dir, "a.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.writeFileSync(path.join(dir, "map.json"), JSON.stringify({ "https://x.test/a.png": "a.png", "https://x.test/escape": "../secret.txt" }));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("is honored outside production, and in production only for the e2e server on loopback http", () => {
    const warn = vi.fn();
    expect(pictureFixturesDir({ SPOOLROOM_IMAGES_FIXTURES: dir, NODE_ENV: "test" }, warn)).toBe(dir);
    expect(pictureFixturesDir({ SPOOLROOM_IMAGES_FIXTURES: dir, NODE_ENV: "production", SPOOLROOM_E2E: "1", APP_URL: "http://localhost:3900" }, warn)).toBe(dir);
    expect(pictureFixturesDir({ SPOOLROOM_IMAGES_FIXTURES: dir, NODE_ENV: "production", APP_URL: "http://localhost:3900" }, warn)).toBeNull();
    expect(pictureFixturesDir({ SPOOLROOM_IMAGES_FIXTURES: dir, NODE_ENV: "production", SPOOLROOM_E2E: "1", APP_URL: "https://spoolroom.my.test" }, warn)).toBeNull();
    expect(pictureFixturesDir({ NODE_ENV: "test" }, warn)).toBeNull();
  });

  it("answers listed URLs from files, refuses the rest and paths outside the folder", async () => {
    const f = fixtureFetcher(dir);
    const res = await f("https://x.test/a.png", OPTS);
    expect(res.contentType).toBe("image/png");
    await expect(f("https://x.test/other.png", OPTS)).rejects.toThrow(PictureFetchError);
    await expect(f("https://x.test/escape", OPTS)).rejects.toThrow(PictureFetchError);
    await expect(f("https://x.test/a.png", { ...OPTS, maxBytes: 2 })).rejects.toThrow(/more than/);
  });
});
