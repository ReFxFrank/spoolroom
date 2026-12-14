import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { waitForApp } from "./support/app";
import { addSpools, ensureLocation, ensureProject, ensurePurchase, ensurePrinter, ensureProduct, printHistory, printQueueSeed, PRODUCTS, willItFit } from "./support/seed";

// Phase 7 accessibility pass (WCAG 2.2 AA): axe on every main screen, signed in and signed out,
// in light and dark mode, at phone (390 x 844) and desktop (1280 x 800) sizes. Fails on any
// serious or critical violation. Moderate / minor findings are printed, not failed.
// Manual checks that axe can't do (focus order, VoiceOver names, sheets returning focus, text
// zoom) are listed in docs/how-it-works.md, "Phase 7: accessibility"; the sheet checks are below.

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SIZES = [
  { name: "phone", viewport: { width: 390, height: 844 } },
  { name: "desktop", viewport: { width: 1280, height: 800 } },
] as const;
const SCHEMES = ["light", "dark"] as const;
/** E2E_DESIGN_SHOTS=1: also keep a full-page screenshot of every screen, size and scheme for the design review (git-ignored folder). */
const SHOTS = process.env.E2E_DESIGN_SHOTS === "1" ? path.join(ROOT_DIR, "e2e", ".design-review") : null;

interface Finding {
  id: string;
  impact: string | null | undefined;
  help: string;
  targets: string[];
}

async function audit(page: Page, label: string): Promise<Finding[]> {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const findings = results.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    targets: v.nodes.slice(0, 5).map((n) => n.target.join(" ")),
  }));
  const minor = findings.filter((f) => f.impact !== "serious" && f.impact !== "critical");
  if (minor.length) console.log(`[a11y] ${label}: ${minor.map((f) => `${f.id} (${f.impact})`).join(", ")}`);
  return findings.filter((f) => f.impact === "serious" || f.impact === "critical");
}

/** Loads `route` in every size and scheme and collects the serious / critical findings. */
async function auditEverywhere(page: Page, route: string, opts: { signedIn: boolean }): Promise<Record<string, Finding[]>> {
  const out: Record<string, Finding[]> = {};
  for (const size of SIZES) {
    await page.setViewportSize(size.viewport);
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.goto(route);
      if (opts.signedIn) await waitForApp(page);
      await expect(page.locator("main h1, h1").first()).toBeVisible();
      // Streamed sections (Suspense) and lazy pictures settle.
      await page.waitForLoadState("networkidle");
      if (SHOTS) {
        const name = `${route.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "home"}-${size.name}-${scheme}.png`;
        await page.screenshot({ path: `${SHOTS}/${name}`, fullPage: true, animations: "disabled" });
      }
      const found = await audit(page, `${route} ${size.name} ${scheme}`);
      if (found.length) out[`${size.name} ${scheme}`] = found;
    }
  }
  return out;
}

let spoolCode = "";
let productId = 0;
let printerId = 0;
let locationId = 0;
let printJobId = 0;
let projectId = 0;
let reorderPurchaseId = 0;

test.beforeAll(() => {
  productId = ensureProduct(PRODUCTS.bambuWhite);
  const third = ensureProduct(PRODUCTS.esunGrey);
  spoolCode = addSpools(productId, 1, "open")[0]!.code;
  addSpools(third, 2, "sealed");
  reorderPurchaseId = ensurePurchase("A11y shop", "A11Y-1", [
    { productId, quantity: 2, pricePaidCents: 1999 },
    { productId: third, quantity: 1 },
  ]);
  printerId = ensurePrinter("A11y P1S", "P1S");
  locationId = ensureLocation("A11y shelf");
  const history = printHistory();
  printJobId = history.jobs.pod1;
  projectId = ensureProject("A11y project", [history.jobs.pod1, history.jobs.cjk, history.jobs.running]);
});

