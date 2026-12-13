// POST /api/pictures, GET /api/pictures/<key>/<size> and the picture Server Actions: signed-in
// only, same origin for the upload, limits enforced. Real migrated SQLite; session mocked.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { createProduct } from "@/lib/inventory/products";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

const state = vi.hoisted(() => ({ db: undefined as unknown as Db, signedIn: true, checks: 0 }));

vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: () => state.db,
}));
vi.mock("@/lib/auth/session", () => ({
  requireSession: async () => {
    state.checks++;
    if (!state.signedIn) throw new Error("NEXT_REDIRECT /login");
    return { id: "s", actor: { kind: "member", memberId: 3, displayName: "Alex" } };
  },
  getSession: async () => {
    state.checks++;
    return state.signedIn ? { id: "s", actor: { kind: "member", memberId: 3, displayName: "Alex" } } : null;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, refresh: () => {} }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));

const { POST } = await import("@/app/api/pictures/route");
const { GET } = await import("@/app/api/pictures/[key]/[size]/route");
const { findPictureAction, removeOwnPictureAction, setPictureLinkAction } = await import("../actions");
const { productPictures } = await import("../service");

const ORIGIN = "http://localhost:3000";
let t: TestDb;
let root: string;

beforeEach(() => {
  t = openTestDb();
  state.db = t.db;
  state.signedIn = true;
  state.checks = 0;
  root = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-pic-routes-"));
  vi.stubEnv("SPOOLROOM_IMAGES_DIR", root);
  vi.stubEnv("APP_URL", ORIGIN);
});
afterEach(() => {
  vi.unstubAllEnvs();
  t.close();
  fs.rmSync(root, { recursive: true, force: true });
});

async function jpeg(): Promise<Buffer> {
  return sharp({ create: { width: 300, height: 200, channels: 3, background: "#2E8B57" } }).jpeg().toBuffer();
}

function upload(fields: Record<string, string | Blob>, headers: Record<string, string> = { origin: ORIGIN }): Request {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return new Request(`${ORIGIN}/api/pictures`, { method: "POST", body: form, headers });
}

function get(key: string, size: string) {
  return GET(new Request(`${ORIGIN}/api/pictures/${key}/${size}`), { params: Promise.resolve({ key, size }) });
}

function productId() {
  return createProduct(t.db, { brandName: "Elegoo", material: "PLA", colorName: "Grey", netWeightG: 1000 }).id;
}

describe("POST /api/pictures", () => {
  it("stores a member's photo as the item's own picture, and GET serves it privately", async () => {
    const id = productId();
    const res = await POST(upload({ subjectKind: "product", subjectId: String(id), image: new Blob([new Uint8Array(await jpeg())], { type: "image/jpeg" }) }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = (await res.json()) as { ok: true; picture: { key: string; source: string } };
    expect(body).toMatchObject({ ok: true, picture: { source: "own" } });
    expect(productPictures(t.db, [id]).get(id)?.key).toBe(body.picture.key);
    expect(t.sqlite.prepare("select created_by_member_id from item_pictures").get()).toEqual({ created_by_member_id: 3 });

    const img = await get(body.picture.key, "thumb");
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/webp");
    expect(img.headers.get("cache-control")).toBe("private, max-age=604800, immutable");
    expect(img.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await get(body.picture.key, "view")).status).toBe(200);
  });

  it("401 without a session, 403 from another origin; nothing stored", async () => {
    const id = productId();
    const image = new Blob([new Uint8Array(await jpeg())], { type: "image/jpeg" });
    state.signedIn = false;
    expect((await POST(upload({ subjectKind: "product", subjectId: String(id), image }))).status).toBe(401);
    state.signedIn = true;
    expect((await POST(upload({ subjectKind: "product", subjectId: String(id), image }, { origin: "https://evil.example" }))).status).toBe(403);
    expect(productPictures(t.db, [id]).size).toBe(0);
  });

  it("refuses the wrong type, junk, a missing image, an unknown item and an oversize body", async () => {
    const id = productId();
    const svg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type: "image/svg+xml" });
    expect((await POST(upload({ subjectKind: "product", subjectId: String(id), image: svg }))).status).toBe(415);
    const junk = new Blob(["definitely not a jpeg"], { type: "image/jpeg" });
    expect((await POST(upload({ subjectKind: "product", subjectId: String(id), image: junk }))).status).toBe(422);
    expect((await POST(upload({ subjectKind: "product", subjectId: String(id) }))).status).toBe(400);
    expect((await POST(upload({ subjectKind: "spool", subjectId: "1", image: junk }))).status).toBe(400);
    const ok = new Blob([new Uint8Array(await jpeg())], { type: "image/jpeg" });
    expect((await POST(upload({ subjectKind: "product", subjectId: "9999", image: ok }))).status).toBe(404);
    // Pre-encoded (a FormData-backed stream that the handler cancels upsets undici in tests).
    const bigForm = new FormData();
    bigForm.set("subjectKind", "product");
    bigForm.set("subjectId", String(id));
    bigForm.set("image", new Blob([new Uint8Array(6 * 1024 * 1024)], { type: "image/jpeg" }));
    const encoded = new Response(bigForm);
    const bigBody = new Uint8Array(await encoded.arrayBuffer());
    const bigReq = new Request(`${ORIGIN}/api/pictures`, { method: "POST", body: bigBody, headers: { origin: ORIGIN, "content-type": encoded.headers.get("content-type")! } });
    expect((await POST(bigReq)).status).toBe(413);
    const notMultipart = new Request(`${ORIGIN}/api/pictures`, { method: "POST", body: "x", headers: { origin: ORIGIN, "content-type": "text/plain" } });
    expect((await POST(notMultipart)).status).toBe(400);
    expect(productPictures(t.db, [id]).size).toBe(0);
  });
});

describe("GET /api/pictures/<key>/<size>", () => {
  it("401 without a session; 404 for a bad key, size or missing file", async () => {
    state.signedIn = false;
    expect((await get("0123456789abcdef0123456789abcdef", "thumb")).status).toBe(401);
    state.signedIn = true;
    expect((await get("../../etc/passwd", "thumb")).status).toBe(404);
    expect((await get("0123456789abcdef0123456789abcdef", "original")).status).toBe(404);
    expect((await get("0123456789abcdef0123456789abcdef", "thumb")).status).toBe(404);
  });
});

describe("picture Server Actions", () => {
  it("each one checks the session first", async () => {
    state.signedIn = false;
    const form = new FormData();
    form.set("subjectKind", "product");
    form.set("subjectId", "1");
    form.set("url", "https://img.example.com/a.jpg");
    for (const action of [findPictureAction, setPictureLinkAction, removeOwnPictureAction]) {
      await expect(action({ ok: false }, form)).rejects.toThrow(/NEXT_REDIRECT/);
    }
    expect(state.checks).toBe(3);
  });

  it("Find picture without a store link explains itself; a link to a private host is refused", async () => {
    const id = productId();
    const form = new FormData();
    form.set("subjectKind", "product");
    form.set("subjectId", String(id));
    expect(await findPictureAction({ ok: false }, form)).toMatchObject({ ok: false, message: expect.stringMatching(/store link/) });
    form.set("url", "https://192.168.1.103/cam.jpg");
    expect(await setPictureLinkAction({ ok: false }, form)).toMatchObject({ ok: false });
    expect(productPictures(t.db, [id]).size).toBe(0);
  });
});
