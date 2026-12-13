import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // mqtt: the printer sync worker's MQTT client (Node streams/TLS), loaded as a real package.
  // sharp: re-encodes item pictures (src/lib/pictures/image.ts); native libvips per platform.
  serverExternalPackages: ["better-sqlite3", "@node-rs/argon2", "mqtt", "sharp"],
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  // The fictional catalog fixtures are e2e/test data and must never ship in .next/standalone (or
  // the image). e2e reads them from the repo folder (SPOOLROOM_CATALOG_FIXTURES, set to an absolute
  // repo path by e2e/start-server.mjs). The fixture reader's fs calls carry turbopackIgnore
  // (src/lib/catalog/sources/index.ts), which keeps them out of every trace, including the
  // instrumentation trace that these excludes don't reach; the excludes guard the route traces
  // ("**" = every route) should another runtime file read be added.
  outputFileTracingExcludes: {
    "**": ["./e2e/fixtures/**/*", "./src/lib/catalog/sources/__fixtures__/**/*", "./src/lib/pictures/__fixtures__/**/*"],
  },
  experimental: {
    // The production container's root filesystem is read-only: keep ISR/prerender revalidation
    // output in memory instead of attempting (and warning about) writes under .next/server.
    // This also turns off the image optimizer's disk cache (it would live in the tmpfs anyway).
    isrFlushToDisk: false,
    // src/proxy.ts runs on every request, and Next buffers a proxied body only up to this size
    // (default 10 MB), silently cutting off the rest. A backup restore upload may be 25 MB (plus
    // multipart overhead; see src/lib/inventory/restore-upload.ts). Caddy allows 30 MB.
    proxyClientMaxBodySize: "26mb",
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
