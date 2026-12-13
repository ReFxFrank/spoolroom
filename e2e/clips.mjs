// Fake-camera clips for the e2e tests. scripts/gen-test-videos.mjs renders each one into
// e2e/.videos/<name>.y4m, and playwright.config.ts gives each clip its own project
// ("cam-<name>") whose Chromium plays that file as the camera. A test opts into a clip with the
// tag "@cam-<name>".
//
// To add a clip: append an entry here, then run `pnpm e2e:videos` (globalSetup also does it).
// The new project and tag appear automatically. Keep codes out of real retail ranges.
//
// All retail codes below use GS1 restricted-circulation prefixes (200-299 and, for UPC-A,
// number system 2 = EAN-13 prefix 021), which GS1 reserves for in-store use and never assigns
// to a product, so a test code can never match a real filament box.

import { BASE_URL } from "./env.mjs";

/**
 * @typedef {object} Clip
 * @property {string} name        File name (without .y4m), project "cam-<name>", tag "@cam-<name>".
 * @property {string} description What the clip shows.
 * @property {null | { format: "EAN13" | "UPCA" | "QRCode" | "Code128" | "DataMatrix", text: string, moduleSize: number }} symbol
 *   What to draw (null = a blank label, no code). `moduleSize` is pixels per module.
 * @property {string | null} expectedText What zxing-wasm's reader returns for the clip (null for none).
 *   UPC-A comes back as its 13-digit EAN-13 form with a leading 0 when EAN-13 is enabled.
 * @property {string | null} expectedFormat zxing-wasm 3 format name the reader reports.
 */

/** @type {readonly Clip[]} */
export const CLIPS = Object.freeze([
  {
    name: "unknown-ean13",
    description: "EAN-13 2001234567893 (restricted circulation): a box no product knows yet",
    symbol: { format: "EAN13", text: "2001234567893", moduleSize: 4 },
    expectedText: "2001234567893",
    expectedFormat: "EAN13",
  },
  {
    name: "known-ean13",
    description: "EAN-13 2009876543213 (restricted circulation): for tests that learn it first",
    symbol: { format: "EAN13", text: "2009876543213", moduleSize: 4 },
    expectedText: "2009876543213",
    expectedFormat: "EAN13",
  },
  {
    name: "upca",
    description: "UPC-A 212345678909 (number system 2): must resolve like EAN-13 0212345678909",
    symbol: { format: "UPCA", text: "212345678909", moduleSize: 4 },
    expectedText: "0212345678909",
    expectedFormat: "EAN13",
  },
  {
    name: "label-qr",
    description: "SPOOLROOM spool-label QR for S-0001 on the test server's origin",
    symbol: { format: "QRCode", text: `${BASE_URL}/s/S-0001`, moduleSize: 6 },
    expectedText: `${BASE_URL}/s/S-0001`,
    expectedFormat: "QRCode",
  },
  {
    name: "blank",
    description: "A blank white label on the grey background: nothing to decode",
    symbol: null,
    expectedText: null,
    expectedFormat: null,
  },
]);

/** Project name for a clip. */
export function camProject(/** @type {string} */ name) {
  return `cam-${name}`;
}

/** Test tag that routes a test to the clip's project. */
export function camTag(/** @type {string} */ name) {
  return `@cam-${name}`;
}

/** Tag for the one project that lets the service worker run. */
export const PWA_TAG = "@pwa";
