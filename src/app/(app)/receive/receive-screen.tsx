"use client";

import { Plus, ScanLine } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useTransition, type FormEvent } from "react";
import { CatalogPickerSheet, type CatalogPickedResult } from "@/components/catalog-picker/catalog-picker-sheet";
import { Field, Input, NumberInput, Select } from "@/components/forms/field";
import { LabelPhotoButton } from "@/components/label-photo/label-photo-button";
import { labelBambuCode, sameBarcode, type LabelConfirmed, type LabelProductPrefill } from "@/components/label-photo/label-photo-logic";
import { useScan, type ScanControls, type ScanDetectedHandler, type ScanHit, type ScanSource } from "@/components/scanner/scan-provider";
import { GlideList } from "@/components/motion/glide-list";
import { Figure } from "@/components/motion/rolling-number";
import { ScanFrame } from "@/components/scan-flow/scan-link";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { useToast, type ToastTone } from "@/components/ui/toast";
import { formatMoney } from "@/lib/format";
import type { ProductPickerItem } from "@/lib/inventory/product-search";
import { classifyScan } from "@/lib/scan/payload";
import { cn } from "@/lib/utils";
import { QuickProductSheet, type QuickProductPrefill } from "../inventory/count/quick-product-sheet";
import { receivingProductInfo, resolveReceivingScan, saveReceiving } from "./actions";
import { readStoredDraft, useStoredDraft, writeStoredDraft } from "./draft-store";
import { ReceiveLineRow } from "./receive-line";
import {
  applyCatalog,
  applyProduct,
  applyUnknown,
  buildSaveInput,
  bumpLineByCode,
  chooseLineCatalog,
  confirmLineBarcode,
  draftProblems,
  draftSpoolCount,
  emptyDraft,
  hitMessage,
  lineProductFromPick,
  lineReady,
  mapSaveErrors,
  moneyTextError,
  plural,
  previewDraftTotals,
  removeLine,
  scanCaption,
  setLineCatalogFormat,
  setLineProduct,
  setLineQuantity,
  toggleOrderedSpool,
  updateLine,
  type DraftDefaults,
  type HitOutcome,
  type LineProduct,
  type ProductInfo,
  type ReceiveDraft,
  type ReceiveLine,
  type ReceiveSummary,
} from "./receive-logic";
import { ReceiveSummaryView } from "./receive-summary";

type ReceiveScreenProps = {
  /** Shelves and dry boxes (printer slots are refused by the save). */
  shelves: { id: number; label: string }[];
  defaultVendor: string;
  defaultLocationId: number | null;
  vendors: string[];
  currency: string;
  /** Server-local YYYY-MM-DD. */
  today: string;
  /** APP_URL origin, so spool labels are told apart from product codes without a round trip. */
  appOrigin: string;
  brandNames: string[];
  materials: string[];
};

type PickerTarget = { mode: "add" } | { mode: "line"; key: string };
type Errors = { form: Record<string, string>; lines: Record<string, Record<string, string>> };

const LAST_BRAND_KEY = "spoolroom.count-last-brand";
const FRESH_MS = 1600;
const NO_ERRORS: Record<string, string> = {};
/** busyLine value while a hand-picked product is being added (not a line key). */
const ADD_KEY = "__add";

/** The quick product sheet's starting values from a label read (the brand goes in separately). */
function quickPrefillFrom(p: LabelProductPrefill): QuickProductPrefill {
  return {
    line: p.line,
    material: p.material,
    colorName: p.colorName,
    netWeightG: p.netWeightG,
    storeHex: p.storeHex,
    format: p.format,
    diameterMm: p.diameterMm,
    bambuColorCode: labelBambuCode(p),
  };
}

function toLineProductFromItem(item: ProductPickerItem): LineProduct {
  return {
    id: item.id,
    label: item.label,
    brandName: item.brandName,
    line: item.line,
    material: item.material,
    colorName: item.colorName,
    storeHex: item.storeHex,
    colorHexes: item.colorHexes,
    netWeightG: item.netWeightG,
  };
}

/**
 * "Receive a delivery": scan box after box into a running list (the overlay stays open; the same
 * box again adds 1), fix up unknown codes and prices, then save everything under one purchase.
 * The list survives a reload (sessionStorage) and takes keyboard-wedge scans while open.
 */
