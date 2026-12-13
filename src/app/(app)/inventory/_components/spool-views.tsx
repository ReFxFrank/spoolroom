// Spool list renderings: phone cards, the desktop table and the grouped-by-product list.
import { ChevronDown } from "lucide-react";
import type { CSSProperties } from "react";
import { Swatch, normalizeHex, swatchBackground } from "@/components/swatch";
import { RowLink, SortHeader, TBody, TCell, TH, THead, TRow, Table } from "@/components/ui/data-table";
import { RemainingGauge } from "@/components/ui/gauge";
import { STATUS_LABEL, StatusPill } from "@/components/ui/status-pill";
import { SPOOL_STATUSES } from "@/db/schema/inventory";
import { formatDate, formatGrams } from "@/lib/format";
import type { SpoolListItem } from "@/lib/inventory/queries";
import type { SpoolSort } from "@/lib/inventory/schemas";
import { cn } from "@/lib/utils";
import { ItemPicture } from "@/components/pictures/item-picture";
import { SpoolCardBody } from "@/components/spool-card";
import { filamentDrawing } from "@/components/pictures/specs";
import type { PictureRef } from "@/lib/pictures/types";
import { DryingFlag, type DryingFlagContext } from "@/components/drying/drying-flag";

/** Cached pictures by product id (own or official); a product without one shows its drawing. */
export type ProductPictureMap = ReadonlyMap<number, PictureRef>;

function SpoolPicture({ spool, pictures, size }: { spool: SpoolListItem; pictures?: ProductPictureMap; size: "xs" | "sm" }) {
  return (
    <ItemPicture
      picture={pictures?.get(spool.productId)}
      drawing={filamentDrawing(spool)}
      alt={`${productTitle(spool)} ${spool.colorName}`}
      size={size}
      // The row's own text names the product and color right beside it.
      decorative
    />
  );
}
import { hrefWith, remainingSortParam, type SearchParamsRecord } from "../_lib/filter-links";
import { groupByProduct, materialSuffix, productTitle, swatchHex } from "../_lib/group";
import { GroupCheckbox, GroupCheckboxSpace, HeaderCheckbox, RowCheckbox, SelectableItem } from "./selection";

export function spoolHref(code: string): string {
  return `/inventory/${encodeURIComponent(code)}`;
}

/** Checkbox label: "Select S-0026 Mandarin Orange". */
function selectLabel(spool: SpoolListItem): string {
  return `Select ${spool.code} ${spool.colorName}`;
}

/** Selected cards and rows: a hot-end outline and soft fill, the checkbox says the rest. */
const SELECTED = "data-[selected=true]:border-hotend data-[selected=true]:bg-hotend-soft";

