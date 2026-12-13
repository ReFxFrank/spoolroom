import { expect, test, type Page, type Response } from "@playwright/test";
import { BASE_URL } from "./env.mjs";
import { openApp } from "./support/app";
import { addSpools, ensureProduct, PRODUCTS, spoolInfo } from "./support/seed";

// Spool labels: /labels prints exactly the picked spools as a PDF (opened in a new tab on
// desktop), "Yes, mark printed" marks them labeled and remembers the next free label, and
// Settings > Labels prints the alignment test page. Third-party spools only (no Bambu fields).

/** Clicks a control that opens a PDF in a new tab; returns the PDF response and the tab. */
async function openPdfFrom(page: Page, click: () => Promise<void>, path: string): Promise<{ response: Response; url: string }> {
  const responsePromise = page.context().waitForEvent("response", { predicate: (r) => r.url().includes(path), timeout: 15_000 });
  const popupPromise = page.waitForEvent("popup");
  await click();
  const popup = await popupPromise;
  const response = await responsePromise;
  const url = response.url();
  await popup.close().catch(() => undefined);
  return { response, url };
}

test("/labels prints the picked spools as a PDF and marks them printed", async ({ page }) => {
  test.setTimeout(60_000);
  const productId = ensureProduct(PRODUCTS.esunGrey);
  const [a, b] = addSpools(productId, 2);
  await openApp(page, `/labels?ids=${a.id},${b.id}`);
  await expect(page.getByRole("heading", { name: "Print labels", level: 1 })).toBeVisible();

  const list = page.getByRole("list", { name: "Spools to label" });
  await expect(list.getByRole("checkbox")).toHaveCount(2);
  await expect(list.locator("[data-picture]")).toHaveCount(2);
  await expect(list.getByRole("checkbox", { name: new RegExp(`^${a.code}, eSUN .*Test Grey$`) })).toBeChecked();
  await expect(list.getByRole("checkbox", { name: new RegExp(`^${b.code}, eSUN .*Test Grey$`) })).toBeChecked();
  await expect(page.getByRole("combobox", { name: "Sheet", exact: true })).toHaveValue("avery-5160");

  // Start on a fresh sheet (an earlier run may have left a remembered next label).
  const newSheet = page.getByRole("button", { name: "New sheet" });
  if (await newSheet.isEnabled()) await newSheet.click();
  await expect(page.getByTestId("label-start-summary")).toContainText("Starts at label #1 (row 1, column 1).");

  const print = page.getByTestId("print-labels");
  await expect(print).toHaveText(/Print 2 labels/);
  const { response, url } = await openPdfFrom(page, () => print.click(), "/api/labels?");

  // Exactly what was asked for, by id, never cached.
  const query = new URL(url).searchParams;
  expect(query.get("ids")).toBe(`${a.id},${b.id}`);
  expect(query.get("template")).toBe("avery-5160");
  expect(query.get("start")).toBe("0");
  expect(response.status()).toBe(200);
  const headers = response.headers();
  expect(headers["content-type"]).toBe("application/pdf");
  expect(headers["cache-control"]).toContain("no-store");
  expect(headers["content-disposition"]).toMatch(/^inline; filename="spoolroom-labels-[\d-]+\.pdf"$/);
  expect(headers["x-spoolroom-label-ids"]).toBe(`${a.id},${b.id}`);
  expect(headers["x-spoolroom-label-count"]).toBe("2");
  expect(headers["x-spoolroom-label-template"]).toBe("avery-5160");
  expect(headers["x-spoolroom-label-start"]).toBe("0");
  expect(headers["x-spoolroom-label-truncated"]).toBeUndefined();

  // The same URL fetched with the session is a real PDF.
  const again = await page.request.get(url);
  expect(again.status()).toBe(200);
  expect((await again.body()).subarray(0, 5).toString("latin1")).toBe("%PDF-");

  // Nothing is marked until the owner says the sheet came out right.
  expect(spoolInfo([a.code, b.code]).every((s) => s.labelPrintedAt === null)).toBe(true);
  const confirm = page.getByRole("dialog", { name: "Did they print correctly?" });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("2 labels on 5160 sheets from label #1.");
  await page.getByTestId("labels-mark-printed").click();
  await expect(page.getByText("Marked 2 spools labeled. Next print starts at label #3.")).toBeVisible();
  await expect(confirm).toBeHidden();

  const marked = spoolInfo([a.code, b.code]);
  expect(marked).toHaveLength(2);
  expect(marked.every((s) => typeof s.labelPrintedAt === "number")).toBe(true);

  // The spool page shows it, and the next print would start at label #3.
  await openApp(page, `/inventory/${a.code}`);
  await expect(page.getByTestId("label-printed")).toBeVisible();
  await openApp(page, `/labels?ids=${a.id}`);
  await expect(page.getByTestId("label-start-summary")).toContainText("Starts at label #3");
});

test("/api/labels refuses a cross-site request and a signed-out one", async ({ page, playwright }) => {
  const productId = ensureProduct(PRODUCTS.esunGrey);
  const [spool] = addSpools(productId, 1);
  const foreign = await page.request.get(`/api/labels?ids=${spool.id}`, { headers: { Origin: "https://evil.example" } });
  expect(foreign.status()).toBe(403);

  // Request contexts inherit the project's signed-in storage state unless told otherwise.
  const anonymous = await playwright.request.newContext({ baseURL: BASE_URL, storageState: { cookies: [], origins: [] } });
  try {
    const signedOut = await anonymous.get(`/api/labels?ids=${spool.id}`, { maxRedirects: 0 });
    expect(signedOut.status()).toBe(401);
    expect(signedOut.headers()["content-type"] ?? "").not.toContain("application/pdf");
  } finally {
    await anonymous.dispose();
  }
});

test("Settings > Labels prints the alignment test page as a PDF", async ({ page }) => {
  await openApp(page, "/settings");
  const labels = page.getByRole("region", { name: "Labels" });
  await expect(labels).toBeVisible();
  await expect(labels.getByLabel("Usual label sheet")).toHaveValue("avery-5160");

  const { response } = await openPdfFrom(page, () => labels.getByTestId("print-alignment-test").click(), "/api/labels/test");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("application/pdf");
  expect(response.headers()["cache-control"]).toContain("no-store");
});
