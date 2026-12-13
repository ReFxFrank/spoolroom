// A fake Bambu Cloud for the e2e server (Phase 5 printer sync): an HTTP API standing in for
// api.bambulab.com and an aedes MQTT broker standing in for us.mqtt.bambulab.com. Started by
// e2e/start-server.mjs in its own process, on localhost only. The app reaches it through
// SPOOLROOM_BAMBU_API_URL / SPOOLROOM_BAMBU_MQTT_URL, which the app accepts only for localhost
// URLs (src/lib/printer-sync/cloud-http.ts), so nothing here can ever point the app at Bambu.
//
// Nothing in this file talks to Bambu. Serials, uid, tokens and codes are fictional.
//
// Specs drive it through a small control API on the same HTTP port (e2e/support/fake-bambu-client.ts):
//   POST /__e2e/reset              forget recorded calls/publishes, restore defaults (keeps issued tokens)
//   POST /__e2e/config             { expiresInS?, tasks?, bindDevices? }
//   POST /__e2e/report             { serial, payload }  the broker publishes on device/<serial>/report
//   POST /__e2e/revoke-tokens      every token issued so far is refused (HTTP 401, CONNACK 5)
//   POST /__e2e/kick               drops every MQTT client (they reconnect through their own backoff)
//   GET  /__e2e/state              recorded HTTP calls, client publishes, connects and subscriptions
//
// Every PUBLISH a client attempts goes through authorizePublish and is recorded (then accepted,
// as Bambu's broker would; nothing subscribes to request topics): the specs assert on that record
// (zero publishes in strict mode; only the allowlisted status requests with the switch on).

import { randomBytes } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { Aedes } from "aedes";
import { FAKE_CODE, FAKE_EXPIRED_CODE, FAKE_P1S_SERIAL, FAKE_P2S_SERIAL, FAKE_TOKEN_PREFIX, FAKE_UID } from "./fake-bambu-constants.mjs";

/** Fictional printers (bind answer). Access codes are included because Bambu sends them; the app must drop them. */
export const FAKE_PRINTERS = [
  { dev_id: FAKE_P1S_SERIAL, name: "Workshop P1S", online: true, print_status: "IDLE", dev_model_name: "C12", dev_product_name: "P1S", dev_access_code: "E2EACC01" },
  { dev_id: FAKE_P2S_SERIAL, name: "Office P2S", online: true, print_status: "IDLE", dev_model_name: "N7", dev_product_name: "P2S", dev_access_code: "E2EACC02" },
];

const DEFAULTS = () => ({ expiresInS: 90 * 24 * 60 * 60, tasks: [], bindDevices: FAKE_PRINTERS });

