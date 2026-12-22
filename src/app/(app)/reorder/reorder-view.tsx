"use client";

import { ShoppingCart } from "lucide-react";
import Link from "next/link";
import { useState, useTransition, type CSSProperties, type ReactNode } from "react";
import { Figure } from "@/components/motion/rolling-number";
import { Shelf, SpoolStand } from "@/components/spools/stand";
import { SwatchHex } from "@/components/swatch";
import { Button, buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, Input } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { Rows } from "@/components/ui/rows";
import { Section } from "@/components/ui/section";
import { QuantityStepper } from "@/components/ui/stepper";
import { useToast } from "@/components/ui/toast";
import { formatMoney, parseMoneyToCents } from "@/lib/format";
import type { PictureRef } from "@/lib/pictures/types";
import { groupText, planReorder } from "@/lib/reorder/links";
import type { ReorderLineView, ReorderScreen } from "@/lib/reorder/types";
import type { StockSpool } from "@/lib/shopping/logic";
import { cn } from "@/lib/utils";
import { StockSpoolView } from "../shopping/stock-spool";
import { placeReorderAction, type PlaceReorderActionResult } from "./actions";
import { brandLine, pricesTotal } from "./reorder-logic";

/** More than this don't fit a board anyone looks along. */
const SHELF_MAX = 24;

const spools = (n: number) => `${n} spool${n === 1 ? "" : "s"}`;

function stockText(l: ReorderLineView): string {
  const parts = [`${l.sealed} sealed`];
  if (l.inUse > 0) parts.push(`${l.inUse} in use`);
  if (l.onOrder > 0) parts.push(`${l.onOrder} on order`);
  return parts.join(" · ");
}

type Placed = Extract<PlaceReorderActionResult, { ok: true }>;
type Ordered = { line: ReorderLineView; spool: StockSpool | undefined; picture: PictureRef | undefined; quantity: number };

