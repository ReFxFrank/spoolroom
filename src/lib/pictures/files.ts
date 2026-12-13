/**
 * Picture files on disk (server-only).
 *
 * <images dir>/<official|own>/<file_key>/thumb.webp and view.webp. The images dir is next to the
 * SQLite database (`dirname(DATABASE_PATH)/images`: /data/images in the container, ./data/images in
 * dev), or SPOOLROOM_IMAGES_DIR. file_key is the first 32 hex digits of the source bytes' SHA-256,
 * so the same picture is stored once however many rows use it. "own" holds the owner's uploads and
 * pasted links (the nightly ops backup copies it); "official" holds store pictures, which can always
 * be fetched again (not backed up).
 */
import "server-only";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { PictureSource } from "@/db/schema/pictures";

export const PICTURE_SIZES = ["thumb", "view"] as const;
export type PictureSize = (typeof PICTURE_SIZES)[number];

const KEY = /^[0-9a-f]{32}$/;

export function isFileKey(v: unknown): v is string {
  return typeof v === "string" && KEY.test(v);
}

export function fileKeyFor(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 32);
}

export function imagesDir(env: Record<string, string | undefined> = process.env): string {
  const override = env.SPOOLROOM_IMAGES_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(path.dirname(path.resolve(env.DATABASE_PATH ?? "./data/spoolroom.db")), "images");
}

function keyDir(source: PictureSource, key: string, root = imagesDir()): string {
  if (!isFileKey(key)) throw new Error("bad picture key");
  return path.join(root, source, key);
}

/** Writes both files (atomically: temp file, then rename). Existing identical files are kept. */
export function writePictureFiles(source: PictureSource, key: string, files: { thumb: Buffer; view: Buffer }, root = imagesDir()): void {
  const dir = keyDir(source, key, root);
  fs.mkdirSync(dir, { recursive: true });
  for (const size of PICTURE_SIZES) {
    const final = path.join(dir, `${size}.webp`);
    const tmp = path.join(dir, `.${size}.${randomBytes(6).toString("hex")}.tmp`);
    fs.writeFileSync(tmp, files[size], { mode: 0o640 });
    fs.renameSync(tmp, final);
  }
}

export function hasPictureFiles(source: PictureSource, key: string, root = imagesDir()): boolean {
  try {
    const dir = keyDir(source, key, root);
    return PICTURE_SIZES.every((s) => fs.existsSync(path.join(dir, `${s}.webp`)));
  } catch {
    return false;
  }
}

/** Reads one file: own first, then official. Null when missing. */
export function readPictureFile(key: string, size: PictureSize, root = imagesDir()): Buffer | null {
  if (!isFileKey(key) || !(PICTURE_SIZES as readonly string[]).includes(size)) return null;
  for (const source of ["own", "official"] as const) {
    try {
      return fs.readFileSync(path.join(root, source, key, `${size}.webp`));
    } catch {
      // try the next folder
    }
  }
  return null;
}

/** Copies a key's files between folders (an own link that points at an already cached picture). */
export function copyPictureFiles(from: PictureSource, to: PictureSource, key: string, root = imagesDir()): boolean {
  if (from === to) return hasPictureFiles(to, key, root);
  if (!hasPictureFiles(from, key, root)) return false;
  writePictureFiles(to, key, {
    thumb: fs.readFileSync(path.join(keyDir(from, key, root), "thumb.webp")),
    view: fs.readFileSync(path.join(keyDir(from, key, root), "view.webp")),
  }, root);
  return true;
}

export function deletePictureFiles(source: PictureSource, key: string, root = imagesDir()): void {
  try {
    fs.rmSync(keyDir(source, key, root), { recursive: true, force: true });
  } catch {
    // already gone
  }
}
