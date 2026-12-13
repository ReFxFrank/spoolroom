"use client";

import { Check, Copy, ExternalLink, ShoppingCart } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { Swatch } from "@/components/swatch";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/field";
import { Pill } from "@/components/ui/status-pill";
import { QuantityStepper } from "@/components/ui/stepper";
import { useToast } from "@/components/ui/toast";
import { parseMoneyToCents } from "@/lib/format";
import { groupText, planReorder, type StoreGroup } from "@/lib/reorder/links";
import type { ReorderLineView, ReorderScreen } from "@/lib/reorder/types";
import { placeReorderAction, type PlaceReorderActionResult } from "./actions";

function stockText(l: ReorderLineView): string {
  const parts = [`${l.sealed} sealed`];
  if (l.inUse > 0) parts.push(`${l.inUse} in use`);
  if (l.onOrder > 0) parts.push(`${l.onOrder} on order`);
  return parts.join(" · ");
}

function LineHeader({ line }: { line: ReorderLineView }) {
  return (
    <div className="min-w-0 flex-1">
      <p className="text-sm font-medium break-words text-fg">{line.label}</p>
      <Swatch name={line.colorName} hex={line.swatchHex} size="sm" layout="inline" wrap />
      <p className="muted mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span>{stockText(line)}</span>
        {line.stapleMin !== null ? <Pill tone={line.sealed < line.stapleMin ? "amber" : "zinc"}>Staple, keep {line.stapleMin}</Pill> : null}
        {line.archived ? <Pill tone="muted">Archived</Pill> : null}
      </p>
    </div>
  );
}

