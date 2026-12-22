"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { prepareScanner } from "@/lib/scanner/engine";
import { unlockAudio } from "@/lib/scanner/feedback";
import { untypedHit, type ScanHit, type ScanSource } from "@/lib/scanner/formats";
import { getScanResultHandler, registerScanResultHandler, type ScanControls, type ScanDetectedHandler } from "./scan-registry";
import { ScannerOverlay, type ScannerOverlayHandle } from "./scanner-overlay";
import { useKeyboardWedge } from "./use-keyboard-wedge";

export type { ScanHit, ScanSource } from "@/lib/scanner/formats";
export type { ScanControls, ScanDetectedHandler } from "./scan-registry";

export interface OpenScannerOptions {
  /** Receiving session: keep scanning after each read. */
  continuous?: boolean;
  /** Handles reads for this opening; defaults to the registered scan result handler. */
  onDetected?: ScanDetectedHandler;
  /** zxing v3 format names; defaults to EAN/UPC, QR, Code 128, Data Matrix. */
  formats?: readonly string[];
  /** Line under the status, e.g. "3 boxes in this delivery". Update with setCaption(). */
  caption?: string | null;
}

export interface LastScan {
  hit: ScanHit;
  source: ScanSource;
  at: number;
}

export interface ScanContextValue {
  /** Open the camera overlay. Call it directly from the tap handler (audio unlock needs the gesture). */
  openScanner(opts?: OpenScannerOptions): void;
  closeScanner(): void;
  isOpen: boolean;
  lastHit: LastScan | null;
  /** Update the overlay caption while it's open. */
  setCaption(caption: string | null): void;
  /**
   * Route keyboard-wedge scans to `handler` while the returned release function hasn't been
   * called (newest capture wins). Use it on a screen that takes scans without opening the camera.
   */
  captureWedge(handler: ScanDetectedHandler): () => void;
  /**
   * While the returned release function hasn't been called (newest claim wins), openScanner()
   * calls without their own onDetected (the tab-bar Scan button, the "s" shortcut, /scan) open
   * this screen's session instead, with the options from `getOptions`. A receiving session
   * uses it so every Scan button scans into the delivery on screen.
   */
  claimScanner(getOptions: () => OpenScannerOptions): () => void;
}

const ScanContext = createContext<ScanContextValue | null>(null);

export function useScan(): ScanContextValue {
  const ctx = useContext(ScanContext);
  if (!ctx) throw new Error("useScan() must be used inside <ScanProvider> (the signed-in app shell).");
  return ctx;
}

// ---------------------------------------------------------------------------
// Pluggable default handler: registerScanResultHandler() lives in ./scan-registry (a plain
// module, so this "use client" file exports only components, hooks and types).
// ---------------------------------------------------------------------------

/**
 * Registers the app-wide scan result handler for the lifetime of a component (the scan flow
 * mounts one of these). Equivalent to registerScanResultHandler() from ./scan-registry.
 */
export function useRegisterScanResultHandler(handler: ScanDetectedHandler): void {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => registerScanResultHandler((hit, source, controls) => ref.current(hit, source, controls)), []);
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

interface OpenState {
  continuous: boolean;
  onDetected?: ScanDetectedHandler;
  formats?: readonly string[];
}

/**
 * Mounted once in the signed-in app shell. Owns the scanner overlay, the keyboard-wedge listener
 * and the WASM prewarm, so every screen can open the scanner without a navigation.
 */
