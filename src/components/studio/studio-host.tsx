"use client";

/**
 * Turns the 3D studio on, once per page load: after the first paint, and only where it can work.
 * Until then, and everywhere else, the drawn pictures from the server are the picture.
 *
 * Off in browsers driven by a test (they draw 3D on the processor, slowly); a test that wants 3D
 * sets localStorage "spoolroom.3d" to "force" before the page loads. Settings has a switch.
 */
import { useEffect } from "react";
import { STUDIO_CHOICE_EVENT, studioWanted } from "./choice";

export function StudioHost() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    const apply = () => {
      const on = studioWanted();
      if (!on && !running) return;
      running = true;
      // One frame for the page to show, then the code: the drawn pictures are already there.
      clearTimeout(timer);
      timer = setTimeout(() => {
        import("./element").then(
          (m) => m.switchStudio(on),
          () => {
            // Offline before it was ever loaded, or an old deploy's file: the drawings stay.
          },
        );
      }, 60);
    };
    apply();
    window.addEventListener(STUDIO_CHOICE_EVENT, apply);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(STUDIO_CHOICE_EVENT, apply);
    };
  }, []);
  return null;
}
