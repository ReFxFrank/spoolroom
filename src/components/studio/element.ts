/**
 * <studio-view scene="spool DE4343 0.41 matte">: a box that shows its scene in 3D as soon as it
 * can. Its child, the drawn picture from the server, is what there is until then, without
 * JavaScript, and on devices without 3D.
 *
 * It is a custom element so that a list of 500 spools needs no client component per row, and the
 * 3D picture lives in its shadow root, where React never looks: nothing it renders is touched.
 *
 * Attributes (all plain text, so any component can write them, server ones too):
 * - scene: what to show (sceneText in scene.ts). Changing it glides there.
 * - opening + opening-ms: where it comes from the first time it is seen.
 * - ms: how long a change takes.
 * - turn: "row" or "rack" turns it a little as the page scrolls; "drag" lets a finger or the mouse turn it.
 */
import { pack, sceneFrom, type Pack, type SceneKind } from "./scene";
import { studioForced } from "./choice";
import { Studio, type Sitter } from "./studio";

const TAG = "studio-view";

const CHANGE_MS: Readonly<Record<SceneKind, number>> = { spool: 700, print: 900, ams: 600, box: 700 };
const FADE_MS = 260;
/** Radians per pixel dragged, and how much of the speed is left after a second of rolling on. */
const DRAG = 0.0115;
const COAST = 0.06;

const STYLE = `:host{display:block;position:relative}
slot{display:block;width:100%;height:100%}
canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
:host([turn=drag]){cursor:grab;touch-action:pan-y}
:host([turn=drag]:active){cursor:grabbing}
@media print{canvas{display:none}slot{opacity:1!important}}`;

let running: Studio | null = null;

/** 3D on, from the first call on; off again, and back on, when someone chooses so. */
export function switchStudio(on: boolean): void {
  if (running) running.use(on);
  else if (on && !customElements.get(TAG)) {
    running = new Studio(studioForced());
    defineStudioView(running);
  }
}

function defineStudioView(studio: Studio): void {
  class StudioView extends HTMLElement implements Sitter {
    static readonly observedAttributes = ["scene", "turn"];
    readonly #drawn: HTMLSlotElement;
    readonly #root: ShadowRoot;
    #canvas: HTMLCanvasElement | null = null;
    #paint: ImageBitmapRenderingContext | null = null;
    #text = "";
    /** Set once it is in the page. Attributes that were there first are reported before that. */
    #joined = false;
    #release: (() => void) | null = null;

    constructor() {
      super();
      this.#root = this.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = STYLE;
      this.#drawn = document.createElement("slot");
      this.#root.append(style, this.#drawn);
    }

    get el(): HTMLElement {
      return this;
    }

    /** Not called `turn`: React sets a property of that name instead of the attribute. */
    get follows(): "row" | "rack" | null {
      const turn = this.getAttribute("turn");
      return turn === "row" || turn === "rack" ? turn : null;
    }

    #scene(attribute: string): Pack | null {
      const scene = sceneFrom(this.getAttribute(attribute) ?? "");
      return scene && pack(scene);
    }

    #ms(attribute: string, otherwise: number): number {
      const ms = Number(this.getAttribute(attribute) ?? NaN);
      return Number.isFinite(ms) ? ms : otherwise;
    }

    connectedCallback(): void {
      this.#joined = true;
      const to = this.#scene("scene");
      if (!to) return;
      this.#text = this.getAttribute("scene") ?? "";
      const from = this.#scene("opening");
      studio.join(this, to, from && { from, glide: { ms: this.#ms("opening-ms", 1200) } });
      this.#hold();
    }

    disconnectedCallback(): void {
      // React moves nodes by taking them out and putting them back at once: that isn't leaving.
      queueMicrotask(() => {
        if (this.isConnected) return;
        this.#joined = false;
        this.#release?.();
        studio.leave(this);
      });
    }

    attributeChangedCallback(name: string): void {
      if (!this.isConnected || !this.#joined) return;
      if (name === "turn") return this.#hold();
      const text = this.getAttribute("scene") ?? "";
      if (text === this.#text) return;
      const known = this.#text !== "";
      this.#text = text;
      const to = this.#scene("scene");
      if (!to) return studio.leave(this);
      if (!known) return studio.join(this, to);
      studio.scene(this, to, { ms: this.#ms("ms", CHANGE_MS[to.kind]) });
    }

    show(picture: ImageBitmap): void {
      let first = false;
      if (!this.#canvas) {
        this.#canvas = document.createElement("canvas");
        this.#canvas.setAttribute("aria-hidden", "true");
        this.#paint = this.#canvas.getContext("bitmaprenderer");
        first = true;
      }
      this.#paint?.transferFromImageBitmap(picture);
      if (!first) return;
      const canvas = this.#canvas;
      this.#root.append(canvas);
      const box = this.getBoundingClientRect();
      const inView = box.bottom > 0 && box.top < window.innerHeight && box.right > 0 && box.left < window.innerWidth;
      if (studio.still || !inView) {
        this.#drawn.style.opacity = "0";
        return;
      }
      // The light comes on: the 3D picture fades in over the drawn one, which goes once it is covered.
      canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: "ease-out" }).finished.then(
        () => {
          if (this.#canvas === canvas) this.#drawn.style.opacity = "0";
        },
        () => {},
      );
    }

    clear(): void {
      this.#drawn.style.opacity = "";
      if (!this.#canvas) return;
      this.#canvas.remove();
      this.#paint?.transferFromImageBitmap(null); // gives its memory back now, not at the next cleanup
      this.#canvas = null;
      this.#paint = null;
    }

    /** turn="drag": it turns with the finger and rolls on a little when let go. */
    #hold(): void {
      this.#release?.();
      this.#release = null;
      if (this.getAttribute("turn") !== "drag") return;
      const stop = new AbortController();
      this.#release = () => stop.abort();
      const on = { signal: stop.signal };
      let yaw = 0;
      let held: { x: number; at: number } | null = null;
      let speed = 0;
      let frame = 0;
      const turn = (jump: boolean) => studio.pose(this, [yaw, 0, 0, 0], jump);
      this.addEventListener(
        "pointerdown",
        (e) => {
          if (e.button !== 0) return;
          cancelAnimationFrame(frame);
          held = { x: e.clientX, at: e.timeStamp };
          speed = 0;
          this.setPointerCapture(e.pointerId);
        },
        on,
      );
      this.addEventListener(
        "pointermove",
        (e) => {
          if (!held) return;
          const d = (e.clientX - held.x) * DRAG;
          const dt = Math.max(1, e.timeStamp - held.at) / 1000;
          speed = speed * 0.6 + (d / dt) * 0.4;
          held = { x: e.clientX, at: e.timeStamp };
          yaw += d;
          turn(true);
        },
        on,
      );
      const letGo = (e: PointerEvent) => {
        if (!held) return;
        if (e.timeStamp - held.at > 80 || studio.still) speed = 0;
        held = null;
        let was = performance.now();
        const roll = (now: number) => {
          const dt = Math.min(0.05, (now - was) / 1000);
          was = now;
          yaw += speed * dt;
          speed *= COAST ** dt;
          turn(true);
          if (Math.abs(speed) > 0.02) frame = requestAnimationFrame(roll);
        };
        if (Math.abs(speed) > 0.02) frame = requestAnimationFrame(roll);
      };
      this.addEventListener("pointerup", letGo, on);
      this.addEventListener("pointercancel", letGo, on);
      stop.signal.addEventListener("abort", () => cancelAnimationFrame(frame));
    }
  }

  customElements.define(TAG, StudioView);
}
