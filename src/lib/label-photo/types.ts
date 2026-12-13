// Phase 4 label photo contract. Pure types and constants, safe on the client and the server.
//
// Flow: the client downscales a photo (long edge <= LABEL_PHOTO_MAX_EDGE_PX, JPEG) and posts it as
// multipart field "image" to POST /api/label-photo (src/app/api/label-photo/route.ts). The server
// re-validates it, reads the label with Claude (or the e2e fake), matches the fields against
// The owner's products and the catalog, and returns a LabelReadResult. Nothing is saved: the UI shows
// every field editable with its confidence and the owner confirms before anything is written.

import type { CatalogPick } from "@/lib/catalog/types";

/** Client downscale target: long edge in px (Claude's recommended maximum). */
export const LABEL_PHOTO_MAX_EDGE_PX = 1568;
/** Client JPEG quality for the downscaled upload. */
export const LABEL_PHOTO_JPEG_QUALITY = 0.85;
/** Largest upload the server accepts, in bytes (4 MB). */
export const LABEL_PHOTO_MAX_BYTES = 4 * 1024 * 1024;
/** Image types the server accepts (the client sends JPEG). */
export const LABEL_PHOTO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type LabelPhotoMimeType = (typeof LABEL_PHOTO_MIME_TYPES)[number];
/** Most candidates returned per read. */
export const LABEL_PHOTO_MAX_CANDIDATES = 8;
/** Label reads allowed per rolling hour (one at a time). */
export const LABEL_PHOTO_HOURLY_LIMIT = 20;

/** One field read from the label: the printed value (null = not visible) and Claude's confidence 0..1. */
export interface LabelField<T extends string | number = string | number> {
  value: T | null;
  /** 0..1; always 0 when value is null. */
  confidence: number;
}

/** Everything the label read returns, field by field. */
export interface LabelFields {
  /** Brand as printed ("Bambu Lab", "Polymaker"). */
  brand: LabelField<string>;
  /** Product line ("PLA Basic", "PolyTerra PLA"). */
  line: LabelField<string>;
  /** Base material ("PLA", "PETG", "PLA+"). */
  material: LabelField<string>;
  colorName: LabelField<string>;
  /** Maker's own color/article code as printed (Bambu: 5 digits, e.g. "10100"). */
  makerCode: LabelField<string>;
  /** A hex color PRINTED on the label ("#RRGGBB", uppercase), never sampled from the photo. */
  hexOnLabel: LabelField<string>;
  /** Net filament weight in grams (1 kg -> 1000). */
  netWeightG: LabelField<number>;
  /** Filament diameter in mm (1.75, 2.85). */
  diameterMm: LabelField<number>;
  /** "spool" or "refill" (no spool) when the label says so. */
  format: LabelField<"spool" | "refill">;
  /** Barcode digits printed under the bars, only when fully legible (8 to 14 digits). */
  barcode: LabelField<string>;
}
export type LabelFieldName = keyof LabelFields;

/** The order the UI shows the fields in. */
export const LABEL_FIELD_NAMES = [
  "brand",
  "line",
  "material",
  "colorName",
  "makerCode",
  "hexOnLabel",
  "netWeightG",
  "diameterMm",
  "format",
  "barcode",
] as const satisfies readonly LabelFieldName[];

/** A product or catalog color the label may be, with why it was suggested. */
export type LabelCandidate = CatalogPick & {
  /** Short, human reason: "Color code 10100 matches", "Brand, line and color match". */
  matchReason: string;
};

/** What a successful read returns. Nothing has been saved. */
export interface LabelReadResult {
  fields: LabelFields;
  /** Best first, at most LABEL_PHOTO_MAX_CANDIDATES. Empty when nothing matched. */
  candidates: LabelCandidate[];
  /** The model that answered (a server-side fallback model may differ from the requested one). */
  model: string;
  /** Estimated cost of this read in US cents (fractional). */
  estCostCents: number;
}

export type LabelPhotoErrorCode =
  | "not_configured"
  | "disabled"
  | "over_cap"
  | "too_large"
  | "bad_image"
  | "refused"
  | "unreadable"
  /** The answer hit max_tokens before it finished: the same photo may work on a second try. */
  | "cut_off"
  /** Anthropic's rate limit, or a read still running: retry shortly. */
  | "rate_limited"
  /** LABEL_PHOTO_HOURLY_LIMIT reads in the last hour: no retry until the hour has passed. */
  | "hourly_limit"
  | "api_error";

export type ParseLabelPhotoResponse =
  | { ok: true; result: LabelReadResult }
  | { ok: false; code: LabelPhotoErrorCode; message: string };

/** Settings > Label photos and the photo button's state. */
export interface LabelPhotoStatus {
  /** An API key is set on the server (or the e2e fake is active). */
  configured: boolean;
  enabled: boolean;
  /** Monthly cap in US cents. */
  capCents: number;
  /** Month-to-date estimated spend in US cents (fractional). */
  spentCents: number;
  /** Claude calls this month (cap refusals not counted). */
  calls: number;
  /** Epoch ms when the month resets (the 1st of next month, 00:00 UTC). */
  resetsAt: number;
  /** A friendly description of the most recent read when it failed, else null. */
  lastError: string | null;
}
