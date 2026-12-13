import { expect, test as setup } from "@playwright/test";
import { catalogStatus } from "./support/seed";

// The e2e server starts with SPOOLROOM_CATALOG_FIXTURES=e2e/fixtures/catalog and the automatic
// catalog refresh at a 0 ms delay (e2e/start-server.mjs), so the app imports the fictional catalog
// by itself right after start: the same path production takes ~30 s after a deploy. This waits for
// that import (it also proves the automatic refresh works) before any spec relies on the catalog.

setup("the automatic refresh imports the catalog fixtures", async () => {
  await expect
    .poll(
      () => {
        const { sources } = catalogStatus();
        return sources.map((s) => `${s.source}:${s.importedAt !== null && s.itemCount > 0 ? "imported" : (s.lastError ?? "waiting")}`);
      },
      { message: "every catalog source imported by the startup refresh", timeout: 30_000, intervals: [250, 500, 1_000] },
    )
    .toEqual(["bambustudio:imported", "ofd:imported", "spoolmandb:imported"]);

  const { sources, counts } = catalogStatus();
  for (const s of sources) {
    expect(s.lastError, `${s.source} has no error`).toBeNull();
    expect(s.version, `${s.source} records a fixture version`).toMatch(/^fixture-/);
  }
  expect(counts.items).toBeGreaterThan(0);
  expect(counts.gtins).toBeGreaterThan(0);
  console.log(
    `[catalog] fixtures imported: ${counts.items} colors, ${counts.gtins} barcodes (${sources
      .map((s) => `${s.source} ${s.itemCount}/${s.gtinCount}`)
      .join(", ")})`,
  );
});
