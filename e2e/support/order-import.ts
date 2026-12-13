import fs from "node:fs";
import path from "node:path";
import { ORDER_FAKE_DIR, ORDER_IMPORT_FIXTURE_DIR } from "../env.mjs";

// Helpers for the Phase 6 order import spec.
//
// The e2e server reads orders with the fake reader (SPOOLROOM_ORDER_PARSE_FAKE=ORDER_FAKE_DIR, set
// by e2e/start-server.mjs). It answers from <dir>/<sha256 of the document>.json, else
// <dir>/default.json; specs pick the next answer by copying a canned file over default.json (read
// on every call, so the swap applies at once). Everything in e2e/fixtures/order-import is fictional.

/** The canned answers in e2e/fixtures/order-import. */
export type OrderAnswer = "bambu-us-order" | "third-party-order" | "not-an-order" | "refusal";

/** Makes `answer` what the fake reader returns for the next reads. */
export function setOrderAnswer(answer: OrderAnswer): void {
  const from = path.join(ORDER_IMPORT_FIXTURE_DIR, `${answer}.json`);
  if (!fs.existsSync(ORDER_FAKE_DIR)) {
    throw new Error(`${ORDER_FAKE_DIR} is missing: is the e2e server running from e2e/start-server.mjs?`);
  }
  // Write then rename, so a read never sees a half-written file.
  const tmp = path.join(ORDER_FAKE_DIR, `default.json.${process.pid}.tmp`);
  fs.copyFileSync(from, tmp);
  fs.renameSync(tmp, path.join(ORDER_FAKE_DIR, "default.json"));
}

/** The pasted confirmation email (fictional customer and address) for a canned answer. */
export function orderEmail(name: "bambu-us-order" | "third-party-order"): string {
  return fs.readFileSync(path.join(ORDER_IMPORT_FIXTURE_DIR, `${name}.txt`), "utf8");
}
