/**
 * The body of POST /api/backup/restore, separated from Next so it can be tested with a plain
 * Request. Origin and session checks happen in the route before this runs.
 *
 * Steps: cap the upload while streaming it (never buffer more than MAX_RESTORE_BYTES), parse the
 * multipart form, require confirm === "RESTORE", JSON.parse + parseBackup, snapshot the database
 * file with VACUUM INTO, then restore in one transaction.
 */
import "server-only";
import path from "node:path";
import { backupCounts, parseBackup, restoreBackup, snapshotDatabaseFile, type BackupCounts } from "./backup";
import type { Db } from "./db";
import { isInventoryError, logUnexpectedError } from "./errors";
import { reconcilePictureFiles } from "@/lib/pictures/service";

export const MAX_RESTORE_BYTES = 25 * 1024 * 1024;
/** Multipart framing and the confirm field on top of the file itself. */
const MULTIPART_OVERHEAD = 64 * 1024;
export const RESTORE_CONFIRM_WORD = "RESTORE";

export type RestoreResult =
  | { status: 200; body: { ok: true; counts: BackupCounts; snapshot: string } }
  | { status: 400 | 413 | 415 | 500; body: { error: string } };

const TOO_LARGE = `That file is larger than ${MAX_RESTORE_BYTES / 1024 / 1024} MB.`;

/** Reads a request body, returning null as soon as it exceeds maxBytes. */
export async function readBodyCapped(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export async function processRestoreUpload(
  request: Request,
  db: Db,
  opts: { snapshotDir?: string; log?: (message: string) => void } = {},
): Promise<RestoreResult> {
  const log = opts.log ?? ((m: string) => console.info(m));
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    return { status: 415, body: { error: "Upload the backup file with the restore form." } };
  }
  const raw = await readBodyCapped(request, MAX_RESTORE_BYTES + MULTIPART_OVERHEAD);
  if (!raw) return { status: 413, body: { error: TOO_LARGE } };

  let form: FormData;
  try {
    form = await new Response(raw as BodyInit, { headers: { "content-type": contentType } }).formData();
  } catch {
    return { status: 400, body: { error: "The upload couldn't be read. Try choosing the file again." } };
  }
  if (form.get("confirm") !== RESTORE_CONFIRM_WORD) {
    return { status: 400, body: { error: `Type ${RESTORE_CONFIRM_WORD} to confirm. Restoring replaces all inventory data.` } };
  }
  const file = form.get("file");
  if (!file || typeof file === "string") return { status: 400, body: { error: "Choose a backup file." } };
  if (file.size > MAX_RESTORE_BYTES) return { status: 413, body: { error: TOO_LARGE } };
  if (file.size === 0) return { status: 400, body: { error: "That file is empty." } };

  let json: unknown;
  try {
    json = JSON.parse(await file.text());
  } catch {
    return { status: 400, body: { error: "That file isn't valid JSON, so it isn't a SPOOLROOM backup." } };
  }

  try {
    const backup = parseBackup(json);
    const snapshot = snapshotDatabaseFile(db, opts.snapshotDir);
    const counts = restoreBackup(db, backup);
    // Picture rows came back without their files (those live in the photos archive): show the
    // drawing until they are back, and let the backfill fetch official pictures again.
    try {
      reconcilePictureFiles(db);
    } catch (e) {
      logUnexpectedError("pictures", e);
    }
    log(
      `[backup] restored (snapshot ${path.basename(snapshot)}): ${Object.entries(backupCounts(backup))
        .map(([t, n]) => `${t}=${n}`)
        .join(" ")}`,
    );
    return { status: 200, body: { ok: true, counts, snapshot: path.basename(snapshot) } };
  } catch (e) {
    if (isInventoryError(e)) return { status: 400, body: { error: e.message } };
    logUnexpectedError("backup", e);
    return { status: 500, body: { error: "The restore failed and nothing was changed. Check the server logs." } };
  }
}
