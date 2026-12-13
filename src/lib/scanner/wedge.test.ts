import { describe, expect, it } from "vitest";
import { createWedgeDetector, stripBurst, wedgeChar, type WedgeAction, type WedgeKey } from "./wedge";

/** Feeds a string as key events starting at t0 with a fixed gap; returns every action. */
interface TypeOpts {
  t0?: number;
  gap?: number;
  editable?: boolean;
  suffix?: string | null;
  suffixGap?: number;
}

function type(det: ReturnType<typeof createWedgeDetector>, text: string, opts: TypeOpts = {}): { actions: WedgeAction[]; end: number } {
  const { t0 = 1000, gap = 8, editable = false, suffix = "Enter" } = opts;
  const suffixGap = opts.suffixGap ?? gap;
  const actions: WedgeAction[] = [];
  let t = t0;
  for (const ch of text) {
    const code = /[0-9]/.test(ch) ? `Digit${ch}` : `Key${ch.toUpperCase()}`;
    actions.push(det.handle({ key: ch, code, timeStamp: t, editable }));
    t += gap;
  }
  if (suffix) {
    t += suffixGap - gap;
    actions.push(det.handle({ key: suffix, code: suffix, timeStamp: t, editable }));
  }
  return { actions, end: t };
}

const last = (a: WedgeAction[]) => a[a.length - 1];

describe("wedgeChar", () => {
  it("reads digits from event.code so the layout can't change them", () => {
    // AZERTY: the digit row types symbols without Shift.
    expect(wedgeChar("&", "Digit1")).toBe("1");
    expect(wedgeChar("à", "Digit0")).toBe("0");
    expect(wedgeChar("7", "Numpad7")).toBe("7");
  });
  it("uses event.key for other printable keys and ignores control keys", () => {
    expect(wedgeChar("S", "KeyS")).toBe("S");
    expect(wedgeChar("-", "Minus")).toBe("-");
    expect(wedgeChar("Shift", "ShiftLeft")).toBeNull();
    expect(wedgeChar("Enter", "Enter")).toBeNull();
  });
});