const MAX_BODY = 1024 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res, status, json) {
  const body = JSON.stringify(json);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

/**
 * Starts the fake on 127.0.0.1. Returns { apiUrl, mqttUrl, close }.
 * @param {{ apiPort: number, mqttPort: number, log?: (line: string) => void }} opts
 */
export async function startFakeBambu({ apiPort, mqttPort, log = () => {} }) {
  let config = DEFAULTS();
  /** token -> { revoked } */
  const tokens = new Map();
  let calls = [];
  let publishes = [];
  let connects = [];
  let subscriptions = [];
  let reports = [];
  let tokenSeq = 0;

  const tokenState = (raw) => {
    if (!raw) return "none";
    const t = tokens.get(raw);
    if (!t) return "unknown";
    return t.revoked ? "revoked" : "ok";
  };

  // -------------------------------------------------------------------------------------------
  // MQTT broker
  // -------------------------------------------------------------------------------------------
  const broker = await Aedes.createBroker({
    authenticate(client, username, password, done) {
      const pw = password ? Buffer.from(password).toString("utf8") : "";
      const state = tokenState(pw);
      let code = null;
      if (username !== `u_${FAKE_UID}`) code = 4;
      else if (state !== "ok") code = 5;
      connects.push({ at: Date.now(), clientId: client.id, username: username ?? null, token: state, ok: code === null, returnCode: code ?? 0 });
      if (code !== null) {
        const err = new Error("refused");
        err.returnCode = code;
        return done(err, false);
      }
      done(null, true);
    },
    authorizePublish(client, packet, callback) {
      if (client) {
        // A client (SPOOLROOM) published: record it. It is accepted like Bambu's broker would
        // (refusing it would make aedes drop the connection); no fake printer listens on
        // device/<serial>/request, so it goes nowhere.
        publishes.push({ at: Date.now(), clientId: client.id, topic: packet.topic, payload: Buffer.from(packet.payload).toString("utf8") });
      }
      callback(null);
    },
    authorizeSubscribe(client, sub, callback) {
      subscriptions.push({ at: Date.now(), clientId: client.id, topic: sub.topic });
      callback(null, sub);
    },
  });

  const mqttServer = net.createServer(broker.handle);
  await new Promise((resolve, reject) => {
    mqttServer.once("error", reject);
    mqttServer.listen(mqttPort, "127.0.0.1", () => resolve(undefined));
  });

  const clients = () => Object.values(broker.clients ?? {});

  const publishReport = (serial, payload) =>
    new Promise((resolve, reject) => {
      const raw = typeof payload === "string" ? payload : JSON.stringify(payload);
      broker.publish({ cmd: "publish", topic: `device/${serial}/report`, payload: Buffer.from(raw), qos: 0, retain: false, dup: false }, (err) =>
        err ? reject(err) : resolve(undefined),
      );
    });

  // -------------------------------------------------------------------------------------------
  // HTTP: the Bambu Cloud endpoints the app uses, plus the control API
  // -------------------------------------------------------------------------------------------
  async function handleBambu(req, res, url, bodyText) {
    let body;
    try {
      body = bodyText ? JSON.parse(bodyText) : undefined;
    } catch {
      body = bodyText;
    }
    const auth = req.headers.authorization ?? "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    const token = tokenState(bearer);
    calls.push({
      at: Date.now(),
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      userAgent: req.headers["user-agent"] ?? null,
      clientName: req.headers["x-bbl-client-name"] ?? null,
      token,
      // The request body without secrets (there are none in the fake, but keep it lean).
      body: body && typeof body === "object" ? { ...body } : null,
    });

    const route = `${req.method} ${url.pathname}`;
    switch (route) {
      case "POST /v1/user-service/user/sendemail/code":
        return send(res, 200, {});
      case "POST /v1/user-service/user/login": {
        const account = typeof body?.account === "string" ? body.account : "";
        if (account.toLowerCase().startsWith("tfa")) return send(res, 200, { loginType: "tfa", tfaKey: "e2e-tfa" });
        if (body?.password !== undefined) return send(res, 400, { code: 99, error: "the fake only knows code login" });
        if (body?.code === FAKE_EXPIRED_CODE) return send(res, 400, { code: 1, error: "code expired" });
        if (body?.code !== FAKE_CODE) return send(res, 400, { code: 2, error: "code wrong" });
        tokenSeq += 1;
        const accessToken = `${FAKE_TOKEN_PREFIX}${tokenSeq}-${randomBytes(12).toString("hex")}`;
        tokens.set(accessToken, { revoked: false });
        return send(res, 200, { accessToken, refreshToken: "e2e-refresh-never-used", expiresIn: config.expiresInS, loginType: "" });
      }
      case "GET /v1/design-user-service/my/preference":
        if (token !== "ok") return send(res, 401, { message: "unauthorized" });
        return send(res, 200, { uid: Number(FAKE_UID), name: "e2e" });
      case "GET /v1/iot-service/api/user/bind":
        if (token !== "ok") return send(res, 401, { message: "unauthorized" });
        return send(res, 200, { message: "success", code: null, devices: config.bindDevices });
      case "GET /v1/user-service/my/tasks": {
        if (token !== "ok") return send(res, 401, { message: "unauthorized" });
        const deviceId = url.searchParams.get("deviceId");
        const hits = config.tasks.filter((t) => !deviceId || !t.deviceId || t.deviceId === deviceId);
        return send(res, 200, { total: hits.length, hits });
      }
      default:
        return send(res, 404, { message: "not found" });
    }
  }

  async function handleControl(req, res, url, bodyText) {
    const body = bodyText ? JSON.parse(bodyText) : {};
    const route = `${req.method} ${url.pathname}`;
    switch (route) {
      case "POST /__e2e/reset":
        config = DEFAULTS();
        calls = [];
        publishes = [];
        connects = [];
        reports = [];
        // Subscriptions of live clients stay meaningful; keep them.
        return send(res, 200, { ok: true });
      case "POST /__e2e/config":
        if (body.expiresInS !== undefined) config.expiresInS = Number(body.expiresInS);
        if (Array.isArray(body.tasks)) config.tasks = body.tasks;
        if (Array.isArray(body.bindDevices)) config.bindDevices = body.bindDevices;
        return send(res, 200, { ok: true, config });
      case "POST /__e2e/report": {
        if (typeof body.serial !== "string" || !/^[0-9A-Z]{6,32}$/.test(body.serial)) return send(res, 400, { error: "serial" });
        const at = Date.now();
        await publishReport(body.serial, body.payload);
        reports.push({ at, serial: body.serial });
        return send(res, 200, { ok: true, publishedAt: at });
      }
      case "POST /__e2e/revoke-tokens":
        for (const t of tokens.values()) t.revoked = true;
        return send(res, 200, { ok: true, revoked: tokens.size });
      case "POST /__e2e/kick": {
        const list = clients();
        for (const c of list) c.close();
        return send(res, 200, { ok: true, kicked: list.length });
      }
      case "GET /__e2e/state":
        return send(res, 200, {
          calls,
          publishes,
          connects,
          subscriptions,
          reports,
          connectedClients: clients().map((c) => c.id),
          config,
        });
      default:
        return send(res, 404, { error: "unknown control route" });
    }
  }

  const apiServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${apiPort}`);
      const bodyText = req.method === "GET" ? "" : await readBody(req);
      if (url.pathname.startsWith("/__e2e/")) return await handleControl(req, res, url, bodyText);
      return await handleBambu(req, res, url, bodyText);
    } catch (e) {
      log(`fake Bambu error: ${e instanceof Error ? e.message : String(e)}`);
      if (!res.headersSent) send(res, 500, { error: "fake failed" });
      else res.end();
    }
  });
  await new Promise((resolve, reject) => {
    apiServer.once("error", reject);
    apiServer.listen(apiPort, "127.0.0.1", () => resolve(undefined));
  });

  return {
    apiUrl: `http://127.0.0.1:${apiPort}`,
    mqttUrl: `mqtt://127.0.0.1:${mqttPort}`,
    async close() {
      await new Promise((resolve) => broker.close(() => resolve(undefined)));
      await Promise.all([
        new Promise((resolve) => mqttServer.close(() => resolve(undefined))),
        new Promise((resolve) => apiServer.close(() => resolve(undefined))),
      ]);
    },
  };
}
