"use client";

import { Rotate3d } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

/** Set once a spool has been turned: the hint stays away for the rest of the visit. */
const TURNED_KEY = "spoolroom.turned";
/** A finger that moved this far sideways meant it. */
const TURN_PX = 12;

function wasTurned(): boolean {
  try {
    return sessionStorage.getItem(TURNED_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * Where the big spool stands. "Drag to turn" shows only once there is something to turn (the 3D
 * picture is up; the drawing can't be turned) and leaves with the first turn.
 */
export function SpoolStage({ children, className }: { children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState(false);

  useEffect(() => {
    const view = box.current?.querySelector("studio-view");
    if (!view || wasTurned()) return;
    const stop = new AbortController();
    const watcher = new MutationObserver(look);
    function look() {
      if (!view?.shadowRoot?.querySelector("canvas")) return;
      watcher.disconnect();
      setHint(true);
    }
    void customElements.whenDefined("studio-view").then(() => {
      if (stop.signal.aborted || !view.shadowRoot) return;
      watcher.observe(view.shadowRoot, { childList: true });
      look();
    });
    let from: number | null = null;
    const on = { signal: stop.signal };
    view.addEventListener("pointerdown", (e) => (from = (e as PointerEvent).clientX), on);
    view.addEventListener("pointerup", () => (from = null), on);
    view.addEventListener("pointercancel", () => (from = null), on);
    view.addEventListener(
      "pointermove",
      (e) => {
        if (from === null || Math.abs((e as PointerEvent).clientX - from) < TURN_PX) return;
        from = null;
        setHint(false);
        try {
          sessionStorage.setItem(TURNED_KEY, "1");
        } catch {
          // Storage can be blocked; the hint is gone for this page at least.
        }
      },
      on,
    );
    return () => {
      stop.abort();
      watcher.disconnect();
    };
  }, []);

  return (
    <div ref={box} className={className}>
      {children}
      <p className="spool-hint" data-on={hint || undefined} aria-hidden="true">
        <Rotate3d className="size-4" strokeWidth={1.75} />
        Drag to turn
      </p>
    </div>
  );
}
