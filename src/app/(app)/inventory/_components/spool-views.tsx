// The spools themselves: on boards (phones, the shelf view, grouped by product) and in the table.
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { DryingProgress } from "@/components/drying/drying-progress";
import type { DryingFlagContext } from "@/components/drying/drying-flag";
import { GlideList } from "@/components/motion/glide-list";
import { ItemPicture } from "@/components/pictures/item-picture";
import { filamentDrawing } from "@/components/pictures/specs";
import { Rack, SpoolStand } from "@/components/spools/stand";
import { SwatchHex, cleanHexes, swatchBackground } from "@/components/swatch";
import { RowLink, SortHeader, TCell, TH, THead, TRow, Table } from "@/components/ui/data-table";
import { RemainingGauge } from "@/components/ui/gauge";
import { Section } from "@/components/ui/section";
import { STATUS_LABEL } from "@/components/ui/status-pill";
import { SPOOL_STATUSES } from "@/db/schema/inventory";
import { openTooLong, openTooLongText, type OpenTooLong } from "@/lib/drying/logic";
import { formatDate, formatGrams } from "@/lib/format";
import type { SpoolListItem } from "@/lib/inventory/queries";
import { isLowSpool, type SpoolSort } from "@/lib/inventory/schemas";
import type { PictureRef } from "@/lib/pictures/types";
import { hrefWith, remainingSortParam, type SearchParamsRecord } from "../_lib/filter-links";
import { groupByProduct, materialSuffix, productTitle, swatchHex } from "../_lib/group";
import { GroupCheckbox, HeaderCheckbox, RowCheckbox, SelectableStand } from "./selection";
import { SpoolRow } from "./spool-desk";

/** Cached pictures by product id (own or official); a product without one shows its drawing. */
export type ProductPictureMap = ReadonlyMap<number, PictureRef>;

interface ViewProps {
  spools: readonly SpoolListItem[];
  pictures?: ProductPictureMap;
  /** Running sessions and thresholds, for the drying line of each spool. */
  drying?: DryingFlagContext;
}

export function spoolHref(code: string): string {
  return `/inventory/${encodeURIComponent(code)}`;
}

/** "Basement P2S, slot 2": the number stays with its word. */
export function placeText(place: string): string {
  return place.replace(/slot (?=\d+$)/, "slot\u00a0");
}

/** Check box label: "Select S-0026 Mandarin Orange". */
function selectLabel(spool: SpoolListItem): string {
  return `Select ${spool.code} ${spool.colorName}`;
}

/** "Open 34 days", or just "34 days" where the status stands above it. */
function sinceText(flag: OpenTooLong, underStatus: boolean): string {
  const days = `${flag.days} ${flag.days === 1 ? "day" : "days"}`;
  if (flag.from === "dried") return `Dried ${days} ago`;
  if (flag.from === "added") return `Added ${days} ago`;
  return underStatus ? days : `Open ${days}`;
}

/** What the picture can't show: a running drying session, else that it has been open for too long. */
function SpoolNote({ spool, ctx, underStatus = false }: { spool: SpoolListItem; ctx: DryingFlagContext | undefined; underStatus?: boolean }) {
  if (!ctx) return null;
  const running = ctx.running.get(spool.id);
  if (running) {
    return (
      <span className="inventory-note">
        <DryingProgress startedAt={running.startedAt} plannedMinutes={running.plannedMinutes} serverNow={ctx.now} />
      </span>
    );
  }
  const flag = openTooLong(spool, ctx.openDays, ctx.now);
  if (!flag) return null;
  return (
    <span className="inventory-note" data-hot="" title={openTooLongText(flag)}>
      <span data-testid="open-too-long">{sinceText(flag, underStatus)}</span>
      {flag.from === "dried" ? null : <span className="sr-only">, not dried</span>}
    </span>
  );
}

// ---------------------------------------------------------------------------
// On boards
// ---------------------------------------------------------------------------

export function SpoolRack({ spools, pictures, drying, label = "Spools" }: ViewProps & { label?: string }) {
  return (
    <Rack aria-label={label}>
      {spools.map((s) => (
        <li key={s.id}>
          <SelectableStand id={s.id} href={spoolHref(s.code)} label={selectLabel(s)}>
            <SpoolStand
              spool={s}
              picture={pictures?.get(s.productId)}
              turn="rack"
              facts={
                <>
                  <span className="stand-grams">
                    <span className="inventory-grams" data-hot={isLowSpool(s) || undefined}>
                      {formatGrams(s.remainingG)}
                    </span>{" "}
                    <span className="stand-code">{s.code}</span>
                  </span>
                  <span>{s.placeLabel ? placeText(s.placeLabel) : "No place"}</span>
                </>
              }
            >
              {s.status === "ordered" || s.status === "archived" ? <span className="inventory-note">{STATUS_LABEL[s.status]}</span> : null}
              <SpoolNote spool={s} ctx={drying} />
            </SpoolStand>
          </SelectableStand>
        </li>
      ))}
    </Rack>
  );
}

