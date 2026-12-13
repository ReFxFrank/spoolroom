/**
 * Picture bytes in, two small WebP files out (server-only).
 *
 * sharp (libvips) does the work. It is already in the dependency graph as Next's own image
 * optimizer dependency, ships prebuilt binaries for linux-x64 glibc (the Docker image's Debian
 * bookworm base), and needs no build step; it is a direct dependency now and copied into the
 * standalone output like the other native modules (ops/docker/copy-native-modules.mjs).
 *
 * Only JPEG, PNG, WebP and AVIF are accepted, checked by content type and again by the file's own
 * magic bytes (an SVG, GIF, HTML page or anything else is refused). Input is capped by bytes
 * (5 MB) and pixels (40 MP). EXIF orientation is applied, every bit of metadata (EXIF, GPS, ICC
 * names) is dropped, and the output is re-encoded, so nothing from the source file is served as is.
 */
import "server-only";

export const PICTURE_MAX_BYTES = 5 * 1024 * 1024;
export const PICTURE_MAX_PIXELS = 40_000_000;
export const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"] as const;
export const THUMB_EDGE_PX = 256;
export const VIEW_EDGE_PX = 1200;

export type ImageFormat = "jpeg" | "png" | "webp" | "avif";

export class PictureImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PictureImageError";
  }
}

/** The format named by the file's first bytes, or null. */
export function sniffImage(buf: Buffer): ImageFormat | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length >= 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (buf.length >= 12 && buf.toString("latin1", 4, 8) === "ftyp") {
    const brand = buf.toString("latin1", 8, 12);
    if (brand === "avif" || brand === "avis") return "avif";
  }
  return null;
}

/** True when a content type is on the allowlist (parameters ignored). */
export function isAllowedImageType(contentType: string | null | undefined): boolean {
  const t = (contentType ?? "").split(";")[0].trim().toLowerCase();
  return (ALLOWED_IMAGE_TYPES as readonly string[]).includes(t);
}

export interface ProcessedPicture {
  thumb: Buffer;
  view: Buffer;
  /** Size of the view file. */
  width: number;
  height: number;
}

/**
 * Validates and re-encodes a picture. `contentType` is what the server or the browser said; null
 * skips that check (the magic bytes are always checked).
 */
export async function processPicture(buf: Buffer, contentType: string | null): Promise<ProcessedPicture> {
  if (buf.length === 0) throw new PictureImageError("The picture is empty.");
  if (buf.length > PICTURE_MAX_BYTES) throw new PictureImageError("The picture is larger than 5 MB.");
  if (contentType !== null && !isAllowedImageType(contentType)) {
    throw new PictureImageError("Only JPEG, PNG, WebP or AVIF pictures can be used.");
  }
  const format = sniffImage(buf);
  if (!format) throw new PictureImageError("That file isn't a JPEG, PNG, WebP or AVIF picture.");
  // Loaded on first use: pages that only show pictures never depend on the native addon.
  const { default: sharp } = await import("sharp");
  try {
    const base = () => sharp(buf, { limitInputPixels: PICTURE_MAX_PIXELS, failOn: "error", animated: false }).rotate();
    const meta = await sharp(buf, { limitInputPixels: PICTURE_MAX_PIXELS }).metadata();
    const expected = format === "avif" ? "heif" : format;
    if (meta.format !== expected) throw new PictureImageError("That file isn't a JPEG, PNG, WebP or AVIF picture.");
    const view = await base()
      .resize({ width: VIEW_EDGE_PX, height: VIEW_EDGE_PX, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82, effort: 4 })
      .toBuffer({ resolveWithObject: true });
    const thumb = await base()
      .resize({ width: THUMB_EDGE_PX, height: THUMB_EDGE_PX, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 78, effort: 4 })
      .toBuffer();
    return { thumb, view: view.data, width: view.info.width, height: view.info.height };
  } catch (e) {
    if (e instanceof PictureImageError) throw e;
    const msg = e instanceof Error ? e.message : "";
    if (/pixel limit/i.test(msg)) throw new PictureImageError("The picture has too many pixels (over 40 megapixels).");
    throw new PictureImageError("The picture couldn't be read. It may be damaged.");
  }
}
