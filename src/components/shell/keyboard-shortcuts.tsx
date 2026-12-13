"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useScan } from "@/components/scanner/scan-provider";
import { unlockAudio } from "@/lib/scanner/feedback";
import { SEARCH_SHORTCUT_ATTR } from "./nav-items";

/**
 * How long a letter shortcut waits for a following key. A keyboard-wedge scanner types its
 * characters at most 50 ms apart and its first key always gets through (the wedge listener only
 * swallows from the second key on), so a code starting with a lowercase "s" or "n" would
 * otherwise open the scanner or the add form on top of its own result.
 */
const LETTER_SHORTCUT_DELAY_MS = 80;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Desktop keyboard shortcuts:
 *   /  focus search    n  new spool    s  scan (opens the scanner overlay in place)
 * Ignored while typing in a field, with modifier keys held, while the scanner
 * overlay is open, or when another handler already consumed the event. "n" and "s"
 * fire after a short wait and are dropped when another key follows at once (the
 * start of a scanner burst).
 */
export function KeyboardShortcuts() {
  const router = useRouter();
  const { openScanner, isOpen } = useScan();

  useEffect(() => {
    let pending: ReturnType<typeof setTimeout> | null = null;
    const cancel = () => {
      if (pending) clearTimeout(pending);
      pending = null;
    };

    const later = (run: () => void) => {
      cancel();
      pending = setTimeout(() => {
        pending = null;
        run();
      }, LETTER_SHORTCUT_DELAY_MS);
    };

    // Capture phase on window: sees every key, even the ones the wedge listener swallows (it
    // stops propagation, which doesn't skip other listeners on the same node).
    const onAnyKey = () => {
      if (pending) cancel();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      // The overlay is a modal dialog; its own keys (Esc, torch) win.
      if (isOpen) return;

      switch (event.key) {
        case "/": {
          const search = document.querySelector<HTMLInputElement>(`[${SEARCH_SHORTCUT_ATTR}]`);
          // The field is hidden below lg; only act when it is actually visible.
          if (search && search.offsetParent !== null) {
            event.preventDefault();
            search.focus();
            search.select();
          }
          break;
        }
        case "n":
          event.preventDefault();
          later(() => router.push("/inventory/new"));
          break;
        case "s":
          event.preventDefault();
          // Unlock audio for the beep inside the key event itself, like a tap; the overlay opens
          // a moment later unless a scanner burst follows.
          unlockAudio();
          later(() => openScanner());
          break;
      }
    };
    window.addEventListener("keydown", onAnyKey, { capture: true });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancel();
      window.removeEventListener("keydown", onAnyKey, { capture: true });
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [router, openScanner, isOpen]);

  return null;
}
