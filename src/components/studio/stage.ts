/**
 * Which picture is drawn when. Runs in the worker, with the renderer handed in (tests use a stand-in).
 *
 * - Every scene on the page is a view. A change glides there from what is shown right now, so a new
 *   change never has to wait for the last one.
 * - A round draws what moves first and then as many still pictures as fit; the rest follow in the
 *   next rounds. A round only starts when the graphics chip is done with the last one, and when it
 *   falls behind the next ones ask for less: moving pictures get coarser and calmer, still ones
 *   stay sharp. Small pictures are drawn with four samples per pixel: still ones always, moving
 *   ones when all of them fit a round that way.
 * - What only follows the scroll, or ticks along, is redrawn 40 times a second: more can't be told
 *   apart, and costs a phone its battery.
 * - When nobody has touched the page for a while, or a sheet covers it, what moves by itself slows
 *   to a stop and is left as one sharp picture.
 * - The page says "got it" for every picture. Until then the next one for that view waits, so
 *   pictures never pile up behind a busy page.
 */
import { AMS, PRINT, SPOOL, mix, type Glide, type Pack } from "./scene";
import { STILL_CLOCK } from "./rig";
import type { Outcome, Picture } from "./render";

export type Painter<Image = ImageBitmap> = {
  draw(p: Pack, picture: Picture): Outcome;
  take(): Image;
  mark(): void;
  busy(): boolean;
  /** Whether pictures still come out as they should. */
  alive(): boolean;
};

/** Added to what the scene says, from scrolling or a finger: yaw, pitch, spin, and the camera's height. */
export type Pose = readonly [yaw: number, pitch: number, spin: number, ty: number];
export const NO_POSE: Pose = [0, 0, 0, 0];

export type Room = {
  dark: boolean;
  /** Less motion asked for: everything is shown in its end state. */
  calm: boolean;
  /** The page is hidden. */
  away: boolean;
  /** Nobody is there to see it move. */
  rest: boolean;
};

type View = {
  from: Pack;
  to: Pack;
  /** When the glide starts; null = with the first picture, so an opening isn't spent unseen. */
  start: number | null;
  wait: number;
  ms: number;
  ease: NonNullable<Glide["ease"]>;
  pose: Pose;
  aim: Pose;
  /** Seconds each spool, or the print, has been moving. */
  clocks: number[];
  /** Full size in pixels, the share of it that is enough while moving, and how many of them one pixel of the screen shows. */
  w: number;
  h: number;
  rough: number;
  dense: number;
  seen: boolean;
  /** A picture is on its way to the page. */
  sent: boolean;
  /** The page shows something else than it should. */
  stale: boolean;
  /** ... and it shows: not something that can wait for its turn, as a little more roll can. */
  urgent: boolean;
  drawn: boolean;
  /** Can't be drawn here: the page keeps its drawn picture. */
  never: boolean;
  /** Last drawn at less than its best. */
  coarse: boolean;
  /** A finger has just turned it, and when it last did. */
  held: boolean;
  heldAt: number;
  steppedAt: number;
  drawnAt: number;
  label: ImageBitmap | null;
};

const EASE = {
  out: (k: number) => 1 - (1 - k) ** 4,
  inout: (k: number) => (k < 0.5 ? 8 * k ** 4 : 1 - (-2 * k + 2) ** 4 / 2),
  linear: (k: number) => k,
} as const;

