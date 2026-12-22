"use client";

import { Bug, Keyboard, SwitchCamera, X, Zap } from "lucide-react";
import { useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent, type Ref } from "react";
import { RollingNumber } from "@/components/motion/rolling-number";
import { StudioView } from "@/components/studio/studio-view";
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
  type ScanCorners,
  type ScanHit,
  type ScanSource,
} from "@/lib/scanner/formats";
import { computeRoi, createDebouncer, createFramePlanner, decodeSize, visibleRegion } from "@/lib/scanner/frame";
import { aroundPath, closedFrame, codeGroups, cornersOf, digitsTop, frameAround, guideFrame, pointsInView, wholeCode, type Frame } from "./lock";

/** For reads that don't come through the overlay itself (a USB scanner): shows them on the camera. */
export interface ScannerOverlayHandle {
  showRead(hit: ScanHit): void;
}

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
  ref?: Ref<ScannerOverlayHandle>;
}

/** localStorage flag behind ?scan-debug=1 (?scan-debug=0 clears it). */
const SCAN_DEBUG_STORAGE_KEY = "spoolroom.scanDebug";

/** Long side cap for full-view crops (QR / Data Matrix); band crops keep native resolution. */
const FULL_VIEW_MAX = 1280;
const BAND_MAX = 2400;

/** How long a read stays on screen when nothing holds the camera (receiving: box after box). */
const LOCK_MS = 700;

