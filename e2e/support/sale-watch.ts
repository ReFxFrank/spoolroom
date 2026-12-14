import fs from "node:fs";
import path from "node:path";
import { SALE_FIXTURE_DIR, SALE_FIXTURE_SRC } from "../env.mjs";

// Helpers for the sale alerts spec. The e2e server reads store pages from SALE_FIXTURE_DIR
// (SPOOLROOM_SALE_FIXTURES, set by e2e/start-server.mjs), a copy of e2e/fixtures/sale-watch made at
// start. The fixture fetcher reads the files on every request and the price watch keeps no page
// cache in fixture mode, so a swapped file applies to the next "Check now". Everything is fictional.

/** The teal product's Shopify JSON: the committed price (24.99) or the drop (19.99). */
export function setTealPrice(which: "regular" | "drop"): void {
  if (!fs.existsSync(SALE_FIXTURE_DIR)) throw new Error(`${SALE_FIXTURE_DIR} is missing: is the e2e server running from e2e/start-server.mjs?`);
  const from = path.join(SALE_FIXTURE_SRC, which === "drop" ? "sale-teal-drop.js.json" : "sale-teal.js.json");
  // Write then rename, so a read never sees a half-written file.
  const tmp = path.join(SALE_FIXTURE_DIR, `sale-teal.js.json.${process.pid}.tmp`);
  fs.copyFileSync(from, tmp);
  fs.renameSync(tmp, path.join(SALE_FIXTURE_DIR, "sale-teal.js.json"));
}

/** Store links the fixture map answers (see e2e/fixtures/sale-watch/map.json). */
export const SALE_LINKS = {
  teal: "https://store.fixture.test/products/sale-teal?variant=7001",
  grey: "https://plain.fixture.test/filament/sale-grey",
  busy: "https://busy.fixture.test/products/sale-ember",
} as const;
