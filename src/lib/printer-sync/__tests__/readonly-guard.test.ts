// Structural read-only guarantee (the owner's decision, Phase 5): outside the allowlisted module no
// source file may publish over MQTT, name a printer request topic, build a printer command, or
// import the MQTT client (only the transport may). Test helpers that play the printer (the aedes
// broker in __tests__) and fixtures are not app code and are exempt. The ESLint rules in
// eslint.config.mjs say the same at edit time.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const ALLOWLIST = path.join("src", "lib", "printer-sync", "request-allowlist.ts");
const TRANSPORT = path.join("src", "lib", "printer-sync", "transport.ts");
const SCAN_DIRS = ["src", "scripts", "ops"];

function isTestFile(rel: string): boolean {
  return /(^|[\\/])__tests__[\\/]/.test(rel) || /\.test\.[cm]?[jt]sx?$/.test(rel) || /(^|[\\/])__fixtures__[\\/]/.test(rel);
}

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        walk(rel);
      } else if (/\.(c|m)?(j|t)sx?$/.test(entry.name) && !isTestFile(rel)) out.push(rel);
    }
  };
  for (const d of SCAN_DIRS) if (fs.existsSync(path.join(ROOT, d))) walk(d);
  return out;
}

/**
 * Source with comments removed (strings kept), so "never publishes" in a comment doesn't count but
 * code after a URL string still does.
 */
export function stripComments(text: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
      out += " ";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    out += ch;
    i++;
  }
  return out;
}

/** Patterns that may only appear in request-allowlist.ts (matched against code without comments). */
const PUBLISH_PATTERNS: [string, RegExp][] = [
  // publish, publishAsync, or any other publish* method: called, referenced or destructured.
  ["a .publish( call or reference", /\.\s*publish\w*\b/],
  ["bracket access to publish", /\[\s*["'`]publish\w*["'`]\s*\]/],
  ["a destructured publish", /\{[^{}]*\bpublish\w*\b[^{}]*\}\s*=/],
  ["a bare publish identifier", /(^|[^\w$."'`])publish(Async)?\s*\(/m],
  ["a device/.../request topic", /device\/[^\n]*\/request/],
  ["a bare /request topic suffix", /["'`]\/request["'`]|\}\/request\b/],
  // Building a command object or JSON (`command: "pushall"`, `{"pushing":{"sequence_id":...`).
  // Comparing a reply (`report.info.command === "get_version"`) is reading, and fine.
  ["a printer command payload", /\bcommand["'`]?\s*:\s*["'`]|\b(pushing|info|print|system|camera|xcam)["'`]?\s*:\s*\{\s*["'`]?(sequence_id|command)\b/],
];

/** Importing the MQTT client: only the transport may. */
const MQTT_IMPORT = /from\s+["']mqtt(\/[^"']*)?["']|require\(\s*["']mqtt|import\(\s*["']mqtt/;

describe("read-only printer integration", () => {
  const files = sourceFiles();

  it("scans the app source", () => {
    expect(files).toContain(ALLOWLIST);
    expect(files).toContain(TRANSPORT);
    expect(files.length).toBeGreaterThan(50);
  });

  it("only request-allowlist.ts can publish, name a request topic or build a command", () => {
    const offenders: string[] = [];
    for (const rel of files) {
      if (rel === ALLOWLIST) continue;
      const text = stripComments(fs.readFileSync(path.join(ROOT, rel), "utf8"));
      for (const [what, re] of PUBLISH_PATTERNS) if (re.test(text)) offenders.push(`${rel}: ${what}`);
    }
    expect(offenders).toEqual([]);
  });

  it("only transport.ts imports the MQTT client", () => {
    const offenders = files.filter((rel) => rel !== TRANSPORT && MQTT_IMPORT.test(fs.readFileSync(path.join(ROOT, rel), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("the allowlist module publishes only its frozen payloads", () => {
    const text = fs.readFileSync(path.join(ROOT, ALLOWLIST), "utf8");
    const codeLines = stripComments(text).split(/\r?\n/);
    const publishLines = codeLines.filter((l) => /publish\w*\s*\(/.test(l) && !/^\s*publish\(topic: string/.test(l));
    expect(publishLines.length).toBeGreaterThan(0);
    for (const line of publishLines) {
      expect(line).toMatch(/channel\.publish\(topic, STATUS_REQUEST_PAYLOADS\.(pushall|getVersion), opts, onError\)/);
    }
    expect(stripComments(text)).not.toMatch(/publishAsync/);
    expect(MQTT_IMPORT.test(text)).toBe(false);
  });

  it("the transport exposes no publish and doesn't build request topics", () => {
    const raw = fs.readFileSync(path.join(ROOT, TRANSPORT), "utf8");
    const text = stripComments(raw);
    expect(text).not.toMatch(/\bpublish\w*\b/);
    expect(text).not.toMatch(/\/request(?![-\w])/);
    expect(raw).toMatch(/reconnectPeriod:\s*0/);
    expect(text).toMatch(/rejectUnauthorized:\s*true/);
    expect(text).toMatch(/queueQoSZero:\s*false/);
  });

  it("comments don't count, code after a URL string does (self-test)", () => {
    expect(stripComments("// never publish\nconst a = 1; /* publish */")).not.toMatch(/publish/);
    expect(stripComments('const u = "mqtts://x"; c.publishAsync(t, m);')).toMatch(/\.publishAsync/);
  });

  it("the detector catches what it should (self-test)", () => {
    const bad = [
      "client.publish(topic, msg)",
      "client . publish (x)",
      'c["publish"](t, m)',
      "c.publishAsync(statusRequestTopic(serial)!, STATUS_REQUEST_PAYLOADS.pushall)",
      "await client.publishAsync(t, m);",
      'c["publishAsync"](t, m)',
      "const { publish } = client; publish(t, m);",
      "const { publishAsync: send } = client;",
      "const send = client.publish;",
      "publish(t, m);",
      "const t = `device/${serial}/request`;",
      "const t = base + '/request';",
      "const m = { pushing: { command: 'pushall' } };",
      `const m = '{"info":{"sequence_id":"0","command":"get_version"}}';`,
      "const m = { print: { sequence_id: '0', command: 'stop' } };",
    ];
    for (const line of bad) expect(PUBLISH_PATTERNS.some(([, re]) => re.test(line)), line).toBe(true);
    const ok = [
      'import { MAX_LABEL_IDS } from "@/lib/labels/request";',
      'import type { StatusRequester } from "./request-allowlist";',
      "const published = true;",
      "const isPublished = (x) => x;",
      'const url = "mqtts://us.mqtt.bambulab.com:8883"; const ok = 1;',
      "requestPrinterRefresh(serial)",
      'if (report.info.command === "get_version") {',
      "const kind = print.command;",
    ];
    for (const line of ok) expect(PUBLISH_PATTERNS.some(([, re]) => re.test(line)), line).toBe(false);
  });
});
