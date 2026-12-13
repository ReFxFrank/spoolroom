// MQTT transport against an in-process aedes broker (never Bambu): subscribe-only by default,
// only the allowlisted status request when the switch is on, CONNACK 4/5 stops, broker restart
// reconnects, the watchdog only reconnects.
import { afterEach, describe, expect, it } from "vitest";
import { createReportTransport, RECONNECT_GRACE_MS, type ReportTransport, type TransportEvent } from "../transport";
import { createStatusRequester, STATUS_REQUEST_PAYLOADS, type StatusRequester } from "../request-allowlist";
import { eventually, sleep, startTestBroker, type TestBroker } from "./broker";

const P1S = "01P00C000000001";
const P2S = "22E00C000000002";
const FAST = { initialMs: 50, maxMs: 200, factor: 2, jitter: 0 };

let broker: TestBroker | null = null;
let transport: ReportTransport | null = null;

afterEach(async () => {
  await transport?.stop();
  transport = null;
  await broker?.close();
  broker = null;
});

function setup(
  b: TestBroker,
  extra: Partial<Parameters<typeof createReportTransport>[0]> = {},
): { reports: { serial: string; payload: unknown; at: number }[]; events: TransportEvent[] } {
  const reports: { serial: string; payload: unknown; at: number }[] = [];
  const events: TransportEvent[] = [];
  transport = createReportTransport({
    url: b.url,
    username: "u_123456",
    password: "fake-token",
    clientId: "spoolroom-0123456789abcdef",
    serials: [P1S, P2S],
    onReport: (serial, payload, at) => reports.push({ serial, payload, at }),
    onEvent: (e) => events.push(e),
    backoff: FAST,
    stableMs: 60_000,
    ...extra,
  });
  transport.start();
  return { reports, events };
}

function requester(enabled: boolean, lastAt: number | null = null): StatusRequester & { sent: string[] } {
  const sent: string[] = [];
  const r = createStatusRequester({
    isEnabled: () => enabled,
    device: (serial) => ({ productName: serial === P1S ? "P1S" : "P2S", modelCode: null, lastStatusRequestAt: lastAt }),
    recordSent: (serial) => sent.push(serial),
  });
  return Object.assign(r, { sent });
}

