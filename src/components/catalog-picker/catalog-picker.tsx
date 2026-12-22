"use client";

import { ChevronLeft, ChevronRight, CircleAlert, Pencil, Search, X } from "lucide-react";
import { useEffect, useId, useReducer, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { Field, NumberInput } from "@/components/forms/field";
import { StudioView } from "@/components/studio/studio-view";
import { finishFromName } from "@/components/studio/scene";
import { cleanHexes, Swatch, SwatchDisc } from "@/components/swatch";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Pill } from "@/components/ui/status-pill";
import {
  catalogAvailabilityAction,
  catalogBrandsAction,
  catalogColorsAction,
  catalogLinesAction,
  catalogSearchAction,
} from "@/lib/catalog/actions";
import type {
  CatalogAvailability,
  CatalogBrandOption,
  CatalogFormat,
  CatalogLineOption,
  CatalogPick,
  CatalogSelection,
} from "@/lib/catalog/types";
import { formatGrams } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  BRAND_PAGE_SIZE,
  COLOR_FILTER_THRESHOLD,
  COLOR_PAGE_SIZE,
  SOURCE_SHORT,
  availabilityNote,
  brandCountText,
  brandMatches,
  breadcrumbs,
  catalogHasData,
  catalogSelection,
  diameterTag,
  filterPicks,
  initPickerState,
  initSearchState,
  lineCountText,
  lineLabel,
  manualPrefill,
  pageOf,
  pickKey,
  pickHexes,
  pickTitle,
  pickerReducer,
  productSelection,
  searchDelay,
  searchReducer,
  searchStatus,
  sourceNote,
  splitBrands,
  stepKey,
  weightError,
  type BrowseStep,
  type CatalogColorPick,
} from "./catalog-picker-logic";

export interface CatalogPickerProps {
  /** Opens on this brand's lines (e.g. the brand guessed from a barcode prefix). */
  initialBrandName?: string | null;
  initialQuery?: string;
  autoFocusSearch?: boolean;
  onSelect(selection: CatalogSelection, pick: CatalogPick): void;
  /** Shows "Not listed? Enter it yourself", prefilled from where the owner is in the cascade. */
  onManual?(prefill: { brandName: string | null; line: string | null; material: string | null }): void;
  /** Ask spool/refill + weight for catalog picks. Default true. */
  formatPrompt?: boolean;
  /** The caller is saving the selection: buttons are disabled and the confirm button says so. */
  busy?: boolean;
  /**
   * Leaves this product out of the results and shows the catalog color it stands for instead
   * (the product page's "Link to catalog", where picking the product itself is a dead end).
   */
  excludeProductId?: number | null;
  className?: string;
}

const FORMAT_OPTIONS: readonly { value: CatalogFormat; label: string }[] = [
  { value: "spool", label: "Spool" },
  { value: "refill", label: "Refill" },
];

/**
 * Enter in a picker input never submits a form the picker sits in (the Sheet renders in place).
 * It closes the phone keyboard instead (the Search key), so the results under it are visible.
 */
function stopEnter(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key !== "Enter") return;
  event.preventDefault();
  event.currentTarget.blur();
}

// Loaders live at module level so the cache hook below gets stable functions.
const loadBrands = () => catalogBrandsAction();
const loadLines = (brandName: string) => catalogLinesAction(brandName);
const loadColors = (key: string) => {
  const [brandName, line, material, exclude] = JSON.parse(key) as [string, string | null, string, number | null];
  return catalogColorsAction(brandName, line, material, exclude);
};
const loadAvailability = (): Promise<CatalogAvailability> => catalogAvailabilityAction();

