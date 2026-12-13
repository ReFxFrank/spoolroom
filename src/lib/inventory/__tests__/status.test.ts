import { describe, expect, it } from "vitest";
import { SPOOL_STATUSES, type SpoolStatus } from "@/db/schema/inventory";
import {
  canTransition,
  SPOOL_TRANSITIONS,
  STATUS_ACTION_LABEL,
  statusActionLabel,
  transitionPatch,
} from "../status";

const ALLOWED: Record<SpoolStatus, SpoolStatus[]> = {
  ordered: ["sealed", "open", "archived"],
  sealed: ["open", "loaded", "archived"],
  open: ["loaded", "empty", "archived"],
  loaded: ["open", "empty", "archived"],
  empty: ["open", "archived"],
  archived: ["sealed", "open", "empty"],
};

const now = new Date("2026-12-11T15:00:00Z");
const earlier = new Date("2026-11-01T10:00:00Z");

describe("transition matrix", () => {
  it("covers every status", () => {
    expect(Object.keys(SPOOL_TRANSITIONS).sort()).toEqual([...SPOOL_STATUSES].sort());
  });

  for (const from of SPOOL_STATUSES) {
    for (const to of SPOOL_STATUSES) {
      const expected = ALLOWED[from].includes(to);
      it(`${from} -> ${to} is ${expected ? "allowed" : "refused"}`, () => {
        expect(canTransition(from, to)).toBe(expected);
        if (!expected) expect(() => transitionPatch(from, to, now)).toThrow(RangeError);
      });
    }
  }

  it("never allows going back to ordered, open -> sealed or sealed -> empty", () => {
    for (const from of SPOOL_STATUSES) expect(canTransition(from, "ordered")).toBe(false);
    expect(canTransition("open", "sealed")).toBe(false);
    expect(canTransition("sealed", "empty")).toBe(false);
  });
  it("lets every non-archived status be archived", () => {
    for (const from of SPOOL_STATUSES.filter((s) => s !== "archived")) expect(canTransition(from, "archived")).toBe(true);
  });
});

describe("transitionPatch", () => {
  it("ordered -> sealed stamps receivedAt", () => {
    expect(transitionPatch("ordered", "sealed", now)).toEqual({ status: "sealed", receivedAt: now });
  });
  it("ordered -> open stamps receivedAt and openedAt", () => {
    expect(transitionPatch("ordered", "open", now)).toEqual({ status: "open", receivedAt: now, openedAt: now });
  });
  it("sealed -> loaded stamps openedAt (and receivedAt if missing)", () => {
    expect(transitionPatch("sealed", "loaded", now, { receivedAt: earlier })).toEqual({ status: "loaded", openedAt: now });
    expect(transitionPatch("sealed", "loaded", now)).toEqual({ status: "loaded", receivedAt: now, openedAt: now });
  });
  it("never overwrites a date that is already set", () => {
    expect(transitionPatch("sealed", "open", now, { receivedAt: earlier, openedAt: earlier })).toEqual({ status: "open" });
    expect(transitionPatch("ordered", "sealed", now, { receivedAt: earlier })).toEqual({ status: "sealed" });
    expect(transitionPatch("open", "empty", now, { emptiedAt: earlier })).toEqual({
      status: "empty",
      remainingG: 0,
      remainingSource: "manual",
    });
  });
  it("loaded -> open (unloaded) changes only the status when openedAt is set", () => {
    expect(transitionPatch("loaded", "open", now, { openedAt: earlier })).toEqual({ status: "open" });
  });
  it("-> empty stamps emptiedAt and sets remaining to 0 (manual)", () => {
    expect(transitionPatch("loaded", "empty", now, { openedAt: earlier })).toEqual({
      status: "empty",
      emptiedAt: now,
      remainingG: 0,
      remainingSource: "manual",
    });
  });
  it("empty -> open clears emptiedAt", () => {
    expect(transitionPatch("empty", "open", now, { openedAt: earlier, emptiedAt: earlier })).toEqual({
      status: "open",
      emptiedAt: null,
    });
  });
  it("-> archived stamps archivedAt", () => {
    expect(transitionPatch("empty", "archived", now)).toEqual({ status: "archived", archivedAt: now });
  });
  it("leaving archived clears archivedAt, and the emptied / opened dates that no longer apply", () => {
    expect(transitionPatch("archived", "sealed", now, { archivedAt: earlier, receivedAt: earlier })).toEqual({
      status: "sealed",
      archivedAt: null,
      openedAt: null,
      emptiedAt: null,
    });
    expect(
      transitionPatch("archived", "open", now, { archivedAt: earlier, openedAt: earlier, emptiedAt: earlier }),
    ).toEqual({
      status: "open",
      archivedAt: null,
      emptiedAt: null,
    });
    expect(transitionPatch("archived", "empty", now, { archivedAt: earlier, emptiedAt: earlier })).toEqual({
      status: "empty",
      archivedAt: null,
      remainingG: 0,
      remainingSource: "manual",
    });
  });
});

describe("labels", () => {
  it("has an action label for every status", () => {
    for (const s of SPOOL_STATUSES) expect(STATUS_ACTION_LABEL[s]).toBeTruthy();
    expect(STATUS_ACTION_LABEL.sealed).toBe("Mark received");
    expect(STATUS_ACTION_LABEL.archived).toBe("Archive");
  });
  it("words corrections differently", () => {
    expect(statusActionLabel("loaded", "open")).toBe("Mark unloaded");
    expect(statusActionLabel("sealed", "open")).toBe("Mark opened");
    expect(statusActionLabel("empty", "open")).toBe("Not empty after all");
    expect(statusActionLabel("archived", "sealed")).toBe("Restore as sealed");
  });
});
