import { describe, expect, it } from "vitest";
import { AMS, SPOOL, pack, type Pack, type Scene } from "./scene";
import { Stage, type Painter, type Room } from "./stage";
import type { Outcome, Picture } from "./render";

const ROOM: Room = { dark: false, calm: false, away: false, rest: false };
const spool = (fill: number, over: Partial<Extract<Scene, { kind: "spool" }>> = {}): Pack => pack({ kind: "spool", hexes: ["#DE4343"], fill, ...over });
const print = (pct: number, run = 1): Pack => pack({ kind: "print", hexes: ["#DE4343"], fill: 0.4, pct, run });

type Drawn = { p: Pack; picture: Picture; at: number };

/** A stage with a painter that only writes down what it is asked for, and a page that answers at once. */
function studio(over: Partial<Painter<string>> = {}) {
  const drawn: Drawn[] = [];
  const shown: number[][] = [];
  const stops: string[] = [];
  let now = 1000;
  let asked: number | true | null = null;
  let answer: Outcome = "drawn";
  let busyUntil = 0;
  /** How long a round keeps the chip busy (ms). */
  let slow = 0;
  let quick = true;
  const painter: Painter<string> = {
    draw(p, picture) {
      // The clocks go on ticking after this.
      if (answer === "drawn") drawn.push({ p, picture: { ...picture, clocks: [...picture.clocks] }, at: now });
      return answer;
    },
    take: () => "picture",
    mark: () => void (busyUntil = now + slow),
    busy: () => now < busyUntil,
    alive: () => true,
    ...over,
  };
  const stage = new Stage<string>(
    painter,
    (pictures) => void shown.push(pictures.map((p) => p.id)),
    (ms) => void (asked = ms ?? true),
    (why) => void stops.push(why),
  );
  stage.setRoom(ROOM);
  const tick = () => {
    asked = null;
    const before = shown.length;
    stage.tick(now);
    if (quick) for (const ids of shown.slice(before)) stage.got(ids);
  };
  return {
    stage,
    drawn,
    shown,
    stops,
    tick,
    /** Frames, as long as the stage asks for them: a browser would give it no others. */
    run(ms: number, frame = 16) {
      for (const end = now + ms; now < end; now += frame) if (asked !== null) tick();
    },
    add(id: number, p: Pack, size: [w: number, h: number] = [200, 200], from?: Pack, ms = 0) {
      stage.scene(id, p, { ms }, now, from ?? null);
      stage.size(id, size[0], size[1], 0.75);
      stage.see(id, true, now);
    },
    now: () => now,
    wants: () => asked,
    clear: () => void (drawn.length = shown.length = 0),
    set answer(o: Outcome) {
      answer = o;
    },
    set slow(ms: number) {
      slow = ms;
    },
    /** Whether the page says "got it" by itself. */
    set quick(on: boolean) {
      quick = on;
    },
  };
}

const fills = (drawn: Drawn[]) => drawn.map((d) => d.p.n[SPOOL.fill]);
const last = <T>(list: T[]) => list[list.length - 1];

describe("a still picture", () => {
  it("is drawn once it is seen and has a size, and then left alone", () => {
    const s = studio();
    s.stage.scene(1, spool(0.5), {}, s.now());
    s.run(100);
    expect(s.drawn).toHaveLength(0);
    s.stage.size(1, 200, 200, 0.75);
    s.run(100);
    expect(s.drawn).toHaveLength(0);
    s.stage.see(1, true, s.now());
    s.run(500);
    expect(s.drawn).toHaveLength(1);
    expect(s.drawn[0].picture).toMatchObject({ w: 200, h: 200, fine: true });
    expect(s.wants()).toBeNull();
  });

  it("is drawn again when it changes, when it comes back into view, and when the room does", () => {
    const s = studio();
    s.add(1, spool(0.5));
    s.run(100);
    s.stage.scene(1, spool(0.4), {}, s.now());
    s.run(100);
    expect(fills(s.drawn)).toEqual([0.5, 0.4]);
    s.stage.see(1, false, s.now());
    s.run(100);
    s.stage.see(1, true, s.now());
    s.run(100);
    expect(s.drawn).toHaveLength(3);
    s.stage.setRoom({ ...ROOM, dark: true });
    s.run(100);
    expect(s.drawn).toHaveLength(4);
    expect(last(s.drawn).picture.dark).toBe(true);
    s.stage.drop(1);
    s.stage.redraw();
    s.run(100);
    expect(s.drawn).toHaveLength(4);
  });

  it("draws large ones without the extra samples: they'd cost four times as much", () => {
    const s = studio();
    s.add(1, spool(1), [900, 900]);
    s.run(100);
    expect(s.drawn[0].picture.fine).toBe(false);
  });
});

