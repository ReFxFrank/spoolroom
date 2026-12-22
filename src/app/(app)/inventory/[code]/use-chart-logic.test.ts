import { describe, expect, it } from "vitest";
import { areaClip, filamentFill, linePath, spoolStory, stepAt, stepCorners, type UseEvent } from "./use-chart-logic";

const DAY = 86_400_000;
const event = (day: number, remainingG: number | null, gramsDelta: number | null, kind = "manual"): UseEvent => ({
  spoolId: 1,
  kind,
  occurredAt: new Date(day * DAY),
  gramsDelta,
  remainingG,
});
const spool = { productId: 1, initialNetG: 1000, openedAt: null, ended: false };
// Newest first, as the service returns them.
const story = [event(8, 700, -200), event(4, 900, -100), event(0, 1000, null, "initial")];

describe("spoolStory", () => {
  it("places each change on the plot, from the first event to now", () => {
    const s = spoolStory(story, spool, 10 * DAY)!;
    expect(s.steps.map((p) => [p.x, Math.round(p.y * 100) / 100])).toEqual([
      [0, 0],
      [0.4, 0.1],
      [0.8, 0.3],
    ]);
    expect(s).toMatchObject({ from: 0, to: 10 * DAY, maxG: 1000, usedG: 300, usedSince: 4 * DAY });
  });

  it("says since when it was open, if it was opened before the first use", () => {
    expect(spoolStory(story, { ...spool, openedAt: new Date(2 * DAY) }, 10 * DAY)!.usedSince).toBe(2 * DAY);
    expect(spoolStory(story, { ...spool, openedAt: new Date(6 * DAY) }, 10 * DAY)!.usedSince).toBe(4 * DAY);
  });

  it("ends an empty spool's story with its last change", () => {
    const s = spoolStory(story, { ...spool, ended: true }, 100 * DAY)!;
    expect(s.to).toBe(8 * DAY);
    expect(s.steps.at(-1)!.x).toBe(1);
  });

  it("takes corrections back and keeps a spool that weighs more than it should on the plot", () => {
    const s = spoolStory([event(3, 1050, 150), event(2, 900, -100), event(0, 1000, null, "initial")], spool, 4 * DAY);
    expect(s).toBeNull(); // all of the use was corrected away
    const over = spoolStory([event(3, 900, -150), event(2, 1050, 50), event(0, 1000, null, "initial")], spool, 4 * DAY)!;
    expect(over.maxG).toBe(1050);
    expect(over.steps.every((p) => p.y >= 0 && p.y <= 1)).toBe(true);
  });

  it("draws nothing without use", () => {
    expect(spoolStory([], spool, DAY)).toBeNull();
    expect(spoolStory([event(0, 1000, null, "initial")], spool, DAY)).toBeNull();
    expect(spoolStory([event(1, null, null), event(0, 1000, null, "initial")], spool, DAY)).toBeNull();
  });
});

describe("drawing", () => {
  const corners = stepCorners([
    { x: 0, y: 0 },
    { x: 0.5, y: 0.25 },
  ]);

  it("steps, never slopes, and runs to the right edge", () => {
    expect(corners).toEqual([
      [0, 0],
      [0.5, 0],
      [0.5, 0.25],
      [1, 0.25],
    ]);
    expect(linePath(corners)).toBe("M0 0L50 0L50 25L100 25");
    expect(areaClip(corners)).toBe("polygon(0% 100%, 0% 0%, 50% 0%, 50% 25%, 100% 25%, 100% 100%)");
  });

  it("finds what the spool held under the finger", () => {
    const steps = [{ x: 0 }, { x: 0.5 }];
    expect(stepAt(steps, 0.49)).toBe(steps[0]);
    expect(stepAt(steps, 0.5)).toBe(steps[1]);
    expect(stepAt([], 0.5)).toBeNull();
  });

  it("fills with the filament: plain, striped in order, or hatched", () => {
    expect(filamentFill(["#DE4343"])).toBe("#DE4343");
    expect(filamentFill(["#111111", "#222222"])).toBe("linear-gradient(120deg, #111111 0% 50%, #222222 50% 100%)");
    expect(filamentFill([])).toContain("--swatch-unknown-a");
  });
});
