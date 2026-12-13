/**
 * Camera access for the scanner (browser only).
 *
 * - Constraints per the research: facingMode environment as ideal (never exact: desktop webcams
 *   and the CI fake camera report no facingMode), 1920x1080 ideal, 30 fps ideal.
 * - Pro iPhones: facingMode environment opens the virtual "Back Triple/Dual Wide Camera", which
 *   jumps to the ultra-wide macro lens close up (WebKit bug 262416). After the first permission we
 *   enumerate devices and, when the current camera is such a virtual multi-lens device, switch to
 *   the plain wide "Back Camera". The choice (or the owner's own pick in the switcher) is remembered
 *   in localStorage "spoolroom.camera"; labels are localized, so the label test is a preference
 *   with fallbacks, never a requirement.
 * - Torch and zoom are feature-detected from getCapabilities(); torch state is tracked locally
 *   (getSettings() was stale on iOS 18.0-18.3) and re-asserted after a zoom change.
 * - CameraController keeps one stream per session warm for a short while after the overlay
 *   closes (repeat scans open instantly), and stops it on visibilitychange/pagehide (a stream
 *   left running while an iPhone locks re-prompts for permission on wake).
 */

export const CAMERA_STORAGE_KEY = "spoolroom.camera";
/** Keep the stream alive this long after the overlay closes, so the next Scan tap is instant. */
export const KEEP_WARM_MS = 45_000;
/** Default zoom for a back camera that supports zoom: fills the frame from beyond close-focus range. */
export const DEFAULT_BACK_ZOOM = 1.5;
/** Upper bound for the zoom helper: above 2 the iOS virtual camera may hop to the telephoto lens. */
export const MAX_HELPER_ZOOM = 2;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type CameraErrorKind = "denied" | "no-camera" | "busy" | "insecure" | "unsupported" | "unknown";

export class CameraError extends Error {
  readonly kind: CameraErrorKind;
  constructor(kind: CameraErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "CameraError";
    this.kind = kind;
  }
}

const MESSAGES: Record<CameraErrorKind, string> = {
  denied:
    "Camera access is blocked. Allow the camera for Spoolroom in your browser or phone settings, or type the code instead.",
  "no-camera": "No camera found. Plug one in, or type the code instead.",
  busy: "The camera is in use by another app. Close it and try again, or type the code instead.",
  insecure: "The camera only works over HTTPS (or on localhost). Type the code instead.",
  unsupported: "This browser can't use the camera. Type the code instead.",
  unknown: "The camera didn't start. Try again, or type the code instead.",
};

/** Maps a getUserMedia failure to a kind and a message the owner can act on. */
export function describeCameraError(err: unknown): CameraError {
  if (err instanceof CameraError) return err;
  const name = (err as { name?: unknown } | null)?.name;
  let kind: CameraErrorKind = "unknown";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      kind = "denied";
      break;
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
      kind = "no-camera";
      break;
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      kind = "busy";
      break;
    case "NotSupportedError":
    case "TypeError":
      kind = "unsupported";
      break;
  }
  return new CameraError(kind, MESSAGES[kind], { cause: err });
}

// ---------------------------------------------------------------------------
// Constraints and device choice (pure)
// ---------------------------------------------------------------------------

export function videoConstraints(deviceId?: string | null): MediaTrackConstraints {
  const base: MediaTrackConstraints = {
    width: { ideal: 1920 },
    height: { ideal: 1080 },
    frameRate: { ideal: 30 },
  };
  return deviceId ? { ...base, deviceId: { exact: deviceId } } : { ...base, facingMode: { ideal: "environment" } };
}

export type LensKind = "front" | "virtual" | "ultra-wide" | "telephoto" | "wide" | "unknown";

/**
 * Best-effort lens classification from a device label. English iOS labels: "Back Camera",
 * "Back Ultra Wide Camera", "Back Telephoto Camera", "Back Dual Wide Camera", "Back Triple
 * Camera", "Front Camera". Android: "camera2 0, facing back". Other languages fall through to
 * "unknown" and are left alone.
 */