describe("going from one scene to the next", () => {
  it("passes through what lies between and ends exactly there", () => {
    const s = studio();
    s.add(1, spool(1));
    s.run(50);
    s.stage.scene(1, spool(0.2), { ms: 400 }, s.now());
    s.run(1000);
    const seen = fills(s.drawn);
    expect(seen.length).toBeGreaterThan(10);
    expect([...seen].sort((a, b) => b - a)).toEqual(seen);
    expect(last(seen)).toBe(0.2);
    expect(s.wants()).toBeNull();
  });

  it("turns around from where it is, without waiting for the first change", () => {
    const s = studio();
    s.add(1, spool(1));
    s.run(50);
    s.stage.scene(1, spool(0), { ms: 400, ease: "linear" }, s.now());
    s.run(200);
    const here = last(fills(s.drawn));
    expect(here).toBeGreaterThan(0.4);
    expect(here).toBeLessThan(0.6);
    s.clear();
    s.stage.scene(1, spool(1), { ms: 400, ease: "linear" }, s.now());
    s.run(16);
    expect(Math.abs(fills(s.drawn)[0] - here)).toBeLessThan(0.08);
    s.run(1000);
    expect(last(fills(s.drawn))).toBe(1);
  });

  it("waits before it goes, when asked to", () => {
    const s = studio();
    s.add(1, spool(1));
    s.run(50);
    s.stage.scene(1, spool(0), { ms: 100, wait: 200 }, s.now());
    s.run(180);
    expect(last(fills(s.drawn))).toBe(1);
    s.run(400);
    expect(last(fills(s.drawn))).toBe(0);
  });

  it("shows the end at once when less motion is asked for", () => {
    const s = studio();
    s.stage.setRoom({ ...ROOM, calm: true });
    s.add(1, spool(0.7), [200, 200], spool(0), 900);
    s.run(100);
    s.stage.scene(1, spool(0.2), { ms: 400 }, s.now());
    s.run(100);
    expect(fills(s.drawn)).toEqual([0.7, 0.2]);
  });
});

describe("an opening", () => {
  it("starts with its first picture, however long that takes", () => {
    const s = studio();
    s.answer = "wait";
    s.add(1, spool(0.8), [200, 200], spool(0), 600);
    s.run(1500, 30);
    s.answer = "drawn";
    s.run(1200);
    const seen = fills(s.drawn);
    expect(seen[0]).toBe(0);
    expect(seen.length).toBeGreaterThan(15);
    expect(last(seen)).toBeCloseTo(0.8);
  });

  it("opens to the latest scene when that changed before anyone saw it", () => {
    const s = studio();
    s.stage.scene(1, spool(0.8), { ms: 600 }, s.now(), spool(0));
    s.stage.scene(1, spool(0.3), { ms: 600 }, s.now());
    s.stage.size(1, 200, 200, 0.75);
    s.stage.see(1, true, s.now());
    s.run(1200);
    expect(fills(s.drawn)[0]).toBe(0);
    expect(last(fills(s.drawn))).toBeCloseTo(0.3);
  });
});

