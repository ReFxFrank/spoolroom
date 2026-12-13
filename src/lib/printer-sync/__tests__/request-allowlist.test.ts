import { describe, expect, it } from "vitest";
import {
  ALLOWED_PAYLOADS,
  createStatusRequester,
  minIntervalFor,
  STATUS_REQUEST_MIN_INTERVAL_MS,
  STATUS_REQUEST_MIN_INTERVAL_P1_MS,
  STATUS_REQUEST_PAYLOADS,
  statusRequestTopic,
  type StatusRequestChannel,
} from "../request-allowlist";

const P1S = "01P00C000000001";
const P2S = "22E00C000000002";

function fakeChannel(connected = true) {
  const sent: { topic: string; message: string; opts: unknown }[] = [];
  const channel: StatusRequestChannel = {
    connected,
    publish(topic, message, opts) {
      sent.push({ topic, message, opts });
      return undefined;
    },
  };
  return { channel, sent };
}

function setup(opts: { enabled?: boolean; last?: Record<string, number | null>; now?: () => number; pausedUntil?: () => number | null } = {}) {
  let enabled = opts.enabled ?? true;
  const last: Record<string, number | null> = { [P1S]: null, [P2S]: null, ...opts.last };
  const recorded: { serial: string; at: number; reason: string }[] = [];
  const skipped: { serial: string; why: string }[] = [];
  const r = createStatusRequester({
    isEnabled: () => enabled,
    device: (serial) =>
      serial in last ? { productName: serial === P1S ? "P1S" : "P2S", modelCode: null, lastStatusRequestAt: last[serial] } : null,
    recordSent: (serial, at, reason) => {
      last[serial] = at;
      recorded.push({ serial, at, reason });
    },
    recordSkipped: (serial, _at, _reason, why) => skipped.push({ serial, why }),
    pausedUntil: opts.pausedUntil,
    now: opts.now,
  });
  return { r, recorded, skipped, setEnabled: (v: boolean) => (enabled = v) };
}