/** Product line for a spool row: "Bambu Lab PLA Basic" plus the material when the line doesn't name it. */
function ProductLine({ spool, className, title }: { spool: SpoolListItem; className?: string; title?: boolean }) {
  const suffix = materialSuffix(spool);
  return (
    <span className={cn("truncate", className)} title={title ? `${productTitle(spool)}${suffix ? ` · ${suffix}` : ""}` : undefined}>
      {productTitle(spool)}
      {suffix ? <span className="text-fg-muted"> · {suffix}</span> : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Phone / tablet: cards
// ---------------------------------------------------------------------------

export function SpoolCardList({
  spools,
  pictures,
  drying,
}: {
  spools: readonly SpoolListItem[];
  pictures?: ProductPictureMap;
  /** Running sessions and thresholds, for the drying line on each card. */
  drying?: DryingFlagContext;
}) {
  return (
    <ul className={"grid grid-cols-1 gap-2 md:grid-cols-2"} aria-label="Spools">
      {spools.map((s) => (
        // Off-screen cards skip layout and paint until scrolled near (500+ spools on a phone).
        <li key={s.id} className="cv-auto-card">
          <SpoolCard spool={s} pictures={pictures} drying={drying} />
        </li>
      ))}
    </ul>
  );
}

function SpoolCard({ spool, pictures, drying }: { spool: SpoolListItem; pictures?: ProductPictureMap; drying?: DryingFlagContext }) {
  return (
    <SelectableItem
      id={spool.id}
      href={spoolHref(spool.code)}
      label={selectLabel(spool)}
      className={cn("surface h-full", SELECTED)}
      linkClassName="flex min-h-11 rounded-[inherit] p-3 transition-colors active:bg-press"
    >
      <SpoolCardBody
        spool={spool}
        picture={pictures?.get(spool.productId)}
        className="w-full"
        flag={drying ? <DryingFlag spool={spool} ctx={drying} /> : null}
      />
    </SelectableItem>
  );
}

// ---------------------------------------------------------------------------
// Desktop (any window width): dense sortable table. Windows narrower than 1280 px hide Location and Added with CSS
// instead of rendering a second card list (Phase 7 performance: one layout per device).
// ---------------------------------------------------------------------------

export function SpoolTable({
  spools,
  params,
  sort,
  pictures,
  drying,
}: {
  spools: readonly SpoolListItem[];
  params: SearchParamsRecord;
  sort: SpoolSort;
  pictures?: ProductPictureMap;
  drying?: DryingFlagContext;
}) {
  const remainingActive = sort === "remaining_asc" || sort === "remaining_desc";
  return (
    <div>
      <Table aria-label="Spools" className="table-fixed [&_td]:px-2 [&_th]:px-2 [&_td:first-child]:pl-3 [&_th:first-child]:pl-3 [&_td:last-child]:pr-3 [&_th:last-child]:pr-3">
        <THead>
          <TRow>
            <TH className="w-10 !pr-0">
              <HeaderCheckbox />
            </TH>
            <SortHeader className="w-48" label="Color" href={hrefWith(params, { sort: "color" })} active={sort === "color"} />
            <TH>Product</TH>
            <SortHeader className="w-20" label="Spool" href={hrefWith(params, { sort: "code" })} active={sort === "code"} />
            <TH className="w-[6.5rem]">Status</TH>
            <SortHeader
              className="w-40"
              label="Remaining"
              href={hrefWith(params, { sort: remainingSortParam(sort) })}
              active={remainingActive}
              direction={sort === "remaining_desc" ? "desc" : "asc"}
            />
            <TH className="w-32 max-xl:hidden">Location</TH>
            <SortHeader
              className="w-[6.5rem] max-xl:hidden"
              label="Added"
              href={hrefWith(params, { sort: null })}
              active={sort === "recent"}
              direction="desc"
              numeric
            />
          </TRow>
        </THead>
        <TBody>
          {spools.map((s) => (
            <TRow key={s.id} interactive>
              <TCell className="!pr-0">
                <RowCheckbox id={s.id} label={selectLabel(s)} />
              </TCell>
              <TCell>
                <span className="flex min-w-0 items-center gap-2">
                  <SpoolPicture spool={s} pictures={pictures} size="xs" />
                  <Swatch name={s.colorName} hex={swatchHex(s)} size="sm" />
                </span>
              </TCell>
              <TCell>
                <ProductLine spool={s} className="block text-fg-2" title />
              </TCell>
              <TCell>
                <RowLink href={spoolHref(s.code)} className="mono text-fg">
                  {s.code}
                </RowLink>
              </TCell>
              <TCell>
                <span className="flex flex-col items-start gap-1">
                  <StatusPill status={s.status} />
                  <DryingFlag spool={s} ctx={drying} />
                </span>
              </TCell>
              <TCell className="whitespace-nowrap">
                <RemainingGauge remainingG={s.remainingG} initialNetG={s.initialNetG} size="sm" />
              </TCell>
              <TCell className="max-xl:hidden">
                <span className="block truncate text-fg-2" title={s.locationLabel ?? undefined}>{s.locationLabel ?? <span className="text-fg-muted">—</span>}</span>
              </TCell>
              <TCell numeric className="whitespace-nowrap text-fg-muted max-xl:hidden">
                {formatDate(s.createdAt)}
              </TCell>
            </TRow>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Grouped by product
// ---------------------------------------------------------------------------

export function GroupedSpoolList({ spools, pictures }: { spools: readonly SpoolListItem[]; pictures?: ProductPictureMap }) {
  const groups = groupByProduct(spools);
  return (
    <ul className="flex flex-col gap-2" aria-label="Spools grouped by product">
      {groups.map((g) => {
        const p = g.sample;
        const suffix = materialSuffix(p);
        return (
          <li key={g.productId} className="surface relative">
            <GroupCheckbox
              ids={g.spools.map((s) => s.id)}
              label={`Select all ${g.spools.length} ${productTitle(p)} ${p.colorName}`}
            />
            <details className="group">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-[inherit] p-3 [&::-webkit-details-marker]:hidden">
                <GroupCheckboxSpace className="flex min-w-0 flex-1 flex-col gap-1.5 md:flex-row md:items-center md:gap-4">
                  <span className="flex min-w-0 items-center gap-2.5 md:w-64 md:shrink-0">
                    <SpoolPicture spool={p} pictures={pictures} size="sm" />
                    <Swatch name={p.colorName} hex={swatchHex(p)} size="md" />
                  </span>
                  <span className="min-w-0 text-sm text-fg-2">
                    <span className="truncate">{productTitle(p)}</span>
                    {suffix ? <span className="text-fg-muted"> · {suffix}</span> : null}
                    <span className="ml-1.5 font-semibold text-fg tabular">× {g.spools.length}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted md:ml-auto">
                    <span className="tabular">{formatGrams(g.remainingG)} left</span>
                    <span>
                      {SPOOL_STATUSES.filter((st) => g.statusCounts[st])
                        .map((st) => `${g.statusCounts[st]} ${STATUS_LABEL[st].toLowerCase()}`)
                        .join(" · ")}
                    </span>
                  </span>
                </GroupCheckboxSpace>
                <ChevronDown
                  className="size-5 shrink-0 text-fg-muted transition-transform group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>
              <ul className="border-t border-line">
                {g.spools.map((s) => (
                  <li key={s.id} className="border-b border-line last:border-b-0">
                    <SelectableItem
                      id={s.id}
                      href={spoolHref(s.code)}
                      label={selectLabel(s)}
                      alwaysOnDesktop
                      className="data-[selected=true]:bg-hotend-soft"
                      linkClassName="grid min-h-11 grid-cols-[auto_auto_1fr] items-center gap-x-3 gap-y-1.5 px-3 py-2.5 hover:bg-hover active:bg-press md:grid-cols-[5rem_6.5rem_minmax(0,16rem)_1fr]"
                    >
                      <span className="mono text-sm text-fg">{s.code}</span>
                      <StatusPill status={s.status} className="justify-self-start" />
                      <RemainingGauge
                        remainingG={s.remainingG}
                        initialNetG={s.initialNetG}
                        size="sm"
                        className="col-span-3 md:col-span-1"
                      />
                      <span className="col-span-3 truncate text-xs text-fg-muted md:col-span-1">
                        {s.locationLabel ?? "No location"}
                      </span>
                    </SelectableItem>
                  </li>
                ))}
              </ul>
            </details>
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Color family chip dot
// ---------------------------------------------------------------------------

/**
 * Tiny disc for a color-family filter chip, painted with the hex of a real spool in that family
 * (never an invented color). Decorative: the chip's text names the family.
 */
export function FamilyDot({ hex }: { hex: string | readonly string[] | null }) {
  const raw = hex == null ? [] : typeof hex === "string" ? [hex] : hex;
  const hexes = raw.map(normalizeHex).filter((h): h is string => h !== null);
  const style: CSSProperties = hexes.length
    ? { background: swatchBackground(hexes) }
    : { background: "repeating-linear-gradient(45deg, var(--swatch-unknown-a) 0 3px, var(--swatch-unknown-b) 3px 6px)" };
  return <span aria-hidden="true" className="swatch size-3.5 shrink-0" style={style} />;
}