describe("report transport", () => {
  it("connects with u_<uid> + token and the persisted client id, subscribes to each printer's report topic", async () => {
    broker = await startTestBroker({ username: "u_123456", password: "fake-token" });
    setup(broker);
    await eventually(() => expect(transport!.snapshot().state).toBe("connected"));
    expect(broker.connects).toEqual([{ clientId: "spoolroom-0123456789abcdef", username: "u_123456", ok: true }]);
    await eventually(() =>
      expect(broker!.subscriptions.map((s) => s.topic).sort()).toEqual([`device/${P1S}/report`, `device/${P2S}/report`].sort()),
    );
  });

  it("hands parsed reports to onReport with the serial and receive time; drops non-JSON", async () => {
    broker = await startTestBroker();
    const { reports, events } = setup(broker);
    await eventually(() => expect(broker!.subscriptions.length).toBe(2));
    await broker.printerSays(P2S, { print: { command: "push_status", msg: 1, mc_percent: 12 } });
    await broker.printerSaysRaw(P1S, "not json {");
    await eventually(() => expect(reports.length).toBe(1));
    expect(reports[0].serial).toBe(P2S);
    expect(reports[0].payload).toEqual({ print: { command: "push_status", msg: 1, mc_percent: 12 } });
    expect(typeof reports[0].at).toBe("number");
    await eventually(() => expect(events.some((e) => e.type === "invalid_message" && e.why === "not JSON")).toBe(true));
  });

  it("strict mode: publishes NOTHING (no requester), even across reconnects", async () => {
    broker = await startTestBroker();
    setup(broker);
    await eventually(() => expect(transport!.snapshot().state).toBe("connected"));
    transport!.reconnect("test");
    await eventually(() => expect(broker!.connects.length).toBe(2));
    await eventually(() => expect(transport!.snapshot().state).toBe("connected"));
    await sleep(100);
    expect(broker.publishes).toEqual([]);
  });

  it("switch off: the requester is attached but publishes nothing", async () => {
    broker = await startTestBroker();
    const r = requester(false);
    setup(broker, { requester: r });
    await eventually(() => expect(transport!.snapshot().state).toBe("connected"));
    expect(r.request(P1S, "connect")).toEqual({ sent: false, reason: "disabled" });
    expect(r.request(P2S, "manual")).toEqual({ sent: false, reason: "disabled" });
    await sleep(100);
    expect(broker.publishes).toEqual([]);
  });

  it("switch on: only the allowlisted payloads reach device/<serial>/request", async () => {
    broker = await startTestBroker({ refusePublishes: false });
    const r = requester(true);
    setup(broker, { requester: r });
    await eventually(() => expect(transport!.snapshot().state).toBe("connected"));
    expect(r.request(P1S, "connect")).toMatchObject({ sent: true });
    expect(r.request(P2S, "manual")).toMatchObject({ sent: true });
    // Rate limit: a second request right away is refused and nothing more is sent.
    expect(r.request(P2S, "manual")).toMatchObject({ sent: false, reason: "rate_limited" });
    await eventually(() => expect(broker!.publishes.length).toBe(3));
    await sleep(100);
    expect(broker.publishes).toEqual([
      { clientId: "spoolroom-0123456789abcdef", topic: `device/${P1S}/request`, payload: STATUS_REQUEST_PAYLOADS.getVersion },
      { clientId: "spoolroom-0123456789abcdef", topic: `device/${P1S}/request`, payload: STATUS_REQUEST_PAYLOADS.pushall },
      { clientId: "spoolroom-0123456789abcdef", topic: `device/${P2S}/request`, payload: STATUS_REQUEST_PAYLOADS.pushall },
    ]);
    for (const p of broker.publishes) expect(Object.values(STATUS_REQUEST_PAYLOADS)).toContain(p.payload);
  });

  it("CONNACK 5 (not authorized) stops every attempt", async () => {
    broker = await startTestBroker({ rejectWith: 5 });
    const { events } = setup(broker);
    await eventually(() => expect(transport!.snapshot().state).toBe("auth_rejected"));
    expect(events.some((e) => e.type === "auth_rejected")).toBe(true);
    await sleep(500); // several backoff periods
    expect(broker.connects.length).toBe(1);
    expect(transport!.snapshot().nextRetryAt).toBeNull();
  });

  it("CONNACK 4 (bad username/password, e.g. an expired token) stops too", async () => {
    broker = await startTestBroker({ username: "u_123456", password: "the-real-token" });
    setup(broker);
    await eventually(() => expect(transport!.snapshot().state).toBe("auth_rejected"));
    await sleep(400);
    expect(broker.connects).toHaveLength(1);
    expect(broker.connects[0].ok).toBe(false);
  });

  it("reconnects with backoff after the broker restarts, and resubscribes", async () => {
    broker = await startTestBroker();
    const port = broker.port;
    const { reports, events } = setup(broker);
    await eventually(() => expect(broker!.subscriptions.length).toBe(2));
    await broker.close();
    await eventually(() => expect(events.some((e) => e.type === "disconnected")).toBe(true));
    await sleep(300); // a few failed attempts while the broker is down
    broker = await startTestBroker({ port });
    await eventually(() => expect(transport!.snapshot().state).toBe("connected"), 5000);
    await eventually(() => expect(broker!.subscriptions.length).toBe(2));
    await broker.printerSays(P1S, { print: { command: "push_status", msg: 0 } });
    await eventually(() => expect(reports.length).toBe(1));
    expect(events.filter((e) => e.type === "retry_scheduled").length).toBeGreaterThanOrEqual(1);
    expect(broker.publishes).toEqual([]);
  });

  it("past the token's known expiry it never reconnects (no CONNECT with a dead token)", async () => {
    broker = await startTestBroker();
    const port = broker.port;
    let clock = Date.now();
    const { events } = setup(broker, { credentialsExpireAt: clock + 60_000, now: () => clock });
    await eventually(() => expect(transport!.snapshot().state).toBe("connected"));
    expect(broker.connects).toHaveLength(1);
    clock += 61_000; // the token expires while connected
    await broker.close();
    await eventually(() => expect(transport!.snapshot().state).toBe("credentials_expired"));
    broker = await startTestBroker({ port });
    await sleep(500); // several backoff periods
    expect(broker.connects).toEqual([]);
    expect(events.filter((e) => e.type === "credentials_expired")).toHaveLength(1);
    expect(transport!.snapshot().nextRetryAt).toBeNull();
  });

  it("an already expired token never connects at all", async () => {
    broker = await startTestBroker();
    setup(broker, { credentialsExpireAt: Date.now() - 1 });
    await eventually(() => expect(transport!.snapshot().state).toBe("credentials_expired"));
    await sleep(200);
    expect(broker.connects).toEqual([]);
  });

  it("backoff grows and is capped (one loop, no storm)", async () => {
    // Nothing listens on this port: every attempt fails.
    const dead = await startTestBroker();
    const port = dead.port;
    await dead.close();
    const events: TransportEvent[] = [];
    transport = createReportTransport({
      url: `mqtt://127.0.0.1:${port}`,
      username: "u_1",
      password: "x",
      clientId: "spoolroom-00000000000000aa",
      serials: [P1S],
      onReport: () => {},
      onEvent: (e) => events.push(e),
      backoff: { initialMs: 20, maxMs: 80, factor: 2, jitter: 0 },
    });
    transport.start();
    await eventually(() => expect(events.filter((e) => e.type === "retry_scheduled").length).toBeGreaterThanOrEqual(5), 5000);
    const delays = events
      .filter((e): e is Extract<TransportEvent, { type: "retry_scheduled" }> => e.type === "retry_scheduled")
      .map((e) => e.retryAt - e.at);
    expect(delays.slice(0, 5)).toEqual([20, 40, 80, 80, 80]);
    // Never two attempts in flight: connecting events alternate with retries.
    const kinds = events.filter((e) => e.type === "connecting" || e.type === "retry_scheduled").map((e) => e.type);
    for (let i = 1; i < kinds.length; i++) expect(kinds[i]).not.toBe(kinds[i - 1]);
  });

  it("the silence watchdog reconnects and never publishes", async () => {
    broker = await startTestBroker();
    const { events } = setup(broker, { watchdogMs: 150, watchdogCheckMs: 30 });
    await eventually(() => expect(events.some((e) => e.type === "watchdog")).toBe(true), 3000);
    await eventually(() => expect(broker!.connects.length).toBeGreaterThanOrEqual(2), 3000);
    expect(broker.publishes).toEqual([]);
  });

  it("the watchdog threshold doubles while reconnects bring no message, and resets on a message", async () => {
    broker = await startTestBroker();
    const { events } = setup(broker, { watchdogMs: 100, watchdogCheckMs: 10 });
    const silences = () => events.filter((e): e is Extract<TransportEvent, { type: "watchdog" }> => e.type === "watchdog").map((e) => e.silentMs);
    await eventually(() => expect(silences().length).toBeGreaterThanOrEqual(3), 5000);
    const [a, b, c] = silences();
    expect(a).toBeGreaterThanOrEqual(100);
    expect(b).toBeGreaterThanOrEqual(200);
    expect(c).toBeGreaterThanOrEqual(400);
    await eventually(() => expect(transport!.snapshot().state).toBe("connected"));
    await eventually(() => expect(broker!.subscriptions.length).toBeGreaterThanOrEqual(2));
    const before = silences().length;
    // The broker's subscription count includes earlier connections, so the newest one may not be
    // subscribed yet and a single message can be lost (seen on CI): resend until it lands. Once a
    // message arrives, the next watchdog fires at the base threshold again.
    await eventually(async () => {
      await broker!.printerSays(P1S, { print: { command: "push_status", msg: 1 } });
      expect(silences().slice(before).some((s) => s < 400)).toBe(true);
    }, 8000, 300);
    expect(broker.publishes).toEqual([]);
  });

  it("continuousSince survives a quick reconnect, restarts after a gap longer than RECONNECT_GRACE_MS, clears on stop()", async () => {
    broker = await startTestBroker();
    let clock = 1_800_000_000_000;
    let gapMs = 0;
    const events: TransportEvent[] = [];
    setup(broker, {
      now: () => clock,
      // Time passes between the drop and the next connect (the retry itself fires after 50 ms).
      onEvent: (e) => {
        events.push(e);
        if (e.type === "disconnected") clock += gapMs;
      },
    });
    await eventually(() => expect(transport!.snapshot().state).toBe("connected"));
    const first = transport!.snapshot();
    expect(first.continuousSince).toBe(first.connectedSince);

    clock += 60 * 60_000;
    gapMs = 5_000; // the watchdog's reconnect, a blip
    transport!.reconnect("test");
    await eventually(() => expect(events.filter((e) => e.type === "connected")).toHaveLength(2));
    const second = transport!.snapshot();
    expect(second.connectedSince).toBe(first.connectedSince! + 60 * 60_000 + 5_000);
    expect(second.continuousSince).toBe(first.continuousSince);

    gapMs = RECONNECT_GRACE_MS + 1;
    transport!.reconnect("test");
    await eventually(() => expect(events.filter((e) => e.type === "connected")).toHaveLength(3));
    const third = transport!.snapshot();
    expect(third.continuousSince).toBe(third.connectedSince);
    expect(third.continuousSince).toBeGreaterThan(second.connectedSince!);

    await transport!.stop();
    expect(transport!.snapshot().continuousSince).toBeNull();
    expect(broker.publishes).toEqual([]);
  });

  it("stop() ends the connection and every timer", async () => {
    broker = await startTestBroker();
    setup(broker);
    await eventually(() => expect(broker!.connectedClients()).toBe(1));
    await transport!.stop();
    await eventually(() => expect(broker!.connectedClients()).toBe(0));
    expect(transport!.snapshot().state).toBe("stopped");
    await sleep(200);
    expect(broker.connects.length).toBe(1);
  });
});
