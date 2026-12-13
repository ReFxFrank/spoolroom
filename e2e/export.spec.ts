import { expect, test } from "@playwright/test";
import { openApp } from "./support/app";
import { printHistory } from "./support/seed";

// Spreadsheet export: Settings lists one download per file; each file is a UTF-8 CSV with a BOM,
// the documented header row and a known row from the seeded print history. Signed out, the route
// refuses.

function parse(text: string): { header: string[]; rows: Record<string, string>[] } {
  const lines = text.replace(/^\uFEFF/, "").split("\r\n").filter((l) => l.length > 0);
  // The seeded rows have no quoted commas except the "spools used" cell, which uses semicolons.
  const split = (l: string) => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.slice(0, -1).map((c) => c.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"'));
  const header = split(lines[0]);
  return { header, rows: lines.slice(1).map((l) => Object.fromEntries(split(l).map((v, i) => [header[i], v]))) };
}

test("Settings downloads spools, purchases, prints and usage as CSV", async ({ page, request, playwright, baseURL }) => {
  const h = printHistory();
  await openApp(page, "/settings");
  const links = page.getByTestId("export-links");
  for (const kind of ["spools", "purchases", "prints", "usage"]) {
    await expect(links.getByTestId(`export-${kind}`)).toHaveAttribute("href", `/api/export/${kind}`);
  }

  async function download(kind: string) {
    const res = await page.request.get(`/api/export/${kind}`);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toBe("text/csv; charset=utf-8");
    expect(res.headers()["content-disposition"]).toMatch(new RegExp(`^attachment; filename="spoolroom-${kind}-\\d{4}-\\d{2}-\\d{2}\\.csv"$`));
    expect(res.headers()["cache-control"]).toBe("no-store");
    const body = await res.body();
    expect([...body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    return parse(body.toString("utf8"));
  }

  const spools = await download("spools");
  expect(spools.header.slice(0, 7)).toEqual(["code", "status", "brand", "line", "material", "modifiers", "color_name"]);
  const white = spools.rows.find((r) => r.code === h.spools.white.code)!;
  expect(white).toMatchObject({ brand: "Bambu Lab", color_name: "History White", hex: "#F4F4F0", price_paid: "20.00", currency: "USD", archived: "no" });

  const purchases = await download("purchases");
  expect(purchases.rows.find((r) => r.order_number === "HIST-1")).toMatchObject({ vendor: "History e2e", total: "45.00", currency: "USD", status: "ordered" });

  const prints = await download("prints");
  expect(prints.header).toContain("english_title");
  const pod = prints.rows.find((r) => r.name === "Dry Pod Holder")!;
  expect(pod).toMatchObject({ result: "finished", grams_total: "140", filament_cost: "3.60", cost_currency: "USD" });
  expect(pod.spools_used).toContain(h.spools.white.code);
  expect(prints.rows.some((r) => r.name === "龙猫 摆件" && r.result === "failed")).toBe(true);

  const usage = await download("usage");
  expect(usage.header).toEqual(["time", "spool", "kind", "grams_change", "remaining_g", "gross_g", "ams_percent", "by", "note"]);
  expect(usage.rows.some((r) => r.spool === h.spools.white.code)).toBe(true);

  // Signed out: refused.
  const anon = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const refused = await anon.get("/api/export/spools", { maxRedirects: 0 });
  expect([307, 308, 401]).toContain(refused.status());
  await anon.dispose();
  void request;
});
