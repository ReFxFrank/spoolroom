import { describe, expect, it } from "vitest";
import {
  amsRemainText,
  bannerViewer,
  filterSpoolOptions,
  formatAgo,
  formatMinutes,
  humidityText,
  phaseLabel,
  rankSpoolOptions,
  remainingSourceText,
  RefreshThrottle,
  signedGrams,
  syncBanners,
  trayMaterial,
  type BannerInput,
  type SpoolOption,
} from "./printer-sync-logic";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

describe("formatAgo / formatMinutes", () => {
  it.each([
    [null, "never"],
    [NOW - 1000, "just now"],
    [NOW - 45_000, "45 s ago"],
    [NOW - 12 * 60_000, "12 min ago"],
    [NOW - 3 * 3_600_000, "3 h ago"],
    [NOW - 3 * DAY, "3 days ago"],
    [NOW + 4 * 60_000, "in 4 min"],
  ])("%s -> %s", (at, text) => {
    expect(formatAgo(at, NOW)).toBe(text);
  });

  it("formats remaining print time", () => {
    expect(formatMinutes(12)).toBe("12 min");
    expect(formatMinutes(95)).toBe("1 h 35 min");
    expect(formatMinutes(120)).toBe("2 h");
    expect(formatMinutes(null)).toBeNull();
    expect(formatMinutes(-1)).toBeNull();
  });
});

describe("syncBanners", () => {
  const base: BannerInput = {
    phase: "connected",
    message: null,
    account: { expiringSoon: false, daysLeft: 60, expiresAt: NOW + 60 * DAY, expired: false, rejected: false },
    cloud: { cooldown: null },
  };

  it("shows nothing when all is well", () => {
    expect(syncBanners(base, NOW)).toEqual([]);
  });

  it("warns 7 days before the token expires, with a reconnect link", () => {
    const b = syncBanners({ ...base, account: { ...base.account!, expiringSoon: true, daysLeft: 3, expiresAt: NOW + 3 * DAY } }, NOW);
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ key: "expiring", tone: "warning", reconnect: true, title: "Bambu sign-in expires in 3 days" });
  });

  it("asks to reconnect when the token was refused, expired or can't be read (and drops the expiry warning)", () => {
    expect(syncBanners({ ...base, account: { ...base.account!, rejected: true, expiringSoon: true } }, NOW).map((b) => b.key)).toEqual(["reconnect"]);
    expect(syncBanners({ ...base, account: { ...base.account!, expired: true } }, NOW)[0].body).toMatch(/expired/);
    expect(syncBanners({ ...base, phase: "token_unreadable" }, NOW)[0].body).toMatch(/secrets key/);
  });

  it("shows a Bambu Cloud block only while it lasts, never for other cooldowns", () => {
    const blocked = { kind: "blocked", until: NOW + 3_600_000, message: "Bambu Cloud's bot protection refused the request." };
    expect(syncBanners({ ...base, cloud: { cooldown: blocked } }, NOW).map((b) => b.key)).toEqual(["blocked"]);
    expect(syncBanners({ ...base, cloud: { cooldown: { ...blocked, until: NOW - 1 } } }, NOW)).toEqual([]);
    expect(syncBanners({ ...base, cloud: { cooldown: { ...blocked, kind: "rate_limited" } } }, NOW)).toEqual([]);
  });

  it("explains a missing secrets key without a reconnect link", () => {
    const b = syncBanners({ ...base, account: null, phase: "key_missing", message: "Printer sync needs SPOOLROOM_SECRETS_KEY" }, NOW);
    expect(b).toEqual([expect.objectContaining({ key: "secrets_key", reconnect: false, body: "Printer sync needs SPOOLROOM_SECRETS_KEY" })]);
  });

  it("tells a household member to ask the owner, with no reconnect link (the connection is owner-only)", () => {
    const member = bannerViewer({ kind: "member", memberId: 2, displayName: "Alex" }, "Robin");
    expect(member).toEqual({ kind: "member", ownerName: "Robin" });
    expect(bannerViewer({ kind: "owner" }, "Robin")).toEqual({ kind: "owner" });
    const expiring = syncBanners({ ...base, account: { ...base.account!, expiringSoon: true, daysLeft: 3, expiresAt: NOW + 3 * DAY } }, NOW, member);
    expect(expiring[0]).toMatchObject({ key: "expiring", reconnect: false });
    expect(expiring[0].body).toMatch(/Ask Robin to reconnect the Bambu account before /);
    const rejected = syncBanners({ ...base, account: { ...base.account!, rejected: true } }, NOW, member);
    expect(rejected[0]).toMatchObject({ key: "reconnect", reconnect: false, title: "Printer sync needs a reconnect" });
    expect(rejected[0].body).toMatch(/Ask Robin to reconnect the Bambu account\.$/);
    expect(rejected[0].body).not.toMatch(/email code/);
    // The default owner name never reads "Ask Owner".
    expect(syncBanners({ ...base, account: { ...base.account!, expired: true } }, NOW, { kind: "member", ownerName: "Owner" })[0].body).toMatch(
      /Only the owner can reconnect the Bambu account\.$/,
    );
  });

  it("labels every phase", () => {
    expect(phaseLabel("connected")).toBe("Connected");
    expect(phaseLabel("token_rejected")).toBe("Reconnect needed");
    expect(phaseLabel("off")).toBe("Off on this server");
  });
});

