/**
 * Test helper: an in-process aedes MQTT broker standing in for us.mqtt.bambulab.com. Never talks
 * to Bambu. It records every CONNECT (username, client id) and every PUBLISH a client attempts
 * (authorizePublish), so tests can assert that SPOOLROOM publishes nothing, or only the
 * allowlisted status request. `printerSays()` plays the printer: the broker itself publishes on
 * device/<serial>/report (broker-originated messages don't pass authorizePublish).
 */
import net from "node:net";
import { Aedes, type AuthenticateError } from "aedes";

export interface RecordedPublish {
  clientId: string;
  topic: string;
  payload: string;
}

export interface TestBrokerOptions {
  port?: number;
  /** Accept only this username/password (CONNACK 4 otherwise). */
  username?: string;
  password?: string;
  /** Force a CONNACK return code for every connect (4 = bad credentials, 5 = not authorized). */
  rejectWith?: 4 | 5 | null;
  /** Refuse client publishes (they are still recorded). Default true: nothing should be sent. */
  refusePublishes?: boolean;
}

export interface TestBroker {
  url: string;
  port: number;
  connects: { clientId: string; username: string | undefined; ok: boolean }[];
  publishes: RecordedPublish[];
  subscriptions: { clientId: string; topic: string }[];
  /** Change who may connect (simulates an expired / revoked token). */
  setRejectWith(code: 4 | 5 | null): void;
  connectedClients(): number;
  printerSays(serial: string, payload: unknown): Promise<void>;
  /** Raw (non-JSON) message on a report topic. */
  printerSaysRaw(serial: string, raw: string): Promise<void>;
  close(): Promise<void>;
}

export async function startTestBroker(opts: TestBrokerOptions = {}): Promise<TestBroker> {
  const connects: TestBroker["connects"] = [];
  const publishes: RecordedPublish[] = [];
  const subscriptions: TestBroker["subscriptions"] = [];
  let rejectWith = opts.rejectWith ?? null;

  const broker = await Aedes.createBroker({
    authenticate(client, username, password, done) {
      const pw = password ? Buffer.from(password).toString("utf8") : undefined;
      let code: number | null = rejectWith;
      if (code === null && opts.username !== undefined && (username !== opts.username || pw !== opts.password)) code = 4;
      connects.push({ clientId: client.id, username, ok: code === null });
      if (code !== null) {
        const err = new Error("refused") as AuthenticateError;
        (err as { returnCode: number }).returnCode = code;
        return done(err, false);
      }
      done(null, true);
    },
    authorizePublish(client, packet, callback) {
      if (client) {
        publishes.push({ clientId: client.id, topic: packet.topic, payload: Buffer.from(packet.payload).toString("utf8") });
        if (opts.refusePublishes ?? true) return callback(new Error("publishing is not allowed in this test"));
      }
      callback(null);
    },
    authorizeSubscribe(client, sub, callback) {
      subscriptions.push({ clientId: client.id, topic: sub.topic });
      callback(null, sub);
    },
  });

  const server = net.createServer(broker.handle);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as net.AddressInfo).port;

  const publishRaw = (topic: string, payload: string) =>
    new Promise<void>((resolve, reject) =>
      broker.publish({ cmd: "publish", topic, payload: Buffer.from(payload), qos: 0, retain: false, dup: false }, (err) =>
        err ? reject(err) : resolve(),
      ),
    );

  return {
    url: `mqtt://127.0.0.1:${port}`,
    port,
    connects,
    publishes,
    subscriptions,
    setRejectWith(code) {
      rejectWith = code;
    },
    connectedClients: () => broker.connectedClients,
    printerSays: (serial, payload) => publishRaw(`device/${serial}/report`, JSON.stringify(payload)),
    printerSaysRaw: (serial, raw) => publishRaw(`device/${serial}/report`, raw),
    async close() {
      await new Promise<void>((resolve) => broker.close(() => resolve()));
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        // Drop open sockets so the port frees at once (aedes closes clients, but be sure).
        setTimeout(resolve, 500).unref();
      });
    },
  };
}

/** Polls until `check` passes (or throws its last error after `timeoutMs`). */
export async function eventually(check: () => void | Promise<void>, timeoutMs = 5000, stepMs = 20): Promise<void> {
  const end = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < end) {
    try {
      await check();
      return;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw last instanceof Error ? last : new Error("condition not met in time");
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
