import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";

// Helpers for driving SPOOLROOM's own UI in flow specs: hydration, the scanner overlay, the scan
// flow's sheets, the keyboard wedge, and counting the taps a flow takes.

/** True once React has hydrated the element (client components attach a fiber to their DOM). */
async function isHydrated(locator: Locator): Promise<boolean> {
  return locator.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactProps$")));
}

/**
 * Waits until the signed-in shell is interactive and the app-wide scan flow has mounted: the
 * "Scan results" region belongs to ScanFlow (streamed behind <Suspense>), whose handler registers
 * right after it hydrates. Before that a Scan tap is a plain link to /scan and a wedge read lands
 * in the scanner's fallback sheet.
 */
export async function waitForApp(page: Page): Promise<void> {
  const region = page.getByRole("region", { name: "Scan results" });
  await expect(region).toBeAttached({ timeout: 15_000 });
  await expect.poll(() => isHydrated(region), { message: "scan flow hydrated", timeout: 15_000 }).toBe(true);
  // One more frame so the registration effect has run.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0))));
}

/**
 * Waits until one element is interactive. waitForApp only covers the shell's scan flow; a section
 * streamed behind its own <Suspense> (the product page's Picture panel) can hydrate later, and a
 * file set on its input before that is silently dropped (seen on CI under load).
 */
export async function waitForHydrated(locator: Locator): Promise<void> {
  await expect(locator).toBeAttached({ timeout: 15_000 });
  await expect.poll(() => isHydrated(locator), { message: "element hydrated", timeout: 15_000 }).toBe(true);
}

/** Goes to a signed-in page and waits until it is interactive. */
export async function openApp(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await waitForApp(page);
}

/** The visible Scan entry point: the tab-bar circle on phones, the sidebar button ("Scan S") on desktop. */
export function scanEntry(page: Page): Locator {
  return page.getByRole("link", { name: /^Scan( S)?$/ }).filter({ visible: true }).first();
}

/** The full-screen camera overlay (a modal <dialog> titled "Scan"). */
export function scannerOverlay(page: Page): Locator {
  return page.getByRole("dialog", { name: "Scan", exact: true });
}

/** A bottom sheet by its title. */
export function sheet(page: Page, title: string | RegExp): Locator {
  return page.getByRole("dialog", { name: title });
}

export function confirmSheet(page: Page): Locator {
  return sheet(page, /^(Add to inventory|On order)$/);
}

export function learnSheet(page: Page): Locator {
  return sheet(page, /^(New barcode|Which product is it\?)$/);
}

export function savedNotice(page: Page): Locator {
  return page.getByTestId("scan-saved-notice");
}

/** One key as a scanner sends it: digits and letters by their place on the keyboard, the rest by name. */
function scannerKey(char: string) {
  if (char === "\r") return { key: "Enter", code: "Enter", text: char, windowsVirtualKeyCode: 13 };
  const upper = char.toUpperCase();
  const code = /[0-9]/.test(char) ? `Digit${char}` : /[A-Z]/.test(upper) ? `Key${upper}` : "";
  return { key: char, code, text: char, windowsVirtualKeyCode: code ? upper.charCodeAt(0) : 0 };
}

/**
 * Types a code the way a USB/Bluetooth scanner does: every key well under the wedge detector's
 * 50 ms gap, then Enter. Focus must not be in a text field.
 *
 * The keys carry their own times. keyboard.type() waits for the page after every key, so on a busy
 * computer a gap could pass 50 ms and the detector rightly dropped what came before it; a real
 * scanner's keys are stamped by the system, however busy the page is.
 */
export async function wedgeScan(page: Page, code: string, delayMs = 15): Promise<void> {
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) active.blur();
  });
  const chars = [...code, "\r"];
  const start = Date.now();
  await page.waitForTimeout(chars.length * delayMs);
  const cdp = await page.context().newCDPSession(page);
  try {
    // Sent in one go, in order; not one by one, or the page's own pace would come back in.
    await Promise.all(
      chars.flatMap((char, i) => {
        const { text, ...key } = scannerKey(char);
        const timestamp = (start + i * delayMs) / 1000;
        return [
          cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...key, text, unmodifiedText: text, timestamp }),
          cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key, timestamp: timestamp + delayMs / 2000 }),
        ];
      }),
    );
  } finally {
    // The scan may have taken the page elsewhere.
    await cdp.detach().catch(() => {});
  }
}

/**
 * Counts what the owner would have to do: each tap, typed field or key press made through it is one
 * user action. Use it for the "at most 2 taps" part of the gate.
 */
export class UserActions {
  readonly log: string[] = [];

  get count(): number {
    return this.log.length;
  }

  async tap(locator: Locator, what: string): Promise<void> {
    this.log.push(what);
    await locator.click();
  }
}

/** Records a timing on the test report and in the console. */
export function recordTiming(testInfo: TestInfo, name: string, ms: number): void {
  const rounded = Math.round(ms);
  testInfo.annotations.push({ type: "timing", description: `${name}: ${rounded} ms` });
  console.log(`[timing] ${testInfo.title} | ${name}: ${rounded} ms`);
}

/** Every request the page makes that contains `fragment`, for asserting a navigation happened. */
export function watchRequests(page: Page, fragment: string): string[] {
  const seen: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(fragment)) seen.push(request.url());
  });
  return seen;
}