/** A round's work in pixels, with a price per scene: what fits a frame on an ordinary chip. */
const ROUND = 1_400_000;
const PRICE = { spool: 1, print: 1.6, ams: 2.2, box: 1.4 } as const;
/** Pictures up to this many pixels are drawn fine, while the chip keeps up. */
const FINE = 420_000;
const FINE_PACE = 0.6;
/** Between two pictures of something that ticks along or follows the scroll (ms). */
const TICK = 25;
/** How fast a pose follows (s): scroll events are uneven, the spools shouldn't be. */
const FOLLOW = 0.09;
/** A round that took longer than this (ms) was too much; faster than that, and there is room for more. */
const TOO_LONG = 40;
const EASY = 22;
const SLOWEST = 0.3;
/** Rounds in a row that take this long at the lowest demands: this chip can't do it. */
const HOPELESS_MS = 180;
const HOPELESS_ROUNDS = 6;
/** A round this long (ms) may have been cut off by the system: look whether pictures still come out. */
const SUSPICIOUS_MS = 400;
/** How long after the finger's last move a picture still counts as moving (ms). */
const HELD = 100;
/** Coming to rest, and getting going again (s). */
const SETTLE = 0.45;

export class Stage<Image = ImageBitmap> {
  private readonly views = new Map<number, View>();
  private room: Room = { dark: false, calm: false, away: false, rest: false };
  /** Speed of what moves by itself: 1, or on its way to 0 while the room is at rest. */
  private tempo = 1;
  private tickedAt = 0;
  private doubtful = false;
  /** 1 = the chip keeps up, down to SLOWEST. */
  private pace = 1;
  private markedAt: number | null = null;
  private hopeless = 0;

  constructor(
    private readonly painter: Painter<Image>,
    /** A round's pictures, all at once. */
    private readonly show: (pictures: { id: number; picture: Image }[]) => void,
    /** Asks for a tick: with the next frame, or after some ms. */
    private readonly wake: (ms?: number) => void,
    private readonly stop: (why: "lost" | "slow") => void,
  ) {}

  /** A view's scene. `from`: an opening, played once the first picture is there. */
  scene(id: number, to: Pack, glide: Glide = {}, now = 0, from: Pack | null = null): void {
    const v = this.views.get(id);
    if (!v) {
      this.views.set(id, {
        from: from ?? to,
        to,
        start: from ? null : now,
        wait: from ? (glide.wait ?? 0) : 0,
        ms: from ? (glide.ms ?? 0) : 0,
        ease: glide.ease ?? "out",
        pose: NO_POSE,
        aim: NO_POSE,
        // As drawn on the page before: it only has to start moving.
        clocks: [to.kind === "print" ? STILL_CLOCK : 0, 0, 0, 0],
        w: 0,
        h: 0,
        rough: 1,
        dense: 1,
        seen: false,
        sent: false,
        stale: true,
        urgent: true,
        drawn: false,
        never: false,
        coarse: false,
        held: false,
        heldAt: -Infinity,
        steppedAt: now,
        drawnAt: 0,
        label: null,
      });
      return;
    }
    // An opening nobody has seen yet simply opens to the new scene.
    if (v.start !== null) {
      v.from = v.seen && v.drawn ? this.at(v, now) : to;
      v.start = now;
      v.wait = glide.wait ?? 0;
      v.ms = glide.ms ?? 0;
      v.ease = glide.ease ?? "out";
    }
    v.to = to;
    this.ask(v);
  }

  /** Where a view should turn to. `jump`: a finger holds it, so it follows at once. */
  pose(id: number, aim: Pose, jump = false): void {
    const v = this.views.get(id);
    if (!v) return;
    v.aim = aim;
    if (jump) {
      v.pose = aim;
      v.held = true;
    }
    this.ask(v, jump);
  }

  size(id: number, w: number, h: number, rough: number, dense = 1): void {
    const v = this.views.get(id);
    if (!v || (v.w === w && v.h === h && v.rough === rough && v.dense === dense)) return;
    Object.assign(v, { w, h, rough, dense });
    this.ask(v);
  }

  see(id: number, seen: boolean, now: number): void {
    const v = this.views.get(id);
    if (!v || v.seen === seen) return;
    // The page keeps nothing for what is out of sight: when it comes back it is drawn again.
    Object.assign(v, { seen, drawn: false, steppedAt: now });
    this.ask(v);
  }

  label(id: number, label: ImageBitmap | null): void {
    const v = this.views.get(id);
    if (!v) return;
    v.label = label;
    this.ask(v);
  }

