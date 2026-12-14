import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src"), "server-only": path.resolve(import.meta.dirname, "test/server-only-stub.ts") } },
  test: {
    environment: "node",
    // No automatic catalog refresh (network) from anything a test imports.
    // No printer sync worker (Bambu Cloud) either: tests use their own aedes broker and mocked fetch.
    env: { SPOOLROOM_CATALOG_AUTO: "0", SPOOLROOM_PRINTER_SYNC: "0", SPOOLROOM_IMAGES_AUTO: "0", SPOOLROOM_SALE_AUTO: "0", SPOOLROOM_TRANSLATE_AUTO: "0" },
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    pool: "forks",
  },
});
