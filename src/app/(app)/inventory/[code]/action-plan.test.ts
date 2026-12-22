import { describe, expect, it } from "vitest";
import { SPOOL_STATUSES } from "@/db/schema/inventory";
import { SPOOL_TRANSITIONS } from "@/lib/inventory/status";
import { actionPlan, arrivalSheet, stepWord } from "./action-plan";

describe("actionPlan", () => {
  it("offers every allowed status step exactly once, as a tile or under More actions", () => {
    for (const status of SPOOL_STATUSES) {
      const allowed = SPOOL_TRANSITIONS[status];
      const plan = actionPlan(status, allowed);
      const steps = [...plan.tiles.flatMap((s) => (typeof s === "string" ? [] : [s.to])), ...plan.moreSteps];
      expect([...steps].sort()).toEqual([...allowed].sort());
      expect(plan.tiles.length).toBeLessThanOrEqual(4);
    }
  });

  it("leads with what a spool in that state is waiting for", () => {
    expect(actionPlan("ordered", SPOOL_TRANSITIONS.ordered).tiles[0]).toEqual({ to: "sealed" });
    expect(actionPlan("sealed", SPOOL_TRANSITIONS.sealed).tiles).toContainEqual({ to: "open" });
    expect(actionPlan("loaded", SPOOL_TRANSITIONS.loaded).tiles).toEqual(["weigh", "move", "dry", { to: "empty" }]);
    expect(actionPlan("empty", SPOOL_TRANSITIONS.empty).tiles[0]).toEqual({ to: "archived" });
  });

  it("never offers weighing or moving an archived spool, and keeps weighing an ordered one", () => {
    const archived = actionPlan("archived", SPOOL_TRANSITIONS.archived);
    expect(archived.tiles.filter((s) => typeof s === "string")).toEqual([]);
    expect(archived.weighInMore).toBe(false);
    expect(actionPlan("ordered", SPOOL_TRANSITIONS.ordered).weighInMore).toBe(true);
  });
});

describe("words", () => {
  it("shortens a step to one word", () => {
    expect(stepWord("ordered", "sealed")).toBe("Received");
    expect(stepWord("loaded", "empty")).toBe("Empty");
    expect(stepWord("empty", "open")).toBe("Not empty");
    expect(stepWord("archived", "open")).toBe("Restore as open");
  });

  it("reads only the sheets it knows from the address", () => {
    expect(arrivalSheet("weigh")).toBe("weigh");
    expect(arrivalSheet("empty")).toBeNull();
    expect(arrivalSheet(null)).toBeNull();
  });
});