/** A read, as it is shown: the frame around the code, the digits, everything else darker. */
interface Lock {
  id: number;
  /** False: the camera runs on, and this is on its way out. */
  on: boolean;
  at: number;
  resumeKey: number;
  text: string;
  digits: string[] | null;
  frame: Frame;
  around: string;
  /** How far below its usual place the text stands, px. */
  drop: number;
}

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
  ref,
}: ScannerOverlayProps) {
  const titleId = useId();
  const statusId = useId();
  const manualId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const stillRef = useRef<HTMLCanvasElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const manualInputRef = useRef<HTMLInputElement>(null);
  const typeButtonRef = useRef<HTMLButtonElement>(null);
  const holdRef = useRef(false);
  /** The field for typed codes was just closed: focus goes to the button that opens it. */
  const leftManualRef = useRef(false);
  const debouncerRef = useRef(createDebouncer());
  /** The last code reported in this opening; see the decode loop's resume handling. */
  const lastReportedRef = useRef<string | null>(null);

  const onDetectedRef = useRef(onDetected);
  const onCloseRef = useRef(onClose);
  const continuousRef = useRef(continuous);
  const openedAtRef = useRef(openedAt);
  const openRef = useRef(open);
  const resumeKeyRef = useRef(resumeKey);
  useEffect(() => {
    resumeKeyRef.current = resumeKey;
    onDetectedRef.current = onDetected;
    onCloseRef.current = onClose;
    continuousRef.current = continuous;
    openedAtRef.current = openedAt;
    openRef.current = open;
  });

  const formatsKey = (formats ?? DEFAULT_SCAN_FORMATS).join(",");
  const fmts = useMemo(() => formatsKey.split(","), [formatsKey]);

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
  const [lock, setLock] = useState<Lock | null>(null);
  const [stats, setStats] = useState<DebugStats | null>(null);
  // ?scan-debug=1 (remembered in localStorage) shows the gate-evidence panel. Server: off.
  const debug = useSyncExternalStore(noSubscribe, readDebugFlag, () => false);

  // Reset per opening, during render (not in an effect) so nothing flashes stale state.
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    setLock(null);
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
      setLock((l) => (l?.on ? { ...l, on: false } : l)); // its place was in the old picture
    });
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);

  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  // ---------------------------------------------------------------- a read on screen
  /**
   * Stands the picture still, by a copy over the video (which runs on, so nothing has to start
   * again), and closes the frame around the code: `code` is its outline on the screen, or null
   * when it didn't come from the camera.
   */
  const showRead = useCallback((hit: ScanHit, code: ScanCorners | null) => {
    const size = viewRef.current;
    if (!size.w || !size.h) return;
    const video = videoRef.current;
    const still = stillRef.current;
    if (still && video && video.readyState >= 2 && video.videoWidth) {
      const sharp = Math.min(2, window.devicePixelRatio || 1);
      still.width = Math.round(size.w * sharp);
      still.height = Math.round(size.h * sharp);
      const seen = visibleRegion(video.videoWidth, video.videoHeight, size.w, size.h);
      still.getContext("2d", { alpha: false })?.drawImage(video, seen.x, seen.y, seen.width, seen.height, 0, 0, still.width, still.height);
    }
    const guide = guideFrame(size);
    const frame = (code && frameAround(code, size)) ?? closedFrame(guide);
    setLock((last) => ({
      id: (last?.id ?? 0) + 1,
      on: true,
      at: performance.now(),
      resumeKey: resumeKeyRef.current,
      text: hit.text,
      digits: codeGroups(hit),
      frame,
      around: aroundPath(frame, size),
      drop: digitsTop(guide, frame, size) - digitsTop(guide, guide, size),
    }));
  }, []);

  useImperativeHandle(ref, () => ({ showRead: (hit) => showRead(hit, null) }), [showRead]);

  // The read stays for as long as something is made of it (a lookup, a sheet). Once the camera runs
  // on, and after a moment in a receiving session, the corners go back to the frame.
  const lockId = lock?.on ? lock.id : null;
  const lockAt = lock?.at ?? 0;
  const goesOn = lock !== null && !paused && (continuous || resumeKey !== lock.resumeKey);
  useEffect(() => {
    if (lockId === null || !goesOn) return;
    const timer = setTimeout(
      () => setLock((l) => (l?.id === lockId ? { ...l, on: false } : l)),
      Math.max(0, LOCK_MS - (performance.now() - lockAt)),
    );
    return () => clearTimeout(timer);
  }, [lockId, lockAt, goesOn]);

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
        let code: ScanCorners | null = null;
        if (reported.corners) {
          const outline = wholeCode(reported.corners, ctx.getImageData(0, 0, size.width, size.height));
          code = pointsInView(outline, roi, size, { w: vw, h: vh }, { w: w || vw, h: h || vh });
        }
        showRead(reported, code);
        if (!continuousRef.current) holdRef.current = true;
        lastReportedRef.current = reported.text;
        onDetectedRef.current(reported, "camera");
      }
      schedule();
    };

    schedule();
    return () => {
      stopped = true;
      if (rvfcHandle !== null) video.cancelVideoFrameCallback?.(rvfcHandle);
      if (rafHandle !== null) cancelAnimationFrame(rafHandle);
    };
  }, [open, paused, session, fmts, resumeKey, debug, showRead]);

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
    const hit = untypedHit(text);
    // Without a picture the field is all there is, so it stays.
    if (status === "live") closeManual();
    showRead(hit, null);
    onDetectedRef.current(hit, "manual");
  }

  function closeManual() {
    leftManualRef.current = true;
    setManualOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    if (manualOpen) manualInputRef.current?.focus({ preventScroll: true });
    else if (leftManualRef.current) typeButtonRef.current?.focus({ preventScroll: true });
    leftManualRef.current = false;
  }, [manualOpen, open]);

  // ---------------------------------------------------------------- render
  const guide = useMemo(() => (view.w > 0 && view.h > 0 ? guideFrame(view) : null), [view]);
  const locked = lock !== null && lock.on;

  const presets = zoomPresets(session?.zoomRange ?? null);
  const focusHintCm =
    session?.focusDistanceMin && session.focusDistanceMin >= 0.08 ? Math.ceil(session.focusDistanceMin * 100) : null;

  // Something is in the way of scanning: what it is, and what to do about it.
  const problem =
    status === "error" && error
      ? error.message
      : (engineError ??
        (status === "suspended"
          ? "Camera paused. Come back to the app to keep scanning."
          : status === "live" && muted
            ? "Camera paused by the system. It goes on by itself once a call or another app is done with it."
            : null));
  const failed = problem !== null && (status === "error" || engineError !== null);
  const [what, todo] = problem ? firstSentence(problem) : ["", ""];

  let statusText = "Point at the barcode or a spool label";
  if (locked) statusText = lock.digits ? `Read ${lock.text}` : "Code read";
  else if (status === "starting") statusText = "Starting camera…";
  else if (paused) statusText = "Paused";

  const marks = guide ? cornersOf(locked ? lock.frame : guide) : [];
  const turn = locked ? lock.frame.deg : 0;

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
      className="scan-overlay"
    >
      <div
        ref={stageRef}
        className="scan-stage"
        data-locked={locked || undefined}
        data-live={(status === "live" && !problem) || undefined}
        data-problem={problem !== null || undefined}
        data-typing={manualOpen || undefined}
        style={{ "--frame-end": guide ? `${guide.cy + guide.h / 2}px` : "50%", "--drop": `${locked ? lock.drop : 0}px` } as CSSProperties}
      >
        <video
          ref={videoRef}
          className="absolute inset-0 h-full w-full object-cover"
          playsInline
          muted
          autoPlay
          disablePictureInPicture
          aria-hidden="true"
        />
        <canvas ref={stillRef} className="scan-still" aria-hidden="true" />

        {guide ? (
          <div aria-hidden="true" className="scan-frame">
            <svg width={view.w} height={view.h} fillRule="evenodd">
              <path className="scan-around" d={aroundPath(guide, view)} />
              {lock ? <path className="scan-around-code" d={lock.around} /> : null}
            </svg>
            <span className="scan-line" style={{ left: guide.cx - guide.w / 2 + 28, top: guide.cy, width: guide.w - 56 }} />
            <span className="scan-marks">
              {marks.map((p, i) => (
                <svg
                  key={i}
                  viewBox="0 0 28 28"
                  className="scan-mark"
                  style={{ transform: `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) rotate(${(turn + i * 90).toFixed(2)}deg)` }}
                >
                  <path d="M26 2H10a8 8 0 0 0-8 8v16" />
                </svg>
              ))}
            </span>
          </div>
        ) : null}

        <h2 id={titleId} className="sr-only">
          Scan
        </h2>
        <div className="scan-bar">
          <button type="button" className="scan-icon" aria-label="Close scanner" onClick={onClose}>
            <X className="size-6" aria-hidden="true" />
          </button>
          <div className="flex items-center gap-2">
            {cameras.length > 1 ? (
              <button
                type="button"
                className="scan-icon"
                aria-label={`Switch camera${session?.label ? ` (now: ${session.label})` : ""}`}
                onClick={switchCamera}
                disabled={status === "starting"}
              >
                <SwitchCamera className="size-[1.375rem]" aria-hidden="true" />
              </button>
            ) : null}
            {session?.torchSupported ? (
              <button type="button" className="scan-icon" aria-label="Torch" aria-pressed={torchOn} onClick={() => void toggleTorch()}>
                <Zap className="size-[1.375rem]" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>

        {/* Has the 3D part started and its box ready by the time the first sheet opens one. */}
        {open ? <StudioView scene={{ kind: "box", hexes: [], open: 0, rise: 0 }} className="scan-warm" /> : null}

        {debug ? <DebugPanel stats={stats} session={session} zoom={zoom} /> : null}

        {problem ? (
          <div className="scan-problem">
            <div aria-live="polite" id={statusId}>
              <p className="headline text-white">{what}</p>
              {todo ? <p className="scan-problem-text">{todo}</p> : null}
              {caption ? <p className="scan-caption">{caption}</p> : null}
            </div>
            {failed ? (
              <button type="button" className="btn scan-pill" onClick={retry}>
                Try again
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="scan-foot">
          {problem ? null : (
            <div className="scan-say">
              <div aria-live="polite" className="contents">
                <p id={statusId} className="scan-hint" data-over={(locked && lock.digits !== null) || undefined}>
                  {statusText}
                </p>
                {caption ? <p className="scan-caption">{caption}</p> : null}
                {focusHintCm && status === "live" && !paused && !locked ? (
                  <p className="scan-caption">Hold at least {focusHintCm} cm away for a sharp picture</p>
                ) : null}
              </div>
              {lock?.digits ? (
                <p className="scan-digits" aria-hidden="true">
                  {lock.digits.map((group, i) => (
                    <RollingNumber key={i} value={group} opening />
                  ))}
                </p>
              ) : null}
            </div>
          )}

          <div className="scan-tools">
            {presets.length > 0 && status === "live" ? (
              <div className="scan-zoom" role="group" aria-label="Zoom">
                {presets.map((z) => (
                  <button key={z} type="button" aria-pressed={zoom !== null && Math.abs(zoom - z) < 0.05} onClick={() => void chooseZoom(z)}>
                    {z}×
                  </button>
                ))}
              </div>
            ) : null}
            {manualOpen ? null : (
              <button ref={typeButtonRef} type="button" className="btn scan-pill" onClick={() => setManualOpen(true)}>
                <Keyboard className="size-[1.3125rem]" aria-hidden="true" />
                Type the code
              </button>
            )}
          </div>
        </div>

        {manualOpen ? (
          <form onSubmit={submitManual} className="scan-pad">
            <div className="flex items-center justify-between gap-3">
              <label htmlFor={manualId} className="headline">
                Type the code
              </label>
              {status === "error" ? null : (
                <button type="button" className="btn btn-ghost -mr-3 w-11 px-0" aria-label="Back to the camera" onClick={closeManual}>
                  <X className="size-[1.375rem]" aria-hidden="true" />
                </button>
              )}
            </div>
            <div className="scan-pad-field">
              <input
                ref={manualInputRef}
                id={manualId}
                className="scan-pad-input"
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
                className="btn btn-ghost w-14 shrink-0 px-0"
                aria-label={manualMode === "numeric" ? "Switch to letters keyboard" : "Switch to number keypad"}
                onClick={() => {
                  setManualMode((m) => (m === "numeric" ? "text" : "numeric"));
                  manualInputRef.current?.focus();
                }}
              >
                {manualMode === "numeric" ? "ABC" : "123"}
              </button>
            </div>
            <button type="submit" className="btn btn-primary min-h-[3.25rem] w-full rounded-[1.625rem] text-base">
              Use this code
            </button>
          </form>
        ) : null}
      </div>
    </dialog>
  );
}

/** "No camera found. Plug one in, …" as what is wrong and what to do about it. */
function firstSentence(text: string): [string, string] {
  const end = text.indexOf(". ");
  return end < 0 ? [text, ""] : [text.slice(0, end), text.slice(end + 2)];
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