export function classifyLens(label: string | null | undefined): LensKind {
  const l = (label ?? "").toLowerCase();
  if (!l) return "unknown";
  if (/front|facing front|user|facetime|selfie/.test(l)) return "front";
  if (/triple|dual/.test(l)) return "virtual";
  if (/ultra ?wide|ultrawide|0\.5x/.test(l)) return "ultra-wide";
  if (/tele/.test(l)) return "telephoto";
  if (/back|rear|facing back|environment|wide/.test(l)) return "wide";
  return "unknown";
}

export interface DeviceInfo {
  deviceId: string;
  label: string;
}

/** Video inputs that aren't front cameras (the switcher's list). */
export function backCameras(devices: readonly DeviceInfo[]): DeviceInfo[] {
  return devices.filter((d) => d.deviceId && classifyLens(d.label) !== "front");
}

/**
 * The plain wide back camera, if the list has one: "Back Camera" exactly first (iOS English), then
 * any label that classifies as a plain wide back lens. Null when nothing qualifies.
 */
export function pickPlainWideBackCamera(devices: readonly DeviceInfo[]): DeviceInfo | null {
  const exact = devices.find((d) => d.label.trim().toLowerCase() === "back camera");
  if (exact) return exact;
  return devices.find((d) => classifyLens(d.label) === "wide") ?? null;
}

export interface CameraChoice {
  deviceId: string;
  label: string;
  /** Last zoom the owner used on this camera. */
  zoom?: number;
  /** True when the app picked it (plain wide over a virtual camera), false when the owner did. */
  auto?: boolean;
}

export function parseCameraChoice(raw: string | null): CameraChoice | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<CameraChoice>;
    if (typeof v.deviceId !== "string" || !v.deviceId) return null;
    return {
      deviceId: v.deviceId,
      label: typeof v.label === "string" ? v.label : "",
      zoom: typeof v.zoom === "number" && Number.isFinite(v.zoom) ? v.zoom : undefined,
      auto: v.auto === true,
    };
  } catch {
    return null;
  }
}

export function loadCameraChoice(): CameraChoice | null {
  try {
    return parseCameraChoice(globalThis.localStorage?.getItem(CAMERA_STORAGE_KEY) ?? null);
  } catch {
    return null;
  }
}

export function saveCameraChoice(choice: CameraChoice | null): void {
  try {
    if (choice) globalThis.localStorage?.setItem(CAMERA_STORAGE_KEY, JSON.stringify(choice));
    else globalThis.localStorage?.removeItem(CAMERA_STORAGE_KEY);
  } catch {
    // Private mode or storage full: the choice just isn't remembered.
  }
}

export interface ZoomRange {
  min: number;
  max: number;
  step: number;
}

export function clampZoom(value: number, range: ZoomRange): number {
  const step = range.step > 0 ? range.step : 0.1;
  const snapped = Math.round((value - range.min) / step) * step + range.min;
  return Math.min(range.max, Math.max(range.min, Number(snapped.toFixed(3))));
}

/** Zoom presets for the overlay's zoom chips, inside the device range and at most MAX_HELPER_ZOOM. */
export function zoomPresets(range: ZoomRange | null): number[] {
  if (!range || range.max <= range.min) return [];
  const presets = [1, 1.5, 2].filter((z) => z >= range.min && z <= Math.min(range.max, MAX_HELPER_ZOOM));
  return presets.length > 1 ? presets : [];
}

// ---------------------------------------------------------------------------
// Camera session
// ---------------------------------------------------------------------------

type ExtendedCapabilities = MediaTrackCapabilities & {
  torch?: boolean;
  zoom?: { min?: number; max?: number; step?: number };
  focusMode?: string[];
  focusDistance?: { min?: number; max?: number };
};
type ExtendedSettings = MediaTrackSettings & { zoom?: number; torch?: boolean };

