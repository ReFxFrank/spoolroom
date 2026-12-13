/**
 * Server-side checks of an uploaded label photo: a File of an accepted type, within the size
 * limit, whose first bytes really are that type. The bytes stay in memory only: never written to
 * disk or the database, never logged.
 */
import "server-only";
import { LABEL_PHOTO_MAX_BYTES, LABEL_PHOTO_MIME_TYPES, type LabelPhotoMimeType } from "./types";

export type ImageCheck =
  | { ok: true; mediaType: LabelPhotoMimeType; bytes: Buffer }
  | { ok: false; code: "too_large" | "bad_image"; message: string };

const BAD_IMAGE = "That file isn't a photo SPOOLROOM can read. Use a JPEG, PNG or WebP image.";
const TOO_LARGE = `That photo is too large (the limit is ${LABEL_PHOTO_MAX_BYTES / (1024 * 1024)} MB). Try again; the app shrinks photos before sending.`;

/** The image type the first bytes say, or null. */
export function sniffImageType(bytes: Uint8Array): LabelPhotoMimeType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= 8 && png.every((b, i) => bytes[i] === b)) return "image/png";
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

function isMime(v: string): v is LabelPhotoMimeType {
  return (LABEL_PHOTO_MIME_TYPES as readonly string[]).includes(v);
}

/** Validates FormData field "image". */
export async function readLabelImage(value: FormDataEntryValue | null | undefined): Promise<ImageCheck> {
  if (!value || typeof value === "string" || typeof (value as Blob).arrayBuffer !== "function") {
    return { ok: false, code: "bad_image", message: "Take or choose a photo first." };
  }
  const file = value as Blob;
  if (file.size > LABEL_PHOTO_MAX_BYTES) return { ok: false, code: "too_large", message: TOO_LARGE };
  if (file.size === 0) return { ok: false, code: "bad_image", message: BAD_IMAGE };
  const declared = (file.type || "").toLowerCase().split(";")[0].trim();
  if (!isMime(declared)) return { ok: false, code: "bad_image", message: BAD_IMAGE };
  const bytes = Buffer.from(await file.arrayBuffer());
  // The size can't be trusted until the bytes are read.
  if (bytes.length > LABEL_PHOTO_MAX_BYTES) return { ok: false, code: "too_large", message: TOO_LARGE };
  const sniffed = sniffImageType(bytes);
  if (!sniffed || sniffed !== declared) return { ok: false, code: "bad_image", message: BAD_IMAGE };
  return { ok: true, mediaType: sniffed, bytes };
}
