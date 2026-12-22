/**
 * The page's side of the 3D studio. One worker draws for every <studio-view> on the page
 * (element.ts). It starts with the first one that comes into sight and is let go when a page has
 * had none for a while.
 *
 * Only what is in sight, or just outside it, is drawn in 3D. Everything else shows the drawn
 * picture and costs nothing, so a list of 500 spools is as light as one of ten.
 */
import { DURATION } from "@/components/motion/easing";
import { GLIDE_EVENT } from "@/components/motion/glide";
import type { FromWorker, ToWorker } from "./protocol";
import { SPOOL, rackPose, type Glide, type Pack } from "./scene";
import { NO_POSE, type Pose } from "./stage";

/** One <studio-view>. */
export type Sitter = {
  readonly el: HTMLElement;
  /** Turns a little with the page as it scrolls: spools in a row, or on a rack. */
  readonly follows: "row" | "rack" | null;
  show(picture: ImageBitmap): void;
  /** Back to the drawn picture. */
  clear(): void;
};

type Seat = {
  id: number;
  sitter: Sitter;
  to: Pack;
  opening: { from: Pack; glide: Glide } | null;
  pose: Pose;
  /** Its size on the page, and in pixels as the worker knows it. */
  box: { w: number; h: number } | null;
  size: { w: number; h: number; rough: number; dense: number } | null;
  seen: boolean;
  /** The worker has heard of it. */
  known: boolean;
  /** Where on the screen it first came into sight: a spool on a rack rolls from there. */
  from: number;
  /** Bytes of the picture it shows. */
  held: number;
};

/** Up to a quarter of a screen ahead, so a picture is there before it scrolls in. */
const AHEAD = "25%";
/** No 3D on the page for this long (ms): the worker and its memory go. */
const EMPTY_MS = 60_000;
/** Pictures of what has scrolled away stay for the way back, up to this many bytes in all. */
const KEEP = 24_000_000;
/** Pictures up to this size (CSS px²) are cheap, so they stay sharp while they move. */
const SMALL = 40_000;
const LARGEST = 2048;
/** Nobody touched the page for this long (ms): what moves by itself comes to rest. */
const PATIENCE = { phone: 45_000, desk: 120_000 } as const;
const SIGNS_OF_LIFE = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"] as const;

