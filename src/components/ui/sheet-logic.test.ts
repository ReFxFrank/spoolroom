import { describe, expect, it } from "vitest";
import { movePull, pullCloses, pullOffset, startPull, type Pull } from "./sheet-logic";

/** A finger that goes down at y 100 and passes the given points, 16 ms apart. */
function drag(points: number[], step = 16): { pull: Pull; at: number } {
  let pull = startPull(100, 0);
  let at = 0;
  for (const y of points) pull = movePull(pull, y, (at += step));
  return { pull, at };
}

describe("pulling a sheet down", () => {
  it("follows the finger down, never up", () => {
    expect(pullOffset(drag([110, 130]).pull)).toBe(30);
    expect(pullOffset(drag([90, 40]).pull)).toBe(0);
    // Back above where it started: the sheet is home again.
    expect(pullOffset(drag([160, 95]).pull)).toBe(0);
  });

  it("closes when it was pulled far enough, however slowly", () => {
    const slow = drag(Array.from({ length: 60 }, (_, i) => 100 + i * 3.4), 30);
    expect(pullCloses(slow.pull, 600, slow.at + 500)).toBe(true);
    // A third of a low sheet is enough.
    const low = drag([140, 180, 205], 200);
    expect(pullCloses(low.pull, 300, low.at + 500)).toBe(true);
    expect(pullCloses(low.pull, 900, low.at + 500)).toBe(false);
  });

  it("closes on a flick, not on a tap that slipped", () => {
    const flick = drag([112, 130, 152]);
    expect(pullCloses(flick.pull, 600, flick.at + 10)).toBe(true);
    const slip = drag([104, 110, 118]);
    expect(pullCloses(slip.pull, 600, slip.at + 10)).toBe(false);
  });

  it("stays when the finger rested before it let go, or went back up", () => {
    const rested = drag([112, 130, 152]);
    expect(pullCloses(rested.pull, 600, rested.at + 300)).toBe(false);
    const back = drag([140, 180, 160, 140]);
    expect(pullCloses(back.pull, 600, back.at + 10)).toBe(false);
  });

  it("takes two events at the same moment", () => {
    const pull = movePull(startPull(100, 5), 130, 5);
    expect(pull).toMatchObject({ lastY: 130, speed: 0 });
  });
});