export function ReceiveScreen({
  shelves,
  defaultVendor,
  defaultLocationId,
  vendors,
  currency,
  today,
  appOrigin,
  brandNames,
  materials,
}: ReceiveScreenProps) {
  const { toast } = useToast();
  const { openScanner, setCaption, captureWedge, claimScanner } = useScan();
  const [summary, setSummary] = useState<ReceiveSummary | null>(null);
  const [serverErrors, setServerErrors] = useState<Errors | null>(null);
  const [showProblems, setShowProblems] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const [lookups, setLookups] = useState(0);
  const [busyLine, setBusyLine] = useState<string | null>(null);
  const [picker, setPicker] = useState<PickerTarget | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickBrand, setQuickBrand] = useState("");
  const [quickPrefill, setQuickPrefill] = useState<QuickProductPrefill | null>(null);
  const [quickTarget, setQuickTarget] = useState<PickerTarget | null>(null);
  const [saving, startSaving] = useTransition();
  const savingRef = useRef(false);
  const vendorListId = `${useId().replace(/[^a-zA-Z0-9_-]/g, "")}-vendors`;
  const summaryTitleRef = useRef<HTMLDivElement>(null);

  const defaults = useMemo<DraftDefaults>(
    () => ({ vendor: defaultVendor, locationId: defaultLocationId, today }),
    [defaultVendor, defaultLocationId, today],
  );
  const stored = useStoredDraft();
  // A stored location that was archived (or became a printer slot) since: fall back to none.
  const usable = useCallback(
    (d: ReceiveDraft): ReceiveDraft =>
      d.locationId !== null && !shelves.some((s) => s.id === d.locationId) ? { ...d, locationId: null } : d,
    [shelves],
  );
  const draft = useMemo(() => usable(stored ?? emptyDraft(defaults)), [stored, defaults, usable]);

  const current = useCallback((): ReceiveDraft => usable(readStoredDraft() ?? emptyDraft(defaults)), [defaults, usable]);
  const update = useCallback(
    (fn: (d: ReceiveDraft) => ReceiveDraft) => {
      writeStoredDraft(fn(current()));
      setServerErrors(null);
    },
    [current],
  );

  // Briefly highlight the line a read touched.
  useEffect(() => {
    if (!fresh) return;
    const t = setTimeout(() => setFresh(null), FRESH_MS);
    return () => clearTimeout(t);
  }, [fresh]);

  const summaryRef = useRef(summary);
  useEffect(() => {
    summaryRef.current = summary;
  });

  // ------------------------------------------------------------- scanning

  const processHit = useCallback(
    async (hit: ScanHit, source: ScanSource, controls: ScanControls | null) => {
      const report = (message: string, tone: ToastTone = "success") => {
        if (controls?.isOpen) setCaption(scanCaption(current().lines, message));
        else toast(message, { tone });
      };
      const commit = ({ lines, outcome }: { lines: ReceiveLine[]; outcome: HitOutcome }) => {
        update((d) => ({ ...d, lines }));
        setFresh(outcome.key);
        report(hitMessage(outcome), outcome.type === "full" ? "error" : "success");
      };

      // A read while the last save is still running would be wiped with the saved draft: refuse it.
      if (savingRef.current) {
        report("Still saving. Scan that box again once the summary shows.", "error");
        return;
      }

      // A scan after a save starts the next delivery.
      if (summaryRef.current) setSummary(null);

      // A keyboard-wedge scanner most likely read a vendor code: only "S-0042" is a spool code.
      const c = classifyScan(hit.text, hit.format, { appOrigin, strictSpoolCodes: source === "wedge" });
      switch (c.type) {
        case "invalid":
          return;
        case "spool_label":
          report(`Skipped spool label ${c.code}`, "info");
          return;
        case "url":
          report("Skipped a web link", "info");
          return;
        case "text":
          report("Skipped: not a product barcode", "info");
          return;
        case "retail":
          break;
      }

      // The same box again: +1 right away, no round trip.
      const local = bumpLineByCode(current().lines, c.code);
      if (local) {
        commit(local);
        return;
      }

      setLookups((n) => n + 1);
      try {
        const r = await resolveReceivingScan({ raw: hit.text, format: hit.format, source });
        switch (r.kind) {
          case "known":
            commit(applyProduct(current().lines, r.hit, r.hit.barcode, { needsConfirmation: r.hit.needsConfirmation }));
            return;
          case "catalog":
            commit(applyCatalog(current().lines, r.hit));
            return;
          case "unknown":
            commit(applyUnknown(current().lines, r.hit));
            return;
          case "ignored":
            report(r.message, "info");
            return;
          case "error":
            report(r.message, "error");
            return;
        }
      } catch {
        report("Couldn't look that code up. Check the connection and scan it again.", "error");
      } finally {
        setLookups((n) => n - 1);
      }
    },
    [appOrigin, current, setCaption, toast, update],
  );

  // Reads are handled one at a time, so a repeat box always sees the line the previous read added.
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const processRef = useRef(processHit);
  useEffect(() => {
    processRef.current = processHit;
  });
  const onDetected = useCallback<ScanDetectedHandler>((hit, source, controls) => {
    const run = queueRef.current.then(() => processRef.current(hit, source, controls));
    queueRef.current = run.catch(() => undefined);
    // Keep the overlay open: receiving is continuous.
    return run.then(
      () => true,
      () => true,
    );
  }, []);

  // Keyboard-wedge scans on this screen go to this list (ahead of the app-wide scan handler).
  useEffect(() => captureWedge(onDetected), [captureWedge, onDetected]);

  function startScanning() {
    // Synchronous inside the tap: the scanner unlocks audio for the beep here.
    openScanner({ continuous: true, caption: scanCaption(current().lines), onDetected });
  }

  // The tab-bar Scan button and the "s" shortcut scan into this delivery too, not the app-wide
  // quick add (which would save stand-alone spools outside the purchase).
  useEffect(
    () => claimScanner(() => ({ continuous: true, caption: scanCaption(current().lines), onDetected })),
    [claimScanner, current, onDetected],
  );

  // ------------------------------------------------------------- products

  async function applyPicked(target: PickerTarget, picked: LineProduct) {
    const key = target.mode === "line" ? target.key : null;
    setBusyLine(key ?? ADD_KEY);
    let info: ProductInfo;
    try {
      const r = await receivingProductInfo(picked.id);
      if (!r.ok) {
        toast(r.message, { tone: "error" });
        return;
      }
      info = r.info;
    } catch {
      // Offline: the list still works; no price prefill or ordered spools.
      info = { product: picked, pricePaidCents: null, orderedSpools: [] };
    } finally {
      setBusyLine(null);
    }
    if (key) {
      update((d) => ({ ...d, lines: setLineProduct(d.lines, key, info) }));
      setFresh(key);
    } else {
      const { lines, outcome } = applyProduct(current().lines, info, null);
      update((d) => ({ ...d, lines }));
      setFresh(outcome.key);
      toast(hitMessage(outcome), { tone: outcome.type === "full" ? "error" : "success" });
    }
  }

  /** A cascade-picker result (a catalog color is already materialized into a product). */
  function handlePicked(target: PickerTarget, { productId, pick, selection }: CatalogPickedResult) {
    setPicker(null);
    const fallback = lineProductFromPick(productId, pick, selection.kind === "catalog" ? selection.netWeightG : null);
    void applyPicked(target, fallback);
  }

  /**
   * A confirmed label read. From a line ("Read the label" on an unknown code) it resolves that line,
   * which keeps its scanned code. From the top "Read a label" it adds a line, unless the label's
   * barcode digits are an unresolved line's code (then that line). "Enter it yourself" opens the
   * quick product sheet with everything the owner confirmed in the review.
   */
  function handleLabel(confirmed: LabelConfirmed, from: PickerTarget = { mode: "add" }) {
    let target = from;
    if (target.mode === "add") {
      const digits = confirmed.prefill.barcode;
      const line = digits
        ? current().lines.find((l) => !lineReady(l) && sameBarcode(digits, l.barcode?.code))
        : undefined;
      if (line) target = { mode: "line", key: line.key };
    }
    if (confirmed.kind === "pick" && confirmed.productId !== null) {
      handlePicked(target, { productId: confirmed.productId, pick: confirmed.pick, selection: confirmed.selection });
      return;
    }
    openQuickAdd(target, confirmed.prefill.brandName, quickPrefillFrom(confirmed.prefill));
  }

  function openQuickAdd(target: PickerTarget, prefillBrand?: string | null, prefill: QuickProductPrefill | null = null) {
    let brand = prefillBrand ?? "";
    if (!brand && target.mode === "line") brand = current().lines.find((l) => l.key === target.key)?.brandGuess ?? "";
    if (!brand) {
      try {
        brand = window.localStorage.getItem(LAST_BRAND_KEY) ?? "";
      } catch {
        brand = "";
      }
    }
    setQuickBrand(brand);
    setQuickPrefill(prefill);
    setQuickTarget(target);
    setPicker(null);
    setQuickOpen(true);
  }

  function handleCreated(item: ProductPickerItem) {
    setQuickOpen(false);
    try {
      window.localStorage.setItem(LAST_BRAND_KEY, item.brandName);
    } catch {
      // only a convenience default
    }
    // A brand-new product has no price history and nothing on order.
    const info: ProductInfo = { product: toLineProductFromItem(item), pricePaidCents: null, orderedSpools: [] };
    const target = quickTarget ?? { mode: "add" };
    if (target.mode === "line") {
      update((d) => ({ ...d, lines: setLineProduct(d.lines, target.key, info) }));
      setFresh(target.key);
    } else {
      const { lines, outcome } = applyProduct(current().lines, info, null);
      update((d) => ({ ...d, lines }));
      setFresh(outcome.key);
    }
    toast(`Added product ${item.label}`);
  }

  // ------------------------------------------------------------- save

  const problems = useMemo(() => draftProblems(draft), [draft]);
  const preview = useMemo(() => previewDraftTotals(draft), [draft]);
  const spoolCount = draftSpoolCount(draft.lines);
  const needsProduct = draft.lines.filter((l) => !lineReady(l)).length;
  const moneyUnit = currency === "USD" ? "$" : currency;

  function formError(field: string): string | undefined {
    return serverErrors?.form[field] ?? (showProblems ? problems.form[field] : undefined);
  }

  function lineErrors(line: ReceiveLine): Record<string, string> {
    const fromServer = serverErrors?.lines[line.key];
    const local = showProblems ? problems.lines[line.key] : undefined;
    const price = moneyTextError(line.priceText);
    if (!fromServer && !local && !price) return NO_ERRORS;
    return { ...(price ? { pricePaidCents: price } : {}), ...local, ...fromServer };
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    // A code still being looked up would land in the draft after it was sent and be cleared with it.
    if (lookups > 0) {
      toast("Still looking up a code. Save again in a moment.", { tone: "info" });
      return;
    }
    const d = current();
    const found = draftProblems(d);
    if (found.count > 0) {
      setShowProblems(true);
      const first = Object.values(found.form)[0] ?? Object.values(Object.values(found.lines)[0] ?? {})[0];
      toast(
        needsProduct > 0
          ? `${plural(needsProduct, "code")} still ${needsProduct === 1 ? "needs" : "need"} a product.`
          : (first ?? "Check the highlighted fields."),
        { tone: "error" },
      );
      return;
    }
    const { input, lineKeys } = buildSaveInput(d, today);
    const formData = new FormData();
    formData.set("session", JSON.stringify(input));
    savingRef.current = true;
    startSaving(async () => {
      try {
        await submit();
      } finally {
        savingRef.current = false;
      }
    });

    async function submit() {
      let result: Awaited<ReturnType<typeof saveReceiving>>;
      try {
        result = await saveReceiving({ ok: false }, formData);
      } catch {
        toast("Couldn't reach the server. Nothing was saved; your list is kept.", { tone: "error" });
        return;
      }
      if (!result.ok || !result.summary) {
        const mapped = mapSaveErrors(result.fieldErrors, lineKeys);
        // Not tied to a field (a server hiccup, say): show it above Save.
        if (!Object.keys(mapped.form).length && !Object.keys(mapped.lines).length && result.message) {
          mapped.form._form = result.message;
        }
        setServerErrors(mapped);
        toast(result.message ?? "Nothing was saved. Check the highlighted fields.", { tone: "error" });
        return;
      }
      // Saved: start fresh, keeping the vendor and location as the next delivery's defaults.
      writeStoredDraft(null);
      setShowProblems(false);
      setServerErrors(null);
      // No toast: the summary's heading says it, takes the focus and is read out.
      setSummary(result.summary);
      window.scrollTo({ top: 0 });
      requestAnimationFrame(() => summaryTitleRef.current?.querySelector<HTMLElement>("h2")?.focus());
    }
  }

  // ------------------------------------------------------------- render

  if (summary) {
    return (
      <div ref={summaryTitleRef}>
        <ReceiveSummaryView summary={summary} onAnother={() => setSummary(null)} />
      </div>
    );
  }

  const saveLabel = spoolCount > 0 ? `Save ${plural(spoolCount, "spool")}` : "Save spools";
  const pickerLine = picker?.mode === "line" ? draft.lines.find((l) => l.key === picker.key) : null;
  const formLevelError = serverErrors?.form._form ?? serverErrors?.form.currency ?? formError("items");

  return (
    <>
      <form
        onSubmit={handleSubmit}
        onKeyDown={(e) => {
          // Enter in a field (or a wedge scan landing in one) must not save the whole delivery.
          const t = e.target;
          if (e.key === "Enter" && t instanceof HTMLInputElement && t.type !== "submit") e.preventDefault();
        }}
        aria-label="Receive a delivery"
        noValidate
        className="receive"
      >
        <section aria-labelledby="receive-items-title" className="min-w-0">
          <h2 id="receive-items-title" className="section-title">
            In this box
          </h2>
          <div className="receive-count" aria-live="polite">
            {spoolCount > 0 ? (
              <Figure value={String(spoolCount)} unit={spoolCount === 1 ? "spool" : "spools"} size="5.5rem" />
            ) : lookups > 0 ? null : (
              <p className="muted">Nothing scanned yet</p>
            )}
            {lookups > 0 ? (
              <p className="muted">Looking up…</p>
            ) : draft.lines.length > 1 ? (
              <p className="muted">{plural(draft.lines.length, "product")}</p>
            ) : null}
          </div>

          <div className="receive-ways">
            <button type="button" onClick={startScanning} className={draft.lines.length === 0 ? "scan-door press" : cn(buttonVariants({ variant: "secondary" }), "text-base")}>
              {draft.lines.length === 0 ? <ScanFrame /> : <ScanLine className="size-5" aria-hidden="true" />}
              Scan items
            </button>
            <Button onClick={() => setPicker({ mode: "add" })} disabled={busyLine === ADD_KEY}>
              <Plus className="size-5" aria-hidden="true" />
              {busyLine === ADD_KEY ? "Adding…" : "Add item"}
            </Button>
            {/* A box without a barcode (or one that won't scan): read its label into a new line. */}
            <LabelPhotoButton
              label="Read a label"
              disabled={busyLine === ADD_KEY || saving}
              reviewDescription="Pick the product and it's added to this delivery. Nothing is saved until you save the delivery."
              onConfirm={handleLabel}
            />
          </div>

          {needsProduct > 0 ? (
            <p className="notice-error mt-5" role="status">
              {plural(needsProduct, "code")} {needsProduct === 1 ? "needs" : "need"} a product. Pick it below; the code is
              remembered for next time.
            </p>
          ) : null}

          {draft.lines.length === 0 ? (
            <p className="muted mt-4 text-sm">
              The camera stays open while you scan box after box; the same box again adds one. A USB or Bluetooth scanner works here too.
            </p>
          ) : (
            <GlideList as="ol" className="rows rows-closed mt-6">
              {draft.lines.map((line, index) => (
                <ReceiveLineRow
                  key={line.key}
                  line={line}
                  index={index}
                  session={draft}
                  errors={lineErrors(line)}
                  moneyUnit={moneyUnit}
                  fresh={fresh === line.key}
                  busy={busyLine === line.key}
                  onQuantity={(q) => update((d) => ({ ...d, lines: setLineQuantity(d.lines, line.key, q) }))}
                  onPrice={(priceText) => update((d) => ({ ...d, lines: updateLine(d.lines, line.key, { priceText }) }))}
                  onBatch={(batchNumber) =>
                    update((d) => ({ ...d, lines: updateLine(d.lines, line.key, { batchNumber }) }))
                  }
                  onRemove={() => update((d) => ({ ...d, lines: removeLine(d.lines, line.key) }))}
                  onPickProduct={() => setPicker({ mode: "line", key: line.key })}
                  onLabel={(confirmed) => handleLabel(confirmed, { mode: "line", key: line.key })}
                  disabled={saving}
                  onSuggestion={(p) => void applyPicked({ mode: "line", key: line.key }, p)}
                  onConfirmBarcode={() => update((d) => ({ ...d, lines: confirmLineBarcode(d.lines, line.key) }))}
                  onToggleOrdered={(id) => update((d) => ({ ...d, lines: toggleOrderedSpool(d.lines, line.key, id) }))}
                  onChooseCatalog={(id) => update((d) => ({ ...d, lines: chooseLineCatalog(d.lines, line.key, id) }))}
                  onCatalogFormat={(f) => update((d) => ({ ...d, lines: setLineCatalogFormat(d.lines, line.key, f) }))}
                  onUseOrder={(order) => update((d) => ({ ...d, vendor: order.vendor, orderNumber: order.orderNumber }))}
                />
              ))}
            </GlideList>
          )}

          {draft.lines.length > 0 ? (
            <ConfirmButton
              variant="ghost"
              size="sm"
              className="mt-2 -ml-3.5"
              confirmLabel="Tap again to clear the list"
              onConfirm={() => {
                writeStoredDraft(null);
                setServerErrors(null);
                setShowProblems(false);
              }}
            >
              Clear list
            </ConfirmButton>
          ) : null}
        </section>

        {/* On phones this wrapper is display: contents, so the sticky Save bar's containing block is the
            whole form and Save stays above the tab bar from the first item on; inside this short column
            it could only stick once the costs section scrolled into view. */}
        <div className="flex min-w-0 flex-col gap-9 max-lg:contents">
          <section aria-labelledby="receive-order-title">
            <h2 id="receive-order-title" className="section-title mb-3">
              The order
            </h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Vendor" required error={formError("vendor")} className="sm:col-span-2">
                <Input
                  name="vendor"
                  list={vendorListId}
                  value={draft.vendor}
                  onChange={(e) => update((d) => ({ ...d, vendor: e.target.value }))}
                  maxLength={120}
                  autoComplete="off"
                  autoCapitalize="words"
                  enterKeyHint="next"
                  placeholder="e.g. Bambu Lab store"
                />
              </Field>
              <datalist id={vendorListId}>
                {vendors.map((v) => (
                  <option key={v} value={v} />
                ))}
              </datalist>
              <Field
                label="Order number"
                optional
                hint="Matches an order you already entered, so its spools are received."
                error={formError("orderNumber")}
              >
                <Input
                  name="orderNumber"
                  value={draft.orderNumber}
                  onChange={(e) => update((d) => ({ ...d, orderNumber: e.target.value }))}
                  maxLength={120}
                  autoComplete="off"
                  spellCheck={false}
                  enterKeyHint="next"
                />
              </Field>
              <Field label="Received" error={formError("receivedAt")}>
                <Input
                  type="date"
                  name="receivedAt"
                  value={draft.receivedDate}
                  max={today}
                  onChange={(e) => update((d) => ({ ...d, receivedDate: e.target.value }))}
                />
              </Field>
            </div>
          </section>

          <section aria-labelledby="receive-costs-title">
            <h2 id="receive-costs-title" className="section-title mb-3">
              Order costs
            </h2>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Shipping" optional error={formError("shippingCents")}>
                <NumberInput
                  name="shipping"
                  unit={moneyUnit}
                  value={draft.shippingText}
                  onChange={(e) => update((d) => ({ ...d, shippingText: e.target.value }))}
                  placeholder="0.00"
                />
              </Field>
              <Field label="Tax" optional error={formError("taxCents")}>
                <NumberInput
                  name="tax"
                  unit={moneyUnit}
                  value={draft.taxText}
                  onChange={(e) => update((d) => ({ ...d, taxText: e.target.value }))}
                  placeholder="0.00"
                />
              </Field>
              <Field label="Discount" optional error={formError("discountCents")}>
                <NumberInput
                  name="discount"
                  unit={moneyUnit}
                  value={draft.discountText}
                  onChange={(e) => update((d) => ({ ...d, discountText: e.target.value }))}
                  placeholder="0.00"
                />
              </Field>
              <Field label="Receipt total" optional error={formError("totalCents")}>
                <NumberInput
                  name="total"
                  unit={moneyUnit}
                  value={draft.totalText}
                  onChange={(e) => update((d) => ({ ...d, totalText: e.target.value }))}
                  placeholder={preview.computedTotalCents !== null ? (preview.computedTotalCents / 100).toFixed(2) : "0.00"}
                />
              </Field>
            </div>

            <dl className="mt-5 flex flex-col gap-1.5 text-sm" aria-label="Totals">
              <TotalRow
                label={`Spools${preview.unpricedSpoolCount > 0 ? ` (${preview.unpricedSpoolCount} unpriced)` : ""}`}
                value={formatMoney(preview.subtotalCents, currency)}
              />
              {preview.shippingCents > 0 ? <TotalRow label="Shipping" value={formatMoney(preview.shippingCents, currency)} /> : null}
              {preview.taxCents > 0 ? <TotalRow label="Tax" value={formatMoney(preview.taxCents, currency)} /> : null}
              {preview.discountCents > 0 ? (
                <TotalRow label="Discount" value={`−${formatMoney(preview.discountCents, currency)}`} />
              ) : null}
              <TotalRow
                label={preview.totalSource === "entered" ? "Total (from receipt)" : "Total"}
                value={formatMoney(preview.totalCents, currency)}
                strong
              />
            </dl>
            {preview.differenceCents !== null ? (
              <p className="field-hint" role="status">
                The receipt total is {formatMoney(Math.abs(preview.differenceCents), currency)}{" "}
                {preview.differenceCents > 0 ? "more" : "less"} than the spools and fees add up to (
                {formatMoney(preview.computedTotalCents, currency)}). Check the prices, or keep the receipt total.
              </p>
            ) : null}
          </section>

          <Field
            label="Put them on"
            optional
            hint="Shelf or dry box. Load a spool into a printer from its page."
            error={formError("locationId")}
          >
            <Select
              name="locationId"
              value={draft.locationId === null ? "" : String(draft.locationId)}
              onChange={(e) => update((d) => ({ ...d, locationId: e.target.value ? Number(e.target.value) : null }))}
            >
              <option value="">No location</option>
              {shelves.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </Select>
          </Field>

          {formLevelError ? (
            <p className="notice-error" role="alert">
              {formLevelError}
            </p>
          ) : null}

          {/* Sticky above the tab bar on phones, so Save is always one tap away once there is something to save. */}
          <div className={draft.lines.length > 0 ? "sticky-actions" : "max-lg:hidden"}>
            <button
              type="submit"
              className={cn(buttonVariants({ variant: "primary", size: "block" }), "min-h-[3.25rem] text-base")}
              disabled={saving || spoolCount === 0}
              aria-disabled={saving || spoolCount === 0 || undefined}
            >
              {saving ? "Saving…" : saveLabel}
            </button>
            {preview.totalCents !== null && spoolCount > 0 ? (
              <p className="muted mt-1.5 text-center text-xs tabular">
                {formatMoney(preview.totalCents, currency)} · {draft.vendor.trim() || "No vendor yet"}
              </p>
            ) : null}
          </div>
        </div>
      </form>

        <CatalogPickerSheet
          open={picker !== null}
          onOpenChange={(open) => {
            if (!open) setPicker(null);
          }}
          title={picker?.mode === "line" ? "Pick the product" : "Add an item"}
          description={
            pickerLine?.barcode
              ? `For code ${pickerLine.barcode.display}. It's saved with the product.`
              : "Search, or pick the brand, line and color."
          }
          initialBrandName={pickerLine?.brandGuess ?? null}
          autoFocusSearch
          onPicked={(result) => {
            if (picker) handlePicked(picker, result);
          }}
          onManual={(prefill) => {
            if (picker) openQuickAdd(picker, prefill.brandName);
          }}
        />

        <QuickProductSheet
          open={quickOpen}
          onOpenChange={setQuickOpen}
          defaultBrand={quickBrand}
          prefill={quickPrefill}
          brandNames={brandNames}
          materials={materials}
          onCreated={handleCreated}
        />
    </>
  );
}

function TotalRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3", strong && "pt-1 text-base font-semibold text-fg")}>
      <dt className={strong ? undefined : "text-fg-muted"}>{label}</dt>
      <dd className="tabular">{value}</dd>
    </div>
  );
}