export function ScanProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [openState, setOpenState] = useState<OpenState>({ continuous: false });
  const [paused, setPaused] = useState(false);
  const [resumeKey, setResumeKey] = useState(0);
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const [caption, setCaption] = useState<string | null>(null);
  const [lastHit, setLastHit] = useState<LastScan | null>(null);
  const [fallback, setFallback] = useState<LastScan | null>(null);

  const openRef = useRef(false);
  const openStateRef = useRef<OpenState>(openState);
  const pausedByHandlerRef = useRef(false);
  const wedgeStack = useRef<ScanDetectedHandler[]>([]);
  const claimStack = useRef<(() => OpenScannerOptions)[]>([]);
  const overlayRef = useRef<ScannerOverlayHandle>(null);

  // Prewarm the decoder at idle so the first Scan tap opens in well under a second. The wasm
  // comes from our own origin (and the service worker precache in production).
  useEffect(() => {
    const w = window as IdleWindow;
    const warm = () => void prepareScanner().catch(() => undefined);
    if (w.requestIdleCallback) {
      const handle = w.requestIdleCallback(warm, { timeout: 5000 });
      return () => w.cancelIdleCallback?.(handle);
    }
    const t = setTimeout(warm, 1500);
    return () => clearTimeout(t);
  }, []);

  const closeScanner = useCallback(() => {
    openRef.current = false;
    pausedByHandlerRef.current = false;
    setOpen(false);
    setPaused(false);
    setCaption(null);
  }, []);

  const pause = useCallback(() => {
    pausedByHandlerRef.current = true;
    setPaused(true);
  }, []);

  const resume = useCallback(() => {
    pausedByHandlerRef.current = false;
    setPaused(false);
    setResumeKey((k) => k + 1);
  }, []);

  const controls = useMemo<ScanControls>(
    () => ({
      pause,
      resume,
      close: closeScanner,
      get isOpen() {
        return openRef.current;
      },
      get continuous() {
        return openRef.current && openStateRef.current.continuous;
      },
    }),
    [pause, resume, closeScanner],
  );

  const openScanner = useCallback((requested: OpenScannerOptions = {}) => {
    const claim = requested.onDetected ? undefined : claimStack.current[claimStack.current.length - 1];
    const opts = claim ? claim() : requested;
    // Inside the tap: unlock Web Audio for the beep, and make sure the decoder is loading.
    unlockAudio();
    void prepareScanner().catch(() => undefined);
    const next: OpenState = { continuous: opts.continuous ?? false, onDetected: opts.onDetected, formats: opts.formats };
    openStateRef.current = next;
    setOpenState(next);
    setCaption(opts.caption ?? null);
    pausedByHandlerRef.current = false;
    setPaused(false);
    setResumeKey((k) => k + 1);
    if (!openRef.current) setOpenedAt(performance.now());
    openRef.current = true;
    setOpen(true);
  }, []);

  /** Built-in result view until the scan flow registers its handler. */
  const fallbackHandler = useCallback<ScanDetectedHandler>((hit, source, c) => {
    setFallback({ hit, source, at: Date.now() });
    if (c.isOpen) c.pause();
    return true;
  }, []);

  const handleHit = useCallback(
    (hit: ScanHit, source: ScanSource, override?: ScanDetectedHandler) => {
      setLastHit({ hit, source, at: Date.now() });
      const wasOpen = openRef.current;
      const state = openStateRef.current;
      const handler = override ?? (wasOpen ? state.onDetected : undefined) ?? getScanResultHandler() ?? fallbackHandler;
      pausedByHandlerRef.current = false;

      const finish = (keep: boolean | void) => {
        if (!wasOpen || !openRef.current) return;
        if (state.continuous || keep === true) {
          // The overlay holds after a non-continuous read; release it unless the handler paused.
          if (!pausedByHandlerRef.current) setResumeKey((k) => k + 1);
          return;
        }
        closeScanner();
      };

      let result: ReturnType<ScanDetectedHandler>;
      try {
        result = handler(hit, source, controls);
      } catch (err) {
        console.error("Scan handler failed", err);
        result = true;
      }
      if (result instanceof Promise) {
        result.then(finish, (err: unknown) => {
          console.error("Scan handler failed", err);
          finish(true);
        });
      } else {
        finish(result);
      }
    },
    [controls, closeScanner, fallbackHandler],
  );

  useKeyboardWedge((text) => {
    const top = wedgeStack.current[wedgeStack.current.length - 1];
    const hit = untypedHit(text);
    if (openRef.current) overlayRef.current?.showRead(hit);
    handleHit(hit, "wedge", top);
  });

  const captureWedge = useCallback((handler: ScanDetectedHandler) => {
    wedgeStack.current.push(handler);
    return () => {
      const i = wedgeStack.current.lastIndexOf(handler);
      if (i !== -1) wedgeStack.current.splice(i, 1);
    };
  }, []);

  const claimScanner = useCallback((getOptions: () => OpenScannerOptions) => {
    claimStack.current.push(getOptions);
    return () => {
      const i = claimStack.current.lastIndexOf(getOptions);
      if (i !== -1) claimStack.current.splice(i, 1);
    };
  }, []);

  const value = useMemo<ScanContextValue>(
    () => ({ openScanner, closeScanner, isOpen: open, lastHit, setCaption, captureWedge, claimScanner }),
    [openScanner, closeScanner, open, lastHit, captureWedge, claimScanner],
  );

  return (
    <ScanContext.Provider value={value}>
      {children}
      <ScannerOverlay
        ref={overlayRef}
        open={open}
        onClose={closeScanner}
        onDetected={(hit, source) => handleHit(hit, source)}
        paused={paused}
        continuous={openState.continuous}
        formats={openState.formats}
        openedAt={openedAt}
        resumeKey={resumeKey}
        caption={caption}
      />
      <Sheet
        open={fallback !== null}
        onOpenChange={(o) => {
          if (o) return;
          setFallback(null);
          if (openRef.current && pausedByHandlerRef.current) resume();
        }}
        title="Code read"
        description={fallback ? describeSource(fallback.source, fallback.hit.format) : undefined}
        footer={
          <>
            {open ? (
              <Button
                onClick={() => {
                  setFallback(null);
                  closeScanner();
                }}
              >
                Done
              </Button>
            ) : null}
            <Button
              variant="primary"
              onClick={() => {
                setFallback(null);
                if (openRef.current) resume();
              }}
            >
              {open ? "Scan another" : "OK"}
            </Button>
          </>
        }
      >
        <p className="mono text-base break-all text-fg">{fallback?.hit.text}</p>
      </Sheet>
    </ScanContext.Provider>
  );
}

function describeSource(source: ScanSource, format: string): string {
  if (source === "manual") return "Typed in";
  if (source === "wedge") return "From a barcode scanner";
  return `Camera, ${format}`;
}
