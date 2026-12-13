"use client";

import { useLinkStatus } from "next/link";

/**
 * Put inside a <Link>: a small pulsing dot while that link's page loads, so a tap on a filter chip
 * answers at once even when a long list takes a moment to arrive (Phase 7). Decorative; the
 * page's own aria-live result count announces the outcome.
 */
export function LinkPending() {
  const { pending } = useLinkStatus();
  return <span aria-hidden="true" className="link-pending" data-pending={pending || undefined} />;
}