describe("createWedgeDetector", () => {
  it("detects a fast 13-digit burst ending in Enter", () => {
    const det = createWedgeDetector();
    const { actions } = type(det, "6975337036321");
    expect(last(actions)).toEqual({ type: "scan", text: "6975337036321", editable: false });
  });

  it("accepts Tab as a suffix", () => {
    const det = createWedgeDetector();
    const { actions } = type(det, "4006381333931", { suffix: "Tab" });
    expect(last(actions).type).toBe("scan");
  });

  it("swallows burst keys after the first outside fields (no shortcut misfires)", () => {
    const det = createWedgeDetector();
    const { actions } = type(det, "S-0042XX");
    expect(actions[0]).toEqual({ type: "pass" });
    expect(actions.slice(1, -1).every((a) => a.type === "swallow")).toBe(true);
    expect(last(actions)).toEqual({ type: "scan", text: "S-0042XX", editable: false });
  });

  it("ignores human typing (gaps over 50 ms)", () => {
    const det = createWedgeDetector();
    const { actions } = type(det, "6975337036321", { gap: 120 });
    expect(actions.every((a) => a.type === "pass")).toBe(true);
  });

  it("rejects bursts shorter than the minimum length", () => {
    const det = createWedgeDetector();
    expect(last(type(det, "12345").actions)).toEqual({ type: "pass" });
    expect(last(type(det, "123456", { t0: 5000 }).actions).type).toBe("scan");
  });

  it("rejects a burst with one slow gap in the middle", () => {
    const det = createWedgeDetector();
    const a = type(det, "123", { suffix: null });
    // 80 ms pause, then a fast tail that alone is too short.
    const b = type(det, "4567", { t0: a.end + 80 });
    expect(last(b.actions)).toEqual({ type: "pass" });
  });

  it("drops a burst whose Enter comes much later", () => {
    const det = createWedgeDetector();
    const { actions } = type(det, "6975337036321", { suffixGap: 400 });
    expect(last(actions)).toEqual({ type: "pass" });
  });

  it("never swallows inside a text field, but takes a clearly fast burst on Enter", () => {
    const det = createWedgeDetector();
    const { actions } = type(det, "6975337036321", { editable: true, gap: 10 });
    expect(actions.slice(0, -1).every((a) => a.type === "pass")).toBe(true);
    expect(last(actions)).toEqual({ type: "scan", text: "6975337036321", editable: true });
  });

  it("is stricter inside a text field (average gap must be <= 35 ms)", () => {
    const det = createWedgeDetector();
    const inField = type(det, "6975337036321", { editable: true, gap: 45 });
    expect(last(inField.actions)).toEqual({ type: "pass" });
    const outside = type(det, "6975337036321", { t0: 10_000, gap: 45 });
    expect(last(outside.actions).type).toBe("scan");
  });

  it("lets a two-key typing roll through in a field", () => {
    const det = createWedgeDetector();
    const { actions } = type(det, "ab", { editable: true, gap: 20, suffix: "Enter" });
    expect(actions.every((a) => a.type === "pass")).toBe(true);
  });

  it("resets on modifier keys and on non-printable keys", () => {
    const det = createWedgeDetector();
    type(det, "697533", { suffix: null });
    expect(det.handle({ key: "c", code: "KeyC", timeStamp: 1050, editable: false, modifier: true })).toEqual({ type: "pass" });
    expect(det.collecting).toBe(false);
    type(det, "697533", { t0: 2000, suffix: null });
    det.handle({ key: "ArrowLeft", code: "ArrowLeft", timeStamp: 2050, editable: false });
    expect(det.collecting).toBe(false);
  });

  it("ignores Shift between characters (scanners use it for capitals)", () => {
    const det = createWedgeDetector();
    const keys: WedgeKey[] = [];
    let t = 0;
    for (const ch of "ABC123") {
      keys.push({ key: "Shift", code: "ShiftLeft", timeStamp: (t += 2), editable: false });
      keys.push({ key: ch, code: /\d/.test(ch) ? `Digit${ch}` : `Key${ch}`, timeStamp: (t += 6), editable: false });
    }
    keys.push({ key: "Enter", code: "Enter", timeStamp: (t += 6), editable: false });
    const actions = keys.map((k) => det.handle(k));
    expect(last(actions)).toEqual({ type: "scan", text: "ABC123", editable: false });
  });

  it("flushes a suffix-less burst after idle, then swallows a late Enter", () => {
    const det = createWedgeDetector();
    const { end } = type(det, "6975337036321", { suffix: null });
    expect(det.flush(end + 50)).toBeNull(); // too soon
    expect(det.flush(end + 200)).toBe("6975337036321");
    expect(det.handle({ key: "Enter", code: "Enter", timeStamp: end + 250, editable: false })).toEqual({ type: "swallow" });
    expect(det.handle({ key: "Enter", code: "Enter", timeStamp: end + 2000, editable: false })).toEqual({ type: "pass" });
  });

  it("does not flush slow typing or bursts typed into a field", () => {
    const det = createWedgeDetector();
    const slow = type(det, "123456789", { gap: 90, suffix: null });
    expect(det.flush(slow.end + 500)).toBeNull();
    const field = type(det, "6975337036321", { t0: 50_000, editable: true, suffix: null });
    expect(det.flush(field.end + 500)).toBeNull();
  });
});

describe("stripBurst", () => {
  it("removes the scanned text just before the caret", () => {
    expect(stripBurst("Jade 4006381333931", "4006381333931", 18)).toEqual({ value: "Jade ", caret: 5 });
    expect(stripBurst("ab123456cd", "123456", 8)).toEqual({ value: "abcd", caret: 2 });
  });
  it("falls back to the last occurrence, or null when absent", () => {
    expect(stripBurst("x123456y", "123456", null)).toEqual({ value: "xy", caret: 1 });
    expect(stripBurst("nothing", "123456", 3)).toBeNull();
  });
});