  /** The page has these pictures. */
  got(ids: readonly number[]): void {
    for (const id of ids) {
      const v = this.views.get(id);
      if (!v) continue;
      v.sent = false;
      if (v.seen && (v.stale || v.coarse || this.lively(v))) this.wake();
    }
  }

  drop(id: number): void {
    this.views.delete(id);
  }

  setRoom(room: Room): void {
    const back = this.room.away && !room.away;
    const changed = room.dark !== this.room.dark || room.calm !== this.room.calm;
    this.room = room;
    if (back) this.doubtful = true;
    if (changed || back) this.redraw();
    else this.wake();
  }

  /** Everything again. A picture that was drawn but never shown (a lost chip) is not waited for. */
  redraw(): void {
    this.markedAt = null;
    for (const v of this.views.values()) Object.assign(v, { stale: true, urgent: true, sent: false });
    if (!this.room.away) this.wake();
  }

  private ask(v: View, urgent = true): void {
    v.stale = true;
    v.urgent ||= urgent;
    if (v.seen) this.wake();
  }

  /** What a view shows now, between two scenes. */
  private at(v: View, now: number): Pack {
    return mix(v.from, v.to, this.progress(v, now));
  }

  private progress(v: View, now: number): number {
    if (this.room.calm) return 1;
    if (v.start === null) return 0;
    if (v.ms <= 0) return now >= v.start + v.wait ? 1 : 0;
    return EASE[v.ease](Math.min(1, Math.max(0, (now - v.start - v.wait) / v.ms)));
  }

  private gliding(v: View, now: number): boolean {
    return !this.room.calm && (v.start === null || now < v.start + v.wait + v.ms);
  }

  /** Something in it moves by itself. */
  private lively(v: View): boolean {
    if (this.room.calm || this.tempo === 0) return false;
    if (v.to.kind === "print") return v.to.n[PRINT.run] > 0.001;
    if (v.to.kind === "ams") return [0, 1, 2, 3].some((i) => v.to.n[AMS.slots + i * AMS.size + AMS.active] > 0);
    return false;
  }

  /** Moves a view on by the time that passed. */
  private step(v: View, now: number): { scene: Pack; gliding: boolean; turning: boolean } {
    const dt = Math.min(0.1, Math.max(0, (now - v.steppedAt) / 1000));
    v.steppedAt = now;
    const scene = this.at(v, now);
    const moved = dt * this.tempo;
    if (scene.kind === "print") v.clocks[0] += moved * scene.n[PRINT.run];
    if (scene.kind === "ams") for (let i = 0; i < 4; i++) v.clocks[i] += moved * scene.n[AMS.slots + i * AMS.size + AMS.active];
    let turning = false;
    if (v.pose !== v.aim && v.drawn) {
      const f = this.room.calm ? 1 : 1 - Math.exp(-dt / FOLLOW);
      const next = v.pose.map((p, i) => p + (v.aim[i] - p) * f) as unknown as Pose;
      turning = next.some((p, i) => Math.abs(v.aim[i] - p) > 0.002);
      v.pose = turning ? next : v.aim;
      v.stale = true;
    }
    return { scene, turning, gliding: this.gliding(v, now) };
  }

  private posed(v: View, scene: Pack): Pack {
    if (scene.kind !== "spool" || v.pose.every((p) => p === 0)) return scene;
    const n = scene.n.slice();
    n[SPOOL.yaw] += v.pose[0];
    n[SPOOL.pitch] += v.pose[1];
    n[SPOOL.spin] += v.pose[2];
    n[SPOOL.ty] += v.pose[3];
    return { kind: scene.kind, n };
  }

  /** Learns from how long the last round took. False: this chip can't keep up at all. */
  private learn(took: number): boolean {
    if (took > TOO_LONG) this.pace = Math.max(SLOWEST, this.pace * 0.8);
    else if (took < EASY) this.pace = Math.min(1, this.pace + 0.02);
    this.hopeless = this.pace === SLOWEST && took > HOPELESS_MS ? this.hopeless + 1 : 0;
    return this.hopeless < HOPELESS_ROUNDS;
  }