export interface CameraSession {
  readonly stream: MediaStream;
  readonly track: MediaStreamTrack;
  readonly deviceId: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly facingMode: string | null;
  readonly torchSupported: boolean;
  readonly torchOn: boolean;
  readonly zoomRange: ZoomRange | null;
  readonly zoom: number | null;
  /** Closest focus distance in metres (iOS reports it), for a "hold about N cm away" hint. */
  readonly focusDistanceMin: number | null;
  readonly live: boolean;
  setTorch(on: boolean): Promise<boolean>;
  setZoom(value: number): Promise<number | null>;
  stop(): void;
}

function getCaps(track: MediaStreamTrack): ExtendedCapabilities {
  try {
    return (track.getCapabilities?.() ?? {}) as ExtendedCapabilities;
  } catch {
    return {};
  }
}

function createSession(stream: MediaStream): CameraSession {
  const track = stream.getVideoTracks()[0];
  if (!track) {
    stream.getTracks().forEach((t) => t.stop());
    throw new CameraError("no-camera", MESSAGES["no-camera"]);
  }
  const caps = getCaps(track);
  const settings = track.getSettings() as ExtendedSettings;
  const zoomRange: ZoomRange | null =
    caps.zoom && typeof caps.zoom.min === "number" && typeof caps.zoom.max === "number" && caps.zoom.max > caps.zoom.min
      ? { min: caps.zoom.min, max: caps.zoom.max, step: caps.zoom.step ?? 0.1 }
      : null;
  let torchOn = false;
  let zoom: number | null = zoomRange ? (settings.zoom ?? zoomRange.min) : null;
  let stopped = false;

  const apply = (set: Record<string, unknown>) =>
    track.applyConstraints({ advanced: [set as MediaTrackConstraintSet] });

  return {
    stream,
    track,
    deviceId: settings.deviceId ?? "",
    label: track.label,
    width: settings.width ?? 0,
    height: settings.height ?? 0,
    facingMode: settings.facingMode ?? null,
    torchSupported: caps.torch === true,
    get torchOn() {
      return torchOn;
    },
    zoomRange,
    get zoom() {
      return zoom;
    },
    focusDistanceMin: typeof caps.focusDistance?.min === "number" && caps.focusDistance.min > 0 ? caps.focusDistance.min : null,
    get live() {
      return !stopped && track.readyState === "live";
    },
    async setTorch(on) {
      if (caps.torch !== true) return false;
      try {
        await apply({ torch: on });
        torchOn = on;
      } catch {
        // Keep our own state; leave it unchanged on failure.
      }
      return torchOn;
    },
    async setZoom(value) {
      if (!zoomRange) return null;
      const z = clampZoom(value, zoomRange);
      try {
        await apply({ zoom: z });
        zoom = z;
        // WebKit drops the torch after a device reconfiguration; put it back.
        if (torchOn) await apply({ torch: true }).catch(() => undefined);
      } catch {
        // Unsupported in practice: keep the old value.
      }
      return zoom;
    },
    stop() {
      stopped = true;
      stream.getTracks().forEach((t) => t.stop());
    },
  };
}

async function getStream(deviceId: string | null): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints(deviceId) });
}

async function listVideoInputs(): Promise<DeviceInfo[]> {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === "videoinput").map((d) => ({ deviceId: d.deviceId, label: d.label }));
  } catch {
    return [];
  }
}

export interface OpenCameraOptions {
  /** Open exactly this camera (the switcher). Falls back to the default back camera if it's gone. */
  preferredDeviceId?: string | null;
}

export interface OpenedCamera {
  session: CameraSession;
  /** Non-front video inputs, labelled (permission granted), for the camera switcher. */
  cameras: DeviceInfo[];
}

