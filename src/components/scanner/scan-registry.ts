/**
 * The pluggable app-wide scan result handler (no "use client": plain functions exported from a
 * client module would become client references, see test/app/client-boundary.test.ts).
 *
 * The scan flow registers its resolve + confirm sheet here; ScanProvider calls it whenever
 * openScanner() gets no onDetected, and for keyboard-wedge scans. From a component, prefer
 * useRegisterScanResultHandler() in ./scan-provider.
 */
import type { ScanHit, ScanSource } from "@/lib/scanner/formats";

/** Lets a result handler steer the scanner while it shows its own UI (a confirm sheet, say). */
export interface ScanControls {
  /** Stop decoding but keep the camera warm (the overlay stays open behind your sheet). */
  pause(): void;
  /** Start decoding again. */
  resume(): void;
  /** Close the scanner and return to where the owner was. */
  close(): void;
  /** Whether the camera overlay is open (false for a keyboard-wedge scan on a normal screen). */
  readonly isOpen: boolean;
  /** Whether the overlay was opened with `continuous: true` (false when it is closed). */
  readonly continuous: boolean;
}

/**
 * Called once per read. Return `true` (or a promise of it) to keep the scanner open; anything
 * else closes it, unless it was opened with `continuous: true`, which always keeps scanning.
 * Call controls.pause() before showing a sheet and resume()/close() when it's done.
 */
export type ScanDetectedHandler = (
  hit: ScanHit,
  source: ScanSource,
  controls: ScanControls,
) => boolean | void | Promise<boolean | void>;

let registered: ScanDetectedHandler | null = null;

/**
 * Registers the app-wide scan result handler. Returns an unregister function. Until something
 * registers, ScanProvider shows the decoded text in a small sheet.
 */
export function registerScanResultHandler(handler: ScanDetectedHandler): () => void {
  registered = handler;
  return () => {
    if (registered === handler) registered = null;
  };
}

export function getScanResultHandler(): ScanDetectedHandler | null {
  return registered;
}
