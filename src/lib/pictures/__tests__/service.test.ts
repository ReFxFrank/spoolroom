// The picture pipeline against a real migrated SQLite and a temp images folder, with a fake
// fetcher (a map of URL -> answer): never the network.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { itemPictures } from "@/db/schema/pictures";
import { createAccessories } from "@/lib/accessories/service";
import { seedAccessoryCatalog } from "@/lib/accessories/catalog";
import type { AccessoryCatalogSeed } from "@/lib/accessories/catalog-data";
import { createProduct, updateProduct } from "@/lib/inventory/products";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { hasPictureFiles, readPictureFile } from "../files";
import { PICTURE_MAX_BYTES, processPicture, PictureImageError, sniffImage, THUMB_EDGE_PX, VIEW_EDGE_PX } from "../image";
import { PictureFetchError, type FetchedBody, type PictureFetcher } from "../net";
import {
  accessoryPictures,
  backfillOfficial,
  clearPictureCachesForTests,
  fetchOfficialPicture,
  findOfficialPicture,
  nextDuePicture,
  pictureDetails,
  productPictures,
  reconcilePictureFiles,
  removeOwnPicture,
  RETRY_DELAYS_MS,
  setOwnPictureLink,
  setOwnPictureUpload,
  type PictureDeps,
} from "../service";

type Answer = { type: string; body: Buffer | string; status?: number } | Error;

function fakeFetcher(answers: Record<string, Answer>): PictureFetcher & { calls: string[] } {
  const calls: string[] = [];
  const f = (async (url: string): Promise<FetchedBody> => {
    calls.push(url);
    const a = answers[url];
    if (!a) throw new PictureFetchError("answered HTTP 404.");
    if (a instanceof Error) throw a;
    const body = typeof a.body === "string" ? Buffer.from(a.body) : a.body;
    return { url, status: a.status ?? 200, contentType: a.type, headers: { "content-type": a.type }, body };
  }) as unknown as PictureFetcher & { calls: string[] };
  f.calls = calls;
  return f;
}

async function png(color: string, w = 600, h = 400): Promise<Buffer> {
  return sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer();
}

let t: TestDb;
let root: string;
let clock: number;
const deps = (fetcher: PictureFetcher): PictureDeps => ({ fetcher, gapMs: 0, now: () => clock });

const STORE = "https://shop.example.com/products/petg?variant=77";
const PAGE_HTML = `<html><head><meta property="og:image" content="https://cdn.example.com/generic.png">
<script type="application/ld+json">{"@type":"ProductGroup","hasVariant":[{"sku":"77","name":"PETG Teal","image":"https://cdn.example.com/teal.png"}]}</script></head></html>`;

