import { describe, expect, it } from "vitest";
import {
  fullLoadTarget,
  IDLE_RELOAD_AFTER_MS,
  safeToRefresh,
  safeToReload,
  shouldCheckForUpdate,
  shouldRefreshData,
  shouldReloadForUpdate,
  UPDATE_CHECK_MS,
  type LinkClick,
  type PageCalm,
} from "./freshness";

const calm: PageCalm = { fieldFocused: false, overlayOpen: false, edited: false };
const NOW = 1_000_000_000;

describe("safe moments", () => {
  it("reloads only with no focus, no open sheet and nothing typed", () => {
    expect(safeToReload(calm)).toBe(true);
    expect(safeToReload({ ...calm, fieldFocused: true })).toBe(false);
    expect(safeToReload({ ...calm, overlayOpen: true })).toBe(false);
    expect(safeToReload({ ...calm, edited: true })).toBe(false);
  });

  it("refreshes data even after typing (refresh keeps it), but not under a field or sheet", () => {
    expect(safeToRefresh({ ...calm, edited: true })).toBe(true);
    expect(safeToRefresh({ ...calm, fieldFocused: true })).toBe(false);
    expect(safeToRefresh({ ...calm, overlayOpen: true })).toBe(false);
  });
});

describe("shouldReloadForUpdate", () => {
  const base = { updateReady: true, trigger: "return" as const, calm, online: true, now: NOW, lastInputAt: NOW };

  it("reloads on return when an update is waiting", () => {
    expect(shouldReloadForUpdate(base)).toBe(true);
  });

  it("never reloads without an update, offline, or with something to lose", () => {
    expect(shouldReloadForUpdate({ ...base, updateReady: false })).toBe(false);
    expect(shouldReloadForUpdate({ ...base, online: false })).toBe(false);
    expect(shouldReloadForUpdate({ ...base, calm: { ...calm, edited: true } })).toBe(false);
    expect(shouldReloadForUpdate({ ...base, calm: { ...calm, overlayOpen: true } })).toBe(false);
  });

  it("waits for a minute without input on a visible screen", () => {
    expect(shouldReloadForUpdate({ ...base, trigger: "idle", lastInputAt: NOW - IDLE_RELOAD_AFTER_MS + 1 })).toBe(false);
    expect(shouldReloadForUpdate({ ...base, trigger: "idle", lastInputAt: NOW - IDLE_RELOAD_AFTER_MS })).toBe(true);
  });
});

describe("shouldRefreshData", () => {
  const base = { trigger: "return" as const, calm, online: true, now: NOW, lastInputAt: NOW, lastRefreshAt: NOW, hiddenAt: NOW - 20_000 };

  it("refreshes on return after 15 s away, not after a glance", () => {
    expect(shouldRefreshData(base)).toBe(true);
    expect(shouldRefreshData({ ...base, hiddenAt: NOW - 5_000 })).toBe(false);
    expect(shouldRefreshData({ ...base, hiddenAt: null })).toBe(false);
  });

  it("refreshes an idle screen once a minute", () => {
    const idle = { ...base, trigger: "idle" as const, hiddenAt: null };
    expect(shouldRefreshData({ ...idle, lastInputAt: NOW - 30_000, lastRefreshAt: NOW - 60_000 })).toBe(true);
    expect(shouldRefreshData({ ...idle, lastInputAt: NOW - 10_000, lastRefreshAt: NOW - 60_000 })).toBe(false);
    expect(shouldRefreshData({ ...idle, lastInputAt: NOW - 30_000, lastRefreshAt: NOW - 30_000 })).toBe(false);
  });

  it("skips offline and while a field or sheet is in use", () => {
    expect(shouldRefreshData({ ...base, online: false })).toBe(false);
    expect(shouldRefreshData({ ...base, calm: { ...calm, fieldFocused: true } })).toBe(false);
    expect(shouldRefreshData({ ...base, calm: { ...calm, overlayOpen: true } })).toBe(false);
  });
});

describe("shouldCheckForUpdate", () => {
  it("asks at most every few minutes", () => {
    expect(shouldCheckForUpdate(NOW, NOW - UPDATE_CHECK_MS + 1)).toBe(false);
    expect(shouldCheckForUpdate(NOW, NOW - UPDATE_CHECK_MS)).toBe(true);
  });
});

describe("fullLoadTarget", () => {
  const here = "https://spoolroom.example.com/inventory?status=open";
  const click: LinkClick = {
    button: 0,
    modifier: false,
    defaultPrevented: false,
    href: "https://spoolroom.example.com/shopping",
    target: null,
    download: false,
    origin: "https://spoolroom.example.com",
  };

  it("turns a plain in-app link tap into a full load", () => {
    expect(fullLoadTarget(click, here)).toBe("https://spoolroom.example.com/shopping");
    expect(fullLoadTarget({ ...click, target: "_self" }, here)).toBe("https://spoolroom.example.com/shopping");
  });

  it("leaves other clicks alone", () => {
    expect(fullLoadTarget({ ...click, href: null }, here)).toBeNull();
    expect(fullLoadTarget({ ...click, button: 1 }, here)).toBeNull();
    expect(fullLoadTarget({ ...click, modifier: true }, here)).toBeNull();
    expect(fullLoadTarget({ ...click, defaultPrevented: true }, here)).toBeNull();
    expect(fullLoadTarget({ ...click, target: "_blank" }, here)).toBeNull();
    expect(fullLoadTarget({ ...click, download: true }, here)).toBeNull();
    expect(fullLoadTarget({ ...click, href: "https://us.store.bambulab.com/x" }, here)).toBeNull();
    expect(fullLoadTarget({ ...click, href: "https://spoolroom.example.com/api/export/spools" }, here)).toBeNull();
    expect(fullLoadTarget({ ...click, href: "https://spoolroom.example.com/inventory?status=open#top" }, here)).toBeNull();
  });
});
