"use client";

import { useEffect, useRef } from "react";

/**
 * A link to a section ("/settings#settings-drying") arrives before the sections have streamed in,
 * so the browser finds nothing to scroll to. This lands there once they have.
 */
export function HashLanding() {
  const landed = useRef(false);
  useEffect(() => {
    if (landed.current) return;
    landed.current = true;
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);
  return null;
}