beforeEach(() => {
  t = openTestDb();
  root = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-pictures-"));
  vi.stubEnv("SPOOLROOM_IMAGES_DIR", root);
  clock = 1_800_000_000_000;
  clearPictureCachesForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  t.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function product(storeUrl: string | null = STORE) {
  return createProduct(t.db, { brandName: "Polymaker", material: "PETG", colorName: "Teal", netWeightG: 1000, storeUrl: storeUrl ?? undefined });
}

describe("image limits", () => {
  it("re-encodes to a WebP thumbnail and a larger view, never bigger than the source", async () => {
    const out = await processPicture(await png("#118833", 3000, 1500), "image/png");
    expect(sniffImage(out.thumb)).toBe("webp");
    expect(sniffImage(out.view)).toBe("webp");
    const thumb = await sharp(out.thumb).metadata();
    const view = await sharp(out.view).metadata();
    expect(Math.max(thumb.width!, thumb.height!)).toBe(THUMB_EDGE_PX);
    expect(Math.max(view.width!, view.height!)).toBe(VIEW_EDGE_PX);
    const small = await processPicture(await png("#118833", 100, 80), null);
    expect((await sharp(small.view).metadata()).width).toBe(100);
  });

  it("refuses SVG, GIF, a lying content type, junk and oversize bodies", async () => {
    await expect(processPicture(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), "image/svg+xml")).rejects.toThrow(PictureImageError);
    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#000" } }).gif().toBuffer();
    await expect(processPicture(gif, "image/gif")).rejects.toThrow(PictureImageError);
    await expect(processPicture(gif, "image/png")).rejects.toThrow(PictureImageError);
    await expect(processPicture(Buffer.from("not an image at all"), "image/jpeg")).rejects.toThrow(PictureImageError);
    await expect(processPicture(Buffer.alloc(PICTURE_MAX_BYTES + 1), "image/png")).rejects.toThrow(PictureImageError);
  });
});

describe("official pictures", () => {
  it("backfill queues products with an https store link and catalog rows; the worker step fetches the exact variant", async () => {
    const p = product();
    product(null); // no link: nothing to fetch
    expect(backfillOfficial(t.db, clock)).toEqual({ queued: 1, dropped: 0 });
    expect(backfillOfficial(t.db, clock)).toEqual({ queued: 0, dropped: 0 }); // idempotent

    const teal = await png("#119999");
    const f = fakeFetcher({ [STORE]: { type: "text/html; charset=utf-8", body: PAGE_HTML }, "https://cdn.example.com/teal.png": { type: "image/png", body: teal } });
    const due = nextDuePicture(t.db, clock)!;
    expect(due.productId).toBe(p.id);
    expect(await fetchOfficialPicture(t.db, due.id, deps(f))).toBe("ready");
    expect(f.calls).toEqual([STORE, "https://cdn.example.com/teal.png"]);
    const ref = productPictures(t.db, [p.id]).get(p.id)!;
    expect(ref.source).toBe("official");
    expect(hasPictureFiles("official", ref.key)).toBe(true);
    expect(sniffImage(readPictureFile(ref.key, "thumb")!)).toBe("webp");
    expect(nextDuePicture(t.db, clock)).toBeUndefined();
  });

  it("backs off on errors (1 min, 10 min, 1 h, 6 h) and then gives up", async () => {
    const p = product();
    backfillOfficial(t.db, clock);
    const f = fakeFetcher({ [STORE]: new PictureFetchError("shop.example.com answered HTTP 503.") });
    const outcomes: string[] = [];
    for (let i = 0; i <= RETRY_DELAYS_MS.length; i++) {
      const due = nextDuePicture(t.db, clock);
      expect(due, `attempt ${i}`).toBeDefined();
      outcomes.push(await fetchOfficialPicture(t.db, due!.id, deps(f)));
      const row = t.db.select().from(itemPictures).all()[0]!;
      if (i < RETRY_DELAYS_MS.length) {
        expect(row.nextAttemptAt).toBe(clock + RETRY_DELAYS_MS[i]!);
        expect(nextDuePicture(t.db, clock)).toBeUndefined(); // not due before its time
        clock = row.nextAttemptAt!;
      }
    }
    expect(outcomes).toEqual(["retry", "retry", "retry", "retry", "failed"]);
    expect(pictureDetails(t.db, { kind: "product", id: p.id }).official).toMatchObject({ status: "failed" });
    expect(productPictures(t.db, [p.id]).size).toBe(0);
  });

  it("a page without a picture is 'none'; removing the store link drops the official picture", async () => {
    const p = product();
    const f = fakeFetcher({ [STORE]: { type: "text/html", body: "<html><body>Sold out</body></html>" } });
    expect(await findOfficialPicture(t.db, { kind: "product", id: p.id }, deps(f))).toBe("none");
    expect(pictureDetails(t.db, { kind: "product", id: p.id }).official?.status).toBe("none");
    updateProduct(t.db, p.id, { storeUrl: "" });
    expect(backfillOfficial(t.db, clock).dropped).toBe(1);
    expect(t.db.select().from(itemPictures).all()).toEqual([]);
  });

  it("refuses a store image that isn't jpeg/png/webp/avif", async () => {
    const p = product();
    const f = fakeFetcher({ [STORE]: { type: "text/html", body: PAGE_HTML }, "https://cdn.example.com/teal.png": { type: "image/svg+xml", body: "<svg/>" } });
    expect(await findOfficialPicture(t.db, { kind: "product", id: p.id }, deps(f))).toBe("retry");
    expect(productPictures(t.db, [p.id]).size).toBe(0);
  });

  it("Find picture needs a store link", async () => {
    const p = product(null);
    await expect(findOfficialPicture(t.db, { kind: "product", id: p.id }, deps(fakeFetcher({})))).rejects.toThrow(/store link/);
  });

  it("a catalog accessory shows its catalog row's official picture", async () => {
    const seed: AccessoryCatalogSeed[] = [
      {
        ref: "example:pei-plate:256",
        kind: "build_plate",
        brand: "Example",
        line: "PEI Plate",
        variant: "256",
        plateSurface: "textured_pei",
        plateType: "textured_pei",
        nozzleDiameterMm: null,
        nozzleMaterial: null,
        highFlow: false,
        fitsModels: ["P1S"],
        sizeLabel: "256 x 256 mm",
        sourceUrl: "https://plates.example.com/products/pei?variant=5",
        variantRef: "5",
      },
    ];
    seedAccessoryCatalog(t.db, seed, clock);
    const catalogRef = "example:pei-plate:256";
    const a = createAccessories(t.db, { kind: "build_plate", plateType: "textured_pei", catalogRef }, null, clock).created[0]!;
    const page = `<meta property="og:image" content="https://cdn.example.com/pei.png">`;
    const f = fakeFetcher({ "https://plates.example.com/products/pei?variant=5": { type: "text/html", body: page }, "https://cdn.example.com/pei.png": { type: "image/png", body: await png("#AA8844") } });
    expect(await findOfficialPicture(t.db, { kind: "accessory", id: a.id }, deps(f))).toBe("ready");
    expect(accessoryPictures(t.db, [{ id: a.id, catalogRef }]).get(a.id)?.source).toBe("official");
    // A hand-entered plate has no official picture.
    const plain = createAccessories(t.db, { kind: "build_plate", plateType: "smooth_pei" }, null, clock).created[0]!;
    expect(accessoryPictures(t.db, [{ id: plain.id, catalogRef: null }]).has(plain.id)).toBe(false);
  });
});

describe("own pictures", () => {
  it("an upload wins over the official picture; removing it brings the official one back", async () => {
    const p = product();
    const f = fakeFetcher({ [STORE]: { type: "text/html", body: PAGE_HTML }, "https://cdn.example.com/teal.png": { type: "image/png", body: await png("#119999") } });
    await findOfficialPicture(t.db, { kind: "product", id: p.id }, deps(f));
    const own = await setOwnPictureUpload(t.db, { kind: "product", id: p.id }, await png("#FF0000", 200, 200), "image/png", 7, clock);
    expect(productPictures(t.db, [p.id]).get(p.id)).toEqual(own);
    const details = pictureDetails(t.db, { kind: "product", id: p.id });
    expect(details.shown?.source).toBe("own");
    expect(details.own).toMatchObject({ ownKind: "upload" });
    // Replacing the photo releases the old file.
    const second = await setOwnPictureUpload(t.db, { kind: "product", id: p.id }, await png("#00FF00", 200, 200), "image/png", null, clock);
    expect(hasPictureFiles("own", own.key)).toBe(false);
    expect(removeOwnPicture(t.db, { kind: "product", id: p.id })).toBe(true);
    expect(hasPictureFiles("own", second.key)).toBe(false);
    expect(productPictures(t.db, [p.id]).get(p.id)?.source).toBe("official");
  });

  it("a pasted link: a direct image or a page's picture, https and public hosts only", async () => {
    const p = product(null);
    const f = fakeFetcher({ "https://img.example.com/mine.jpg": { type: "image/png", body: await png("#123456") } });
    const ref = await setOwnPictureLink(t.db, { kind: "product", id: p.id }, " https://img.example.com/mine.jpg ", null, deps(f));
    expect(ref.source).toBe("own");
    expect(pictureDetails(t.db, { kind: "product", id: p.id }).own).toMatchObject({ ownKind: "link" });
    for (const bad of ["http://img.example.com/a.jpg", "https://localhost/a.jpg", "https://192.168.1.2/a.jpg", "javascript:alert(1)"]) {
      await expect(setOwnPictureLink(t.db, { kind: "product", id: p.id }, bad, null, deps(f))).rejects.toThrow();
    }
  });

  it("refuses an unknown item", async () => {
    await expect(setOwnPictureUpload(t.db, { kind: "product", id: 999 }, await png("#000000"), "image/png", null)).rejects.toThrow(/doesn't exist/);
  });
});

describe("after a restore", () => {
  it("drops official rows without files, parks own rows without files, and brings them back with their files", async () => {
    const p = product();
    const f = fakeFetcher({ [STORE]: { type: "text/html", body: PAGE_HTML }, "https://cdn.example.com/teal.png": { type: "image/png", body: await png("#119999") } });
    await findOfficialPicture(t.db, { kind: "product", id: p.id }, deps(f));
    const own = await setOwnPictureUpload(t.db, { kind: "product", id: p.id }, await png("#FF0000"), "image/png", null, clock);
    const saved = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-pictures-saved-"));
    fs.cpSync(path.join(root, "own"), saved, { recursive: true });
    fs.rmSync(root, { recursive: true, force: true }); // a new server: no image files

    expect(reconcilePictureFiles(t.db, clock)).toEqual({ dropped: 1, missing: 1, back: 0 });
    expect(productPictures(t.db, [p.id]).size).toBe(0); // the drawing shows
    expect(backfillOfficial(t.db, clock).queued).toBe(1); // the official one is fetched again

    fs.cpSync(saved, path.join(root, "own"), { recursive: true }); // the photos archive is restored
    fs.rmSync(saved, { recursive: true, force: true });
    expect(reconcilePictureFiles(t.db, clock)).toEqual({ dropped: 0, missing: 0, back: 1 });
    expect(productPictures(t.db, [p.id]).get(p.id)?.key).toBe(own.key);
  });
});

describe("worker switch", () => {
  it("SPOOLROOM_IMAGES_AUTO=0 turns the background fetching off", async () => {
    const { picturesAutoEnabled } = await import("../worker");
    expect(picturesAutoEnabled({ SPOOLROOM_IMAGES_AUTO: "0" })).toBe(false);
    expect(picturesAutoEnabled({})).toBe(true);
    expect(picturesAutoEnabled({ SPOOLROOM_IMAGES_AUTO: "1" })).toBe(true);
  });
});
