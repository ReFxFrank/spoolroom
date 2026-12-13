"use client";

import { Bug, Flashlight, FlashlightOff, Keyboard, RefreshCw, SwitchCamera, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import {
  CameraError,
  describeCameraError,
  rememberZoom,
  sharedCameraController,
  zoomPresets,
  type CameraSession,
  type DeviceInfo,
} from "@/lib/scanner/camera";
import { decodeFrame, decodeNative, getNativeDetector, loadedWasmPath, prepareScanner } from "@/lib/scanner/engine";
import { readFeedback } from "@/lib/scanner/feedback";
import {
  DEFAULT_SCAN_FORMATS,
  includesLinearFormat,
  includesMatrixFormat,
  untypedHit,
  type ScanHit,
  type ScanSource,
} from "@/lib/scanner/formats";
import {
  centerBand,
  computeRoi,
  createDebouncer,
  createFramePlanner,
  decodeSize,
  type Rect,
} from "@/lib/scanner/frame";
import { cn } from "@/lib/utils";

export interface ScannerOverlayProps {
  open: boolean;
  onClose: () => void;
  onDetected: (hit: ScanHit, source: ScanSource) => void;
  /** Stop decoding (a result sheet is open) but keep the camera stream warm. */
  paused?: boolean;
  /** Receiving session: keep scanning after each read. */
  continuous?: boolean;
  /** zxing v3 format names; defaults to EAN/UPC, QR, Code 128, Data Matrix. */
  formats?: readonly string[];
  /** performance.now() of the Scan tap, for the debug timings. */
  openedAt?: number | null;
  /** Bump to resume decoding after a non-continuous read without toggling `paused`. */
  resumeKey?: number;
  /** Optional line under the status, e.g. "3 boxes scanned". */
  caption?: string | null;
}

/** localStorage flag behind ?scan-debug=1 (?scan-debug=0 clears it). */
const SCAN_DEBUG_STORAGE_KEY = "spoolroom.scanDebug";

/** Long side cap for full-view crops (QR / Data Matrix); band crops keep native resolution. */
const FULL_VIEW_MAX = 1280;
const BAND_MAX = 2400;

type CamStatus = "idle" | "starting" | "live" | "suspended" | "error";

interface DebugStats {
  frames: number;
  decodeMs: number;
  avgFullMs: number | null;
  decoder: string;
  effort: string;
  roiMode: string;
  frame: string;
  roi: string;
  firstFrameMs: number | null;
  firstReadMs: number | null;
  lastRead: string | null;
}

const noSubscribe = () => () => undefined;

function readDebugFlag(): boolean {
  try {
    const q = new URLSearchParams(window.location.search).get("scan-debug");
    if (q === "1") localStorage.setItem(SCAN_DEBUG_STORAGE_KEY, "1");
    if (q === "0") localStorage.removeItem(SCAN_DEBUG_STORAGE_KEY);
    return localStorage.getItem(SCAN_DEBUG_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

const iconButton =
  "inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-black/55 text-white outline-none " +
  "hover:bg-black/70 focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40";

/**
 * Full-screen camera scanner. Not a route: it opens on top of whatever the owner was doing (a state
 * change, so no navigation, no iOS permission re-prompt) and closing it returns them there.
 * The camera stream is shared and kept warm by CameraController; the decode loop runs on
 * requestVideoFrameCallback with ROI crops and a frame budget (src/lib/scanner/frame.ts).
 */
export function ScannerOverlay({
  open,
  onClose,
  onDetected,
  paused = false,
  continuous = false,
  formats,
  openedAt = null,
  resumeKey = 0,
  caption = null,
}: ScannerOverlayProps) {
  const titleId = useId();
  const statusId = useId();
  const manualId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const manualInputRef = useRef<HTMLInputElement>(null);
  const holdRef = useRef(false);
  const debouncerRef = useRef(createDebouncer());
  /** The last code reported in this opening; see the decode loop's resume handling. */
  const lastReportedRef = useRef<string | null>(null);

  const onDetectedRef = useRef(onDetected);
  const onCloseRef = useRef(onClose);
  const continuousRef = useRef(continuous);
  const openedAtRef = useRef(openedAt);
  const openRef = useRef(open);
  useEffect(() => {
    onDetectedRef.current = onDetected;
    onCloseRef.current = onClose;
    continuousRef.current = continuous;
    openedAtRef.current = openedAt;
    openRef.current = open;
  });

  const formatsKey = (formats ?? DEFAULT_SCAN_FORMATS).join(",");
  const fmts = useMemo(() => formatsKey.split(","), [formatsKey]);
  const linear = includesLinearFormat(fmts);

  const [status, setStatus] = useState<CamStatus>("idle");
  const [error, setError] = useState<CameraError | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [session, setSession] = useState<CameraSession | null>(null);
  const [cameras, setCameras] = useState<DeviceInfo[]>([]);
  const [request, setRequest] = useState<{ deviceId: string | null; n: number }>({ deviceId: null, n: 0 });
  const [torchOn, setTorchOn] = useState(false);
  const [zoom, setZoom] = useState<number | null>(null);
  const [muted, setMuted] = useState(false);
  const [view, setView] = useState({ w: 0, h: 0 });
  const [manualOpen, setManualOpen] = useState(false);
  const [manualText, setManualText] = useState("");
  const [manualMode, setManualMode] = useState<"numeric" | "text">("numeric");
  const [flashing, setFlashing] = useState(false);
  const [stats, setStats] = useState<DebugStats | null>(null);
  // ?scan-debug=1 (remembered in localStorage) shows the gate-evidence panel. Server: off.
  const debug = useSyncExternalStore(noSubscribe, readDebugFlag, () => false);

  // Reset per opening, during render (not in an effect) so nothing flashes stale state.
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setStats(null);
      setStatus("starting");
      setError(null);
    } else {
      setManualOpen(false);
      setManualText("");
    }
  }

  /** Ask for the camera again (switcher, retry, return from background). */
  const requestCamera = useCallback((deviceId?: string | null) => {
    setStatus("starting");
    setError(null);
    setRequest((r) => ({ deviceId: deviceId === undefined ? r.deviceId : deviceId, n: r.n + 1 }));
  }, []);

  // ---------------------------------------------------------------- dialog
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  // Fresh state for each opening; the debug flag can be toggled via ?scan-debug=1.
  useEffect(() => {
    if (!open) return;
    debouncerRef.current.reset();
    lastReportedRef.current = null;
    holdRef.current = false;
    void prepareScanner().catch(() => setEngineError("The barcode reader didn't load. Check the connection and try again."));
  }, [open]);

  // ---------------------------------------------------------------- camera
  const attach = useCallback(async (s: CameraSession) => {
    const video = videoRef.current;
    if (!video) return;
    if (video.srcObject !== s.stream) video.srcObject = s.stream;
    try {
      await video.play();
    } catch {
      // Autoplay of a muted inline video is allowed; a rejection here is a transient interrupt.
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    sharedCameraController()
      .acquire({ preferredDeviceId: request.deviceId })
      .then(
        async ({ session: s, cameras: list }) => {
          if (cancelled) return;
          setSession(s);
          setCameras(list);
          setTorchOn(s.torchOn);
          setZoom(s.zoom);
          setMuted(s.track.muted);
          await attach(s);
          if (!cancelled) setStatus("live");
        },
        (err: unknown) => {
          if (cancelled) return;
          const e = describeCameraError(err);
          setSession(null);
          setError(e);
          setStatus("error");
          setManualOpen(true);
        },
      );
    return () => {
      cancelled = true;
    };
  }, [open, request, attach]);

  // Closing keeps the stream warm for a while; the controller stops it later.
  useEffect(() => {
    if (open) return;
    sharedCameraController().release();
    videoRef.current?.pause();
  }, [open]);

  // Lifecycle: the controller stops the stream when the page is hidden; reacquire on return.
  useEffect(() => {
    const controller = sharedCameraController();
    const unsubscribe = controller.subscribe((event) => {
      if (event === "muted") return setMuted(true);
      if (event === "unmuted") return setMuted(false);
      setSession(null);
      setMuted(false);
      const video = videoRef.current;
      if (video) video.srcObject = null;
      if (!open) return;
      if (document.visibilityState === "visible") requestCamera();
      else setStatus("suspended");
    });
    const onVisible = () => {
      if (open && document.visibilityState === "visible" && !controller.session) requestCamera();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [open, requestCamera]);

  // ---------------------------------------------------------------- view size
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setView({ w: Math.round(width), h: Math.round(height) });
    });
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);

  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  // ---------------------------------------------------------------- decode loop
  useEffect(() => {
    if (!open || paused || !session) return;
    const video = videoRef.current;
    if (!video) return;
    holdRef.current = false;
    // Resuming after a result sheet (or a held read): nothing was decoded meanwhile, so the code
    // that opened the sheet would look new on the first frame and reopen it while the box is
    // still in view. Count it as seen now: it reads again only after leaving the frame for the
    // repeat window, while any other code reads at once.
    if (lastReportedRef.current !== null) debouncerRef.current.touch(lastReportedRef.current, performance.now());

    let stopped = false;
    let rafHandle: number | null = null;
    let rvfcHandle: number | null = null;
    const hasRvfc = typeof video.requestVideoFrameCallback === "function";
    const isLinear = includesLinearFormat(fmts);
    const isMatrix = includesMatrixFormat(fmts);
    let planner = createFramePlanner({ linear: isLinear, matrix: isMatrix });
    let detector: Awaited<ReturnType<typeof getNativeDetector>> = null;
    void getNativeDetector(fmts).then((d) => {
      if (d && !stopped) {
        detector = d;
        planner = createFramePlanner({ linear: isLinear, matrix: isMatrix, native: true });
      }
    });

    const canvas = (canvasRef.current ??= document.createElement("canvas"));
    const ctx = canvas.getContext("2d", { willReadFrequently: true, alpha: false });
    let firstFrameAt: number | null = null;
    let firstReadAt: number | null = null;
    let frames = 0;
    let lastStatsFlush = 0;
    let flashTimer: ReturnType<typeof setTimeout> | null = null;
    const startedAt = openedAtRef.current ?? performance.now();

    const schedule = () => {
      if (stopped) return;
      if (hasRvfc) rvfcHandle = video.requestVideoFrameCallback(() => void tick());
      else rafHandle = requestAnimationFrame(() => void tick());
    };

    const tick = async () => {
      if (stopped) return;
      if (!ctx || holdRef.current || video.readyState < 2 || !video.videoWidth) return schedule();
      const now = performance.now();
      firstFrameAt ??= now;

      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const { w, h } = viewRef.current;
      const plan = planner.next();
      const roi = computeRoi(plan.roi, vw, vh, w || vw, h || vh);
      const size = decodeSize(roi, plan.roi === "full" ? FULL_VIEW_MAX : BAND_MAX);
      if (canvas.width !== size.width) canvas.width = size.width;
      if (canvas.height !== size.height) canvas.height = size.height;

      let hits: ScanHit[] = [];
      let decodeMs = 0;
      try {
        ctx.drawImage(video, roi.x, roi.y, roi.width, roi.height, 0, 0, size.width, size.height);
        const t0 = performance.now();
        if (plan.decoder === "native" && detector) {
          hits = await decodeNative(detector, canvas);
        } else {
          const image = ctx.getImageData(0, 0, size.width, size.height);
          hits = await decodeFrame(image, { formats: fmts, tryHarder: plan.effort === "full" });
        }
        decodeMs = performance.now() - t0;
        planner.report(plan, decodeMs);
        setEngineError(null);
      } catch {
        // WASM failed to load (offline before first precache) or a transient decode error.
        setEngineError("The barcode reader didn't load. Check the connection, or type the code.");
      }
      if (stopped) return;
      frames++;

      let reported: ScanHit | null = null;
      const readAt = performance.now();
      for (const hit of hits) {
        if (!debouncerRef.current.accept(hit.text, readAt)) continue;
        reported = hit;
        break;
      }

      if (debug && (readAt - lastStatsFlush > 250 || reported)) {
        lastStatsFlush = readAt;
        if (reported) firstReadAt ??= readAt;
        setStats((prev) => ({
          frames,
          decodeMs: Math.round(decodeMs),
          avgFullMs: planner.averageFullMs === null ? null : Math.round(planner.averageFullMs),
          decoder: plan.decoder,
          effort: plan.effort,
          roiMode: plan.roi,
          frame: `${vw}x${vh}`,
          roi: `${roi.width}x${roi.height}${size.width !== roi.width ? ` -> ${size.width}x${size.height}` : ""}`,
          firstFrameMs: firstFrameAt === null ? null : Math.round(firstFrameAt - startedAt),
          firstReadMs: firstReadAt === null ? (prev?.firstReadMs ?? null) : Math.round(firstReadAt - startedAt),
          lastRead: reported ? `${reported.format} ${reported.text}` : (prev?.lastRead ?? null),
        }));
      }

      if (reported) {
        readFeedback();
        setFlashing(true);
        if (flashTimer) clearTimeout(flashTimer);
        flashTimer = setTimeout(() => setFlashing(false), 220);
        if (!continuousRef.current) holdRef.current = true;
        lastReportedRef.current = reported.text;
        onDetectedRef.current(reported, "camera");
      }
      schedule();
    };

    schedule();
    return () => {
      stopped = true;
      if (flashTimer) clearTimeout(flashTimer);
      if (rvfcHandle !== null) video.cancelVideoFrameCallback?.(rvfcHandle);
      if (rafHandle !== null) cancelAnimationFrame(rafHandle);
    };
  }, [open, paused, session, fmts, resumeKey, debug]);

  // ---------------------------------------------------------------- actions
  async function toggleTorch() {
    if (!session) return;
    setTorchOn(await session.setTorch(!torchOn));
  }

  async function chooseZoom(z: number) {
    if (!session) return;
    const applied = await session.setZoom(z);
    setZoom(applied);
    if (applied !== null) rememberZoom(session, applied);
  }

  function switchCamera() {
    if (cameras.length < 2) return;
    const i = cameras.findIndex((c) => c.deviceId === session?.deviceId);
    requestCamera(cameras[(i + 1) % cameras.length].deviceId);
  }

  function retry() {
    setEngineError(null);
    void prepareScanner().catch(() => undefined);
    requestCamera();
  }

  function submitManual(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = manualText.trim();
    if (!text) {
      manualInputRef.current?.focus();
      return;
    }
    setManualText("");
    onDetectedRef.current(untypedHit(text), "manual");
  }

  function toggleManual() {
    setManualOpen((v) => !v);
  }

  useEffect(() => {
    if (manualOpen && open) manualInputRef.current?.focus({ preventScroll: true });
  }, [manualOpen, open]);

  // ---------------------------------------------------------------- render
  const guide: Rect | null = useMemo(() => {
    if (!view.w || !view.h) return null;
    if (linear) return centerBand({ x: 0, y: 0, width: view.w, height: view.h });
    const side = Math.min(view.w, view.h) * 0.7;
    return { x: (view.w - side) / 2, y: (view.h - side) / 2, width: side, height: side };
  }, [view, linear]);

  const presets = zoomPresets(session?.zoomRange ?? null);
  const focusHintCm =
    session?.focusDistanceMin && session.focusDistanceMin >= 0.08 ? Math.ceil(session.focusDistanceMin * 100) : null;

  let statusText = "Point at the barcode or a spool label";
  let statusTone: "normal" | "error" = "normal";
  if (status === "error" && error) {
    statusText = error.message;
    statusTone = "error";
  } else if (engineError) {
    statusText = engineError;
    statusTone = "error";
  } else if (status === "starting") statusText = "Starting camera…";
  else if (status === "suspended") statusText = "Camera paused. Come back to the app to keep scanning.";
  else if (muted) statusText = "Camera paused by the system.";
  else if (paused) statusText = "Paused";

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={statusId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // A repeated Esc can force-close a modal dialog without "cancel"; keep the owner in sync.
      onClose={() => {
        if (openRef.current) onCloseRef.current();
      }}
      className="m-0 h-dvh border-0 max-h-none w-screen max-w-none overflow-hidden bg-black p-0 text-white backdrop:bg-black"
    >
      <div ref={stageRef} className="relative h-full w-full select-none">
        <video
          ref={videoRef}
          className="absolute inset-0 h-full w-full object-cover"
          playsInline
          muted
          autoPlay
          disablePictureInPicture
          aria-hidden="true"
        />

        {/* Region of interest: everything outside it is dimmed (no blur, so the swatch-free camera view stays true). */}
        {guide && status !== "error" ? (
          <div
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute rounded-xl transition-[box-shadow] duration-200 motion-reduce:transition-none",
              flashing ? "shadow-[0_0_0_100vmax_rgba(0,0,0,0.25)]" : "shadow-[0_0_0_100vmax_rgba(0,0,0,0.5)]",
            )}
            style={{ left: guide.x, top: guide.y, width: guide.width, height: guide.height }}
          >
            <span className="absolute top-0 left-0 size-7 rounded-tl-xl border-t-[3px] border-l-[3px] border-white/90" />
            <span className="absolute top-0 right-0 size-7 rounded-tr-xl border-t-[3px] border-r-[3px] border-white/90" />
            <span className="absolute bottom-0 left-0 size-7 rounded-bl-xl border-b-[3px] border-l-[3px] border-white/90" />
            <span className="absolute right-0 bottom-0 size-7 rounded-br-xl border-r-[3px] border-b-[3px] border-white/90" />
            {linear ? (
              <span
                className={cn(
                  "absolute inset-x-5 top-1/2 h-0.5 -translate-y-1/2 rounded-full",
                  flashing ? "bg-white" : "bg-[#fb8c4e]",
                )}
              />
            ) : null}
            {flashing ? <span className="absolute inset-0 rounded-xl border-[3px] border-[#4ade80]" /> : null}
          </div>
        ) : null}

        {/* Top bar */}
        <div className="pt-safe px-safe absolute inset-x-0 top-0">
          <div className="flex items-center justify-between gap-2 px-3 py-2">
            <button type="button" className={iconButton} aria-label="Close scanner" onClick={onClose}>
              <X className="size-5" aria-hidden="true" />
            </button>
            <h2 id={titleId} className="text-base font-semibold [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]">
              Scan
            </h2>
            <div className="flex items-center gap-2">
              {cameras.length > 1 ? (
                <button
                  type="button"
                  className={iconButton}
                  aria-label={`Switch camera${session?.label ? ` (now: ${session.label})` : ""}`}
                  onClick={switchCamera}
                  disabled={status === "starting"}
                >
                  <SwitchCamera className="size-5" aria-hidden="true" />
                </button>
              ) : null}
              {session?.torchSupported ? (
                <button
                  type="button"
                  className={cn(iconButton, torchOn && "bg-white text-black hover:bg-white/90")}
                  aria-label="Torch"
                  aria-pressed={torchOn}
                  onClick={() => void toggleTorch()}
                >
                  {torchOn ? (
                    <Flashlight className="size-5" aria-hidden="true" />
                  ) : (
                    <FlashlightOff className="size-5" aria-hidden="true" />
                  )}
                </button>
              ) : (
                <span className="size-11" aria-hidden="true" />
              )}
            </div>
          </div>
        </div>

        {debug ? <DebugPanel stats={stats} session={session} zoom={zoom} /> : null}

        {/* Bottom: status, zoom, manual entry */}
        <div className="pb-safe px-safe absolute inset-x-0 bottom-0">
          <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-4 pb-4">
            <div className="flex flex-col items-center gap-1 text-center" aria-live="polite">
              <p
                id={statusId}
                className={cn(
                  "rounded-full px-3 py-1.5 text-sm font-medium",
                  statusTone === "error" ? "bg-[#b91c1c] text-white" : "bg-black/60 text-white",
                )}
              >
                {statusText}
              </p>
              {caption ? <p className="rounded-full bg-black/60 px-3 py-1 text-[0.8125rem] text-white/90">{caption}</p> : null}
              {focusHintCm && status === "live" && !paused ? (
                <p className="text-[0.8125rem] text-white/80 [text-shadow:0_1px_2px_rgba(0,0,0,0.7)]">
                  Hold at least {focusHintCm} cm away for a sharp picture
                </p>
              ) : null}
            </div>

            {status === "error" || engineError ? (
              <button type="button" className="btn btn-secondary" onClick={retry}>
                <RefreshCw className="size-4" aria-hidden="true" />
                Try again
              </button>
            ) : null}

            {presets.length > 0 && status === "live" ? (
              <div className="flex items-center gap-1 rounded-full bg-black/55 p-1" role="group" aria-label="Zoom">
                {presets.map((z) => {
                  const active = zoom !== null && Math.abs(zoom - z) < 0.05;
                  return (
                    <button
                      key={z}
                      type="button"
                      aria-pressed={active}
                      onClick={() => void chooseZoom(z)}
                      className={cn(
                        "inline-flex size-11 items-center justify-center rounded-full text-sm font-semibold tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-white",
                        active ? "bg-white text-black" : "text-white",
                      )}
                    >
                      {z}×
                    </button>
                  );
                })}
              </div>
            ) : null}

            {manualOpen ? (
              <form
                onSubmit={submitManual}
                className="w-full rounded-xl border border-line bg-surface p-3 text-fg shadow-[var(--shadow-float)]"
              >
                <label htmlFor={manualId} className="label mb-1.5 block">
                  Type the code
                </label>
                <div className="flex gap-2">
                  <input
                    ref={manualInputRef}
                    id={manualId}
                    className="input mono min-w-0 flex-1"
                    inputMode={manualMode}
                    enterKeyHint="go"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    maxLength={512}
                    placeholder={manualMode === "numeric" ? "Digits under the barcode" : "Code or spool ID"}
                    value={manualText}
                    onChange={(e) => setManualText(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary w-14 px-0 text-[0.8125rem]"
                    aria-label={manualMode === "numeric" ? "Switch to letters keyboard" : "Switch to number keypad"}
                    onClick={() => {
                      setManualMode((m) => (m === "numeric" ? "text" : "numeric"));
                      manualInputRef.current?.focus();
                    }}
                  >
                    {manualMode === "numeric" ? "ABC" : "123"}
                  </button>
                </div>
                <button type="submit" className="btn btn-primary mt-2 w-full">
                  Use this code
                </button>
              </form>
            ) : (
              <button type="button" className="btn btn-secondary" onClick={toggleManual}>
                <Keyboard className="size-4" aria-hidden="true" />
                Type the code
              </button>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}

function DebugPanel({ stats, session, zoom }: { stats: DebugStats | null; session: CameraSession | null; zoom: number | null }) {
  const rows: [string, string][] = [
    ["device", session?.label || "-"],
    ["track", session ? `${session.width}x${session.height} ${session.facingMode ?? "no facingMode"}` : "-"],
    ["zoom", zoom === null ? "n/a" : String(zoom)],
    ["focus min", session?.focusDistanceMin ? `${Math.round(session.focusDistanceMin * 100)} cm` : "n/a"],
    ["torch", session?.torchSupported ? "yes" : "no"],
    ["wasm", loadedWasmPath() ?? "loading"],
    ["frame", stats?.frame ?? "-"],
    ["roi", stats ? `${stats.roiMode} ${stats.roi}` : "-"],
    ["decoder", stats ? `${stats.decoder} ${stats.effort}` : "-"],
    ["decode", stats ? `${stats.decodeMs} ms (avg full ${stats.avgFullMs ?? "-"} ms)` : "-"],
    ["frames", stats ? String(stats.frames) : "0"],
    ["open→frame", stats?.firstFrameMs != null ? `${stats.firstFrameMs} ms` : "-"],
    ["open→read", stats?.firstReadMs != null ? `${stats.firstReadMs} ms` : "-"],
    ["last read", stats?.lastRead ?? "-"],
  ];
  return (
    <div className="pointer-events-none absolute top-[calc(var(--safe-top)+3.75rem)] left-[max(0.75rem,var(--safe-left))] max-w-[min(22rem,calc(100vw-1.5rem))] rounded-lg bg-black/75 p-2.5 font-mono text-[0.6875rem] leading-4 text-white">
      <p className="mb-1 flex items-center gap-1.5 font-semibold">
        <Bug className="size-3.5" aria-hidden="true" />
        scan-debug
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-white/60">{k}</dt>
            <dd className="break-all">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
