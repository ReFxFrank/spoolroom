import { ArrowRight, Link2 } from "lucide-react";
import { connection } from "next/server";
import { SubmitButton } from "@/components/forms/submit-button";
import { Swatch } from "@/components/swatch";
import { Card, CardTitle } from "@/components/ui/card";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { linkProductAction } from "@/lib/catalog/actions";
import { suggestProductLinks } from "@/lib/catalog/materialize";
import { getCatalogItem } from "@/lib/catalog/query";
import { CATALOG_SOURCE_LABELS } from "@/lib/catalog/types";
import type { ProductListItem } from "@/lib/inventory/products";
import { productSubtitle, swatchHexes } from "./catalog-helpers";
import { InlineActionForm } from "./inline-action-form";

/** Suggestions rendered at once; the rest show up as these get linked. */
const MAX_SHOWN = 12;

/**
 * "Link to catalog": the owner's hand-made products that match exactly one catalog color (same Bambu
 * code, or same line and color name). One tap links them, which fills in only the facts the product
 * is missing (hex, code, temperatures); what the owner entered stays. Renders nothing when there are none.
 */
export async function LinkSuggestions({ products }: { products: readonly ProductListItem[] }) {
  await requireSession();
  await connection();
  const db = getDb();
  const byId = new Map(products.map((p) => [p.id, p]));
  const all = suggestProductLinks(db).filter((s) => byId.has(s.productId));
  if (all.length === 0) return null;

  const rows = all
    .slice(0, MAX_SHOWN)
    .flatMap((s) => {
      const item = getCatalogItem(db, s.catalogItemId);
      return item ? [{ ...s, product: byId.get(s.productId)!, item }] : [];
    });
  if (rows.length === 0) return null;

  return (
    <Card aria-labelledby="link-suggestions-title">
      <CardTitle id="link-suggestions-title" className="flex items-center gap-2">
        <Link2 className="size-4 text-fg-muted" aria-hidden="true" />
        Link to catalog
      </CardTitle>
      <p className="muted mt-1 text-sm leading-relaxed">
        {all.length === 1 ? "This product looks like a catalog color." : `These ${all.length} products look like catalog colors.`}{" "}
        Linking fills in details they are missing, such as the hex, color code and temperatures. What you entered stays.
      </p>
      <ul className="mt-3 divide-y divide-line" aria-label="Suggested catalog links">
        {rows.map(({ product: p, item, reason, catalogItemId }) => (
          <li key={p.id} className="flex flex-col gap-2 py-3 first:pt-1 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-col gap-1.5">
              <p className="truncate text-sm font-medium text-fg">
                {p.brandName} <span className="font-normal text-fg-2">{productSubtitle(p)}</span>
              </p>
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <Swatch name={p.colorName} hex={swatchHexes(p)} size="sm" layout="inline" className="min-w-0" />
                <ArrowRight className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                <span className="sr-only">matches</span>
                <Swatch name={item.colorName} hex={item.hex} size="sm" layout="inline" className="min-w-0" />
                {item.makerCode ? <span className="mono text-xs text-fg-2">{item.makerCode}</span> : null}
              </div>
              <p className="muted text-xs">
                {reason} · {CATALOG_SOURCE_LABELS[item.source]}
              </p>
            </div>
            <InlineActionForm action={linkProductAction} fields={{ productId: p.id, catalogItemId }} className="shrink-0">
              <SubmitButton
                variant="secondary"
                size="sm"
                pendingLabel="Linking…"
                aria-label={`Link ${p.label} to the catalog color ${item.colorName}`}
              >
                Link
              </SubmitButton>
            </InlineActionForm>
          </li>
        ))}
      </ul>
      {all.length > rows.length ? (
        <p className="muted mt-3 text-xs">{all.length - rows.length} more show up as you link these.</p>
      ) : null}
    </Card>
  );
}