describe("many at once", () => {
  it("sends one picture per view at a time: a busy page isn't buried in them", () => {
    const s = studio();
    s.quick = false;
    s.add(1, print(0.5), [400, 380]);
    s.run(500);
    expect(s.shown).toEqual([[1]]);
    s.stage.got([1]);
    s.run(500);
    expect(s.shown).toEqual([[1], [1]]);
  });

  it("draws what moves first and lets the still ones follow in the next rounds", () => {
    const s = studio();
    for (let id = 1; id <= 40; id++) s.add(id, spool(0.5), [300, 280]);
    s.add(99, print(0.5), [780, 732]);
    s.tick();
    expect(s.shown[0][0]).toBe(99);
    expect(s.shown[0].length).toBeLessThan(10);
    s.run(1500);
    const got = new Set(s.shown.flat());
    expect(got.size).toBe(41);
  });

  it("doesn't start a round before the chip is done with the last one", () => {
    const s = studio();
    s.slow = 100;
    s.add(1, print(0.5), [400, 380]);
    s.run(1000);
    const gaps = s.drawn.slice(1).map((d, i) => d.at - s.drawn[i].at);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(100);
  });
});

describe("a chip that falls behind", () => {
  it("gets smaller moving pictures, and still ones as sharp as ever", () => {
    const s = studio();
    s.slow = 60;
    s.add(1, print(0.5), [780, 732]);
    s.run(200);
    const first = s.drawn[0].picture.w;
    s.run(4000);
    const later = last(s.drawn).picture.w;
    expect(later).toBeLessThan(first * 0.8);
    s.clear();
    s.add(2, spool(0.5), [300, 280]);
    s.run(1000);
    expect(s.drawn.filter((d) => d.p.kind === "spool").map((d) => d.picture.w)).toContain(300);
    expect(s.stops).toEqual([]);
  });

  it("is let go when it can't do it at all", () => {
    const s = studio();
    s.slow = 400;
    s.add(1, print(0.5), [780, 732]);
    s.run(15_000);
    expect(s.stops[0]).toBe("slow");
  });
});

describe("what goes wrong", () => {
  it("stops when the chip was taken away", () => {
    const s = studio();
    s.answer = "lost";
    s.add(1, spool(1));
    s.run(50);
    expect(s.stops[0]).toBe("lost");
  });

  it("draws again what was lost together with the chip in the middle of a round", () => {
    let calls = 0;
    const s = studio({ draw: () => (++calls === 2 ? "lost" : "drawn") });
    s.add(1, spool(0.5));
    s.add(2, spool(0.6));
    s.run(50);
    expect(s.stops).toEqual(["lost"]);
    expect(s.shown).toEqual([]);
    s.stage.redraw(); // the worker, with a new chip
    s.run(200);
    expect(s.shown.flat().sort()).toEqual([1, 2]);
  });

  it("looks whether pictures still come out after a round that took suspiciously long", () => {
    const s = studio({ alive: () => false });
    s.add(1, spool(1));
    s.slow = 600;
    s.run(50);
    s.stage.redraw();
    s.stage.scene(1, spool(0.5), {}, s.now());
    s.run(1500);
    // redraw() forgot the first round, so this is about the second one.
    s.stage.scene(1, spool(0.4), {}, s.now());
    s.run(1500);
    expect(s.stops[0]).toBe("lost");
  });

  it("leaves alone what can't be drawn here", () => {
    let tries = 0;
    const s = studio({ draw: () => (tries++, "never") });
    s.add(1, spool(1));
    s.run(50);
    s.stage.redraw();
    s.run(200);
    expect(tries).toBe(1);
    expect(s.shown).toEqual([]);
  });

  it("asks again a little later while a shader is still being made", () => {
    const s = studio();
    s.answer = "wait";
    s.add(1, spool(1));
    s.tick();
    expect(s.wants()).toBe(30);
    expect(s.shown).toEqual([]);
  });
});