export function ReorderView({
  screen,
  stock,
  pictures,
}: {
  screen: ReorderScreen;
  /** By product id. */
  stock: Readonly<Record<string, StockSpool>>;
  pictures: Readonly<Record<string, PictureRef>>;
}) {
  const { toast } = useToast();
  // Only what someone changed; everything else follows the page, so a refresh keeps both right.
  const [typedQty, setTypedQty] = useState<Readonly<Record<string, number>>>({});
  const [typedPrices, setTypedPrices] = useState<Readonly<Record<string, string>>>({});
  const [typedVendor, setTypedVendor] = useState<string | null>(null);
  const [orderNumber, setOrderNumber] = useState("");
  const [total, setTotal] = useState("");
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);
  const [failure, setFailure] = useState<Extract<PlaceReorderActionResult, { ok: false }> | null>(null);
  const [placed, setPlaced] = useState<{ result: Placed; ordered: Ordered[] } | null>(null);
  const [pending, startTransition] = useTransition();

  const qty = (l: ReorderLineView) => typedQty[l.key] ?? l.quantity;
  const price = (l: ReorderLineView) => typedPrices[l.key] ?? (l.unitPriceCents !== null ? (l.unitPriceCents / 100).toFixed(2) : "");
  const byKey = new Map(screen.lines.map((l) => [l.key, l]));
  const plan = planReorder(screen.lines.map((l) => ({ key: l.key, label: l.label, quantity: qty(l), storeUrl: l.storeUrl })));
  const leftOut = screen.lines.filter((l) => qty(l) === 0);
  const kept = screen.lines.filter((l) => qty(l) > 0);
  const recordable = kept.filter((l) => !l.archived);
  const totalSpools = recordable.reduce((n, l) => n + qty(l), 0);
  const vendor = typedVendor ?? (screen.vendor || plan.groups[0]?.label || "");
  const vendorValue = vendor.trim();
  const totalCents = total.trim() ? parseMoneyToCents(total) : null;
  const byPrice = pricesTotal(recordable.map((l) => ({ quantity: qty(l), cents: parseMoneyToCents(price(l)) })));

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied");
    } catch {
      toast("Couldn't copy here. Open the pages instead.", { tone: "error" });
    }
  }

  function place() {
    if (total.trim() && totalCents === null) {
      setFailure({ ok: false, message: "Enter the order total as an amount like 49.99, or leave it blank.", fieldErrors: { total: "Enter an amount like 49.99." } });
      return;
    }
    const ordered = recordable.map((line) => ({ line, spool: stock[line.productId], picture: pictures[line.productId], quantity: qty(line) }));
    startTransition(async () => {
      const r = await placeReorderAction({
        vendor: vendorValue,
        orderNumber: orderNumber.trim() || null,
        totalCents,
        currency: screen.currency,
        note: screen.sourceNote,
        confirmDuplicate,
        lines: recordable.map((l) => ({ productId: l.productId, quantity: qty(l), unitPriceCents: price(l).trim() ? parseMoneyToCents(price(l)) : null })),
      });
      if (r.ok) {
        setPlaced({ result: r, ordered });
        toast(`Recorded ${spools(r.spoolCount)} on order`);
      } else setFailure(r);
    });
  }

  if (placed) {
    return (
      <>
        <PageHeader title={screen.title} />
        <OrderRecorded result={placed.result} ordered={placed.ordered} />
      </>
    );
  }
  const header = <PageHeader title={screen.title} description={screen.intro} />;
  if (screen.lines.length === 0) {
    return (
      <>
        {header}
        <EmptyState icon={ShoppingCart} title="No filament to reorder" description="There are no products to reorder here." />
      </>
    );
  }

  const row = (l: ReorderLineView, extra?: ReactNode) => (
    <ReorderRow key={l.key} line={l} spool={stock[l.productId]} picture={pictures[l.productId]} quantity={qty(l)} onQuantity={(v) => setTypedQty((q) => ({ ...q, [l.key]: v }))}>
      {extra}
    </ReorderRow>
  );

  return (
    <>
      {header}
      <div className="reorder">
        <div className="reorder-stores">
          {plan.groups.map((g) => (
            <Section
              key={g.id}
              title={g.label}
              description={g.howItWorks}
              data-testid="reorder-store"
              data-store={g.id}
              action={
                <Button variant="ghost" size="sm" className="-mr-3 shrink-0" onClick={() => copy(groupText(g))}>
                  Copy list
                </Button>
              }
            >
              {g.cartUrl ? (
                <a href={g.cartUrl} target="_blank" rel="noopener noreferrer" className={buttonVariants({ className: "mb-4" })} data-testid="open-cart">
                  Open the cart with these items
                </a>
              ) : null}
              <Rows>
                {g.lines.map((pl) =>
                  row(
                    byKey.get(pl.key)!,
                    <a href={pl.pageUrl} target="_blank" rel="noopener noreferrer" className="link shopping-more" data-testid="open-page">
                      <span>
                        {pl.inCart ? "Open page" : `Open page, add ${pl.quantity}`}
                        <span className="sr-only"> for {pl.label}</span>
                      </span>
                    </a>,
                  ),
                )}
              </Rows>
            </Section>
          ))}

          {plan.noLink.length > 0 ? (
            <Section title="No store link" data-testid="reorder-nolink">
              <Rows>
                {plan.noLink.map((n) => {
                  const l = byKey.get(n.key)!;
                  return row(
                    l,
                    <p className="caption min-w-0 flex-1">
                      No store link.{" "}
                      <Link href={`/catalog/${l.productId}/edit`} className="link">
                        Add one on the product page
                      </Link>
                      .
                    </p>,
                  );
                })}
              </Rows>
            </Section>
          ) : null}

          {leftOut.length > 0 ? (
            <Section title="Left out (0)" data-testid="reorder-leftout">
              <Rows>{leftOut.map((l) => row(l))}</Rows>
            </Section>
          ) : null}
        </div>

        <Section title="After you order" data-testid="reorder-place">
          <div className="reorder-place">
            <div className="reorder-sum">
              <p>
                <Figure value={String(totalSpools)} unit={totalSpools === 1 ? "spool" : "spools"} size="min(6rem, 24vw)" />
              </p>
              {totalCents !== null ? (
                <p>{formatMoney(totalCents, screen.currency)} in total</p>
              ) : byPrice.priced > 0 ? (
                <p>
                  {formatMoney(byPrice.cents, screen.currency)}
                  {byPrice.priced < totalSpools ? ` for ${byPrice.priced} of them` : ""}, before shipping and tax
                </p>
              ) : null}
            </div>
            <p className="caption">
              Tap the button once the store has your order: it records a purchase with these spools on order and ticks off the matching shopping items. Nothing is recorded before that.
            </p>
            <Field label="Store or vendor" error={failure?.fieldErrors?.vendor}>
              <Input value={vendor} onChange={(e) => setTypedVendor(e.target.value)} maxLength={120} autoComplete="off" />
            </Field>
            <Field label="Order number" optional error={failure?.fieldErrors?.orderNumber}>
              <Input value={orderNumber} onChange={(e) => setOrderNumber(e.target.value)} maxLength={120} autoComplete="off" />
            </Field>
            <Field label={`Order total (${screen.currency})`} optional hint="As charged, shipping and tax included." error={failure?.fieldErrors?.total}>
              <Input value={total} onChange={(e) => setTotal(e.target.value)} inputMode="decimal" placeholder="0.00" autoComplete="off" />
            </Field>
            {recordable.length > 0 ? (
              <fieldset className="flex flex-col gap-3">
                <legend className="section-title mb-3">Price each (optional)</legend>
                {recordable.map((l) => (
                  <Field key={l.key} label={l.label}>
                    <Input value={price(l)} onChange={(e) => setTypedPrices((p) => ({ ...p, [l.key]: e.target.value }))} inputMode="decimal" autoComplete="off" />
                  </Field>
                ))}
              </fieldset>
            ) : null}
            {kept.some((l) => l.archived) ? (
              <p className="caption">Archived products can be opened in the store but are not recorded. Unarchive them first.</p>
            ) : null}
            {failure ? (
              <p role="alert" className="notice-error">
                {failure.message}
              </p>
            ) : null}
            {failure?.duplicate ? (
              <label className="flex min-h-11 items-center gap-2.5 text-sm">
                <input type="checkbox" checked={confirmDuplicate} onChange={(e) => setConfirmDuplicate(e.target.checked)} />
                Add these spools to that order anyway
              </label>
            ) : null}
            <Button variant="primary" size="block" disabled={pending || recordable.length === 0 || !vendorValue} onClick={place} data-testid="place-order">
              {pending ? "Recording…" : "I placed the order"}
            </Button>
          </div>
        </Section>
      </div>
    </>
  );
}

