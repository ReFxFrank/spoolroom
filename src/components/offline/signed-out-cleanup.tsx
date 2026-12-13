"use client";

import { useEffect } from "react";
import { clearSignedOutReadData } from "@/lib/offline/engine";

/**
 * On the sign-in page: drops the offline reading data (cached signed-in pages and the spool
 * snapshot) of whoever was signed in here before, for a session that ended without the Sign out
 * button (expired or revoked). The queue of unsynced changes stays: it syncs after the same person
 * signs in again, and never under anyone else (the server checks who made each change).
 */
export function SignedOutCleanup() {
  useEffect(() => {
    void clearSignedOutReadData();
  }, []);
  return null;
}