describe("allowlisted status request", () => {
  it("has exactly two frozen payloads: pushall and get_version, nothing else", () => {
    expect(Object.isFrozen(STATUS_REQUEST_PAYLOADS)).toBe(true);
    expect(Object.isFrozen(ALLOWED_PAYLOADS)).toBe(true);
    expect(ALLOWED_PAYLOADS).toHaveLength(2);
    expect(JSON.parse(STATUS_REQUEST_PAYLOADS.pushall)).toEqual({ pushing: { sequence_id: "0", command: "pushall" } });
    expect(JSON.parse(STATUS_REQUEST_PAYLOADS.getVersion)).toEqual({ info: { sequence_id: "0", command: "get_version" } });
  });

  it("only targets a validated serial's request topic", () => {
    expect(statusRequestTopic(P1S)).toBe(`device/${P1S}/request`);
    expect(statusRequestTopic("../+/#")).toBeNull();
    expect(statusRequestTopic("01p00c000000001")).toBeNull();
    expect(statusRequestTopic("")).toBeNull();
  });

  it("rate limit: 10 min on the P1 series, 5 min otherwise", () => {
    expect(minIntervalFor({ productName: "P1S" })).toBe(STATUS_REQUEST_MIN_INTERVAL_P1_MS);
    expect(minIntervalFor({ productName: "P1P" })).toBe(STATUS_REQUEST_MIN_INTERVAL_P1_MS);
    expect(minIntervalFor({ modelCode: "C12" })).toBe(STATUS_REQUEST_MIN_INTERVAL_P1_MS);
    expect(minIntervalFor({ productName: "P2S" })).toBe(STATUS_REQUEST_MIN_INTERVAL_MS);
    expect(minIntervalFor(null)).toBe(STATUS_REQUEST_MIN_INTERVAL_MS);
  });

  it("sends nothing while the switch is off (the default)", () => {
    const { r, recorded } = setup({ enabled: false });
    const { channel, sent } = fakeChannel();
    r.attach(channel);
    expect(r.request(P1S, "connect")).toEqual({ sent: false, reason: "disabled" });
    expect(r.request(P2S, "manual")).toEqual({ sent: false, reason: "disabled" });
    expect(r.request(P2S, "printer_online")).toEqual({ sent: false, reason: "disabled" });
    expect(sent).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it("sends get_version + pushall after a connect, pushall alone otherwise (QoS 0, not retained)", () => {
    let t = 1_000_000;
    const { r, recorded } = setup({ now: () => t });
    const { channel, sent } = fakeChannel();
    r.attach(channel);
    expect(r.request(P1S, "connect")).toEqual({ sent: true, at: t });
    expect(r.request(P2S, "manual")).toEqual({ sent: true, at: t });
    expect(sent).toEqual([
      { topic: `device/${P1S}/request`, message: STATUS_REQUEST_PAYLOADS.getVersion, opts: { qos: 0, retain: false } },
      { topic: `device/${P1S}/request`, message: STATUS_REQUEST_PAYLOADS.pushall, opts: { qos: 0, retain: false } },
      { topic: `device/${P2S}/request`, message: STATUS_REQUEST_PAYLOADS.pushall, opts: { qos: 0, retain: false } },
    ]);
    expect(recorded.map((x) => [x.serial, x.reason])).toEqual([
      [P1S, "connect"],
      [P2S, "manual"],
    ]);
    t += 1;
  });

  it("enforces the per-printer interval, including a time persisted before a restart", () => {
    let t = 10_000_000;
    const { r, skipped } = setup({ now: () => t, last: { [P1S]: t - 9 * 60_000, [P2S]: t - 4 * 60_000 } });
    const { channel, sent } = fakeChannel();
    r.attach(channel);
    expect(r.request(P1S, "connect")).toEqual({ sent: false, reason: "rate_limited", retryAt: t + 60_000 });
    expect(r.request(P2S, "manual")).toEqual({ sent: false, reason: "rate_limited", retryAt: t + 60_000 });
    expect(sent).toEqual([]);
    expect(skipped).toEqual([{ serial: P1S, why: "rate_limited" }]); // manual skips aren't logged
    t += 60_000;
    expect(r.request(P1S, "printer_online")).toMatchObject({ sent: true });
    expect(r.request(P2S, "manual")).toMatchObject({ sent: true });
    expect(r.request(P2S, "manual")).toMatchObject({ sent: false, reason: "rate_limited" });
    expect(sent).toHaveLength(2);
  });

  it("refuses unknown printers and a missing or offline connection", () => {
    const { r } = setup();
    expect(r.request(P1S, "manual")).toEqual({ sent: false, reason: "not_connected" });
    const off = fakeChannel(false);
    r.attach(off.channel);
    expect(r.request(P1S, "manual")).toEqual({ sent: false, reason: "not_connected" });
    const on = fakeChannel(true);
    r.attach(on.channel);
    expect(r.request("09X00C000000009", "manual")).toEqual({ sent: false, reason: "unknown_printer" });
    expect(r.request("bad/serial", "manual")).toEqual({ sent: false, reason: "unknown_printer" });
    r.detach();
    expect(r.request(P1S, "manual")).toEqual({ sent: false, reason: "not_connected" });
    expect(off.sent).toEqual([]);
    expect(on.sent).toEqual([]);
  });

  it("reads the switch on every request", () => {
    const { r, setEnabled } = setup({ enabled: false });
    const { channel, sent } = fakeChannel();
    r.attach(channel);
    expect(r.request(P2S, "manual")).toMatchObject({ sent: false, reason: "disabled" });
    setEnabled(true);
    expect(r.request(P2S, "manual")).toMatchObject({ sent: true });
    expect(sent).toHaveLength(1);
  });

  it("a pause (the broker dropped us after a request) holds every request until it ends", () => {
    let clock = 1_000_000;
    let pause: number | null = clock + 60_000;
    const { r, recorded } = setup({ now: () => clock, pausedUntil: () => pause });
    const { channel, sent } = fakeChannel();
    r.attach(channel);
    expect(r.request(P2S, "manual")).toMatchObject({ sent: false, reason: "paused" });
    expect(r.request(P1S, "connect")).toMatchObject({ sent: false, reason: "paused" });
    expect(sent).toHaveLength(0);
    clock += 61_000;
    expect(r.request(P2S, "manual")).toMatchObject({ sent: true });
    pause = null;
    expect(sent).toHaveLength(1);
    expect(recorded).toHaveLength(1);
  });
});
