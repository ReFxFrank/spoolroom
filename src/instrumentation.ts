export async function register() {
  // Node runtime only: config checks and migrations run once per server start.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // Production servers refuse to start with an APP_URL / WEBAUTHN_RP_ID that would break passkeys,
  // cookies or the Origin check. Skipped during `next build` (the build has no runtime env).
  if (process.env.NODE_ENV === "production" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { assertProductionConfig } = await import("./lib/auth/startup-check");
    assertProductionConfig(process.env);
  }

  const { getDb } = await import("./db/client");
  const { runMigrations } = await import("./db/migrate");
  runMigrations(getDb());

  // Catalog cache: refresh in the background ~30 s after start when it is missing or a week old.
  // Never blocks startup; skipped during `next build` and with SPOOLROOM_CATALOG_AUTO=0.
  if (process.env.NEXT_PHASE !== "phase-production-build") {
    try {
      const { scheduleAutoRefresh } = await import("./lib/catalog/refresh");
      scheduleAutoRefresh();
    } catch (e) {
      console.error(`[catalog] automatic refresh not scheduled: ${e instanceof Error ? e.message : "unknown error"}`);
    }

    // Build plate / hotend catalog seed (idempotent), then the picture worker: official store
    // pictures fetched one at a time in the background. Never blocks startup or a request;
    // SPOOLROOM_IMAGES_AUTO=0 turns the worker off (vitest and CI).
    try {
      // Bambu filament without a store link gets its US store page (blank links only, never one
      // someone set); the worker's first backfill then queues their official pictures.
      const { fillBambuStoreLinks } = await import("./lib/catalog/store-links");
      const { changed } = fillBambuStoreLinks(getDb());
      if (changed.length) console.log(`[pictures] filled ${changed.length} Bambu store link(s)`);
    } catch (e) {
      console.error(`[pictures] store links not filled: ${e instanceof Error ? e.message : "unknown error"}`);
    }
    try {
      const { ensureAccessoryCatalog } = await import("./lib/accessories/catalog");
      ensureAccessoryCatalog(getDb());
      const { reconcilePictureFiles } = await import("./lib/pictures/service");
      reconcilePictureFiles(getDb());
      const { startPictureWorker } = await import("./lib/pictures/worker");
      startPictureWorker({ getDb });
    } catch (e) {
      console.error(`[pictures] not started: ${e instanceof Error ? e.message : "unknown error"}`);
    }

    // Sale alerts for staples: each watched staple's store page read once a day, one product per
    // tick, through the pictures' guarded fetcher and queue. Never blocks startup or a request;
    // SPOOLROOM_SALE_AUTO=0 turns it off (vitest, CI, the e2e server).
    try {
      const { startSaleWorker } = await import("./lib/sale-watch/worker");
      startSaleWorker({ getDb });
    } catch (e) {
      console.error(`[sale-watch] not started: ${e instanceof Error ? e.message : "unknown error"}`);
    }

    // English titles for print names in other languages: a few a minute in the background, through the
    // label photo key and monthly cap. Never blocks startup or a request; SPOOLROOM_TRANSLATE_AUTO=0
    // turns it off (vitest, CI).
    try {
      const { startTranslateWorker } = await import("./lib/translate/worker");
      startTranslateWorker({ getDb });
    } catch (e) {
      console.error(`[translate] not started: ${e instanceof Error ? e.message : "unknown error"}`);
    }

    // Alerts and the shopping list (Phase 6): evaluated a few seconds after start, once a minute and
    // after printer sync changes; push / Discord delivery runs off the request path. Never throws.
    try {
      const { startAlertsRunner } = await import("./lib/alerts/runner");
      startAlertsRunner({ getDb });
    } catch (e) {
      console.error(`[alerts] runner not started: ${e instanceof Error ? e.message : "unknown error"}`);
    }

    // Printer sync (Bambu Cloud, read-only): one MQTT connection opened in the background after
    // the migrations. Never blocks startup or crashes the server; SPOOLROOM_PRINTER_SYNC=0 turns
    // it off (vitest and CI). Without a connected account or SPOOLROOM_SECRETS_KEY it stays idle.
    if (process.env.SPOOLROOM_PRINTER_SYNC !== "0") {
      try {
        // The domain (tray claims, slot moves, per-print grams) listens to every report; registered
        // before the worker starts so no report is missed.
        const { registerPrinterSyncDomain } = await import("./lib/printer-sync/domain");
        registerPrinterSyncDomain({ getDb });
        const { startPrinterSync } = await import("./lib/printer-sync/worker");
        startPrinterSync();
      } catch (e) {
        console.error(`[printer-sync] not started: ${e instanceof Error ? e.message : "unknown error"}`);
      }
    }
  }
}
