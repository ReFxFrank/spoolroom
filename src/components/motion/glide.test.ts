import { describe, expect, it } from "vitest";
import { glideFor } from "./glide";

const still = { x: 0, y: 0 };
const view = { from: -200, to: 800 };

describe("glideFor", () => {
  it("starts where the item stood", () => {
    expect(glideFor({ x: 0, y: 212 }, { x: 121, y: 0 }, still, view)).toEqual({ kind: "move", dx: -121, dy: 212 });
  });

  it("does nothing for an item that stays, or moved less than a pixel", () => {
    expect(glideFor({ x: 10, y: 10 }, { x: 10, y: 10.4 }, still, view)).toBeNull();
  });

  it("carries on from where an unfinished glide has got to", () => {
    // Was on its way to 100 and still 30 above it when it had to go back to 0.
    expect(glideFor({ x: 0, y: 100 }, { x: 0, y: 0 }, { x: 0, y: -30 }, view)).toEqual({ kind: "move", dx: 0, dy: 70 });
    // Same place as before, but not there yet.
    expect(glideFor({ x: 0, y: 100 }, { x: 0, y: 100 }, { x: 0, y: -30 }, view)).toEqual({ kind: "move", dx: 0, dy: -30 });
  });

  it("brings new items in, and only those on the screen", () => {
    expect(glideFor(undefined, { x: 0, y: 40 }, still, view)).toEqual({ kind: "arrive" });
    expect(glideFor(undefined, { x: 0, y: 4000 }, still, view)).toBeNull();
  });

  it("moves an item that comes from or goes to the screen, not one that never touches it", () => {
    expect(glideFor({ x: 0, y: 4000 }, { x: 0, y: 40 }, still, view)?.kind).toBe("move");
    expect(glideFor({ x: 0, y: 40 }, { x: 0, y: 4000 }, still, view)?.kind).toBe("move");
    expect(glideFor({ x: 0, y: 4000 }, { x: 0, y: 5000 }, still, view)).toBeNull();
  });
});
