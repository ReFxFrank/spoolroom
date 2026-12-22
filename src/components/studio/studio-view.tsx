/**
 * A scene of the studio: drawn by the server, in 3D as soon as the page can (element.ts,
 * studio-host.tsx). Plain markup without hooks, so any component can use it, in long lists too.
 *
 * Give it a size with `className`; the picture fills the box, its scale follows the height. It says
 * nothing to screen readers: the text next to it names the color, the hex and the grams, always
 * (a 3D spool never stands in for the swatch).
 */
import type { DetailedHTMLProps, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { sceneText, type Scene } from "./scene";
import { Sketch } from "./sketch";

interface StudioAttributes extends HTMLAttributes<HTMLElement> {
  scene: string;
  opening?: string;
  "opening-ms"?: number;
  ms?: number;
  turn?: "row" | "rack" | "drag";
}

declare module "react" {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- how React takes custom elements
  namespace JSX {
    interface IntrinsicElements {
      "studio-view": DetailedHTMLProps<StudioAttributes, HTMLElement>;
    }
  }
}

export function StudioView({
  scene,
  opening,
  openingMs,
  ms,
  turn,
  className,
}: {
  scene: Scene;
  /** Where it comes from when it is first seen: the screen's one opening. */
  opening?: Scene;
  openingMs?: number;
  /** How long a change of the scene takes. */
  ms?: number;
  /** Turns a little as the page scrolls ("row", "rack"), or with a finger ("drag"). */
  turn?: "row" | "rack" | "drag";
  className?: string;
}) {
  return (
    <studio-view
      className={cn("block", className)}
      scene={sceneText(scene)}
      opening={opening && sceneText(opening)}
      opening-ms={opening && openingMs}
      ms={ms}
      turn={turn}
      aria-hidden="true"
      // The browser turns the text into a picture in its own shadow root: nothing here changes.
      suppressHydrationWarning
    >
      <Sketch scene={scene} />
    </studio-view>
  );
}
