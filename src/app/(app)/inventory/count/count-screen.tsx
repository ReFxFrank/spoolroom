"use client";

import { Check, Plus, Undo2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition, type FormEvent } from "react";
import { Field, Select } from "@/components/forms/field";
import { ProductPicker } from "@/components/forms/product-picker";
import { ProductThumb } from "@/components/pictures/product-thumb";
import { Swatch } from "@/components/swatch";
import type { PictureRef } from "@/lib/pictures/types";
import { buttonVariants } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented";
import { StatusPill } from "@/components/ui/status-pill";
import { QuantityStepper } from "@/components/ui/stepper";
import { useToast } from "@/components/ui/toast";
import { pickerSwatchHex, type ProductPickerItem } from "@/lib/inventory/product-search";
import { FILL_LABEL, FILL_LEVELS, type FillLevel } from "@/lib/inventory/weights";
import { cn } from "@/lib/utils";
import { useOfflineState, useOfflineWrite } from "@/components/offline/offline-provider";
import { discardEntry, isQueued } from "@/lib/offline/engine";
import { undoCountedSpools } from "./actions";
import {
  canUndo,
  codeRange,
  mergeRecentProductIds,
  sessionSpoolCount,
  type CountEntry,
} from "./count-logic";
import { QuickProductSheet } from "./quick-product-sheet";
import { updateSessionEntries, useSessionEntries, writeSessionEntries } from "./session-store";

export type CountLocation = { id: number; label: string; inPrinter: boolean };

type CountScreenProps = {
  items: ProductPickerItem[];
  recentProductIds: number[];
  locations: CountLocation[];
  stickyLocationId: number | null;
  brandNames: string[];
  materials: string[];
  initialProductId: number | null;
  /** Pictures by product id (own or official), one query for all products; none = the drawing. */
  pictures: Record<number, PictureRef>;
};

const FILL_OPTIONS = FILL_LEVELS.map((f) => ({ value: f, label: FILL_LABEL[f] }));
const LAST_BRAND_KEY = "spoolroom.count-last-brand";

/**
 * Starting inventory mode. A typical spool is 2 taps (recent chip, Add) or 3 taps plus a few
 * letters (search field, type, pick, Add); a repeat of the same product is 1 tap (Add).
 * Desktop / keyboard wedge: type, Enter picks the top match, Enter again adds.
 */
