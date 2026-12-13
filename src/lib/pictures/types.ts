/**
 * Picture shapes shared by the server and the UI (pure, client-safe).
 */
import type { PictureOwnKind, PictureSource, PictureStatus } from "@/db/schema/pictures";

export type PictureSubject = { kind: "product"; id: number } | { kind: "accessory"; id: number } | { kind: "catalog"; ref: string };

/** A cached picture to show: served at /api/pictures/<key>/<thumb|view>. */
export interface PictureRef {
  key: string;
  source: PictureSource;
  width: number | null;
  height: number | null;
}

export interface PictureSlotState {
  status: PictureStatus;
  ownKind: PictureOwnKind | null;
  pageUrl: string | null;
  lastError: string | null;
  attempts: number;
  hasFile: boolean;
}

/** Everything a detail page needs for the picture and its controls. */
export interface PictureDetails {
  shown: PictureRef | null;
  own: PictureSlotState | null;
  official: PictureSlotState | null;
  /** The page an official picture would come from (store URL / catalog source), if any. */
  officialPage: string | null;
}

export const PICTURE_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;

export function pictureUrl(key: string, size: "thumb" | "view"): string {
  return `/api/pictures/${key}/${size}`;
}

/** Subject as form fields / route fields. */
export function subjectFields(s: PictureSubject): { subjectKind: string; subjectId: string } {
  return { subjectKind: s.kind, subjectId: s.kind === "catalog" ? s.ref : String(s.id) };
}

/** Parses subject form fields (anything malformed is null). */
export function parseSubject(kind: unknown, id: unknown): PictureSubject | null {
  if (kind === "catalog") {
    return typeof id === "string" && /^[a-z0-9:.-]{3,160}$/.test(id) ? { kind: "catalog", ref: id } : null;
  }
  if (kind !== "product" && kind !== "accessory") return null;
  const n = typeof id === "number" ? id : typeof id === "string" && /^\d{1,9}$/.test(id.trim()) ? Number(id.trim()) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? { kind, id: n } : null;
}
