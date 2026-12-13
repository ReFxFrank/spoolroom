import { describe, expect, it, vi } from "vitest";
import {
  alignmentTestUrl,
  isStandaloneIos,
  labelsPdfUrl,
  openAlignmentTest,
  openLabelsPdf,
  prepareLabelsPdf,
  type BrowserEnv,
  type PreparedPdf,
} from "../client";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

function pdfResponse(): Response {
  return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'inline; filename="spoolroom-labels-2026-12-12.pdf"',
      "X-Spoolroom-Label-Ids": "7,8,8",
      "X-Spoolroom-Label-Count": "3",
      "X-Spoolroom-Label-Template": "avery-5160",
      "X-Spoolroom-Label-Start": "4",
    },
  });
}

function iosEnv(over: Partial<{ share: (d: ShareData) => Promise<void>; canShare: (d: ShareData) => boolean; fetch: typeof fetch }> = {}) {
  const open = vi.fn(() => ({ opener: {} }));
  const env: BrowserEnv = {
    navigator: {
      userAgent: IPHONE,
      standalone: true,
      canShare: over.canShare ?? (() => true),
      share: over.share ?? vi.fn(async () => {}),
    },
    window: { open, matchMedia: () => ({ matches: true }) },
    fetch: over.fetch ?? (vi.fn(async () => pdfResponse()) as unknown as typeof fetch),
  };
  return { env, open };
}

describe("URLs", () => {
  it("point at the label routes", () => {
    expect(labelsPdfUrl({ ids: [1, 2], template: "avery-5160", start: 3 })).toBe("/api/labels?ids=1%2C2&template=avery-5160&start=3");
    expect(labelsPdfUrl({ scope: "unlabeled", includeOpen: true })).toBe("/api/labels?scope=unlabeled&open=1");
    expect(alignmentTestUrl()).toBe("/api/labels/test");
    expect(alignmentTestUrl({ template: "avery-22807", nudge: { y: -0.5 } })).toBe("/api/labels/test?template=avery-22807&y=-0.5");
  });
});

describe("isStandaloneIos", () => {
  it("is true only for an installed iOS/iPadOS app", () => {
    expect(isStandaloneIos({ navigator: { userAgent: IPHONE, standalone: true } })).toBe(true);
    expect(isStandaloneIos({ navigator: { userAgent: IPHONE }, window: { open: () => null, matchMedia: () => ({ matches: true }) } })).toBe(true);
    expect(isStandaloneIos({ navigator: { userAgent: IPHONE, standalone: false }, window: { open: () => null, matchMedia: () => ({ matches: false }) } })).toBe(false);
    // iPadOS reports itself as a Mac with touch.
    expect(isStandaloneIos({ navigator: { userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 5, standalone: true } })).toBe(true);
    expect(isStandaloneIos({ navigator: { userAgent: DESKTOP, standalone: true } })).toBe(false);
  });
});

describe("openLabelsPdf on desktop", () => {
  it("opens a new tab synchronously, before any await", () => {
    const open = vi.fn(() => ({ opener: {} as unknown }));
    const promise = openLabelsPdf({ ids: [1] }, { navigator: { userAgent: DESKTOP }, window: { open } });
    expect(open).toHaveBeenCalledWith("/api/labels?ids=1", "_blank");
    return expect(promise).resolves.toEqual({ status: "opened", url: "/api/labels?ids=1" });
  });

  it("reports a blocked popup so the UI can show a link", async () => {
    const result = await openLabelsPdf({ ids: [1] }, { navigator: { userAgent: DESKTOP }, window: { open: () => null } });
    expect(result).toEqual({ status: "blocked", url: "/api/labels?ids=1" });
  });
});

describe("openLabelsPdf in the iOS home-screen app", () => {
  it("shares a prepared PDF on the tap without navigating", async () => {
    const { env, open } = iosEnv();
    const prep = await prepareLabelsPdf({ ids: [7, 8, 8], start: 4 }, env);
    expect(prep.ok).toBe(true);
    const prepared = (prep as { prepared: PreparedPdf }).prepared;
    expect(prepared).toMatchObject({ spoolIds: [7, 8, 8], count: 3, templateId: "avery-5160", startCell: 4, truncated: false });
    expect(prepared.file.name).toBe("spoolroom-labels-2026-12-12.pdf");
    expect(prepared.file.type).toBe("application/pdf");

    const fetchMock = env.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockClear();
    const result = await openLabelsPdf({ ids: [7, 8, 8], start: 4 }, { ...env, prepared });
    expect(result.status).toBe("shared");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(env.navigator!.share).toHaveBeenCalledWith({ files: [prepared.file], title: prepared.file.name });
  });

  it("fetches first when nothing (or something else) was prepared", async () => {
    const { env } = iosEnv();
    const stale = { url: "/api/labels?ids=99" } as PreparedPdf;
    const result = await openLabelsPdf({ ids: [7] }, { ...env, prepared: stale });
    expect(result.status).toBe("shared");
    expect(env.fetch).toHaveBeenCalledTimes(1);
  });

  it("asks for a second tap when iOS refuses the share after the fetch", async () => {
    const share = vi.fn(async () => {
      throw Object.assign(new Error("needs activation"), { name: "NotAllowedError" });
    });
    const { env } = iosEnv({ share });
    const result = await openLabelsPdf({ ids: [7] }, env);
    expect(result.status).toBe("needs-tap");
  });

  it("reports a dismissed share sheet, a missing file share and server errors", async () => {
    const abort = iosEnv({
      share: async () => {
        throw Object.assign(new Error("cancel"), { name: "AbortError" });
      },
    });
    expect((await openLabelsPdf({ ids: [7] }, abort.env)).status).toBe("cancelled");

    const noFiles = iosEnv({ canShare: () => false });
    expect((await openLabelsPdf({ ids: [7] }, noFiles.env)).status).toBe("unsupported");

    const failing = iosEnv({
      fetch: (async () =>
        new Response(JSON.stringify({ error: "Every spool already has a label." }), { status: 404 })) as unknown as typeof fetch,
    });
    expect(await openLabelsPdf({ scope: "unlabeled" }, failing.env)).toEqual({
      status: "error",
      error: "Every spool already has a label.",
      httpStatus: 404,
    });

    const offline = iosEnv({
      fetch: (async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch,
    });
    expect(await openAlignmentTest({}, offline.env)).toMatchObject({ status: "error", httpStatus: 0 });
  });
});