/** Loads `key` once per picker and keeps it; a failed load can be retried. */
function useCachedLoad<T>(key: string | null, load: (key: string) => Promise<T>) {
  const [cache, setCache] = useState<ReadonlyMap<string, T>>(() => new Map());
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const hit = key !== null && cache.has(key);

  useEffect(() => {
    if (key === null || hit) return;
    let live = true;
    load(key).then(
      (data) => {
        if (live) setCache((m) => new Map(m).set(key, data));
      },
      () => {
        if (live) setFailedKey(key);
      },
    );
    return () => {
      live = false;
    };
  }, [key, hit, load, attempt]);

  return {
    data: key !== null && hit ? (cache.get(key) as T) : null,
    loading: key !== null && !hit && failedKey !== key,
    failed: key !== null && !hit && failedKey === key,
    retry: () => {
      setFailedKey(null);
      setAttempt((n) => n + 1);
    },
  };
}

/**
 * Cascade catalog picker: a search box (typeahead across the owner's products and the catalog), then
 * Brand -> Line/material -> Color. The owner's own brands, lines and products come first and are marked
 * "In your catalog". A catalog color asks Spool or Refill and the net weight before it is handed
 * back (formatPrompt). Works inside a bottom Sheet; every target is at least 44px tall.
 *
 *   <CatalogPicker autoFocusSearch onSelect={(selection, pick) => save(selection)} onManual={openForm} />
 */
