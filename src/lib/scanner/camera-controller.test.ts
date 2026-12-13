import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAMERA_STORAGE_KEY, CameraController, KEEP_WARM_MS, openCamera } from "./camera";

interface FakeDevice {
  deviceId: string;
  label: string;
  facingMode?: string;
}

type Listener = () => void;

function fakeTrack(device: FakeDevice, caps: Record<string, unknown> = {}) {
  const listeners = new Map<string, Set<Listener>>();
  const track = {
    label: device.label,
    readyState: "live" as "live" | "ended",
    muted: false,
    stop: vi.fn(() => {
      track.readyState = "ended";
    }),
    getSettings: () => ({ deviceId: device.deviceId, width: 1920, height: 1080, facingMode: device.facingMode }),
    getCapabilities: () => caps,
    applyConstraints: vi.fn(async () => undefined),
    addEventListener: (type: string, fn: Listener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => listeners.get(type)?.delete(fn),
    fire: (type: string) => listeners.get(type)?.forEach((fn) => fn()),
  };
  return track;
}

function setup(devices: FakeDevice[], defaultId: string, caps: Record<string, unknown> = {}) {
  const tracks: ReturnType<typeof fakeTrack>[] = [];
  const getUserMedia = vi.fn(async (c: { video: MediaTrackConstraints }) => {
    const exact = (c.video.deviceId as { exact?: string } | undefined)?.exact;
    const device = devices.find((d) => d.deviceId === (exact ?? defaultId));
    if (!device) throw Object.assign(new Error("gone"), { name: "OverconstrainedError" });
    const track = fakeTrack(device, caps);
    tracks.push(track);
    return { getVideoTracks: () => [track], getTracks: () => [track] };
  });
  const docListeners = new Map<string, Set<Listener>>();
  const doc = {
    visibilityState: "visible",
    addEventListener: (t: string, fn: Listener) => {
      if (!docListeners.has(t)) docListeners.set(t, new Set());
      docListeners.get(t)!.add(fn);
    },
    removeEventListener: (t: string, fn: Listener) => docListeners.get(t)?.delete(fn),
  };
  const store = new Map<string, string>();
  vi.stubGlobal("window", { isSecureContext: true, addEventListener: () => undefined, removeEventListener: () => undefined });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia,
      enumerateDevices: async () => devices.map((d) => ({ ...d, kind: "videoinput", groupId: "" })),
    },
  });
  const hide = () => {
    doc.visibilityState = "hidden";
    docListeners.get("visibilitychange")?.forEach((fn) => fn());
  };
  return { tracks, getUserMedia, store, hide };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const webcam: FakeDevice[] = [{ deviceId: "cam", label: "Integrated Webcam" }];
const proIphone: FakeDevice[] = [
  { deviceId: "front", label: "Front Camera", facingMode: "user" },
  { deviceId: "wide", label: "Back Camera", facingMode: "environment" },
  { deviceId: "ultra", label: "Back Ultra Wide Camera", facingMode: "environment" },
  { deviceId: "triple", label: "Back Triple Camera", facingMode: "environment" },
];

