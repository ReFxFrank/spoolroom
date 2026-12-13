"use client";

import { useEffect, useRef } from "react";
import { useToast } from "@/components/ui/toast";

/**
 * Shows one toast for a `?saved=…` flag set by a redirecting Server Action, then removes the
 * flag from the address bar so a reload or a shared link doesn't repeat it.
 *
 *   <Flash message={sp.saved === "created" ? "Product added" : null} />
 */
export function Flash({ message, param = "saved" }: { message: string | null; param?: string }) {
  const { toast } = useToast();
  const shown = useRef<string | null>(null);

  useEffect(() => {
    if (!message || shown.current === message) return;
    shown.current = message;
    toast(message);
    const url = new URL(window.location.href);
    if (url.searchParams.has(param)) {
      url.searchParams.delete(param);
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }, [message, param, toast]);

  return null;
}