/**
 * Opens the rear camera. Order: the explicitly preferred device, then the remembered choice, then
 * facingMode environment (switching off a virtual multi-lens iPhone camera to the plain wide one).
 * Throws CameraError with a user-facing message.
 */
export async function openCamera({ preferredDeviceId }: OpenCameraOptions = {}): Promise<OpenedCamera> {
  if (typeof window === "undefined") throw new CameraError("unsupported", MESSAGES.unsupported);
  if (!window.isSecureContext) throw new CameraError("insecure", MESSAGES.insecure);
  if (!navigator.mediaDevices?.getUserMedia) throw new CameraError("unsupported", MESSAGES.unsupported);

  const remembered = loadCameraChoice();
  const wanted = preferredDeviceId ?? remembered?.deviceId ?? null;

  let stream: MediaStream | null = null;
  if (wanted) {
    try {
      stream = await getStream(wanted);
    } catch (err) {
      const name = (err as { name?: string }).name;
      // The remembered device is gone or its id changed (iOS rotates ids without persisted
      // permission). Anything else (denied, busy) is a real error.
      if (name !== "OverconstrainedError" && name !== "NotFoundError") throw describeCameraError(err);
    }
  }
  if (!stream) {
    try {
      stream = await getStream(null);
    } catch (err) {
      throw describeCameraError(err);
    }
  }

  let session = createSession(stream);
  let cameras = backCameras(await listVideoInputs());

  if (!preferredDeviceId) {
    // Same camera under a new id (label match), or plain wide over a virtual multi-lens camera.
    const byLabel =
      remembered && remembered.deviceId !== session.deviceId && remembered.label
        ? cameras.find((c) => c.label === remembered.label && c.deviceId !== session.deviceId)
        : undefined;
    const plainWide = classifyLens(session.label) === "virtual" ? pickPlainWideBackCamera(cameras) : null;
    const target = byLabel ?? (plainWide && plainWide.deviceId !== session.deviceId ? plainWide : null);
    if (target) {
      session.stop();
      try {
        session = createSession(await getStream(target.deviceId));
        saveCameraChoice({ deviceId: target.deviceId, label: target.label, auto: !byLabel, zoom: remembered?.zoom });
      } catch {
        session = createSession(await getStream(null).catch((err) => Promise.reject(describeCameraError(err))));
      }
      cameras = backCameras(await listVideoInputs());
    }
  } else if (session.deviceId === preferredDeviceId) {
    const picked = cameras.find((c) => c.deviceId === session.deviceId);
    saveCameraChoice({ deviceId: session.deviceId, label: picked?.label ?? session.label, auto: false });
  }

  await tuneSession(session, remembered?.deviceId === session.deviceId ? remembered.zoom : undefined);
  return { session, cameras };
}

/** Continuous focus where the browser exposes it (Chrome), and a starting zoom on back cameras. */
async function tuneSession(session: CameraSession, rememberedZoom: number | undefined): Promise<void> {
  const caps = getCaps(session.track);
  if (caps.focusMode?.includes("continuous")) {
    await session.track
      .applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] })
      .catch(() => undefined);
  }
  if (session.zoomRange) {
    const isBack = session.facingMode === "environment" || classifyLens(session.label) === "wide";
    const target = rememberedZoom ?? (isBack ? DEFAULT_BACK_ZOOM : undefined);
    if (target !== undefined && target <= session.zoomRange.max) await session.setZoom(target);
  }
}

/** Remembers the zoom the owner chose for the current camera. */
export function rememberZoom(session: CameraSession, zoom: number): void {
  const current = loadCameraChoice();
  if (current && current.deviceId === session.deviceId) saveCameraChoice({ ...current, zoom });
  else saveCameraChoice({ deviceId: session.deviceId, label: session.label, zoom, auto: true });
}

// ---------------------------------------------------------------------------
// Controller: one warm stream, page lifecycle, track events
// ---------------------------------------------------------------------------

export type CameraEvent = "stopped" | "ended" | "muted" | "unmuted";