/** One board per product, with what there is of it in the heading. */
export function GroupedRacks({ spools, pictures, drying }: ViewProps) {
  return (
    <div className="flex flex-col gap-9">
      {groupByProduct(spools).map((g) => {
        const p = g.sample;
        const suffix = materialSuffix(p);
        const name = `${productTitle(p)} ${p.colorName}`;
        const statuses = SPOOL_STATUSES.filter((st) => g.statusCounts[st])
          .map((st) => `${g.statusCounts[st]} ${STATUS_LABEL[st].toLowerCase()}`)
          .join(", ");
        return (
          <Section
            key={g.productId}
            title={
              <>
                <span className="block">{p.colorName}</span>
                <span className="caption block font-normal">
                  {productTitle(p)}
                  {suffix ? `, ${suffix}` : null}
                </span>
              </>
            }
            action={
              <div className="flex shrink-0 items-center gap-1">
                <p className="caption text-right">
                  <span className="block font-semibold text-fg">{formatGrams(g.remainingG)}</span>
                  {statuses}
                </p>
                <GroupCheckbox ids={g.spools.map((s) => s.id)} label={`Select all ${g.spools.length} ${name}`} />
              </div>
            }
          >
            <SpoolRack spools={g.spools} pictures={pictures} drying={drying} label={name} />
          </Section>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// In a table: any window that isn't a phone. Columns that don't fit go (inventory.css).
// ---------------------------------------------------------------------------

export function SpoolTable({ spools, params, sort, pictures, drying }: ViewProps & { params: SearchParamsRecord; sort: SpoolSort }) {
  const byRemaining = sort === "remaining_asc" || sort === "remaining_desc";
  return (
    <Table aria-label="Spools" className="inventory-table">
      <THead>
        <TRow>
          <TH data-col="pick">
            <HeaderCheckbox />
          </TH>
          <SortHeader label="Color" href={hrefWith(params, { sort: "color" })} active={sort === "color"} />
          <TH data-col="material">Material</TH>
          <TH data-col="status">Status</TH>
          <TH data-col="place">Place</TH>
          <SortHeader className="inventory-col-left" label="Left" href={hrefWith(params, { sort: remainingSortParam(sort) })} active={byRemaining} direction={sort === "remaining_desc" ? "desc" : "asc"} />
          <SortHeader className="inventory-col-code" label="Code" href={hrefWith(params, { sort: "code" })} active={sort === "code"} />
          <SortHeader className="inventory-col-added" label="Added" href={hrefWith(params, { sort: null })} active={sort === "recent"} direction="desc" />
        </TRow>
      </THead>
      <GlideList as="tbody">
        {spools.map((s) => (
          <SpoolRow key={s.id} id={s.id}>
            <TCell>
              <RowCheckbox id={s.id} label={selectLabel(s)} />
            </TCell>
            <TCell>
              <span className="inventory-color">
                <ItemPicture picture={pictures?.get(s.productId)} drawing={filamentDrawing(s)} alt="" size="sm" decorative />
                <span className="min-w-0">
                  <RowLink href={spoolHref(s.code)} className="inventory-name">
                    {s.colorName}
                  </RowLink>
                  <SwatchHex name={s.colorName} hex={swatchHex(s)} />
                </span>
              </span>
            </TCell>
            <TCell data-col="material">
              <Two sub={s.brandName}>{materialText(s)}</Two>
            </TCell>
            <TCell data-col="status">
              {STATUS_LABEL[s.status]}
              <SpoolNote spool={s} ctx={drying} underStatus />
            </TCell>
            <TCell data-col="place">
              <span title={s.locationLabel ?? undefined}>{s.placeLabel ? placeText(s.placeLabel) : "—"}</span>
            </TCell>
            <TCell className="inventory-col-left">
              <span className="inventory-grams font-semibold" data-hot={isLowSpool(s) || undefined}>
                {formatGrams(s.remainingG)}
              </span>
              <RemainingGauge remainingG={s.remainingG} initialNetG={s.initialNetG} tint={cleanHexes(swatchHex(s))} hideLabel className="mt-1.5" />
            </TCell>
            <TCell className="inventory-col-code">{s.code}</TCell>
            <TCell className="inventory-col-added">{formatDate(s.createdAt)}</TCell>
          </SpoolRow>
        ))}
      </GlideList>
    </Table>
  );
}

/** "PLA Matte", or "Silk, PLA" when the line doesn't say the material. */
export function materialText(p: { line: string | null; material: string }): string {
  const suffix = materialSuffix(p);
  const line = p.line?.trim() || p.material;
  return suffix ? `${line}, ${suffix}` : line;
}

function Two({ children, sub }: { children: ReactNode; sub: ReactNode }) {
  return (
    <>
      <span className="block">{children}</span>
      <span className="inventory-sub">{sub}</span>
    </>
  );
}

// ---------------------------------------------------------------------------
// The way between the two, and the dot of a color family
// ---------------------------------------------------------------------------

/** Links in a segmented control: the thumb is where the current one is. */
export function SegmentLinks({ label, options, className }: { label: string; className?: string; options: readonly { key: string; label: ReactNode; href: string; current: boolean }[] }) {
  return (
    <div role="group" aria-label={label} className={`inventory-segments ${className ?? ""}`}>
      {options.map((o) => (
        <Link key={o.key} href={o.href} scroll={false} aria-current={o.current ? "true" : undefined} className="inventory-segment">
          {o.label}
        </Link>
      ))}
    </div>
  );
}

/**
 * The dot of a color family, in the hex of a real spool of that family (never an invented color).
 * Decorative: the text next to it names the family.
 */
export function FamilyDot({ hex }: { hex: string | readonly string[] | null }) {
  const hexes = cleanHexes(hex);
  const style: CSSProperties = hexes.length
    ? { background: swatchBackground(hexes) }
    : { background: "repeating-linear-gradient(45deg, var(--swatch-unknown-a) 0 3px, var(--swatch-unknown-b) 3px 6px)" };
  return <span aria-hidden="true" className="swatch swatch-dot shrink-0" style={style} />;
}
