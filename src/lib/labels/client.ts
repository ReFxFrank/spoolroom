/**
 * Opening label PDFs from the browser (client-safe, no "use client": plain helpers).
 *
 * Desktop and Android: open /api/labels in a new tab, where the browser's PDF viewer prints it.
 * The tab must open synchronously inside the tap handler or popup blockers step in, so
 * openLabelsPdf calls window.open before its first await.
 *
 * iOS home-screen app: never navigate to the PDF. WebKit bug 290847 leaves a standalone web app
 * with no way back from an inline PDF or a download. Instead the PDF is fetched as a Blob and handed
 * to the share sheet (navigator.share with a File), which offers Print and Save to Files. share()
 * needs a fresh tap (transient activation), which a slow fetch can use up, so fetch ahead of time
 * with prepareLabelsPdf (a "Prepare labels" step, or when the print sheet opens) and pass the result
 * to openLabelsPdf on the tap. Without a prepared PDF it fetches first and, if iOS then refuses the
 * share, returns "needs-tap" with the prepared PDF so the UI can offer a second button.
 */
import {
  alignmentQueryString,
  LABEL_HEADERS,
  labelsQueryString,
  type LabelsQuery,
  type LabelsSelection,
} from "./request";
import type { NudgeMm } from "./templates";

export type LabelsPdfOptions = ({ ids: readonly number[] } | { scope: "unlabeled"; includeOpen?: boolean }) & {
  /** Template id; omitted = the one chosen in Settings. */
  template?: string;
  /** 0-based start cell on the first page; omitted = the remembered next free cell. */
  start?: number;
  /** Draw cell outlines. */
  outline?: boolean;
};

function toQuery(opts: LabelsPdfOptions): LabelsQuery {
  const selection: LabelsSelection =
    "ids" in opts ? { ids: [...opts.ids] } : { scope: "unlabeled", includeOpen: opts.includeOpen };
  return {
    selection,
    template: opts.template as LabelsQuery["template"],
    start: opts.start,
    outline: opts.outline,
  };
}

/** Same-origin URL of the label sheet PDF. */
export function labelsPdfUrl(opts: LabelsPdfOptions): string {
  return `/api/labels?${labelsQueryString(toQuery(opts))}`;
}

/** Same-origin URL of the alignment test PDF (nudge overrides the saved one, e.g. before saving). */
export function alignmentTestUrl(opts: { template?: string; nudge?: Partial<NudgeMm> } = {}): string {
  const qs = alignmentQueryString(opts);
  return qs ? `/api/labels/test?${qs}` : "/api/labels/test";
}

// ---------------------------------------------------------------------------
// Environment (injectable for tests)
// ---------------------------------------------------------------------------

interface NavigatorLike {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
  canShare?: (data: ShareData) => boolean;
  share?: (data: ShareData) => Promise<void>;
}

interface WindowLike {
  open: (url: string, target?: string) => { opener: unknown } | null;
  matchMedia?: (query: string) => { matches: boolean };
}

export interface BrowserEnv {
  navigator?: NavigatorLike;
  window?: WindowLike;
  fetch?: typeof fetch;
}

function env(e: BrowserEnv | undefined): Required<Pick<BrowserEnv, "fetch">> & { navigator?: NavigatorLike; window?: WindowLike } {
  return {
    navigator: e?.navigator ?? (typeof navigator !== "undefined" ? (navigator as NavigatorLike) : undefined),
    window: e?.window ?? (typeof window !== "undefined" ? (window as unknown as WindowLike) : undefined),
    fetch: e?.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args)),
  };
}

/** iPhone, iPod or iPad (iPadOS reports itself as a Mac with touch). */
export function isIos(e?: BrowserEnv): boolean {
  const nav = env(e).navigator;
  if (!nav) return false;
  if (/iPad|iPhone|iPod/.test(nav.userAgent)) return true;
  return nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1;
}

/** True when running as an installed home-screen app on iOS / iPadOS. */
export function isStandaloneIos(e?: BrowserEnv): boolean {
  const { navigator: nav, window: win } = env(e);
  if (!nav || !isIos(e)) return false;
  if (nav.standalone === true) return true;
  return Boolean(win?.matchMedia?.("(display-mode: standalone)").matches);
}

// ---------------------------------------------------------------------------
// Fetching ahead of time
// ---------------------------------------------------------------------------

export interface PreparedPdf {
  /** The URL it was fetched from (a prepared PDF is only reused for the same URL). */
  url: string;
  file: File;
  /** Spool ids in label order (labels PDFs only; empty for the alignment test). */
  spoolIds: number[];
  count: number;
  templateId: string | null;
  /** 0-based start cell the server used. */
  startCell: number | null;
  /** True when the unlabeled list was longer than one request and got cut. */
  truncated: boolean;
}

export type PrepareResult = { ok: true; prepared: PreparedPdf } | { ok: false; status: number; error: string };

function filenameFrom(disposition: string | null, fallback: string): string {
  const m = disposition ? /filename="([^"]+)"/.exec(disposition) : null;
  return m?.[1] ?? fallback;
}

