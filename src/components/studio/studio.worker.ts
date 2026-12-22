/**
 * The 3D studio's worker: one graphics context draws every spool on the page and hands the pictures
 * over, so compiling and drawing never hold up a tap or a scroll. See stage.ts for the order of
 * things and studio.ts for the page's side.
 */
import type { FromWorker, ToWorker } from "./protocol";
import { Renderer } from "./render";
import { Stage } from "./stage";

/** The app's TypeScript only knows pages; this is the part of a worker used here. */
type Scope = {
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  postMessage(m: FromWorker, transfer?: Transferable[]): void;
  requestAnimationFrame?: (f: () => void) => number;
  close(): void;
};
const scope = self as unknown as Scope;

/**
 * Losing the context happens (a sleeping phone, a driver update). Losing it again and again while
 * someone is looking means: stop.
 */
const LOSSES = 3;
const LOSS_WINDOW_MS = 120_000;
/** A graphics process that just died refuses new contexts for a while: try again after these pauses (ms). */
const PAUSES = [700, 2_500, 8_000, 30_000];
/** Just back from the background: what was lost there is noticed now. */
const BACK_MS = 3_000;

let renderer: Renderer | null = null;
let losses: number[] = [];
let asked = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let restart: ReturnType<typeof setTimeout> | null = null;
let force = false;
let away = false;
let backAt = -BACK_MS;
let over = false;

function off(why: string) {
  if (over) return;
  over = true;
  scope.postMessage({ t: "off", why });
  scope.close();
}

function run() {
  if (over || !renderer) return;
  try {
    stage.tick(performance.now());
  } catch (e) {
    off(e instanceof Error ? e.message : String(e));
  }
}

function wake(ms = 0) {
  if (ms > 0) {
    timer ??= setTimeout(() => {
      timer = null;
      run();
    }, ms);
    return;
  }
  if (asked) return;
  asked = true;
  const go = () => {
    asked = false;
    run();
  };
  if (scope.requestAnimationFrame) scope.requestAnimationFrame(go);
  else setTimeout(go, 16);
}

/** The stage outlives a context: only the renderer behind it is replaced. */
const stage = new Stage<ImageBitmap>(
  {
    draw: (p, picture) => renderer!.draw(p, picture),
    take: () => renderer!.take(),
    mark: () => renderer!.mark(),
    busy: () => renderer!.busy(),
    alive: () => renderer!.alive(),
  },
  (pictures) =>
    scope.postMessage(
      { t: "pictures", pictures },
      pictures.map((p) => p.picture),
    ),
  wake,
  (why) => (why === "slow" ? off("too slow here") : lost()),
);

/** The context is gone, and with it, on some phones, every picture already handed over. */
function lost() {
  if (over || !renderer) return;
  renderer = null;
  const now = performance.now();
  if (!away && now - backAt > BACK_MS) losses = [...losses.filter((t) => now - t < LOSS_WINDOW_MS), now];
  if (losses.length > LOSSES) return off("context lost");
  scope.postMessage({ t: "blank" });
  again(0);
}

function again(tried: number) {
  restart ??= setTimeout(() => {
    restart = null;
    start(tried + 1);
  }, PAUSES[tried]);
}

function start(tried = 0) {
  try {
    // An old canvas can report its loss late: that says nothing about the one in use.
    const mine: Renderer = new Renderer(new OffscreenCanvas(256, 256), force, () => {
      if (renderer === mine) lost();
    });
    renderer = mine;
    if (mine.software && !force) return off("no graphics chip");
    stage.redraw();
  } catch (e) {
    renderer = null;
    // The first start says whether it can be done here at all; after a loss it can, only not yet.
    if (tried > 0 && tried < PAUSES.length) again(tried);
    else off(e instanceof Error ? e.message : String(e));
  }
}

scope.onmessage = ({ data: m }) => {
  if (over) return;
  const now = performance.now();
  switch (m.t) {
    case "room":
      force = m.force;
      if (away && !m.away) backAt = now;
      away = m.away;
      if (!renderer && !restart) start();
      return stage.setRoom({ dark: m.dark, calm: m.calm, away: m.away, rest: m.rest });
    case "scene":
      renderer?.prepare(m.to.kind);
      return stage.scene(m.id, m.to, m.glide, now, m.from);
    case "pose":
      return stage.pose(m.id, m.aim, m.jump);
    case "size":
      return stage.size(m.id, m.w, m.h, m.rough, m.dense);
    case "see":
      return stage.see(m.id, m.on, now);
    case "label":
      return stage.label(m.id, m.label);
    case "got":
      return stage.got(m.ids);
    case "drop":
      return stage.drop(m.id);
  }
};