export class CameraController {
  private current: OpenedCamera | null = null;
  private pending: Promise<OpenedCamera> | null = null;
  private pendingKey: string | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  /** release() arrived while a camera was still opening: start the keep-warm timer once it opens. */
  private releaseAfterOpen: number | null = null;
  private listeners = new Set<(event: CameraEvent) => void>();
  private detachTrack: (() => void) | null = null;
  private detachPage: (() => void) | null = null;

  get session(): CameraSession | null {
    return this.current?.session.live ? this.current.session : null;
  }

  get cameras(): DeviceInfo[] {
    return this.current?.cameras ?? [];
  }

  subscribe(listener: (event: CameraEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Returns the warm stream if it's still live (and matches the requested device), else opens one. */
  acquire(opts: OpenCameraOptions = {}): Promise<OpenedCamera> {
    this.cancelStop();
    this.releaseAfterOpen = null;
    const key = opts.preferredDeviceId ?? "";
    const cur = this.current;
    if (cur && cur.session.live && (!opts.preferredDeviceId || cur.session.deviceId === opts.preferredDeviceId)) {
      return Promise.resolve(cur);
    }
    if (this.pending && this.pendingKey === key) return this.pending;
    this.stopNow(false);
    this.pendingKey = key;
    const p = openCamera(opts).then(
      (opened) => {
        if (this.pending !== p) {
          // A newer request (or a stop) superseded this one.
          opened.session.stop();
          throw new CameraError("unknown", "Camera request was replaced.");
        }
        this.pending = null;
        this.current = opened;
        this.watch(opened.session);
        if (this.releaseAfterOpen !== null) this.release(this.releaseAfterOpen);
        return opened;
      },
      (err) => {
        if (this.pending === p) this.pending = null;
        throw err;
      },
    );
    this.pending = p;
    return p;
  }

  /** The overlay closed: stop after a grace period unless it reopens. */
  release(keepWarmMs = KEEP_WARM_MS): void {
    this.cancelStop();
    if (!this.current) {
      if (this.pending) this.releaseAfterOpen = keepWarmMs;
      return;
    }
    this.releaseAfterOpen = null;
    this.stopTimer = setTimeout(() => this.stopNow(), keepWarmMs);
  }

  stopNow(notify = true): void {
    this.cancelStop();
    this.releaseAfterOpen = null;
    this.pending = null;
    this.detachTrack?.();
    this.detachTrack = null;
    this.detachPage?.();
    this.detachPage = null;
    const had = this.current !== null;
    this.current?.session.stop();
    this.current = null;
    if (had && notify) this.emit("stopped");
  }

  private cancelStop() {
    if (this.stopTimer) clearTimeout(this.stopTimer);
    this.stopTimer = null;
  }

  private emit(event: CameraEvent) {
    for (const l of this.listeners) l(event);
  }

  private watch(session: CameraSession) {
    const track = session.track;
    const onEnded = () => {
      if (this.current?.session === session) {
        this.stopNow(false);
        this.emit("ended");
      }
    };
    const onMute = () => this.emit("muted");
    const onUnmute = () => this.emit("unmuted");
    track.addEventListener("ended", onEnded);
    track.addEventListener("mute", onMute);
    track.addEventListener("unmute", onUnmute);
    this.detachTrack = () => {
      track.removeEventListener("ended", onEnded);
      track.removeEventListener("mute", onMute);
      track.removeEventListener("unmute", onUnmute);
    };

    const onHidden = () => {
      if (document.visibilityState === "hidden") this.stopNow();
    };
    const onPageHide = () => this.stopNow();
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onPageHide);
    this.detachPage = () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", onPageHide);
    };
  }
}

let shared: CameraController | null = null;

/** The app-wide controller: one camera stream for the whole signed-in session. */
export function sharedCameraController(): CameraController {
  shared ??= new CameraController();
  return shared;
}