export function CountScreen({
  items: initialItems,
  recentProductIds,
  locations,
  stickyLocationId,
  brandNames,
  materials,
  initialProductId,
  pictures,
}: CountScreenProps) {
  const { toast } = useToast();
  const [items, setItems] = useState(initialItems);
  const [productId, setProductId] = useState<number | null>(initialProductId);
  // Bumped to remount the picker (clears any half-typed query) when a chip or quick add picks.
  const [pickerKey, setPickerKey] = useState(0);
  const [quantity, setQuantity] = useState(1);
  const [fill, setFill] = useState<FillLevel>("full");
  const [locationId, setLocationId] = useState<number | null>(stickyLocationId);
  const lastShelfRef = useRef<number | null>(stickyLocationId);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetBrand, setSheetBrand] = useState("");
  const [pending, startTransition] = useTransition();
  const [undoing, startUndo] = useTransition();
  const entries = useSessionEntries();
  const save = useOfflineWrite();
  // Re-render when a queued add syncs ("Waiting to sync" -> "Synced").
  const offline = useOfflineState();
  const queuedKeys = new Set(offline.entries.map((e) => e.key));
  const [now, refreshNow] = useNow(30_000);

  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const selected = productId === null ? null : (byId.get(productId) ?? null);
  const location = locationId === null ? null : (locations.find((l) => l.id === locationId) ?? null);

  const recent = useMemo(() => {
    const ids = mergeRecentProductIds(
      entries.map((e) => e.productId),
      recentProductIds,
    );
    return ids.map((id) => byId.get(id)).filter((i): i is ProductPickerItem => i !== undefined);
  }, [entries, recentProductIds, byId]);

  // Newest chips are prepended; scroll-snap would otherwise keep the old chip in view and push
  // the newest (most likely next pick) off the left edge on phones.
  const recentRowRef = useRef<HTMLDivElement>(null);
  const recentKey = recent.map((item) => item.id).join(",");
  useLayoutEffect(() => {
    if (recentRowRef.current) recentRowRef.current.scrollLeft = 0;
  }, [recentKey]);

  const shelves = locations.filter((l) => !l.inPrinter);
  const slots = locations.filter((l) => l.inPrinter);
  const total = sessionSpoolCount(entries);
  const newest = entries[0] ?? null;

  function pick(id: number) {
    setProductId(id);
    setPickerKey((k) => k + 1);
    setError(null);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (productId === null) {
      setError({ message: "Pick a product first.", field: "productId" });
      return;
    }
    setError(null);
    const input = { productId, quantity, fill, locationId };
    const product = selected;
    startTransition(async () => {
      // Through the offline write queue (Phase 7): counting in the garage with no signal works; the
      // spools get their codes when the add syncs.
      const what = product ? `${product.brandName} ${product.label}` : "spools";
      const result = await save("count.add", input, `Count ${quantity > 1 ? `${quantity} × ` : ""}${what}`);
      if (!result.ok) {
        const field = result.fieldErrors ? Object.keys(result.fieldErrors)[0] : undefined;
        setError({ message: result.message, field });
        toast(result.message, { tone: "error" });
        return;
      }
      if (result.queued) {
        const entry: CountEntry = {
          key: `q:${result.key}`,
          spoolIds: [],
          codes: [],
          productId: input.productId,
          shortLabel: product?.label ?? "",
          brandName: "",
          colorName: product?.colorName ?? "",
          storeHex: product?.storeHex ?? null,
          colorHexes: product?.colorHexes ?? [],
          fill: input.fill,
          status: location?.inPrinter ? "loaded" : input.fill === "full" ? "sealed" : "open",
          locationLabel: location?.label ?? null,
          createdAt: Date.now(),
          queuedKey: result.key,
          queuedQuantity: input.quantity,
        };
        updateSessionEntries((current) => [entry, ...current]);
        refreshNow();
        toast(result.message, { tone: "info" });
      } else {
        const added = result.data?.entry as CountEntry | undefined;
        if (added) updateSessionEntries((current) => [added, ...current]);
        refreshNow();
        toast(result.message);
      }
      // Product stays selected for repeats; quantity and fill go back to the common case.
      setQuantity(1);
      setFill("full");
      if (location?.inPrinter) setLocationId(lastShelfRef.current);
      // Keyboard flow: the search text is selected so typing the next product replaces it.
      const active = document.activeElement;
      if (active instanceof HTMLInputElement && active.getAttribute("role") === "combobox") active.select();
    });
  }

  function handleUndo(entry: CountEntry) {
    startUndo(async () => {
      if (entry.queuedKey) {
        // Not synced yet: dropping it from the queue is the undo. Already synced: it needs a reload
        // (the codes are only known on the server now).
        if (!isQueued(entry.queuedKey)) {
          toast("That add has synced since. Open Inventory to undo it there.", { tone: "info" });
          return;
        }
        await discardEntry(entry.queuedKey);
        updateSessionEntries((current) => current.filter((e) => e.key !== entry.key));
        refreshNow();
        toast("Removed the add that was waiting to sync", { tone: "info" });
        return;
      }
      const result = await undoCountedSpools(entry.spoolIds);
      if (!result.ok) {
        toast(result.message, { tone: "error" });
        return;
      }
      updateSessionEntries((current) => current.filter((e) => e.key !== entry.key));
      refreshNow();
      toast(`Removed ${codeRange(result.codes)}`, { tone: "info" });
    });
  }

  function openQuickAdd() {
    let brand = selected?.brandName ?? "";
    if (!brand) {
      try {
        brand = window.localStorage.getItem(LAST_BRAND_KEY) ?? "";
      } catch {
        brand = "";
      }
    }
    setSheetBrand(brand);
    setSheetOpen(true);
  }

  function handleCreated(item: ProductPickerItem) {
    setItems((list) => [...list, item]);
    pick(item.id);
    setSheetOpen(false);
    try {
      window.localStorage.setItem(LAST_BRAND_KEY, item.brandName);
    } catch {
      // ignore: only a convenience default
    }
    toast(`Added product ${item.label}`);
  }

  const addLabel = quantity > 1 ? `Add ${quantity} spools` : "Add spool";

  return (
    // grid-cols-[minmax(0,1fr)] on phones: an implicit auto column would grow to the min-content
    // width of the nowrap Recent chip row and push the whole page wider than the screen.
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,28rem)_minmax(0,1fr)] lg:items-start lg:gap-8">
      <form onSubmit={handleSubmit} className="flex min-w-0 flex-col gap-4" aria-label="Count a spool" noValidate>
        {recent.length > 0 ? (
          <div className="min-w-0">
            <p className="label" id="count-recent-label">
              Recent
            </p>
            <div ref={recentRowRef} role="group" aria-labelledby="count-recent-label" className="chip-row -mx-0.5">
              {recent.map((item) => {
                const isSelected = item.id === productId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={cn("chip max-w-[18rem] gap-2 pl-2.5", isSelected && "border-fg text-fg")}
                    aria-pressed={isSelected}
                    onClick={() => pick(item.id)}
                  >
                    {isSelected ? <Check className="size-3.5 shrink-0" aria-hidden="true" /> : null}
                    <span className="shrink-0">{item.line?.trim() || item.material}</span>
                    <Swatch name={item.colorName} hex={pickerSwatchHex(item)} size="xs" layout="inline" />
                    <span className="sr-only">, {item.brandName}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        <Field label="Product" error={error?.field === "productId" ? error.message : undefined}>
          <ProductPicker
            key={pickerKey}
            items={items}
            name="productId"
            value={productId}
            onSelect={(item) => {
              setProductId(item?.id ?? null);
              if (item) setError(null);
            }}
            onAddNew={openQuickAdd}
            placeholder="Search brand, line, color or code"
          />
        </Field>
        {items.length === 0 ? (
          <p className="muted -mt-2 text-sm">
            No products yet.{" "}
            <button type="button" className="link min-h-11 lg:min-h-0" onClick={openQuickAdd}>
              Add your first product
            </button>{" "}
            with just brand, material, color and weight.
          </p>
        ) : (
          <button
            type="button"
            className="link -mt-2 inline-flex min-h-11 items-center gap-1 self-start text-sm lg:min-h-0"
            onClick={openQuickAdd}
          >
            <Plus className="size-4" aria-hidden="true" />
            Not in the list? Add a new product
          </button>
        )}

        <div className="grid gap-4 min-[400px]:grid-cols-[auto_minmax(0,1fr)] min-[400px]:gap-3">
          <Field label="How many" error={error?.field === "quantity" ? error.message : undefined}>
            <QuantityStepper name="quantity" value={quantity} onChange={setQuantity} min={1} max={100} />
          </Field>
          <Field label="How full" error={error?.field === "fill" ? error.message : undefined}>
            <SegmentedControl name="fill" options={FILL_OPTIONS} value={fill} onChange={setFill} />
          </Field>
        </div>

        <Field
          label="Location"
          optional
          hint={location?.inPrinter ? "In a printer slot, so it's marked loaded." : "Stays set for the next spools."}
          error={error?.field === "locationId" ? error.message : undefined}
        >
          <Select
            name="locationId"
            value={locationId === null ? "" : String(locationId)}
            onChange={(e) => {
              const id = e.target.value ? Number(e.target.value) : null;
              setLocationId(id);
              const loc = locations.find((l) => l.id === id);
              if (!loc?.inPrinter) lastShelfRef.current = id;
              if (error?.field === "locationId") setError(null);
            }}
          >
            <option value="">No location</option>
            {shelves.length > 0 ? (
              <optgroup label="Storage">
                {shelves.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {slots.length > 0 ? (
              <optgroup label="Printer slots">
                {slots.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </Select>
        </Field>

        {error && !["productId", "quantity", "fill", "locationId"].includes(error.field ?? "") ? (
          <p className="notice-error" role="alert">
            {error.message}
          </p>
        ) : null}

        {/* Sticky above the tab bar on phones so Add is always one tap away. */}
        <div className="sticky-actions">
          <button
            type="submit"
            className={cn(buttonVariants({ variant: "primary", size: "block" }), "min-h-12 text-base")}
            disabled={pending}
            aria-disabled={pending || undefined}
          >
            {pending ? "Adding…" : addLabel}
          </button>
        </div>
      </form>

      <section aria-labelledby="count-session-title" className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="count-session-title" className="section-title">
            This session
          </h2>
          <p className="muted text-sm tabular" aria-live="polite">
            {total === 0 ? "Nothing added yet" : `${total} ${total === 1 ? "spool" : "spools"} added`}
          </p>
        </div>

        {entries.length === 0 ? (
          <p className="surface muted p-4 text-sm leading-relaxed">
            Spools you add show here, newest first. Undo the last one if you picked the wrong product.
          </p>
        ) : (
          <ol className="surface divide-y divide-line overflow-hidden">
            {entries.map((entry) => {
              const undoable = entry === newest && canUndo(entry, now);
              return (
                <li key={entry.key} className="flex items-center gap-3 px-4 py-3">
                  <ProductThumb product={entry} picture={pictures[entry.productId]} />
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      {entry.codes.length > 0 ? (
                        <Link
                          href={`/inventory/${entry.codes[0]}`}
                          className="mono text-xs text-fg-2 underline-offset-2 hover:underline"
                        >
                          {codeRange(entry.codes)}
                        </Link>
                      ) : (
                        <span className="text-xs text-fg-muted">{offline.ready && entry.queuedKey && !queuedKeys.has(entry.queuedKey) ? "Synced" : "Waiting to sync"}</span>
                      )}
                      <span className="truncate text-sm font-medium text-fg">
                        {entry.brandName} {entry.shortLabel}
                      </span>
                    </div>
                    <Swatch
                      name={entry.colorName}
                      hex={pickerSwatchHex({ storeHex: entry.storeHex, colorHexes: entry.colorHexes })}
                      size="xs"
                      layout="inline"
                    />
                    <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                      <StatusPill status={entry.status} />
                      {(entry.queuedQuantity ?? entry.codes.length) > 1 ? (
                        <span className="tabular">× {entry.queuedQuantity ?? entry.codes.length}</span>
                      ) : null}
                      {entry.fill !== "full" ? <span>{FILL_LABEL[entry.fill]} full</span> : null}
                      {entry.locationLabel ? <span className="truncate">{entry.locationLabel}</span> : null}
                    </div>
                  </div>
                  {undoable ? (
                    <button
                      type="button"
                      className={buttonVariants({ variant: "ghost", size: "sm" })}
                      onClick={() => handleUndo(entry)}
                      disabled={undoing}
                    >
                      <Undo2 className="size-4" aria-hidden="true" />
                      {undoing ? "Undoing…" : "Undo"}
                      <span className="sr-only"> {entry.codes.length > 0 ? codeRange(entry.codes) : entry.shortLabel}</span>
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}

        {entries.length > 0 ? (
          <div className="flex flex-wrap items-center gap-3">
            <Link href="/inventory" className={buttonVariants({ variant: "secondary" })}>
              <Check className="size-4" aria-hidden="true" />
              Done, view inventory
            </Link>
            <button
              type="button"
              className={buttonVariants({ variant: "ghost", size: "sm" })}
              onClick={() => writeSessionEntries([])}
            >
              Clear this list
            </button>
          </div>
        ) : null}
        {entries.length > 0 ? (
          <p className="muted text-xs">Clearing the list keeps the spools; it only starts a fresh count.</p>
        ) : null}
      </section>

      <QuickProductSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        defaultBrand={sheetBrand}
        brandNames={brandNames}
        materials={materials}
        onCreated={handleCreated}
      />
    </div>
  );
}

/** Current time, refreshed every `intervalMs` and on demand (drives the Undo window). */
function useNow(intervalMs: number): [number, () => void] {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return [now, () => setNow(Date.now())];
}