export function ReorderView({ screen }: { screen: ReorderScreen }) {
  const { toast } = useToast();
  const [qty, setQty] = useState<Record<string, number>>(() => Object.fromEntries(screen.lines.map((l) => [l.key, l.quantity])));
  const byKey = useMemo(() => new Map(screen.lines.map((l) => [l.key, l])), [screen.lines]);
  const plan = useMemo(
    () => planReorder(screen.lines.map((l) => ({ key: l.key, label: l.label, quantity: qty[l.key] ?? 0, storeUrl: l.storeUrl }))),
    [screen.lines, qty],
  );
  const leftOut = screen.lines.filter((l) => (qty[l.key] ?? 0) === 0);
  const kept = screen.lines.filter((l) => (qty[l.key] ?? 0) > 0);
  const recordable = kept.filter((l) => !l.archived);
  const totalSpools = recordable.reduce((n, l) => n + (qty[l.key] ?? 0), 0);

  const [vendor, setVendor] = useState(() => screen.vendor || plan.groups[0]?.label || "");
  const [orderNumber, setOrderNumber] = useState("");
  const [total, setTotal] = useState("");
  const [prices, setPrices] = useState<Record<string, string>>(() =>
    Object.fromEntries(screen.lines.map((l) => [l.key, l.unitPriceCents !== null ? (l.unitPriceCents / 100).toFixed(2) : ""])),
  );
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);
  const [result, setResult] = useState<PlaceReorderActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  const vendorValue = vendor.trim();

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied");
    } catch {
      toast("Couldn't copy here. Open the pages instead.", { tone: "error" });
    }
  }

  function place() {
    const totalCents = total.trim() ? parseMoneyToCents(total) : null;
    if (total.trim() && totalCents === null) {
      setResult({ ok: false, message: "Enter the order total as an amount like 49.99, or leave it blank.", fieldErrors: { total: "Enter an amount like 49.99." } });
      return;
    }
    startTransition(async () => {
      const r = await placeReorderAction({
        vendor: vendorValue,
        orderNumber: orderNumber.trim() || null,
        totalCents,
        currency: screen.currency,
        note: screen.sourceNote,
        confirmDuplicate,
        lines: recordable.map((l) => {
          const p = prices[l.key]?.trim() ? parseMoneyToCents(prices[l.key]!) : null;
          return { productId: l.productId, quantity: qty[l.key] ?? 0, unitPriceCents: p };
        }),
      });
      setResult(r);
      if (r.ok) toast(`Recorded ${r.spoolCount} spool${r.spoolCount === 1 ? "" : "s"} on order`);
    });
  }

  function lineRow(l: ReorderLineView, extra?: React.ReactNode) {
    return (
      <li key={l.key} className="flex flex-col gap-2 py-3" data-testid="reorder-line" data-product-id={l.productId}>
        <div className="flex items-start gap-3">
          <LineHeader line={l} />
          <QuantityStepper name={`qty-${l.key}`} aria-label={`Amount of ${l.label}`} min={0} max={999} value={qty[l.key] ?? 0} onChange={(v) => setQty((q) => ({ ...q, [l.key]: v }))} />
        </div>
        {extra}
      </li>
    );
  }

  if (result?.ok) {
    return (
      <Card aria-labelledby="reorder-done" data-testid="reorder-done">
        <CardTitle id="reorder-done" className="flex items-center gap-2">
          <Check className="size-5 text-success" aria-hidden="true" />
          Order recorded
        </CardTitle>
        <p className="muted mt-2 text-sm">
          {result.spoolCount} spool{result.spoolCount === 1 ? "" : "s"} {result.addedToExisting ? "added to the existing order" : "are on order now"}.
          {result.tickedItems > 0 ? ` ${result.tickedItems} shopping item${result.tickedItems === 1 ? "" : "s"} ticked off.` : ""} When the box arrives, scan it or use Receive and they become sealed.
        </p>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <Link href={`/purchases/${result.purchaseId}`} className={buttonVariants({ variant: "primary" })}>
            Open the order
          </Link>
          <Link href="/shopping" className={buttonVariants({ variant: "secondary" })}>
            Shopping list
          </Link>
        </div>
      </Card>
    );
  }

  return (
    <div className="flex max-w-3xl flex-col gap-4 lg:gap-5">
      {plan.groups.map((g: StoreGroup) => (
        <Card key={g.id} aria-labelledby={`store-${g.id}`} data-testid="reorder-store" data-store={g.id}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle id={`store-${g.id}`}>{g.label}</CardTitle>
            <Button variant="ghost" size="sm" onClick={() => copy(groupText(g))}>
              <Copy className="size-4" aria-hidden="true" />
              Copy list
            </Button>
          </div>
          <p className="muted mt-1 text-sm">{g.howItWorks}</p>
          {g.cartUrl ? (
            <a href={g.cartUrl} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "primary", className: "mt-3" })} data-testid="open-cart">
              <ShoppingCart className="size-4" aria-hidden="true" />
              Open the cart with these items
            </a>
          ) : null}
          <ul className="mt-2 divide-y divide-line">
            {g.lines.map((pl) => {
              const l = byKey.get(pl.key)!;
              return lineRow(
                l,
                <a
                  href={pl.pageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonVariants({ variant: "secondary", size: "sm", className: "self-start" })}
                  data-testid="open-page"
                >
                  <ExternalLink className="size-4" aria-hidden="true" />
                  {pl.inCart ? "Open page" : `Open page, add ${pl.quantity}`}
                  <span className="sr-only"> for {pl.label}</span>
                </a>,
              );
            })}
          </ul>
        </Card>
      ))}

      {plan.noLink.length > 0 ? (
        <Card aria-labelledby="store-none" data-testid="reorder-nolink">
          <CardTitle id="store-none">No store link</CardTitle>
          <ul className="mt-2 divide-y divide-line">
            {plan.noLink.map((n) => {
              const l = byKey.get(n.key)!;
              return lineRow(
                l,
                <p className="muted text-sm">
                  No store link.{" "}
                  <Link href={`/catalog/${l.productId}/edit`} className="underline underline-offset-2">
                    Add one on the product page
                  </Link>
                  .
                </p>,
              );
            })}
          </ul>
        </Card>
      ) : null}

      {leftOut.length > 0 ? (
        <Card aria-labelledby="store-left" data-testid="reorder-leftout">
          <CardTitle id="store-left">Left out (0)</CardTitle>
          <ul className="mt-2 divide-y divide-line">{leftOut.map((l) => lineRow(l))}</ul>
        </Card>
      ) : null}

      <Card aria-labelledby="placed-title" data-testid="reorder-place">
        <CardTitle id="placed-title">After you order</CardTitle>
        <p className="muted mt-1 mb-3 text-sm">
          Tap this once the store has your order. SPOOLROOM then records a purchase with {totalSpools} spool{totalSpools === 1 ? "" : "s"} on order and ticks off the matching shopping items. Nothing is recorded before that.
        </p>
        <div className="flex flex-col gap-3">
          <Field label="Store or vendor" error={result && !result.ok ? result.fieldErrors?.vendor : undefined}>
            <Input value={vendor} onChange={(e) => setVendor(e.target.value)} maxLength={120} autoComplete="off" />
          </Field>
          <Field label="Order number" optional error={result && !result.ok ? result.fieldErrors?.orderNumber : undefined}>
            <Input value={orderNumber} onChange={(e) => setOrderNumber(e.target.value)} maxLength={120} autoComplete="off" />
          </Field>
          <Field label={`Order total (${screen.currency})`} optional hint="As charged, shipping and tax included." error={result && !result.ok ? result.fieldErrors?.total : undefined}>
            <Input value={total} onChange={(e) => setTotal(e.target.value)} inputMode="decimal" placeholder="0.00" autoComplete="off" />
          </Field>
          {recordable.length > 0 ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="text-sm font-medium text-fg">Price each (optional)</legend>
              {recordable.map((l) => (
                <Field key={l.key} label={l.label}>
                  <Input
                    value={prices[l.key] ?? ""}
                    onChange={(e) => setPrices((p) => ({ ...p, [l.key]: e.target.value }))}
                    inputMode="decimal"
                    autoComplete="off"
                  />
                </Field>
              ))}
            </fieldset>
          ) : null}
          {kept.some((l) => l.archived) ? (
            <p className="muted text-sm">Archived products can be opened in the store but are not recorded. Unarchive them first.</p>
          ) : null}
          {result && !result.ok ? (
            <p role="alert" className="text-sm text-danger">
              {result.message}
            </p>
          ) : null}
          {result && !result.ok && result.duplicate ? (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" className="size-5" checked={confirmDuplicate} onChange={(e) => setConfirmDuplicate(e.target.checked)} />
              Add these spools to that order anyway
            </label>
          ) : null}
          <Button variant="primary" size="block" disabled={pending || recordable.length === 0 || !vendorValue} onClick={place} data-testid="place-order">
            {pending ? "Recording…" : "I placed the order"}
          </Button>
        </div>
      </Card>
    </div>
  );
}
