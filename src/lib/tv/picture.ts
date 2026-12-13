/**
 * Slot pictures for the TV (server-only): the cached thumb (src/lib/pictures, 256 px WebP)
 * re-encoded once as a baseline JPEG, because Roku's Poster node documents JPEG and PNG while WebP
 * decoding depends on the Roku OS version. The JPEG is flattened on the tile's color (#1E1E22, the
 * channel's `raised`) so transparent product shots don't turn black, and cached at
 * <images dir>/tv/<key>.jpg: keys are content hashes, so a cached JPEG never goes stale. The folder
 * is a cache (not backed up; deleting it only costs a re-encode).
 */
import "server-only";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { imagesDir, isFileKey, readPictureFile } from "@/lib/pictures/files";

export const TV_PICTURE_BACKGROUND = "#1E1E22";

export function tvPictureCachePath(key: string, root = imagesDir()): string {
  if (!isFileKey(key)) throw new Error("bad picture key");
  return path.join(root, "tv", `${key}.jpg`);
}

/** The JPEG for a picture key, from the cache or made from its thumb now; null when the thumb is missing. */
export async function tvPictureJpeg(key: string, root = imagesDir()): Promise<Buffer | null> {
  if (!isFileKey(key)) return null;
  const file = tvPictureCachePath(key, root);
  try {
    return fs.readFileSync(file);
  } catch {
    // not cached yet
  }
  const thumb = readPictureFile(key, "thumb", root);
  if (!thumb) return null;
  const jpeg = await sharp(thumb, { failOn: "error", animated: false }).flatten({ background: TV_PICTURE_BACKGROUND }).jpeg({ quality: 85, progressive: false }).toBuffer();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, jpeg, { mode: 0o640 });
    fs.renameSync(tmp, file);
  } catch {
    // A read-only or full disk only costs a re-encode next time.
  }
  return jpeg;
}