export class Studio {
  private worker: Worker | null = null;
  /** It can't be done here. */
  private off = false;
  /** It isn't wanted here, for now. */
  private paused = false;
  private last = 0;
  private readonly seats = new Map<Element, Seat>();
  private readonly byId = new Map<number, Seat>();
  /** Out of sight, picture still there; the oldest first. */
  private readonly kept = new Set<Seat>();
  private readonly dark = matchMedia("(prefers-color-scheme: dark)");
  private readonly calm = matchMedia("(prefers-reduced-motion: reduce)");
  private readonly sight: IntersectionObserver;
  private readonly sizes: ResizeObserver;
  private readonly patience = matchMedia("(pointer: coarse)").matches ? PATIENCE.phone : PATIENCE.desk;
  private touchedAt = 0;
  private bored: ReturnType<typeof setTimeout> | undefined;
  private alone = false;
  private covered = false;
  private turning = 0;
  private turnedAt = 0;
  /** A list's items glide until then: they turn on the way. */
  private glidesUntil = 0;
  private empty: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly force: boolean) {
    this.sight = new IntersectionObserver((entries) => entries.forEach((e) => this.saw(e.target, e.isIntersecting)), {
      rootMargin: AHEAD,
      // Rows that scroll sideways have their own edges.
      scrollMargin: AHEAD,
    } as IntersectionObserverInit);
    this.sizes = new ResizeObserver((entries) => {
      for (const e of entries) {
        const seat = this.seats.get(e.target);
        if (!seat || e.contentRect.width < 1 || e.contentRect.height < 1) continue;
        seat.box = { w: e.contentRect.width, h: e.contentRect.height };
        this.resize(seat);
      }
    });
    this.dark.addEventListener("change", () => {
      for (const seat of this.kept) this.forget(seat);
      this.tellRoom();
    });
    this.calm.addEventListener("change", () => {
      this.tellRoom();
      this.turn();
    });
    document.addEventListener("visibilitychange", () => {
      this.touched();
      this.tellRoom();
    });
    document.addEventListener("scroll", () => this.turn(), { passive: true, capture: true });
    document.addEventListener(GLIDE_EVENT, () => {
      this.glidesUntil = performance.now() + DURATION.layout + 60;
      this.turn();
    });
    window.addEventListener("resize", () => {
      // Moved to another screen, or zoomed: the same size on the page can be other pixels.
      for (const seat of this.seats.values()) this.resize(seat);
      this.turn();
    });
    for (const sign of SIGNS_OF_LIFE) document.addEventListener(sign, () => this.touched(), { passive: true, capture: true });
    // A sheet, a dialog or the scanner over the page: nothing behind it needs to move.
    new MutationObserver(() => this.look()).observe(document.documentElement, { subtree: true, attributeFilter: ["open"] });
    this.touched();
  }

  get still(): boolean {
    return this.calm.matches;
  }

  /** 3D on or off, as chosen on this device. */
  use(on: boolean): void {
    if (this.off || this.paused === !on) return;
    this.paused = !on;
    if (on) {
      for (const seat of this.seats.values()) if (seat.seen) this.bring(seat);
      return;
    }
    this.worker?.terminate();
    this.worker = null;
    for (const seat of this.seats.values()) {
      seat.known = false;
      this.forget(seat);
    }
  }

  join(sitter: Sitter, to: Pack, opening: Seat["opening"] = null): void {
    if (this.off || this.seats.has(sitter.el)) return;
    clearTimeout(this.empty);
    const seat: Seat = { id: ++this.last, sitter, to, opening, pose: NO_POSE, box: null, size: null, seen: false, known: false, from: 0, held: 0 };
    this.seats.set(sitter.el, seat);
    this.byId.set(seat.id, seat);
    this.sizes.observe(sitter.el);
    this.sight.observe(sitter.el);
  }

  leave(sitter: Sitter): void {
    const seat = this.seats.get(sitter.el);
    if (!seat) return;
    this.sight.unobserve(sitter.el);
    this.sizes.unobserve(sitter.el);
    this.seats.delete(sitter.el);
    this.byId.delete(seat.id);
    if (seat.known) this.send({ t: "drop", id: seat.id });
    this.forget(seat);
    if (this.seats.size > 0) return;
    clearTimeout(this.empty);
    this.empty = setTimeout(() => {
      this.worker?.terminate();
      this.worker = null;
    }, EMPTY_MS);
  }

  scene(sitter: Sitter, to: Pack, glide: Glide): void {
    const seat = this.seats.get(sitter.el);
    if (!seat) return;
    seat.to = to;
    if (!seat.seen) this.forget(seat);
    if (seat.known) this.send({ t: "scene", id: seat.id, to, glide });
  }

  pose(sitter: Sitter, aim: Pose, jump = false): void {
    const seat = this.seats.get(sitter.el);
    if (!seat) return;
    seat.pose = aim;
    if (seat.known) this.send({ t: "pose", id: seat.id, aim, jump });
  }

  label(sitter: Sitter, label: ImageBitmap | null): void {
    const seat = this.seats.get(sitter.el);
    if (seat?.known) this.send({ t: "label", id: seat.id, label });
  }

  private tellRoom(): void {
    this.send({ t: "room", force: this.force, dark: this.dark.matches, calm: this.calm.matches, away: document.hidden, rest: this.alone || this.covered });
  }

  private touched(): void {
    this.touchedAt = performance.now();
    if (this.covered) this.look();
    if (this.alone) {
      this.alone = false;
      this.tellRoom();
    }
    if (this.bored !== undefined) return;
    const check = () => {
      const left = this.touchedAt + this.patience - performance.now();
      this.bored = left > 0 ? setTimeout(check, left) : undefined;
      if (this.bored !== undefined) return;
      this.alone = true;
      this.tellRoom();
    };
    this.bored = setTimeout(check, this.patience);
  }

  private look(): void {
    const covered = document.querySelector("dialog[open]") !== null;
    if (covered === this.covered) return;
    this.covered = covered;
    this.tellRoom();
  }

  private send(m: ToWorker): void {
    this.worker?.postMessage(m);
  }

  /** Tells the worker about a view that is in sight. */
  private introduce(seat: Seat): void {
    seat.known = true;
    this.send({ t: "scene", id: seat.id, to: seat.to, ...(seat.opening ? { from: seat.opening.from, glide: seat.opening.glide } : {}) });
    if (seat.size) this.send({ t: "size", id: seat.id, ...seat.size });
    this.send({ t: "see", id: seat.id, on: true });
  }

  private start(): void {
    if (this.worker || this.off || this.paused) return;
    try {
      this.worker = new Worker(new URL("./studio.worker.ts", import.meta.url), { type: "module", name: "studio" });
    } catch {
      return this.stop();
    }
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => this.hear(e.data);
    this.worker.onerror = (e) => {
      e.preventDefault();
      this.stop();
    };
    for (const seat of this.seats.values()) seat.known = false;
    this.tellRoom();
  }

  /** No 3D from here on. The drawn pictures have been there all along. */
  private stop(): void {
    this.off = true;
    this.worker?.terminate();
    this.worker = null;
    this.sight.disconnect();
    this.sizes.disconnect();
    for (const seat of this.seats.values()) seat.sitter.clear();
    this.seats.clear();
    this.byId.clear();
    this.kept.clear();
  }

  private hear(m: FromWorker): void {
    if (m.t === "off") return this.stop();
    if (m.t === "blank") {
      for (const seat of this.seats.values()) this.forget(seat);
      return;
    }
    for (const { id, picture } of m.pictures) {
      const seat = this.byId.get(id);
      if (!seat?.seen) {
        picture.close();
        continue;
      }
      seat.held = picture.width * picture.height * 4;
      seat.opening = null; // it plays once
      seat.sitter.show(picture);
    }
    this.send({ t: "got", ids: m.pictures.map((p) => p.id) });
  }

  private forget(seat: Seat): void {
    this.kept.delete(seat);
    seat.held = 0;
    seat.sitter.clear();
  }

  private saw(el: Element, on: boolean): void {
    const seat = this.seats.get(el);
    if (!seat || seat.seen === on) return;
    seat.seen = on;
    if (!on) {
      this.send({ t: "see", id: seat.id, on });
      if (seat.held === 0) return;
      this.kept.add(seat);
      let bytes = 0;
      for (const k of this.kept) bytes += k.held;
      for (const k of this.kept) {
        if (bytes <= KEEP) break;
        bytes -= k.held;
        this.forget(k);
      }
      return;
    }
    this.kept.delete(seat);
    if (!this.paused) this.bring(seat);
  }

  /** It is in sight: the worker draws it. */
  private bring(seat: Seat): void {
    this.start();
    const first = !seat.known;
    if (first) {
      seat.from = seat.sitter.el.getBoundingClientRect().top;
      this.introduce(seat);
    } else this.send({ t: "see", id: seat.id, on: true });
    // The first picture stands exactly where the drawn one does, and turns into place from there.
    if (seat.sitter.follows) this.aim(seat, !first);
  }

  private resize(seat: Seat): void {
    if (!seat.box) return;
    const { w, h } = seat.box;
    const dpr = window.devicePixelRatio || 1;
    const small = w * h < SMALL;
    // A coarse screen gets pictures at exactly twice its pixels: anything in between would shimmer.
    const full = Math.min(3, dpr <= 1.5 ? 2 * dpr : dpr, LARGEST / Math.max(w, h));
    const size = {
      w: Math.round(w * full),
      h: Math.round(h * full),
      rough: Math.min(1, (small ? 2 : Math.max(1.6, Math.min(2, dpr))) / full),
      dense: Math.max(1, full / dpr),
    };
    const had = seat.size;
    if (had && had.w === size.w && had.h === size.h && had.rough === size.rough && had.dense === size.dense) return;
    seat.size = size;
    if (seat.known) this.send({ t: "size", id: seat.id, ...size });
  }

  /** The page scrolled: spools in sight turn with it. */
  private turn(): void {
    if (this.turning) return;
    this.turning = requestAnimationFrame((now) => {
      this.turning = 0;
      // More often than they are redrawn (stage.ts) would only cost time.
      if (now - this.turnedAt < 20) return this.turn();
      this.turnedAt = now;
      for (const seat of this.seats.values()) if (seat.seen && seat.sitter.follows) this.aim(seat, false);
      if (now < this.glidesUntil) this.turn();
    });
  }

  private aim(seat: Seat, jump: boolean): void {
    let pose = NO_POSE;
    if (!this.calm.matches) {
      const box = seat.sitter.el.getBoundingClientRect();
      const across = (box.left + box.width / 2) / window.innerWidth - 0.5;
      pose = [across * 0.85, 0, 0, 0];
      if (seat.sitter.follows === "rack" && seat.to.kind === "spool") {
        // On a rack each row is seen from its own height, and the spools roll as they go by.
        const n = seat.to.n;
        const rack = rackPose((box.top + box.height / 2) / window.innerHeight, n[SPOOL.zoom]);
        pose = [across * 0.72, rack.pitch - n[SPOOL.pitch], (seat.from - box.top) / 110, rack.ty - n[SPOOL.ty]];
      }
    }
    if (pose.every((p, i) => Math.abs(p - seat.pose[i]) < 0.001)) return;
    this.pose(seat.sitter, pose, jump || this.calm.matches);
  }
}
