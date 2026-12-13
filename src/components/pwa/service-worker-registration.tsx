"use client";

import { SerwistProvider } from "@serwist/turbopack/react";
import type { ReactNode } from "react";

/**
 * Registers /sw.js (built by `serwist build` after `next build`, see
 * serwist.config.mjs) in production only. Dev never registers a worker, so
 * stale caches can't mask code changes.
 *
 * reloadOnOnline is off: a forced reload when the connection returns would
 * throw away an in-progress scan or form.
 */
export function ServiceWorkerRegistration({ children }: { children: ReactNode }) {
  return (
    <SerwistProvider
      swUrl="/sw.js"
      disable={process.env.NODE_ENV !== "production"}
      reloadOnOnline={false}
      options={{ scope: "/", type: "classic", updateViaCache: "none" }}
    >
      {children}
    </SerwistProvider>
  );
}