describe("openCamera", () => {
  it("switches a Pro iPhone off the virtual triple camera to the plain wide one and remembers it", async () => {
    const env = setup(proIphone, "triple");
    const { session, cameras } = await openCamera();
    expect(session.deviceId).toBe("wide");
    expect(env.tracks[0].stop).toHaveBeenCalled(); // the triple-camera stream was released first
    expect(cameras.map((c) => c.deviceId)).toEqual(["wide", "ultra", "triple"]);
    expect(JSON.parse(env.store.get(CAMERA_STORAGE_KEY)!)).toMatchObject({ deviceId: "wide", label: "Back Camera", auto: true });
  });

  it("keeps a desktop webcam as is and stores nothing", async () => {
    const env = setup(webcam, "cam");
    const { session } = await openCamera();
    expect(session.deviceId).toBe("cam");
    expect(env.getUserMedia).toHaveBeenCalledTimes(1);
    expect(env.store.has(CAMERA_STORAGE_KEY)).toBe(false);
  });

  it("falls back when the remembered device id is gone, then finds it again by label", async () => {
    const env = setup(
      [
        { deviceId: "wide-new", label: "Back Camera", facingMode: "environment" },
        { deviceId: "triple", label: "Back Triple Camera", facingMode: "environment" },
      ],
      "triple",
    );
    env.store.set(CAMERA_STORAGE_KEY, JSON.stringify({ deviceId: "wide-old", label: "Back Camera", zoom: 2 }));
    const { session } = await openCamera();
    expect(session.deviceId).toBe("wide-new");
    expect(JSON.parse(env.store.get(CAMERA_STORAGE_KEY)!)).toMatchObject({ deviceId: "wide-new", auto: false, zoom: 2 });
  });

  it("turns on the torch only when the camera has one, and applies the default back-camera zoom", async () => {
    const env = setup([{ deviceId: "back", label: "camera2 0, facing back", facingMode: "environment" }], "back", {
      torch: true,
      zoom: { min: 1, max: 8, step: 0.1 },
    });
    const { session } = await openCamera();
    expect(session.torchSupported).toBe(true);
    expect(session.zoom).toBe(1.5);
    expect(await session.setTorch(true)).toBe(true);
    expect(env.tracks[0].applyConstraints).toHaveBeenLastCalledWith({ advanced: [{ torch: true }] });
  });

  it("reports no torch on cameras without one", async () => {
    setup(webcam, "cam");
    const { session } = await openCamera();
    expect(session.torchSupported).toBe(false);
    expect(await session.setTorch(true)).toBe(false);
  });

  it("maps a denied permission to a clear error", async () => {
    const env = setup(webcam, "cam");
    env.getUserMedia.mockRejectedValueOnce(Object.assign(new Error("no"), { name: "NotAllowedError" }));
    await expect(openCamera()).rejects.toMatchObject({ kind: "denied" });
  });
});

describe("CameraController", () => {
  it("reuses the warm stream and stops it after the keep-warm period", async () => {
    const env = setup(webcam, "cam");
    const c = new CameraController();
    const events: string[] = [];
    c.subscribe((e) => events.push(e));
    const a = await c.acquire();
    c.release();
    vi.advanceTimersByTime(KEEP_WARM_MS - 1);
    const b = await c.acquire(); // reopened in time: same stream
    expect(b.session).toBe(a.session);
    expect(env.getUserMedia).toHaveBeenCalledTimes(1);
    c.release();
    vi.advanceTimersByTime(KEEP_WARM_MS);
    expect(env.tracks[0].stop).toHaveBeenCalled();
    expect(events).toEqual(["stopped"]);
    expect(c.session).toBeNull();
  });

  it("still stops a camera that finished opening after the overlay closed", async () => {
    const env = setup(webcam, "cam");
    const c = new CameraController();
    const pending = c.acquire();
    c.release();
    await pending;
    vi.advanceTimersByTime(KEEP_WARM_MS);
    expect(env.tracks[0].stop).toHaveBeenCalled();
  });

  it("stops at once when the page is hidden (avoids iOS re-prompts on wake)", async () => {
    const env = setup(webcam, "cam");
    const c = new CameraController();
    await c.acquire();
    env.hide();
    expect(env.tracks[0].stop).toHaveBeenCalled();
    expect(c.session).toBeNull();
  });

  it("reports a track that ended (camera unplugged or taken by the OS)", async () => {
    const env = setup(webcam, "cam");
    const c = new CameraController();
    const events: string[] = [];
    c.subscribe((e) => events.push(e));
    await c.acquire();
    env.tracks[0].fire("mute");
    env.tracks[0].fire("ended");
    expect(events).toEqual(["muted", "ended"]);
    expect(c.session).toBeNull();
  });
});