async function preparePdf(url: string, fallbackName: string, e?: BrowserEnv, signal?: AbortSignal): Promise<PrepareResult> {
  let res: Response;
  try {
    res = await env(e).fetch(url, { credentials: "same-origin", cache: "no-store", signal });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    return { ok: false, status: 0, error: "Couldn't reach SPOOLROOM. Check the connection and try again." };
  }
  if (!res.ok) {
    let error = res.status === 401 ? "You're signed out. Sign in and try again." : "The labels couldn't be made.";
    try {
      const body = (await res.json()) as { error?: unknown };
      if (typeof body.error === "string" && body.error) error = body.error;
    } catch {
      // not JSON; keep the generic message
    }
    return { ok: false, status: res.status, error };
  }
  const blob = await res.blob();
  const name = filenameFrom(res.headers.get("content-disposition"), fallbackName);
  const ids = res.headers.get(LABEL_HEADERS.ids);
  const start = res.headers.get(LABEL_HEADERS.start);
  const spoolIds = ids ? ids.split(",").map(Number).filter((n) => Number.isSafeInteger(n) && n > 0) : [];
  return {
    ok: true,
    prepared: {
      url,
      file: new File([blob], name, { type: "application/pdf" }),
      spoolIds,
      count: Number(res.headers.get(LABEL_HEADERS.count) ?? spoolIds.length) || spoolIds.length,
      templateId: res.headers.get(LABEL_HEADERS.template),
      startCell: start !== null && /^\d+$/.test(start) ? Number(start) : null,
      truncated: res.headers.get(LABEL_HEADERS.truncated) === "1",
    },
  };
}

/** Fetches the label sheet PDF now, so a later tap can share it at once (iOS). */
export function prepareLabelsPdf(opts: LabelsPdfOptions, e?: BrowserEnv & { signal?: AbortSignal }): Promise<PrepareResult> {
  return preparePdf(labelsPdfUrl(opts), "spoolroom-labels.pdf", e, e?.signal);
}

/** Fetches the alignment test PDF now (iOS). */
export function prepareAlignmentTest(
  opts: { template?: string; nudge?: Partial<NudgeMm> } = {},
  e?: BrowserEnv & { signal?: AbortSignal },
): Promise<PrepareResult> {
  return preparePdf(alignmentTestUrl(opts), "spoolroom-label-alignment.pdf", e, e?.signal);
}

// ---------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------

export type OpenPdfResult =
  /** Desktop/Android: a new tab is loading the PDF. */
  | { status: "opened"; url: string }
  /** The browser blocked the new tab: show a plain link to `url` (target=_blank) instead. */
  | { status: "blocked"; url: string }
  /** iOS: the share sheet finished (Print or Save to Files was offered). */
  | { status: "shared"; prepared: PreparedPdf }
  /** iOS: the share sheet was dismissed. Nothing printed. */
  | { status: "cancelled"; prepared: PreparedPdf }
  /** iOS: the PDF is ready but the share needs a fresh tap: show "Share labels" and call again with `prepared`. */
  | { status: "needs-tap"; prepared: PreparedPdf }
  /** iOS standalone without file sharing: tell the owner to print from Safari instead. */
  | { status: "unsupported"; prepared: PreparedPdf | null }
  | { status: "error"; error: string; httpStatus?: number };

export interface OpenPdfOptions extends BrowserEnv {
  /** A PDF fetched ahead of time with prepareLabelsPdf / prepareAlignmentTest. */
  prepared?: PreparedPdf | null;
  /** Force the iOS share path on or off (default: isStandaloneIos()). */
  share?: boolean;
}

async function sharePrepared(prepared: PreparedPdf, nav: NavigatorLike | undefined): Promise<OpenPdfResult> {
  const data: ShareData = { files: [prepared.file], title: prepared.file.name };
  if (!nav?.share || !nav.canShare?.(data)) return { status: "unsupported", prepared };
  try {
    await nav.share(data);
    return { status: "shared", prepared };
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "AbortError") return { status: "cancelled", prepared };
    if (name === "NotAllowedError") return { status: "needs-tap", prepared };
    return { status: "error", error: "The share sheet couldn't open. Try again." };
  }
}

async function openPdf(
  url: string,
  prepare: (e: BrowserEnv) => Promise<PrepareResult>,
  opts: OpenPdfOptions,
): Promise<OpenPdfResult> {
  const { navigator: nav, window: win } = env(opts);
  const useShare = opts.share ?? isStandaloneIos(opts);
  if (!useShare) {
    // Synchronously, before any await, so the tap still counts for the popup blocker.
    const tab = win?.open(url, "_blank") ?? null;
    if (!tab) return { status: "blocked", url };
    try {
      tab.opener = null;
    } catch {
      // cross-origin window objects may refuse; same-origin here, so this is belt and braces
    }
    return { status: "opened", url };
  }
  let prepared = opts.prepared && opts.prepared.url === url ? opts.prepared : null;
  if (!prepared) {
    const result = await prepare(opts);
    if (!result.ok) return { status: "error", error: result.error, httpStatus: result.status };
    prepared = result.prepared;
  }
  return sharePrepared(prepared, nav);
}

/**
 * Opens the label sheet PDF for printing: a new tab on desktop and Android, the share sheet in the
 * iOS home-screen app (pass a `prepared` PDF from prepareLabelsPdf for a one-tap share). Marking the
 * labels printed is a separate step once the owner confirms the sheet came out right.
 */
export function openLabelsPdf(labels: LabelsPdfOptions, opts: OpenPdfOptions = {}): Promise<OpenPdfResult> {
  return openPdf(labelsPdfUrl(labels), (e) => prepareLabelsPdf(labels, e), opts);
}

/** Opens the alignment test PDF the same way as openLabelsPdf. */
export function openAlignmentTest(
  test: { template?: string; nudge?: Partial<NudgeMm> } = {},
  opts: OpenPdfOptions = {},
): Promise<OpenPdfResult> {
  return openPdf(alignmentTestUrl(test), (e) => prepareAlignmentTest(test, e), opts);
}