export function CatalogPicker({
  initialBrandName,
  initialQuery = "",
  autoFocusSearch,
  onSelect,
  onManual,
  formatPrompt = true,
  busy = false,
  excludeProductId = null,
  className,
}: CatalogPickerProps) {
  const [state, dispatch] = useReducer(pickerReducer, initialBrandName, initPickerState);
  const [search, searchDispatch] = useReducer(searchReducer, initialQuery, initSearchState);
  const seq = useRef(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The step slides in from the side it lies on; the color that was chosen stays ringed on the way back.
  const [goingBack, setGoingBack] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const statusId = `${inputId}-status`;

  const b = state.browse;
  // Brands load only once the brand step shows: Server Actions run one at a time per page, so an
  // unneeded load would delay the first search when the picker opens on a guessed brand.
  const [brandsWanted, setBrandsWanted] = useState(b.step === "brand");
  if (b.step === "brand" && !brandsWanted) setBrandsWanted(true);
  const brands = useCachedLoad(brandsWanted ? "all" : null, loadBrands);
  const lines = useCachedLoad(b.step === "line" ? b.brandName : null, loadLines);
  const colors = useCachedLoad(
    b.step === "color" ? JSON.stringify([b.brandName, b.line, b.material, excludeProductId]) : null,
    loadColors,
  );
  // Only asked when a step comes back without catalog data (why: downloading, failed, turned off).
  const noCatalog =
    (b.step === "brand" && brands.data !== null && !catalogHasData(brands.data)) ||
    (b.step === "line" && lines.data !== null && lines.data.length === 0);
  const availability = useCachedLoad(noCatalog ? "availability" : null, loadAvailability);

  // Debounced search; a 5-digit code or a hex goes out at once. Older responses are dropped.
  const query = search.query;
  useEffect(() => {
    const q = query.trim();
    if (!q) return;
    const timer = setTimeout(() => {
      const mine = ++seq.current;
      searchDispatch({ type: "start", seq: mine });
      catalogSearchAction(q, { limit: 40, excludeProductId }).then(
        (results) => searchDispatch({ type: "done", seq: mine, query: q, results }),
        () => searchDispatch({ type: "fail", seq: mine }),
      );
    }, searchDelay(q));
    return () => clearTimeout(timer);
  }, [query, excludeProductId]);

  // Move focus to the new step's heading (not on first render: the search box may own focus).
  const currentStep = stepKey(state);
  const lastStep = useRef(currentStep);
  useEffect(() => {
    if (lastStep.current === currentStep) return;
    lastStep.current = currentStep;
    // Back from a confirm opened from search results: no step heading is shown, so the search box.
    (headingRef.current ?? inputRef.current)?.focus();
  }, [currentStep]);

  function choose(pick: CatalogPick) {
    if (busy) return;
    setGoingBack(false);
    setChosen(pickKey(pick));
    if (pick.kind === "product") onSelect(productSelection(pick), pick);
    else if (formatPrompt) dispatch({ type: "confirm", pick });
    else onSelect(catalogSelection(pick), pick);
  }

  function chooseBrand(name: string) {
    setGoingBack(false);
    searchDispatch({ type: "input", query: "" });
    dispatch({ type: "brand", brandName: name });
  }

  const status = searchStatus(search);
  const manual = onManual ? (
    <Button variant="ghost" className="w-full justify-start" disabled={busy} onClick={() => onManual(manualPrefill(state.browse))}>
      <Pencil className="size-4" aria-hidden="true" />
      Not listed? Enter it yourself
    </Button>
  ) : null;

  if (state.confirm) {
    const c = state.confirm;
    return (
      <div className={cn("catalog-slide flex flex-col gap-4", className)}>
        <CatalogPickConfirm
          headingRef={headingRef}
          pick={c.pick}
          format={c.format}
          weight={c.weight}
          busy={busy}
          onFormat={(format) => dispatch({ type: "format", format })}
          onWeight={(weight) => dispatch({ type: "weight", weight })}
          onBack={() => {
            setGoingBack(true);
            dispatch({ type: "back" });
          }}
          onConfirm={() => onSelect(catalogSelection(c.pick, c), c.pick)}
        />
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col gap-4", className)}>
      <div role="search" className="relative">
        <label htmlFor={inputId} className="sr-only">
          Search the catalog
        </label>
        <Search
          className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-fg-muted"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          id={inputId}
          type="search"
          className="input input-search pr-12 pl-10"
          placeholder="Color, line, 5-digit code or hex"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="search"
          autoFocus={autoFocusSearch}
          aria-describedby={status !== "idle" ? statusId : undefined}
          value={search.query}
          onChange={(e) => searchDispatch({ type: "input", query: e.target.value })}
          onKeyDown={(e) => {
            stopEnter(e);
            if (e.key === "Escape" && search.query) {
              // Clear the search instead of closing the sheet around the picker.
              e.preventDefault();
              e.stopPropagation();
              searchDispatch({ type: "input", query: "" });
            }
          }}
        />
        {search.query ? (
          <button
            type="button"
            className="btn btn-ghost absolute top-1/2 right-0.5 w-11 -translate-y-1/2 px-0 lg:w-9"
            aria-label="Clear search"
            onClick={() => searchDispatch({ type: "input", query: "" })}
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {status !== "idle" ? (
        <SearchResults
          statusId={statusId}
          status={status}
          query={search.query.trim()}
          results={search.results}
          brands={brandMatches(brands.data ?? [], search.query)}
          busy={busy}
          onPick={choose}
          onBrand={chooseBrand}
        />
      ) : (
        <section
          key={currentStep}
          aria-labelledby={`${inputId}-step`}
          className="catalog-slide flex flex-col gap-3"
          data-back={goingBack || undefined}
        >
          <StepNav
            state={state.browse}
            disabled={busy}
            onBack={() => {
              setGoingBack(true);
              dispatch({ type: "back" });
            }}
            onCrumb={(level) => {
              setGoingBack(true);
              dispatch({ type: "crumb", level });
            }}
          />
          <h3 id={`${inputId}-step`} ref={headingRef} tabIndex={-1} className="section-title outline-none">
            {b.step === "brand" ? "Pick a brand" : b.step === "line" ? `${b.brandName}: pick a line` : `${b.brandName} ${lineLabel(b.line, b.material)}: pick a color`}
          </h3>

          {b.step === "brand" ? (
            <BrandStep
              brands={brands.data}
              loading={brands.loading}
              failed={brands.failed}
              onRetry={brands.retry}
              disabled={busy}
              onBrand={chooseBrand}
              note={availabilityNote(availability.data)}
            />
          ) : b.step === "line" ? (
            <LineStep
              note={availabilityNote(availability.data)}
              lines={lines.data}
              loading={lines.loading}
              failed={lines.failed}
              onRetry={lines.retry}
              disabled={busy}
              onLine={(line, material) => {
                setGoingBack(false);
                dispatch({ type: "line", line, material });
              }}
            />
          ) : (
            <ColorStep
              chosen={chosen}
              colors={colors.data}
              loading={colors.loading}
              failed={colors.failed}
              onRetry={colors.retry}
              disabled={busy}
              onPick={choose}
            />
          )}
        </section>
      )}

      {manual ? <div className="border-t border-line pt-2">{manual}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

function StepNav({
  state,
  disabled,
  onBack,
  onCrumb,
}: {
  state: BrowseStep;
  disabled: boolean;
  onBack: () => void;
  onCrumb: (level: "brand" | "line") => void;
}) {
  if (state.step === "brand") return null;
  const crumbs = breadcrumbs(state);
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Button variant="ghost" size="icon" className="-ml-2 shrink-0" aria-label="Back" disabled={disabled} onClick={onBack}>
        <ChevronLeft className="size-5" aria-hidden="true" />
      </Button>
      <nav aria-label="Catalog steps" className="min-w-0">
        <ol className="flex min-w-0 flex-wrap items-center gap-x-1 text-sm">
          {crumbs.map((c, i) => (
            <li key={c.level} className="flex min-w-0 items-center gap-1">
              {i > 0 ? <ChevronRight className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" /> : null}
              {c.clickable && c.level !== "color" ? (
                <button
                  type="button"
                  className="link inline-flex min-h-11 items-center truncate lg:min-h-8"
                  disabled={disabled}
                  onClick={() => onCrumb(c.level as "brand" | "line")}
                >
                  {c.label}
                </button>
              ) : (
                <span aria-current={c.clickable ? undefined : "step"} className="truncate text-fg-2">
                  {c.label}
                </span>
              )}
            </li>
          ))}
        </ol>
      </nav>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

const rowButton = "row-main w-full cursor-pointer text-left disabled:opacity-60";

function ListSkeleton({ rows = 5, label }: { rows?: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-5 py-3">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-6 w-full" />
      ))}
    </div>
  );
}

function LoadFailed({ onRetry, what }: { onRetry: () => void; what: string }) {
  return (
    <div role="alert" className="notice-error flex-wrap">
      <CircleAlert className="size-4 shrink-0 text-danger" aria-hidden="true" />
      <span className="flex-1">Couldn&apos;t load the {what}.</span>
      <Button size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

function NoCatalogNote({ text }: { text: string }) {
  return (
    <p className="caption" role="note">
      {text}
    </p>
  );
}

function BrandStep({
  brands,
  loading,
  failed,
  onRetry,
  disabled,
  onBrand,
  note,
}: {
  brands: CatalogBrandOption[] | null;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  disabled: boolean;
  onBrand: (name: string) => void;
  note: string;
}) {
  const [showAll, setShowAll] = useState(false);
  if (failed) return <LoadFailed onRetry={onRetry} what="brands" />;
  if (loading || !brands) return <ListSkeleton label="Loading brands" />;
  const { mine, others } = splitBrands(brands);
  const page = pageOf(others, showAll ? others.length : BRAND_PAGE_SIZE);
  return (
    <div className="flex flex-col gap-4">
      {!catalogHasData(brands) ? <NoCatalogNote text={note} /> : null}
      {mine.length > 0 ? <BrandList title="Your brands" brands={mine} disabled={disabled} onBrand={onBrand} /> : null}
      {others.length > 0 ? (
        <div className="flex flex-col gap-2">
          <BrandList title={mine.length > 0 ? "More brands" : "Brands"} brands={page.visible} disabled={disabled} onBrand={onBrand} />
          {page.remaining > 0 ? (
            <Button variant="ghost" className="self-start" onClick={() => setShowAll(true)}>
              Show all {others.length} brands
            </Button>
          ) : null}
        </div>
      ) : null}
      {brands.length === 0 ? <p className="muted text-sm">No brands yet.</p> : null}
    </div>
  );
}

function BrandList({
  title,
  brands,
  disabled,
  onBrand,
}: {
  title: string;
  brands: readonly CatalogBrandOption[];
  disabled: boolean;
  onBrand: (name: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <h4 id={id} className="label text-fg-muted">
        {title}
      </h4>
      <ul aria-labelledby={id} className="rows catalog-list">
        {brands.map((b) => (
          <li key={b.name}>
            <div className="row">
              <button type="button" className={rowButton} disabled={disabled} onClick={() => onBrand(b.name)}>
                <span className="row-text">
                  <span className="row-title">{b.name}</span>
                </span>
                <span className="row-sub">{brandCountText(b)}</span>
                <ChevronRight className="row-chevron" aria-hidden="true" />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function LineStep({
  note,
  lines,
  loading,
  failed,
  onRetry,
  disabled,
  onLine,
}: {
  note: string;
  lines: CatalogLineOption[] | null;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  disabled: boolean;
  onLine: (line: string | null, material: string) => void;
}) {
  if (failed) return <LoadFailed onRetry={onRetry} what="lines" />;
  if (loading || !lines) return <ListSkeleton label="Loading lines" />;
  if (lines.length === 0) return <NoCatalogNote text={note} />;
  return (
    <ul aria-label="Lines and materials" className="rows catalog-list">
      {lines.map((l) => (
        <li key={`${l.line ?? ""}\u0000${l.material}`}>
          <div className="row">
            <button type="button" className={rowButton} disabled={disabled} onClick={() => onLine(l.line, l.material)}>
              <span className="row-text">
                <span className="row-title">{lineLabel(l.line, l.material)}</span>
              </span>
              <span className="row-sub">{lineCountText(l)}</span>
              <ChevronRight className="row-chevron" aria-hidden="true" />
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function ColorStep({
  colors,
  loading,
  failed,
  onRetry,
  disabled,
  chosen,
  onPick,
}: {
  chosen: string | null;
  colors: CatalogPick[] | null;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  disabled: boolean;
  onPick: (pick: CatalogPick) => void;
}) {
  const [filter, setFilter] = useState("");
  const [shown, setShown] = useState(COLOR_PAGE_SIZE);
  const filterId = useId();
  if (failed) return <LoadFailed onRetry={onRetry} what="colors" />;
  if (loading || !colors) return <ListSkeleton rows={6} label="Loading colors" />;
  if (colors.length === 0) {
    return <p className="caption">No colors for this line in the catalog yet.</p>;
  }
  const filtered = filterPicks(colors, filter);
  const page = pageOf(filtered, shown);
  return (
    <div className="flex flex-col gap-3">
      {colors.length > COLOR_FILTER_THRESHOLD ? (
        <div>
          <label htmlFor={filterId} className="sr-only">
            Filter these colors
          </label>
          <input
            id={filterId}
            type="search"
            className="input input-search"
            placeholder={`Filter ${colors.length} colors by name, code or hex`}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            onKeyDown={stopEnter}
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setShown(COLOR_PAGE_SIZE);
            }}
          />
        </div>
      ) : null}
      {filtered.length === 0 ? <p className="muted text-sm">No color matches “{filter.trim()}”.</p> : null}
      <ul aria-label="Colors" className="catalog-wall">
        {page.visible.map((pick) => (
          <li key={pickKey(pick)}>
            <ColorButton pick={pick} chosen={pickKey(pick) === chosen} disabled={disabled} onPick={onPick} />
          </li>
        ))}
      </ul>
      {page.remaining > 0 ? (
        <Button variant="ghost" className="self-start" onClick={() => setShown((n) => n + COLOR_PAGE_SIZE)}>
          Show {Math.min(page.remaining, COLOR_PAGE_SIZE)} more ({page.remaining} left)
        </Button>
      ) : null}
    </div>
  );
}

/** Marks shown next to a color: maker code, "In your catalog", source, diameter. */
function PickMeta({ pick, showSource = false }: { pick: CatalogPick; showSource?: boolean }) {
  const diameter = diameterTag(pick);
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {pick.makerCode ? <span className="mono text-xs text-fg-2">{pick.makerCode}</span> : null}
      {diameter ? <Pill tone="outline">{diameter}</Pill> : null}
      {pick.kind === "product" ? (
        <Pill>In your catalog</Pill>
      ) : showSource ? (
        <Pill tone={pick.source === "spoolmandb" ? "quiet" : "neutral"}>{SOURCE_SHORT[pick.source]}</Pill>
      ) : pick.source === "spoolmandb" ? (
        <Pill tone="quiet">Community</Pill>
      ) : null}
    </span>
  );
}

function pickAriaLabel(pick: CatalogPick): string {
  const parts = [pickTitle(pick), pick.colorName];
  if (pick.makerCode) parts.push(`code ${pick.makerCode}`);
  parts.push(pick.hex ? pick.hex.slice(0, 7) : "hex unknown");
  const diameter = diameterTag(pick);
  if (diameter) parts.push(diameter);
  parts.push(pick.kind === "product" ? "in your catalog" : `from ${SOURCE_SHORT[pick.source]}`);
  return parts.join(", ");
}

function ColorButton({
  pick,
  chosen,
  disabled,
  onPick,
}: {
  pick: CatalogPick;
  chosen: boolean;
  disabled: boolean;
  onPick: (pick: CatalogPick) => void;
}) {
  const hex = pickHexes(pick);
  const diameter = diameterTag(pick);
  return (
    <button
      type="button"
      aria-label={pickAriaLabel(pick)}
      data-chosen={chosen || undefined}
      disabled={disabled}
      onClick={() => onPick(pick)}
      className="catalog-chip"
    >
      <SwatchDisc name={pick.colorName} hex={hex} size="xl" />
      <span className="catalog-chip-name">{pick.colorName}</span>
      <span className="catalog-chip-fact">{cleanHexes(hex).join(" / ") || "No hex"}</span>
      {pick.makerCode || diameter ? (
        <span className="catalog-chip-fact">{[pick.makerCode, diameter].filter(Boolean).join(" · ")}</span>
      ) : null}
      {pick.kind === "product" ? (
        <span className="catalog-chip-fact font-semibold text-fg">In your catalog</span>
      ) : pick.source === "spoolmandb" ? (
        <span className="catalog-chip-fact">Community</span>
      ) : null}
    </button>
  );
}

/**
 * One color as a full-width row: brand + line on top, the swatch with its full name and hex
 * below, then code, source and weight. Stacked so the name and hex are never cut off on a phone.
 */
export function CatalogPickRow({ pick, showSource = true }: { pick: CatalogPick; showSource?: boolean }) {
  return (
    <span className="flex w-full min-w-0 flex-col gap-1">
      <span className="text-sm font-medium break-words text-fg">{pickTitle(pick)}</span>
      <Swatch name={pick.colorName} hex={pickHexes(pick)} size="sm" layout="inline" wrap className="max-w-full" />
      <span className="flex flex-wrap items-center gap-1.5">
        <PickMeta pick={pick} showSource={showSource} />
        {pick.kind === "product" ? <span className="text-xs text-fg-muted tabular">{formatGrams(pick.netWeightG)}</span> : null}
      </span>
    </span>
  );
}

function SearchResults({
  statusId,
  status,
  query,
  results,
  brands,
  busy,
  onPick,
  onBrand,
}: {
  statusId: string;
  status: "searching" | "failed" | "ready";
  query: string;
  results: CatalogPick[];
  brands: CatalogBrandOption[];
  busy: boolean;
  onPick: (pick: CatalogPick) => void;
  onBrand: (name: string) => void;
}) {
  const statusText =
    status === "failed"
      ? "Search failed. Check the connection and try again."
      : status === "searching"
        ? "Searching…"
        : results.length === 0
          ? `Nothing matches “${query}”.`
          : `${results.length}${results.length >= 40 ? "+" : ""} ${results.length === 1 ? "color" : "colors"}`;
  return (
    <section aria-label="Search results" className="flex flex-col gap-3">
      <p id={statusId} role="status" className={cn("text-sm", status === "failed" ? "text-danger" : "muted")}>
        {statusText}
      </p>
      {brands.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <h4 className="label text-fg-muted">Brands</h4>
          <ul aria-label="Matching brands" className="chip-row">
            {brands.map((b) => (
              <li key={b.name}>
                <button type="button" className="chip" disabled={busy} onClick={() => onBrand(b.name)}>
                  {b.name}
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {results.length > 0 ? (
        <ul
          aria-label="Matching colors"
          className={cn("rows", status === "searching" && "opacity-70")}
        >
          {results.map((pick) => (
            <li key={pickKey(pick)}>
              <div className="row">
                <button type="button" className={rowButton} aria-label={pickAriaLabel(pick)} disabled={busy} onClick={() => onPick(pick)}>
                  <CatalogPickRow pick={pick} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Spool / refill confirm
// ---------------------------------------------------------------------------

/**
 * Confirms a catalog color before it becomes a product: swatch, provenance, Spool/Refill (Spool by
 * default) and net weight. Also used by the product typeahead when a catalog row is chosen there.
 */
export function CatalogPickConfirm({
  pick,
  format,
  weight,
  busy = false,
  error,
  onFormat,
  onWeight,
  onConfirm,
  onBack,
  confirmLabel = "Use this color",
  headingRef,
}: {
  pick: CatalogColorPick;
  format: CatalogFormat;
  weight: string;
  busy?: boolean;
  /** Error from saving (shown above the button). */
  error?: string | null;
  onFormat: (format: CatalogFormat) => void;
  onWeight: (weight: string) => void;
  onConfirm: () => void;
  onBack?: () => void;
  confirmLabel?: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const [touched, setTouched] = useState(false);
  const formatName = useId();
  const weightProblem = weightError(weight);
  const diameter = diameterTag(pick);
  function submit() {
    setTouched(true);
    if (!weightProblem && !busy) onConfirm();
  }
  return (
    <section aria-labelledby={`${formatName}-h`} className="flex flex-col gap-4">
      {onBack ? (
        <Button variant="ghost" className="-ml-2 self-start" disabled={busy} onClick={onBack}>
          <ChevronLeft className="size-4" aria-hidden="true" />
          Back
        </Button>
      ) : null}
      <h3 id={`${formatName}-h`} ref={headingRef} tabIndex={-1} className="section-title outline-none">
        Spool or refill?
      </h3>
      <div className="catalog-preview">
        <StudioView
          scene={{
            kind: "spool",
            hexes: cleanHexes(pickHexes(pick)),
            finish: finishFromName(pick.line, pick.material),
            fill: 1,
            bare: format === "refill",
            zoom: 3.4,
          }}
          turn="drag"
          className="catalog-preview-spool"
        />
        <div className="flex min-w-0 flex-col gap-1.5">
          <Swatch name={pick.colorName} hex={pickHexes(pick)} size="md" wrap className="max-w-full" />
          <p className="text-sm font-semibold break-words text-fg">
            {pickTitle(pick)}
            {diameter ? <span className="font-normal text-fg-muted"> · {diameter}</span> : null}
          </p>
          {pick.makerCode ? <span className="caption">{pick.makerCode}</span> : null}
        </div>
      </div>
      <p className="caption -mt-2">{sourceNote(pick.source)}</p>
      {/* A div, not a form: the picker may render inside another form (the Sheet renders in place). */}
      <div className="flex flex-col gap-4">
        <Field label="Packaging">
          <SegmentedControl name={formatName} options={FORMAT_OPTIONS} value={format} onChange={onFormat} disabled={busy} />
        </Field>
        <Field label="Net weight" error={touched ? (weightProblem ?? undefined) : undefined} hint="Filament only, as printed on the box.">
          <NumberInput
            unit="g"
            inputMode="decimal"
            value={weight}
            disabled={busy}
            enterKeyHint="done"
            onChange={(e) => onWeight(e.target.value)}
            onBlur={() => setTouched(true)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              submit();
            }}
          />
        </Field>
        {error ? (
          <p role="alert" className="notice-error">
            <CircleAlert className="size-4 shrink-0 text-danger" aria-hidden="true" />
            <span>{error}</span>
          </p>
        ) : null}
        <Button variant="primary" size="block" disabled={busy} aria-disabled={busy || undefined} onClick={submit}>
          {busy ? "Adding…" : confirmLabel}
        </Button>
      </div>
    </section>
  );
}