test.describe("accessibility (axe, WCAG 2.2 AA)", () => {
  test.describe.configure({ timeout: 120_000 });


  const STATIC_ROUTES = [
    "/",
    "/inventory",
    "/inventory?group=product",
    "/inventory/new",
    "/inventory/count",
    "/catalog",
    "/catalog/new",
    "/catalog/brands",
    "/scan",
    "/receive",
    "/labels",
    "/locations",
    "/locations/new",
    "/locations/printers/new",
    "/printers",
    "/prints",
    "/prints/models",
    "/prints/fit",
    "/projects",
    "/queue",
    "/purchases",
    "/purchases/new",
    "/purchases/import",
    "/shopping",
    "/staples/new",
    "/stats",
    "/accessories",
    "/accessories/new",
    "/maintenance",
    "/maintenance/new",
    "/drying",
    "/more",
    "/settings",
    "/settings/barcodes",
    "/settings/printers",
    "/settings/home-assistant",
  ];

  for (const route of STATIC_ROUTES) {
    test(`signed in: ${route}`, async ({ page }) => {
      expect(await auditEverywhere(page, route, { signedIn: true })).toEqual({});
    });
  }

  test("signed in: a spool, a product, a printer and a location", async ({ page }) => {
    test.setTimeout(240_000);
    const found: Record<string, Record<string, Finding[]>> = {};
    for (const route of [
      `/inventory/${spoolCode}`,
      `/inventory/${spoolCode}/edit`,
      `/catalog/${productId}`,
      `/catalog/${productId}/edit`,
      `/locations/printers/${printerId}`,
      `/locations/${locationId}/edit`,
      `/prints/${printJobId}`,
      `/projects/${projectId}`,
      `/prints?select=1&into=${projectId}`,
    ]) {
      const r = await auditEverywhere(page, route, { signedIn: true });
      if (Object.keys(r).length) found[route] = r;
    }
    expect(found).toEqual({});
  });

  test("signed in: Will it fit? (a model checked against the printers, and one never finished)", async ({ page }) => {
    test.setTimeout(240_000);
    willItFit();
    const found: Record<string, Record<string, Finding[]>> = {};
    for (const route of ["/prints/fit?model=fit+bracket", "/prints/fit?model=fit+never+done", "/prints/fit?q=zzzz"]) {
      const r = await auditEverywhere(page, route, { signedIn: true });
      if (Object.keys(r).length) found[route] = r;
    }
    expect(found).toEqual({});
  });

  test("signed in: the print queue with items (totals, a model without grams) and Home with Up next", async ({ page }) => {
    test.setTimeout(240_000);
    printQueueSeed({ fill: true });
    const found: Record<string, Record<string, Finding[]>> = {};
    for (const route of ["/queue", "/"]) {
      const r = await auditEverywhere(page, route, { signedIn: true });
      if (Object.keys(r).length) found[route] = r;
    }
    expect(found).toEqual({});
  });

  test("signed in: Reorder (a past purchase, the shopping list, a product)", async ({ page }) => {
    test.setTimeout(240_000);
    const found: Record<string, Record<string, Finding[]>> = {};
    for (const route of [`/reorder?purchase=${reorderPurchaseId}`, "/reorder?shopping=1", `/reorder?product=${productId}`, `/purchases/${reorderPurchaseId}`]) {
      const r = await auditEverywhere(page, route, { signedIn: true });
      if (Object.keys(r).length) found[route] = r;
    }
    expect(found).toEqual({});
  });

  test("signed in: Settings › Home Assistant with a token just made (shown once) and the token list", async ({ page }) => {
    await page.goto("/settings/home-assistant");
    await waitForApp(page);
    const section = page.getByTestId("ha-settings");
    await section.getByLabel("Token name").fill("Axe check");
    await section.getByRole("button", { name: "Make token" }).click();
    await expect(section.getByTestId("ha-fresh-token")).toBeVisible();
    // No reload in between: the token is shown only until the page is left.
    const found: Record<string, Finding[]> = {};
    for (const size of SIZES) {
      await page.setViewportSize(size.viewport);
      for (const scheme of SCHEMES) {
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
        const r = await audit(page, `/settings/home-assistant (token shown) ${size.name} ${scheme}`);
        if (r.length) found[`${size.name} ${scheme}`] = r;
      }
    }
    expect(found).toEqual({});
    // Leave no token behind.
    const row = section.getByTestId("ha-token-row").filter({ hasText: "Axe check" });
    await row.getByRole("button", { name: /^Revoke/ }).click();
    await row.getByRole("button", { name: /Tap again to revoke/ }).click();
    await expect(row).toHaveCount(0);
  });

  test("a sheet: focus moves in, Escape closes it and focus returns to its button", async ({ page }) => {
    await page.setViewportSize(SIZES[0].viewport);
    await page.goto(`/inventory/${spoolCode}`);
    await waitForApp(page);
    const opener = page.getByRole("button", { name: /^Weigh/ }).first();
    await opener.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    expect(await page.evaluate(() => document.activeElement?.closest("dialog") !== null)).toBe(true);
    expect(await audit(page, "weigh sheet")).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  });
});

test.describe("keyboard and text size", () => {
  test("desktop: the first Tab shows the skip link, which moves focus to the page", async ({ page }) => {
    await page.setViewportSize(SIZES[1].viewport);
    await page.goto("/inventory");
    await waitForApp(page);
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    // A visible focus ring (outline), not only a color change.
    expect(await skip.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.closest("#main") !== null)).toBe(true);
  });

  test("phone: text at 200% never makes the main screens scroll sideways", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(SIZES[0].viewport);
    const wide: string[] = [];
    for (const route of ["/", "/inventory", `/inventory/${spoolCode}`, "/catalog", "/shopping", "/printers", "/prints", "/stats", "/settings", "/more"]) {
      await page.goto(route);
      await waitForApp(page);
      // Browser text zoom / large text: every rem-based size doubles.
      await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
      await page.waitForTimeout(150);
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      if (width > SIZES[0].viewport.width + 1) {
        // Name the culprits: the outermost elements that end past the right edge.
        const culprits = await page.evaluate((vw) => {
          const out: string[] = [];
          for (const el of document.querySelectorAll<HTMLElement>("body *")) {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.right <= vw + 1) continue;
            // Inside a sideways scroller (chip rows, wide tables): that is its own scroll, not the page.
            let scroller = false;
            for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
              if (getComputedStyle(a).overflowX !== "visible") scroller = true;
            }
            if (scroller) continue;
            // Report the deepest elements that overflow (leaves), so the cause is named.
            if ([...el.children].some((c) => c.getBoundingClientRect().right > vw + 1)) continue;
            out.push(`${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 4).join(".")} (${Math.round(r.right)}px) "${(el.textContent ?? "").trim().slice(0, 30)}"`);
          }
          return out.slice(0, 4);
        }, SIZES[0].viewport.width);
        wide.push(`${route}: ${width}px: ${culprits.join(" | ")}`);
      }
    }
    expect(wide).toEqual([]);
  });
});

test.describe("accessibility, signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  for (const route of ["/login", "/setup", "/join/not-a-real-invite", "/recover/not-a-real-recovery-link", "/offline"]) {
    test(`signed out: ${route}`, async ({ page }) => {
      // The sign-in screens ask for a passkey challenge on load (autofill). Answer it here, so four
      // audits don't fill this IP's pending-challenge cap that the household passkey specs need.
      await page.route("**/api/auth/passkey/authenticate/options", (r) =>
        r.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ error: "Too many passkey requests. Try again in a few minutes." }) }),
      );
      expect(await auditEverywhere(page, route, { signedIn: false })).toEqual({});
    });
  }
});