describe("slot texts", () => {
  it("puts the air in an AMS in words, never the word from the percentage", () => {
    expect(humidityText(5, 16)).toBe("Dry, 16%");
    expect(humidityText(3, 41.6)).toBe("Moderate, 42%");
    expect(humidityText(null, 34.4)).toBe("34% humidity");
    expect(humidityText(4, null)).toBe("Dry");
    expect(humidityText(2, null)).toBe("Damp");
    expect(humidityText(1, null)).toBe("Wet");
    expect(humidityText(null, null)).toBeNull();
    expect(humidityText(0, null)).toBeNull();
  });

  it("prefers the sub brand, keeps AMS remain honest", () => {
    expect(trayMaterial({ subBrands: "PLA Basic", type: "PLA" })).toBe("PLA Basic");
    expect(trayMaterial({ subBrands: null, type: "PETG" })).toBe("PETG");
    expect(amsRemainText({ remainPct: 62, remainG: 620.4 })).toBe("62% · 620 g");
    expect(amsRemainText({ remainPct: null, remainG: null })).toBeNull();
    expect(signedGrams(-18.2)).toBe("−18 g");
    expect(signedGrams(42)).toBe("+42 g");
  });
});

function opt(id: number, over: Partial<SpoolOption>): SpoolOption {
  return {
    id,
    code: `S-${String(id).padStart(4, "0")}`,
    seq: id,
    status: "sealed",
    colorName: "Color",
    swatchHex: null,
    storeHex: null,
    productLabel: "Brand PLA Color",
    material: "PLA",
    remainingG: 1000,
    initialNetG: 1000,
    locationId: null,
    locationLabel: null,
    searchText: `s-${String(id).padStart(4, "0")} brand pla color`,
    ...over,
  };
}

describe("rankSpoolOptions (This slot holds ...)", () => {
  const options = [
    opt(1, { material: "PETG", storeHex: "#1F6FD0", status: "open" }),
    opt(2, { material: "PLA", storeHex: "#D357FE", status: "sealed", searchText: "s-0002 polymaker pla lilac" }),
    opt(3, { material: "PLA", storeHex: "#FFFFFF", status: "open" }),
    opt(4, { material: "PLA", storeHex: "#D357FE", status: "open" }),
    opt(5, { material: "PLA", status: "empty" }),
    opt(6, { material: "PLA", storeHex: "#FFFFFF", status: "loaded", locationId: 77 }),
  ];

  it("puts same material and color first, open before sealed; drops empty spools", () => {
    const r = rankSpoolOptions(options, { type: "pla", hex: "#D357FEFF", locationId: null });
    expect(r.map((x) => x.option.id)).toEqual([4, 2, 3, 6, 1]);
    expect(r[0]).toMatchObject({ matches: true, reason: "PLA, same color as the AMS reports" });
    expect(r[2]).toMatchObject({ matches: true, reason: "PLA, as the AMS reports" });
    expect(r[4]).toMatchObject({ matches: false, reason: null });
  });

  it("puts the slot's own spool first within its group, and works without a reading", () => {
    expect(rankSpoolOptions(options, { type: "PLA", hex: null, locationId: 77 }).map((x) => x.option.id)).toEqual([6, 3, 4, 2, 1]);
    expect(rankSpoolOptions(options, { type: null, hex: null, locationId: null }).map((x) => x.option.id)).toEqual([1, 3, 4, 6, 2]);
  });

  it("filters by every typed word", () => {
    const r = rankSpoolOptions(options, { type: null, hex: null, locationId: null });
    expect(filterSpoolOptions(r, "Lilac polymaker").map((x) => x.option.id)).toEqual([2]);
    expect(filterSpoolOptions(r, "  ")).toHaveLength(5);
  });
});

describe("RefreshThrottle", () => {
  function setup() {
    let now = 0;
    const timers: { fn: () => void; at: number; cleared: boolean }[] = [];
    let fired = 0;
    const t = new RefreshThrottle(2000, () => fired++, {
      now: () => now,
      set: (fn, ms) => {
        const x = { fn, at: now + ms, cleared: false };
        timers.push(x);
        return x;
      },
      clear: (x) => {
        (x as { cleared: boolean }).cleared = true;
      },
    });
    const advance = (ms: number) => {
      now += ms;
      for (const x of timers.filter((y) => !y.cleared && y.at <= now)) {
        x.cleared = true;
        x.fn();
      }
    };
    return { t, advance, fired: () => fired };
  }

  it("fires at once, then collapses a burst into one trailing call", () => {
    const { t, advance, fired } = setup();
    t.poke();
    expect(fired()).toBe(1);
    t.poke();
    t.poke();
    t.poke();
    expect(fired()).toBe(1);
    expect(t.pending).toBe(true);
    advance(2000);
    expect(fired()).toBe(2);
    advance(5000);
    t.poke();
    expect(fired()).toBe(3);
  });

  it("cancel drops the pending call", () => {
    const { t, advance, fired } = setup();
    t.poke();
    t.poke();
    t.cancel();
    advance(5000);
    expect(fired()).toBe(1);
  });
});

describe("remainingSourceText", () => {
  it("names where a slot's grams come from", () => {
    expect(["ams", "estimate", "weigh_in", "manual"].map((s) => remainingSourceText(s as "ams"))).toEqual(["AMS estimate", "Estimate", "Weighed", "Set by hand"]);
  });
});
