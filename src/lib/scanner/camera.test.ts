import { describe, expect, it } from "vitest";
import {
  backCameras,
  CameraError,
  clampZoom,
  classifyLens,
  describeCameraError,
  parseCameraChoice,
  pickPlainWideBackCamera,
  videoConstraints,
  zoomPresets,
} from "./camera";

const iphone15Pro = [
  { deviceId: "f", label: "Front Camera" },
  { deviceId: "w", label: "Back Camera" },
  { deviceId: "u", label: "Back Ultra Wide Camera" },
  { deviceId: "t", label: "Back Telephoto Camera" },
  { deviceId: "dw", label: "Back Dual Wide Camera" },
  { deviceId: "tr", label: "Back Triple Camera" },
];

describe("videoConstraints", () => {
  it("prefers the rear camera without requiring it (desktop webcams report no facingMode)", () => {
    const c = videoConstraints();
    expect(c.facingMode).toEqual({ ideal: "environment" });
    expect(c.width).toEqual({ ideal: 1920 });
    expect(c.height).toEqual({ ideal: 1080 });
    expect(c.frameRate).toEqual({ ideal: 30 });
    expect(c.deviceId).toBeUndefined();
  });

  it("pins a chosen device exactly and drops facingMode", () => {
    const c = videoConstraints("abc");
    expect(c.deviceId).toEqual({ exact: "abc" });
    expect(c.facingMode).toBeUndefined();
  });
});

describe("lens choice", () => {
  it("classifies iOS and Android labels", () => {
    expect(classifyLens("Back Triple Camera")).toBe("virtual");
    expect(classifyLens("Back Dual Wide Camera")).toBe("virtual");
    expect(classifyLens("Back Ultra Wide Camera")).toBe("ultra-wide");
    expect(classifyLens("Back Telephoto Camera")).toBe("telephoto");
    expect(classifyLens("Back Camera")).toBe("wide");
    expect(classifyLens("Front Camera")).toBe("front");
    expect(classifyLens("camera2 0, facing back")).toBe("wide");
    expect(classifyLens("camera2 1, facing front")).toBe("front");
    expect(classifyLens("Logitech BRIO (046d:085e)")).toBe("unknown");
    expect(classifyLens("")).toBe("unknown");
  });

  it("picks the plain wide Back Camera on a Pro iPhone", () => {
    expect(pickPlainWideBackCamera(iphone15Pro)?.deviceId).toBe("w");
  });

  it("returns null when no label qualifies (localized or desktop)", () => {
    expect(pickPlainWideBackCamera([{ deviceId: "a", label: "Caméra arrière triple" }])).toBeNull();
    expect(pickPlainWideBackCamera([{ deviceId: "a", label: "Integrated Webcam" }])).toBeNull();
  });

  it("lists every non-front camera for the switcher", () => {
    expect(backCameras(iphone15Pro).map((d) => d.deviceId)).toEqual(["w", "u", "t", "dw", "tr"]);
    expect(backCameras([{ deviceId: "", label: "" }])).toEqual([]);
  });
});

describe("stored choice", () => {
  it("parses a valid choice and rejects junk", () => {
    expect(parseCameraChoice('{"deviceId":"w","label":"Back Camera","zoom":1.5,"auto":true}')).toEqual({
      deviceId: "w",
      label: "Back Camera",
      zoom: 1.5,
      auto: true,
    });
    expect(parseCameraChoice('{"label":"x"}')).toBeNull();
    expect(parseCameraChoice("not json")).toBeNull();
    expect(parseCameraChoice(null)).toBeNull();
  });
});

describe("zoom helpers", () => {
  it("clamps and snaps to the device step", () => {
    const r = { min: 1, max: 10, step: 0.5 };
    expect(clampZoom(1.6, r)).toBe(1.5);
    expect(clampZoom(0.2, r)).toBe(1);
    expect(clampZoom(25, r)).toBe(10);
  });

  it("offers 1x/1.5x/2x presets inside the range, capped at 2x", () => {
    expect(zoomPresets({ min: 1, max: 10, step: 0.1 })).toEqual([1, 1.5, 2]);
    expect(zoomPresets({ min: 0.5, max: 1.5, step: 0.1 })).toEqual([1, 1.5]);
    expect(zoomPresets({ min: 1, max: 1.2, step: 0.1 })).toEqual([]);
    expect(zoomPresets(null)).toEqual([]);
  });
});

describe("describeCameraError", () => {
  const err = (name: string) => Object.assign(new Error(name), { name });

  it.each([
    ["NotAllowedError", "denied"],
    ["SecurityError", "denied"],
    ["NotFoundError", "no-camera"],
    ["OverconstrainedError", "no-camera"],
    ["NotReadableError", "busy"],
    ["NotSupportedError", "unsupported"],
    ["WeirdError", "unknown"],
  ])("%s -> %s", (name, kind) => {
    const e = describeCameraError(err(name));
    expect(e).toBeInstanceOf(CameraError);
    expect(e.kind).toBe(kind);
    expect(e.message).toMatch(/type the code/i);
  });

  it("passes a CameraError through", () => {
    const e = new CameraError("insecure", "x");
    expect(describeCameraError(e)).toBe(e);
  });
});
