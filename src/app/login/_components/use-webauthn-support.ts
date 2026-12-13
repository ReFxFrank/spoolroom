"use client";

import { useSyncExternalStore } from "react";
import { browserSupportsWebAuthn } from "@/lib/auth/browser";

const subscribe = () => () => {};

/**
 * Whether this browser can do WebAuthn at all. The server snapshot assumes yes, so the passkey
 * button is always rendered and only switches to its unsupported state after hydration.
 */
export function useWebAuthnSupport(): boolean {
  return useSyncExternalStore(subscribe, browserSupportsWebAuthn, () => true);
}
