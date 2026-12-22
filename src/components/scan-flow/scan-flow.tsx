"use client";

import { Copy } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { confirmMappingAction, resolveScanAction } from "@/app/(app)/scan/actions";
import { INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { useRegisterScanResultHandler, useScan, type ScanControls, type ScanHit, type ScanSource } from "@/components/scanner/scan-provider";
import { codeGroups } from "@/components/scanner/lock";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { formatGrams } from "@/lib/format";
import { classifyScan, type ScanClassification } from "@/lib/scan/payload";
import { OfflineSpoolSheet } from "@/components/offline/offline-spool-sheet";
import { findSnapshotSpool, getState as getOfflineState } from "@/lib/offline/engine";
import type { OfflineSnapshotSpool } from "@/lib/offline/snapshot-types";
import { whenText } from "@/lib/offline/status-text";
import { CatalogConfirmSheet } from "./catalog-confirm-sheet";
import { ConfirmSheet, type ConfirmSaved } from "./confirm-sheet";
import {
  addedMessage,
  catalogRepeatScan,
  continuousSavedCaption,
  hitFormat,
  isContinuousControls,
  lookingUpCaption,
  MANUAL_SCAN_EVENT,
  notThisBrandGuess,
  receivedMessage,
  spoolHref,
} from "./flow-logic";
import type { CatalogScanView, KnownScanView, ScanResolveState, ScanView } from "./flow-types";
import type { LearnTarget } from "./learn-sheet";
import { OpenedBox } from "./opened-box";
import { SavedNotice, type SavedNoticeData } from "./saved-notice";

// The learn sheet brings the catalog picker and label photos: loaded on first use instead of with
// every page (the flow is mounted app-wide). Phase 7 performance.
const loadLearnSheet = () => import("./learn-sheet");
const LearnSheet = lazy(() => loadLearnSheet().then((m) => ({ default: m.LearnSheet })));

type FlowState =
  | { step: "idle" }
  | { step: "confirm_mapping"; key: number; view: KnownScanView }
  | { step: "known"; key: number; view: KnownScanView; quantity: number }
  | { step: "catalog"; key: number; view: CatalogScanView; quantity: number; uncountedRepeats?: number }
  | { step: "learn"; key: number; target: LearnTarget }
  | { step: "message"; key: number; title: string; body: string; copyValue?: string }
  | { step: "offline_spool"; key: number; spool: OfflineSnapshotSpool; snapshotAt: number | null };

/** Controls for a typed or wedge scan with no overlay open. */
const NO_OVERLAY: ScanControls = {
  pause() {},
  resume() {},
  close() {},
  get isOpen() {
    return false;
  },
  get continuous() {
    return false;
  },
};

/** How long a closed sheet stays mounted: a little longer than its way out (see Sheet). */
const LEAVE_MS = 360;

const OFFLINE_MESSAGE = "Couldn't reach Spoolroom. Check the connection and try again.";

/**
 * The app-wide scan result handler: every camera read, typed code and keyboard-wedge scan lands
 * here (unless a screen captured the scanner for itself, like a receiving session).
 *
 * - Every read: the overlay pauses and the server resolves it (session-checked), then: spool ->
 *   its page, known -> confirm sheet (or "Is this …?" for an unconfirmed seeded mapping),
 *   catalog GTIN -> catalog confirm sheet (Add saves product, barcode and spools at once),
 *   unknown -> learn sheet (cascade catalog picker, brand preselected from the prefix), spool code not found / URL / text -> a message. URLs are shown, never
 *   opened. Spool labels go through the server too, so a label for a spool that doesn't exist
 *   gets "No spool S-xxxx" rather than a 404, and a loosely spelled code with no such spool
 *   ("S12345", a vendor SKU) can still be learned.
 * - The client classifies only to drop blank input, refuse over-long input and spot the same
 *   box again, with the APP_URL origin from the server (never window.location).
 *
 * After a save the overlay closes, or resumes for the next box when it was opened continuous.
 * Dismissing a sheet resumes scanning while the overlay is open.
 */
export function ScanFlow({ appOrigin }: { appOrigin: string }) {
  const router = useRouter();
  const { setCaption } = useScan();
  const [state, setState] = useState<FlowState>({ step: "idle" });
  /** The sheet that just closed: unmounted at once it couldn't slide away or give the focus back. */
  const [leaving, setLeaving] = useState<FlowState>({ step: "idle" });
  const [notice, setNotice] = useState<SavedNoticeData | null>(null);
  /** "Looking up …" for a typed or wedge code while no camera overlay shows the caption. */
  const [pending, setPending] = useState<string | null>(null);
  const pathname = usePathname();
  const pathRef = useRef(pathname);
  const stateRef = useRef<FlowState>(state);
  const controlsRef = useRef<ScanControls>(NO_OVERLAY);
  /** What had the focus before the first sheet: a sheet that followed another can't give it back. */
  const openerRef = useRef<Element | null>(null);
  const requestRef = useRef(0);
  const keyRef = useRef(0);

  useEffect(() => {
    stateRef.current = state;
  });

  const show = useCallback((next: FlowState) => {
    if (stateRef.current.step === "idle" && next.step !== "idle") openerRef.current = document.activeElement;
    setLeaving(next.step === "idle" ? stateRef.current : { step: "idle" });
    stateRef.current = next;
    setState(next);
  }, []);

  useEffect(() => {
    if (leaving.step === "idle") return;
    const timer = setTimeout(() => {
      setLeaving({ step: "idle" });
      const opener = openerRef.current;
      if (document.activeElement === document.body && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    }, LEAVE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  /**
   * A sheet was dismissed without saving: scan the next thing if the camera is still open. Keyed,
   * so a late close event from a sheet that was just replaced (learn -> confirm) can't wipe the
   * sheet that took its place.
   */
  const dismiss = useCallback((key: number) => {
    const current = stateRef.current;
    if (current.step === "idle" || current.key !== key) return;
    requestRef.current++;
    show({ step: "idle" });
    const controls = controlsRef.current;
    if (controls.isOpen) controls.resume();
  }, [show]);

  /** Leave the flow for another page: no sheet, no camera, and any lookup still running is dropped. */
  const leave = useCallback(() => {
    requestRef.current++;
    setPending(null);
    if (stateRef.current.step !== "idle") show({ step: "idle" });
    const controls = controlsRef.current;
    controlsRef.current = NO_OVERLAY;
    if (controls.isOpen) controls.close();
  }, [show]);

  // The sheets and the overlay live in the shell and outlast a navigation (a link in a sheet,
  // Back, a shortcut): end the flow when the route changes under an open sheet.
  useEffect(() => {
    if (pathRef.current === pathname) return;
    pathRef.current = pathname;
    if (stateRef.current.step !== "idle") leave();
  }, [pathname, leave]);

  const showView = useCallback(
    (view: ScanView, controls: ScanControls) => {
      const key = ++keyRef.current;
      switch (view.kind) {
        case "spool":
          show({ step: "idle" });
          controls.close();
          router.push(spoolHref(view.code));
          return;
        case "spool_not_found":
          show({
            step: "message",
            key,
            title: `No spool ${view.code}`,
            body: "That label doesn't match any spool in your inventory. It may be from another Spoolroom, or the spool was never saved.",
          });
          return;
        case "not_a_product":
          show({
            step: "message",
            key,
            title: view.type === "url" ? "That's a web address" : "That's not a product code",
            body:
              view.type === "url"
                ? "Spoolroom doesn't open links from codes. Copy it if you want to visit it."
                : "It doesn't look like a barcode, so it can't be saved for a product.",
            copyValue: view.value,
          });
          return;
        case "known":
          if (view.needsConfirmation) show({ step: "confirm_mapping", key, view });
          else show({ step: "known", key, view, quantity: view.defaults.quantity });
          return;
        case "catalog":
          show({ step: "catalog", key, view, quantity: view.defaults.quantity });
          return;
        case "unknown":
          show({
            step: "learn",
            key,
            target: {
              payload: view.payload,
              code: view.code,
              display: view.display,
              invalidCheckDigit: view.invalidCheckDigit,
              brandGuess: view.brandGuess,
              prefixCandidate: view.prefixCandidate,
              suggestions: view.suggestions,
              picker: view.picker,
            },
          });
          return;
      }
    },
    [router, show],
  );

  /**
   * No connection (Phase 7): a spool label resolves from the offline snapshot and opens its quick
   * actions (they save into the offline write queue); anything else needs the server to look up.
   */
  const showOffline = useCallback(
    (c: ScanClassification, controls: ScanControls) => {
      const key = ++keyRef.current;
      const snapshotAt = getOfflineState().snapshotAt;
      if (c.type === "spool_label") {
        const spool = findSnapshotSpool(c.code);
        if (spool) {
          controls.close();
          controlsRef.current = NO_OVERLAY;
          show({ step: "offline_spool", key, spool, snapshotAt });
          return;
        }
        show({
          step: "message",
          key,
          title: `No spool ${c.code} on this phone`,
          body: snapshotAt
            ? `You're offline, and this phone's spool list is from ${whenText(snapshotAt, Date.now())}. A spool added since shows once you're back online.`
            : "You're offline, and this phone hasn't loaded your spool list yet. Try again once you're back online.",
        });
        return;
      }
      show({
        step: "message",
        key,
        title: "You're offline",
        body: "Barcodes need a connection to look up. Spool labels (S-0042) work offline: scan the spool's own label. Try this barcode again once you're back online.",
        copyValue: c.type === "url" ? c.url : undefined,
      });
    },
    [show],
  );

  const handle = useCallback(
    async (hit: ScanHit, source: ScanSource, controls: ScanControls): Promise<boolean> => {
      const format = hitFormat(hit.format);
      // A keyboard-wedge scanner most likely read a vendor barcode: only "S-0042" is a spool code.
      const c = classifyScan(hit.text, format, { appOrigin, strictSpoolCodes: source === "wedge" });

      if (c.type === "invalid") {
        if (c.reason === "empty") return true;
        if (controls.isOpen) controls.pause();
        controlsRef.current = controls;
        show({ step: "message", key: ++keyRef.current, title: "That code is too long", body: "It's longer than any barcode Spoolroom reads." });
        return true;
      }

      // Scanning the same box again while its confirm sheet is open adds one (brief: "scanning the
      // same code again adds 1"). Only a wedge or typed scan can arrive then; the camera is paused.
      // A code on both spool and refill boxes may be the other packaging: the sheet asks instead.
      const current = stateRef.current;
      if ((current.step === "known" || current.step === "catalog") && c.type === "retail" && c.code === current.view.code) {
        if (controls.isOpen) controls.pause(); // keep the camera held behind the sheet
        if (current.step === "catalog" && catalogRepeatScan(current.view.candidates) === "ask") {
          show({ ...current, uncountedRepeats: (current.uncountedRepeats ?? 0) + 1 });
        } else {
          show({ ...current, quantity: Math.min(100, current.quantity + 1) });
        }
        return true;
      }

      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        if (controls.isOpen) controls.pause();
        controlsRef.current = controls;
        requestRef.current++;
        showOffline(c, controls);
        return true;
      }

      if (controls.isOpen) {
        controls.pause();
        // The camera shows the digits themselves, unless they are too many.
        setCaption(codeGroups(hit) ? "Looking up…" : lookingUpCaption(hit.text));
      } else {
        setPending(lookingUpCaption(hit.text));
      }
      controlsRef.current = controls;
      const request = ++requestRef.current;
      const fd = new FormData();
      fd.set("raw", hit.text);
      fd.set("format", format ?? "");
      fd.set("source", source);
      void loadLearnSheet().catch(() => undefined); // fetched alongside the lookup, in case it asks to learn

      let result: ScanResolveState;
      let unreachable = false;
      try {
        result = await resolveScanAction(INITIAL_ACTION_STATE, fd);
      } catch {
        unreachable = true;
        result = { ok: false, message: OFFLINE_MESSAGE };
      }
      if (request !== requestRef.current) return true; // a newer scan took over
      if (unreachable && c.type === "spool_label") {
        // The server didn't answer (a dead zone that still reports "online"): use this phone's list.
        if (controls.isOpen) setCaption(null);
        setPending(null);
        showOffline(c, controls);
        return true;
      }
      if (controls.isOpen) setCaption(null);
      setPending(null);

      if (!result.ok || !result.view) {
        show({
          step: "message",
          key: ++keyRef.current,
          title: "Couldn't look that up",
          body: result.fieldErrors?.raw ?? result.message ?? OFFLINE_MESSAGE,
        });
        return true;
      }
      showView(result.view, controls);
      return result.view.kind !== "spool";
    },
    [appOrigin, setCaption, show, showView, showOffline],
  );

  useRegisterScanResultHandler(handle);

  // The /scan page's "Type a code" runs through the same handler (see ManualCodeEntry).
  useEffect(() => {
    const onManual = (event: Event) => {
      const text = (event as CustomEvent<{ text?: unknown }>).detail?.text;
      if (typeof text === "string") void handle({ text, format: "Unknown", symbology: "other" }, "manual", NO_OVERLAY);
    };
    window.addEventListener(MANUAL_SCAN_EVENT, onManual);
    return () => window.removeEventListener(MANUAL_SCAN_EVENT, onManual);
  }, [handle]);

  function saved(key: number, result: ConfirmSaved, productLabel: string) {
    const message = result.kind === "added" ? addedMessage(result.codes) : receivedMessage(result.codes);
    setNotice({ id: Date.now(), message, codes: result.codes, spoolIds: result.spoolIds });
    // Dismissed (or replaced by another scan) while saving: the toast is enough; leave the camera be.
    const current = stateRef.current;
    if ((current.step !== "known" && current.step !== "catalog") || current.key !== key) return;
    show({ step: "idle" });
    const controls = controlsRef.current;
    if (!controls.isOpen) return;
    if (isContinuousControls(controls)) {
      // The overlay covers the page (and the notice): say it on the camera view, then scan on.
      setCaption(continuousSavedCaption(message, productLabel));
      controls.resume();
    } else {
      controls.close();
    }
  }

  function confirmMapping(view: KnownScanView, yes: boolean) {
    if (!yes) {
      show({
        step: "learn",
        key: ++keyRef.current,
        target: {
          payload: view.payload,
          code: view.code,
          display: view.display,
          invalidCheckDigit: false,
          brandGuess: null,
          prefixCandidate: null,
          suggestions: [],
          picker: null,
          wrongProductLabel: view.product.label,
        },
      });
      return;
    }
    // Go on at once; verifying the mapping happens alongside (a failure only means it asks again next time).
    show({ step: "known", key: ++keyRef.current, view: { ...view, needsConfirmation: false }, quantity: view.defaults.quantity });
    const fd = new FormData();
    fd.set("barcodeId", String(view.barcodeId));
    void confirmMappingAction(INITIAL_ACTION_STATE, fd).catch(() => undefined);
  }

  const open = state.step !== "idle";
  const drawn = open ? state : leaving;

  return (
    <>
      {drawn.step === "known" ? (
        <ConfirmSheet
          key={drawn.key}
          open={open}
          view={drawn.view}
          quantity={drawn.quantity}
          onQuantityChange={(quantity) => {
            const cur = stateRef.current;
            if (cur.step === "known") show({ ...cur, quantity });
          }}
          onDismiss={() => dismiss(drawn.key)}
          onLeave={leave}
          onSaved={(result) => saved(drawn.key, result, drawn.view.product.label)}
          onSwitchPackaging={
            drawn.view.packagingSwitch
              ? () => {
                  const cur = stateRef.current;
                  if (cur.step !== "known" || !cur.view.packagingSwitch) return;
                  // The code was learned for the other packaging of this catalog color: the catalog
                  // sheet with the other packaging selected; its Add moves or releases the code.
                  show({ step: "catalog", key: ++keyRef.current, view: cur.view.packagingSwitch, quantity: cur.quantity });
                }
              : undefined
          }
          onNotThis={() => {
            const view = drawn.view;
            // The saved barcode points at the wrong product (say a code learned as a spool turns up
            // on a refill box): pick the right one on the same brand; the learn sheet re-points it.
            show({
              step: "learn",
              key: ++keyRef.current,
              target: {
                payload: view.payload,
                code: view.code,
                display: view.display,
                invalidCheckDigit: false,
                brandGuess: { id: null, name: view.product.brandName },
                prefixCandidate: null,
                suggestions: [],
                picker: null,
                wrongProductLabel: view.product.label,
              },
            });
          }}
        />
      ) : null}

      {drawn.step === "catalog" ? (
        <CatalogConfirmSheet
          key={drawn.key}
          open={open}
          view={drawn.view}
          quantity={drawn.quantity}
          onQuantityChange={(quantity) => {
            const cur = stateRef.current;
            if (cur.step === "catalog") show({ ...cur, quantity });
          }}
          onDismiss={() => dismiss(drawn.key)}
          onLeave={leave}
          onSaved={(result, productLabel) => saved(drawn.key, result, productLabel)}
          uncountedRepeats={drawn.uncountedRepeats ?? 0}
          onNotThis={() => {
            const view = drawn.view;
            // The catalog match is wrong: learn the code by hand. The learned code is the owner's own
            // barcode, which wins over the catalog on every later scan.
            show({
              step: "learn",
              key: ++keyRef.current,
              target: {
                payload: view.payload,
                code: view.code,
                display: view.display,
                invalidCheckDigit: false,
                brandGuess: notThisBrandGuess(view.candidates),
                prefixCandidate: null,
                suggestions: [],
                picker: null,
              },
            });
          }}
        />
      ) : null}

      {drawn.step === "learn" ? (
        <Suspense fallback={null}>
        <LearnSheet
          key={drawn.key}
          open={open}
          target={drawn.target}
          onDismiss={() => dismiss(drawn.key)}
          onLearned={(view) => {
            // Only when this learn sheet is still the one showing (not dismissed mid-save).
            const current = stateRef.current;
            if (current.step !== "learn" || current.key !== drawn.key) return;
            show({ step: "known", key: ++keyRef.current, view, quantity: view.defaults.quantity });
          }}
        />
        </Suspense>
      ) : null}

      {drawn.step === "confirm_mapping" ? (
        <Sheet
          key={drawn.key}
          open={open}
          onOpenChange={(o) => {
            if (!o) dismiss(drawn.key);
          }}
          title="Is this the right product?"
          description={
            <>
              Barcode <span className="mono">{drawn.view.display}</span> came with the catalog and hasn&apos;t been checked yet.
            </>
          }
          footer={
            <>
              <Button onClick={() => confirmMapping(drawn.view, false)}>No, it&apos;s something else</Button>
              <Button variant="primary" onClick={() => confirmMapping(drawn.view, true)}>
                Yes
              </Button>
            </>
          }
        >
          <OpenedBox
            product={drawn.view.product}
            picture={drawn.view.product.picture}
            title={[drawn.view.product.brandName, drawn.view.product.line ?? drawn.view.product.material].filter(Boolean).join(" ")}
            detail={formatGrams(drawn.view.product.netWeightG)}
            testId="scan-mapping-product"
          />
        </Sheet>
      ) : null}

      {drawn.step === "message" ? <MessageSheet key={drawn.key} open={open} state={drawn} onDismiss={() => dismiss(drawn.key)} /> : null}

      {drawn.step === "offline_spool" ? (
        <OfflineSpoolSheet key={drawn.key} open={open} spool={drawn.spool} snapshotAt={drawn.snapshotAt} onDismiss={() => dismiss(drawn.key)} />
      ) : null}

      <SavedNotice notice={notice} pending={pending} onDismiss={() => setNotice(null)} />
    </>
  );
}

function MessageSheet({
  open,
  state,
  onDismiss,
}: {
  open: boolean;
  state: Extract<FlowState, { step: "message" }>;
  onDismiss: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copyValue = state.copyValue;
  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) onDismiss();
      }}
      title={state.title}
      description={state.body}
      footer={
        <>
          {copyValue ? (
            <Button
              onClick={() => {
                void navigator.clipboard?.writeText(copyValue).then(
                  () => setCopied(true),
                  () => setCopied(false),
                );
              }}
            >
              <Copy className="size-4" aria-hidden="true" />
              {copied ? "Copied" : "Copy"}
            </Button>
          ) : null}
          <Button variant="primary" onClick={onDismiss}>
            OK
          </Button>
        </>
      }
    >
      {/* Plain text, never a link: a scanned address is only ever shown. */}
      {copyValue ? <p className="mono text-lg font-semibold break-all text-fg">{copyValue}</p> : null}
    </Sheet>
  );
}