function ReorderRow({
  line: l,
  spool,
  picture,
  quantity,
  onQuantity,
  children,
}: {
  line: ReorderLineView;
  spool: StockSpool | undefined;
  picture: PictureRef | undefined;
  quantity: number;
  onQuantity: (v: number) => void;
  children?: ReactNode;
}) {
  const brand = brandLine(l);
  const short = l.stapleMin !== null && l.sealed < l.stapleMin;
  return (
    <li className="reorder-line py-3" data-testid="reorder-line" data-product-id={l.productId}>
      <div className="flex flex-wrap items-start">
        {spool ? <StockSpoolView spool={spool} picture={picture} className="shopping-spool" /> : null}
        <div className="shopping-text pt-1.5">
          <p className="shopping-name">
            <span className="sr-only">{l.label}</span>
            <span aria-hidden="true">{l.colorName}</span>
          </p>
          <SwatchHex name={l.colorName} hex={l.swatchHex} />
          {brand ? <p aria-hidden="true">{brand}</p> : null}
          <p>{stockText(l)}</p>
          {l.stapleMin !== null ? (
            <p className={cn(short && "text-hot")}>
              {l.stapleMin > 0 ? `Staple, keep ${l.stapleMin}` : "Staple"}
            </p>
          ) : null}
          {l.archived ? <p>Archived</p> : null}
        </div>
      </div>
      <div className="shopping-foot">
        {children}
        <QuantityStepper name={`qty-${l.key}`} aria-label={`Amount of ${l.label}`} min={0} max={999} value={quantity} onChange={onQuantity} />
      </div>
    </li>
  );
}

/** What was ordered stands on a board. It keeps its own copy: the page behind it is already past it. */
function OrderRecorded({ result, ordered }: { result: Placed; ordered: readonly Ordered[] }) {
  const all = ordered.flatMap((o) => (o.spool ? Array.from({ length: o.quantity }, (_, i) => ({ ...o, spool: o.spool!, key: `${o.line.key}-${i}` })) : []));
  const shown = all.slice(0, SHELF_MAX);
  return (
    <section aria-labelledby="reorder-done" data-testid="reorder-done" className="flex flex-col gap-6">
      {shown.length > 0 ? (
        <div className="reorder-shelf">
          <Shelf aria-label="Ordered spools">
            {shown.map(({ line, spool, picture, key }, i) => (
              <li key={key} className="stand-cell" style={{ "--i": Math.min(i, 12) } as CSSProperties}>
                <SpoolStand
                  spool={{ ...spool, remainingG: spool.initialNetG, code: "", colorName: line.colorName }}
                  picture={picture}
                  turn="row"
                  facts={<span>{brandLine(line)}</span>}
                />
              </li>
            ))}
          </Shelf>
        </div>
      ) : null}
      <div>
        <h2 id="reorder-done" className="headline">
          Order recorded
        </h2>
        <p className="mt-1.5 max-w-xl text-[0.9375rem] leading-[1.375rem] text-fg-2">
          {spools(result.spoolCount)} {result.addedToExisting ? "added to the existing order" : `${result.spoolCount === 1 ? "is" : "are"} on order now`}.
          {result.tickedItems > 0 ? ` ${result.tickedItems} shopping item${result.tickedItems === 1 ? "" : "s"} ticked off.` : ""} When the box arrives, scan it or use Receive and they become sealed.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Link href={`/purchases/${result.purchaseId}`} className={buttonVariants({ variant: "primary" })}>
          Open the order
        </Link>
        <Link href="/shopping" className={buttonVariants()}>
          Shopping list
        </Link>
      </div>
    </section>
  );
}