describe("what moves by itself", () => {
  it("goes on by the time that passed", () => {
    const s = studio();
    s.add(1, print(0.5), [400, 380]);
    s.run(2000);
    const clocks = s.drawn.map((d) => d.picture.clocks[0]);
    expect([...clocks].sort((a, b) => a - b)).toEqual(clocks);
    expect(last(clocks) - clocks[0]).toBeGreaterThan(1.7);
    expect(last(clocks) - clocks[0]).toBeLessThan(2.1);
    // Forty pictures a second at the most.
    expect(s.drawn.length).toBeLessThanOrEqual(82);
  });

  it("stands still while the print does", () => {
    const s = studio();
    s.add(1, print(0.5, 0), [400, 380]);
    s.run(1000);
    expect(s.drawn).toHaveLength(1);
  });

  it("turns only the slot in use", () => {
    const s = studio();
    const slot = { hexes: ["#DE4343"], fill: 0.5 };
    s.add(1, pack({ kind: "ams", slots: [slot, { ...slot, active: true }, null, null] }), [400, 260]);
    s.run(1000);
    const clocks = last(s.drawn).picture.clocks;
    expect(clocks[0]).toBe(0);
    expect(clocks[1]).toBeGreaterThan(0.8);
    expect(last(s.drawn).p.n[AMS.slots + AMS.size + AMS.active]).toBe(1);
  });

  it("comes to rest with one sharp picture when nobody is there, and goes on from the same place", () => {
    const s = studio();
    s.add(1, print(0.5), [780, 732]);
    s.run(500);
    s.stage.setRoom({ ...ROOM, rest: true });
    s.run(4000);
    expect(s.wants()).toBeNull();
    const still = last(s.drawn);
    expect(still.picture.w).toBe(780);
    s.clear();
    s.run(5000);
    expect(s.drawn).toHaveLength(0);
    s.stage.setRoom(ROOM);
    s.run(200);
    expect(s.drawn[0].picture.clocks[0] - still.picture.clocks[0]).toBeLessThan(0.1);
    expect(last(s.drawn).picture.clocks[0]).toBeGreaterThan(still.picture.clocks[0]);
  });

  it("does nothing while the page is hidden, and draws everything again after that", () => {
    const s = studio();
    s.add(1, spool(0.5));
    s.add(2, print(0.5), [400, 380]);
    s.run(200);
    s.stage.setRoom({ ...ROOM, away: true });
    s.clear();
    s.run(1000);
    expect(s.drawn).toHaveLength(0);
    s.stage.setRoom(ROOM);
    s.run(100);
    expect(new Set(s.shown.flat())).toEqual(new Set([1, 2]));
  });
});

describe("a finger and the scroll", () => {
  it("follows a finger at once", () => {
    const s = studio();
    s.add(1, spool(1, { yaw: 0.6 }));
    s.run(50);
    s.stage.pose(1, [0.5, 0.1, 0, 0], true);
    s.run(50);
    expect(last(s.drawn).p.n[SPOOL.yaw]).toBeCloseTo(1.1);
    s.run(300);
    expect(s.wants()).toBeNull();
  });

  it("draws a spool in the hand at the moving size, and sharp once it is let go", () => {
    const s = studio();
    s.add(1, spool(0.5), [1000, 1000]);
    s.run(200);
    s.clear();
    for (let i = 1; i <= 5; i++) {
      s.stage.pose(1, [i / 10, 0, 0, 0], true);
      s.run(16);
    }
    expect(s.drawn.length).toBeGreaterThan(2);
    expect(s.drawn.every((d) => d.picture.w <= 750)).toBe(true);
    s.run(400);
    expect(last(s.drawn).picture.w).toBe(1000);
    expect(last(s.drawn).p.n[SPOOL.yaw]).toBeCloseTo(spool(0.5).n[SPOOL.yaw] + 0.5);
    expect(s.wants()).toBeNull();
  });

  it("follows the scroll smoothly, and arrives", () => {
    const s = studio();
    s.add(1, spool(1, { yaw: 0.6 }));
    s.run(50);
    s.clear();
    s.stage.pose(1, [0, 0, 1, 0]);
    s.run(1500);
    const rolls = s.drawn.map((d) => d.p.n[SPOOL.spin]);
    expect(rolls.length).toBeGreaterThan(5);
    expect([...rolls].sort((a, b) => a - b)).toEqual(rolls);
    expect(last(rolls)).toBe(1);
    expect(s.wants()).toBeNull();
  });
});
