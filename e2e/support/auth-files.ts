import fs from "node:fs";
import { CREDENTIALS_FILE, SERVER_SECRETS_FILE } from "../env.mjs";

export type ServerSecrets = { runId: string; port: number; setupToken: string };
export type Credentials = { runId: string; password: string };

/** Secrets of the running test server, written by e2e/start-server.mjs. */
export function readServerSecrets(): ServerSecrets {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(SERVER_SECRETS_FILE, "utf8"));
  } catch {
    throw new Error(
      "playwright/.auth/server.json is missing or unreadable. The test server must be started by e2e/start-server.mjs " +
        "(Playwright's webServer does this; a server you started another way has unknown secrets).",
    );
  }
  const s = parsed as Partial<ServerSecrets>;
  if (typeof s.runId !== "string" || typeof s.setupToken !== "string" || typeof s.port !== "number") {
    throw new Error("playwright/.auth/server.json is malformed; restart the test server.");
  }
  return s as ServerSecrets;
}

/** The generated owner password for this server run, or null if setup hasn't happened yet. */
export function readCredentials(runId: string): Credentials | null {
  try {
    const c = JSON.parse(fs.readFileSync(CREDENTIALS_FILE, "utf8")) as Partial<Credentials>;
    return c.runId === runId && typeof c.password === "string" ? (c as Credentials) : null;
  } catch {
    return null;
  }
}

export function writeCredentials(credentials: Credentials): void {
  fs.writeFileSync(CREDENTIALS_FILE, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
}
