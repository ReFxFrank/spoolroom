import path from "node:path";
import { defineConfig, devices, type Project } from "@playwright/test";
import { CLIPS, PWA_TAG, camProject, camTag } from "./e2e/clips.mjs";
import { BASE_URL, ROOT_DIR, STORAGE_STATE_FILE, VIDEOS_DIR } from "./e2e/env.mjs";

// E2E tests run against the production standalone build (`pnpm build` first), started by
// e2e/start-server.mjs on a fresh database, signed in once by e2e/auth.setup.ts.
//
//   pnpm build && pnpm test:e2e            # everything
//   pnpm test:e2e --project=cam-label-qr   # one camera clip
//   E2E_PORT=3200 E2E_CHANNEL=chrome pnpm test:e2e   # other port / installed Chrome
//   E2E_PRINTER_SYNC=0 pnpm test:e2e                 # no fake Bambu Cloud / secrets key (Phase 5 flow skipped)
//
// Printer sync (Phase 5): e2e/start-server.mjs also runs a fake Bambu Cloud (HTTP API on E2E_PORT+10,
// aedes MQTT broker on E2E_PORT+11, 127.0.0.1 only; e2e/support/fake-bambu.mjs) and points the
// server at it. Specs drive the fake "printer" and read what SPOOLROOM sent through its control API.
//
// Projects, and how a spec picks one (tags: test("…", { tag: "@cam-upca" }, …) or on describe):
//   chromium            untagged tests: signed in, no camera
//   cam-<clip>          tag "@cam-<clip>": Chromium's fake camera plays e2e/.videos/<clip>.y4m
//                       with the permission granted (clips are listed in e2e/clips.mjs)
//   cam-denied          tag "@cam-denied": a camera exists but permission is refused
//   pwa                 tag "@pwa": the service worker may register (blocked everywhere else)
// A test with several cam tags runs once per clip. Launch arguments are per browser, so one
// test can't switch clips mid-way; split it or tag it for each clip it needs.

const isCI = Boolean(process.env.CI);

/** Matches a tag exactly (so "@cam-x" never also matches "@cam-x-dirty"). */
function tagPattern(tag: string): RegExp {
  return new RegExp(`${tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`);
}

const FAKE_DEVICE = "--use-fake-device-for-media-stream";
const FAKE_UI = "--use-fake-ui-for-media-stream";
const fakeVideo = (clip: string) => `--use-file-for-fake-video-capture=${path.join(VIDEOS_DIR, `${clip}.y4m`)}`;

/** Every signed-in project: depends on the setup project and reuses its cookies. */
function signedIn(use: Project["use"] = {}): Pick<Project, "dependencies" | "use"> {
  return { dependencies: ["setup"], use: { storageState: STORAGE_STATE_FILE, ...use } };
}

const cameraProjects: Project[] = CLIPS.map((clip) => ({
  name: camProject(clip.name),
  grep: tagPattern(camTag(clip.name)),
  ...signedIn({
    permissions: ["camera"],
    launchOptions: { args: [FAKE_DEVICE, FAKE_UI, fakeVideo(clip.name)] },
  }),
}));

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  outputDir: "./test-results",
  // One server, one SQLite database, one owner: keep tests in a predictable order.
  fullyParallel: false,
  workers: 1,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  reporter: isCI ? [["github"], ["html", { open: "never" }]] : [["list"], ["html", { open: "never" }]],
  globalSetup: "./e2e/global-setup.ts",

  use: {
    ...devices["Desktop Chrome"],
    baseURL: BASE_URL,
    // "chromium" = new headless (the real browser). The old headless shell refuses a granted
    // camera without the fake-UI flag and differs from what the owner runs. E2E_CHANNEL=chrome runs
    // the installed Google Chrome instead (for machines where Playwright's build won't start).
    channel: process.env.E2E_CHANNEL?.trim() || "chromium",
    // Serwist precaching could serve a stale shell; only the @pwa project lets the worker run.
    serviceWorkers: "block",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },

  projects: [
    {
      name: "setup",
      // Owner sign-in, then a check that the startup refresh imported the catalog fixtures.
      testMatch: /(auth|catalog)\.setup\.ts$/,
    },
    {
      // Untagged tests: signed in, no camera.
      name: "chromium",
      grepInvert: /@cam-|@pwa(?![\w-])/,
      ...signedIn(),
    },
    ...cameraProjects,
    {
      // Camera present but permission never granted (no grant, no fake-UI flag): getUserMedia
      // rejects with NotAllowedError, for the "camera blocked" screen.
      name: "cam-denied",
      grep: tagPattern("@cam-denied"),
      ...signedIn({ launchOptions: { args: [FAKE_DEVICE, fakeVideo("blank")] } }),
    },
    {
      // The one project that lets the service worker register.
      name: "pwa",
      grep: tagPattern(PWA_TAG),
      ...signedIn({ serviceWorkers: "allow" }),
    },
  ],

  webServer: {
    command: "node e2e/start-server.mjs",
    cwd: ROOT_DIR,
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: !isCI,
    timeout: 120_000,
    stdout: "pipe",
    stderr: "pipe",
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
  },
});
