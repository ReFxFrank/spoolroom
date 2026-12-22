import Link from "next/link";
import { ProductThumb } from "@/components/pictures/product-thumb";
import { SwatchHex } from "@/components/swatch";
import { Row, Rows } from "@/components/ui/rows";
import { MoreLink, Section } from "@/components/ui/section";
import { Pill } from "@/components/ui/status-pill";
import { capitalize, daysLeftText, ruleDaysText } from "@/lib/forecast/logic";
import { formatGrams } from "@/lib/format";
import type { StapleEntry } from "@/lib/home/staples";
import { pickerSwatchHex } from "@/lib/inventory/product-search";
import type { PictureRef } from "@/lib/pictures/types";
import { cn } from "@/lib/utils";

/** How many show before "Show 3 more"; low ones always do. */
const SHOWN = 6;

type Extras = { onSale: ReadonlySet<number>; pictures: ReadonlyMap<number, PictureRef> };

/** What should always be there, the low ones first. */
export function Staples({ entries, ...extras }: { entries: readonly StapleEntry[] } & Extras) {
  if (entries.length === 0) {
    return (
      <Section title="Staples">
        <p className="caption max-w-prose">
          A staple is a filament you always want on the shelf. Mark one on its Catalog page, or{" "}
          <Link href="/staples/new" className="link">
            keep any brand of a type and color stocked
          </Link>
          .
        </p>
      </Section>
    );
  }
  const low = entries.filter((e) => e.item.low);
  const stocked = entries.length - low.length;
  const shown = Math.max(SHOWN, low.length);
  const rest = entries.slice(shown);
  return (
    <Section
      title="Staples"
      data-testid="home-staples"
      description={low.length > 0 ? `${low.length} low, ${stocked} stocked` : `All ${stocked} stocked`}
      action={low.length > 0 ? <MoreLink href="/shopping">Shopping list</MoreLink> : null}
    >
      <Rows>
        {entries.slice(0, shown).map((e) => (
          <Staple key={e.key} entry={e} {...extras} />
        ))}
      </Rows>
      {rest.length > 0 ? (
        <details className="home-more">
          <summary className="more-link">
            <span className="home-more-closed">Show {rest.length} more</span>
            <span className="home-more-open">Show fewer</span>
          </summary>
          <Rows>
            {rest.map((e) => (
              <Staple key={e.key} entry={e} {...extras} />
            ))}
          </Rows>
        </details>
      ) : null}
      <MoreLink href="/staples/new" data-testid="home-staples-any-brand">
        Keep any brand of a type and color
      </MoreLink>
    </Section>
  );
}

function Staple({ entry: e, onSale, pictures }: { entry: StapleEntry } & Extras) {
  const p = e.item;
  const color =
    e.kind === "product"
      ? { name: e.item.colorName, hex: pickerSwatchHex(e.item) }
      : { name: e.item.suggested?.colorName ?? e.item.colorLabel, hex: e.item.suggested?.swatchHex ?? null };
  const limits = [
    p.minSealed > 0 ? `keep ${p.minSealed}` : null,
    p.minGrams !== null ? `under ${formatGrams(p.minGrams)}` : null,
    p.minDays != null && p.minDays > 0 ? `under ${ruleDaysText(p.minDays)}` : null,
  ].filter(Boolean);
  const hot = (yes: boolean) => (yes ? "home-hot" : undefined);
  return (
    <Row
      className={cn("home-staple", p.gramsLow && "home-grams-low")}
      data-testid={e.kind === "product" ? `home-staple-${e.item.productId}` : `home-staple-group-${e.item.groupId}`}
      href={e.kind === "product" ? `/catalog/${e.item.productId}` : `/staples/${e.item.groupId}`}
      leading={
        <ProductThumb
          product={{ storeHex: typeof color.hex === "string" ? color.hex : null, colorHexes: typeof color.hex === "string" ? null : color.hex, line: e.kind === "product" ? e.item.line : e.item.typeLabel }}
          picture={e.productId === null ? null : pictures.get(e.productId)}
        />
      }
      title={e.kind === "product" ? e.item.colorName : `${e.item.typeLabel} ${e.item.colorLabel} · any brand`}
      sub={
        <span className="home-staple-facts">
          {e.kind === "product" ? <span>{`${e.item.brandName} ${e.item.line?.trim() || e.item.material}`}</span> : null}
          <SwatchHex name={color.name} hex={color.hex} />
          {p.forecast.daysLeft !== null ? (
            <span className={hot(p.daysLow)} data-testid="staple-forecast">
              {capitalize(daysLeftText(p.forecast.daysLeft))}
            </span>
          ) : null}
          {limits.length > 0 ? <span>Rule: {limits.join(" · ")}</span> : null}
        </span>
      }
      value={formatGrams(Math.floor(p.remainingG))}
      valueSub={
        <span className="home-staple-stock">
          <span className={hot(p.sealedLow)}>{p.sealed} sealed</span>
          {p.inUse > 0 ? <span>{p.inUse} in use</span> : null}
          {p.ordered > 0 ? <span>{p.ordered} on order</span> : null}
          {p.low ? <Pill tone="hot">Low</Pill> : null}
          {e.productId !== null && onSale.has(e.productId) ? (
            <span data-testid="staple-on-sale">
              <Pill tone="strong">On sale</Pill>
            </span>
          ) : null}
        </span>
      }
    />
  );
}