  private pacing(now: number): void {
    const goal = this.room.rest ? 0 : 1;
    const dt = Math.min(0.1, Math.max(0, (now - this.tickedAt) / 1000));
    this.tickedAt = now;
    this.tempo += (goal - this.tempo) * (1 - Math.exp(-dt / SETTLE));
    if (Math.abs(goal - this.tempo) < 0.02) this.tempo = goal;
  }

  tick(now: number): void {
    if (this.room.away) return;
    if (this.markedAt !== null) {
      if (this.painter.busy()) return this.wake();
      const took = now - this.markedAt;
      this.markedAt = null;
      if (!this.learn(took)) return this.stop("slow");
      if (took > SUSPICIOUS_MS) this.doubtful = true;
    }
    if (this.doubtful) {
      this.doubtful = false;
      if (!this.painter.alive()) return this.stop("lost");
    }
    this.pacing(now);

    const due: { id: number; v: View; scene: Pack; changing: boolean; moving: boolean }[] = [];
    const gap = TICK / this.pace - 4;
    let more = false;
    for (const [id, v] of this.views) {
      if (!v.seen || v.never || v.w < 2 || v.h < 2) continue;
      const { scene, gliding, turning } = this.step(v, now);
      const lively = this.lively(v);
      if (v.held) Object.assign(v, { held: false, heldAt: now });
      if (v.sent) continue; // "got it" asks for the next round
      const moving = gliding || turning || lively || now - v.heldAt < HELD;
      if (!moving && !v.stale && !v.coarse) continue;
      more ||= moving;
      if (!gliding && !v.urgent && now - v.drawnAt < gap) {
        more = true;
        continue;
      }
      due.push({ id, v, scene, changing: gliding || turning, moving });
    }
    due.sort((a, b) => Number(b.moving) - Number(a.moving));

    let left = ROUND * this.pace;
    const less = this.pace > 0.9 ? 1 : this.pace > 0.7 ? 0.85 : this.pace > 0.5 ? 0.7 : 0.55;
    const wants = (v: View) => this.pace > FINE_PACE && v.w * v.h <= FINE;
    const moves = due.filter((d) => d.moving && wants(d.v)).reduce((sum, d) => sum + d.v.w * d.v.h * (d.v.rough * less) ** 2 * PRICE[d.scene.kind], 0);
    const spare = 4 * moves <= left;
    const round: { id: number; picture: Image }[] = [];
    for (const { id, v, scene, changing, moving } of due) {
      const share = moving ? v.rough * less : 1;
      const fine = wants(v) && (spare || !moving);
      const w = Math.max(2, Math.round(v.w * share));
      const h = Math.max(2, Math.round(v.h * share));
      const price = w * h * PRICE[scene.kind] * (fine ? 4 : 1);
      if (round.length > 0 && price > left) {
        more = true;
        continue;
      }
      const clocks = this.room.calm ? [STILL_CLOCK, 0, 0, 0] : v.clocks;
      const outcome = this.painter.draw(this.posed(v, scene), { w, h, fine, dense: Math.max(1, v.dense * share), dark: this.room.dark, clocks, label: v.label });
      if (outcome === "lost") return this.stop("lost");
      if (outcome === "never") {
        v.never = true;
        continue;
      }
      if (outcome === "wait") {
        this.wake(30);
        continue;
      }
      left -= price;
      // While it changes, the next round has something new to show; the last one is drawn in full.
      Object.assign(v, { sent: true, stale: changing || v.pose !== v.aim, urgent: false, coarse: share < 1 || (moving && wants(v) && !fine), drawnAt: now });
      if (!v.drawn) {
        v.drawn = true;
        v.start ??= now;
      }
      round.push({ id, picture: this.painter.take() });
    }
    if (round.length > 0) {
      this.painter.mark();
      this.markedAt = now;
      this.show(round);
    }
    if (more) this.wake();
  }
}
