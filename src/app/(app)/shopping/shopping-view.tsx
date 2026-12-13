"use client";

import Link from "next/link";
import { Copy, ExternalLink, Minus, Plus, ShoppingCart, X } from "lucide-react";
import { useActionState, useOptimistic, useState, useTransition } from "react";
import { INITIAL_ACTION_STATE, fieldError, fieldValue, type ActionState } from "@/components/forms/action-state";
import { ProductThumb } from "@/components/pictures/product-thumb";
import { Swatch } from "@/components/swatch";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, Input } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { ProductPicker } from "@/components/ui/product-picker";
import { Pill } from "@/components/ui/status-pill";
import { QuantityStepper } from "@/components/ui/stepper";
import { SubmitButton } from "@/components/ui/submit-button";
import { useToast } from "@/components/ui/toast";
import { requestBadgeRefresh } from "@/components/shell/alert-badge-store";
import type { ProductPickerItem } from "@/lib/inventory/product-search";
import { shoppingListText, type ShoppingListItem } from "@/lib/shopping/logic";
import { cn } from "@/lib/utils";
import { useOfflineWrite } from "@/components/offline/offline-provider";
import {
  addShoppingItemAction,
  clearCheckedShoppingAction,
  removeShoppingItemAction,
  setShoppingQuantityAction,
} from "./actions";

const SOURCE_LABEL = { staple: "Staple", accessory: "Spare part", manual: null } as const;

export function ShoppingView({ items, products }: { items: readonly ShoppingListItem[]; products: readonly ProductPickerItem[] }) {
  const { toast } = useToast();
  const [copyFallback, setCopyFallback] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const checkedCount = items.filter((i) => i.checked).length;

  async function copy() {
    const text = shoppingListText(items);
    try {
      await navigator.clipboard.writeText(text);
      const n = items.filter((i) => !i.checked).length || items.length;
      toast(n === 0 ? "Copied (the list is empty)" : `Copied ${n} item${n === 1 ? "" : "s"}`);
      setCopyFallback(null);
    } catch {
      // No clipboard access (older browser, no permission): show the text to copy by hand.
      setCopyFallback(text);
    }
  }

  return (
    <>
      <Card aria-labelledby="shopping-list-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle id="shopping-list-title">To buy</CardTitle>
          <div className="flex flex-wrap gap-2">
            {checkedCount > 0 ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    const r = await clearCheckedShoppingAction();
                    toast(r.message ?? "Done", { tone: r.ok ? "success" : "error" });
                    requestBadgeRefresh();
                  })
                }
              >
                Clear ticked ({checkedCount})
              </Button>
            ) : null}
            {items.some((i) => i.productId !== null && !i.checked) ? (
              <Link href="/reorder?shopping=1" className={buttonVariants({ variant: "primary", size: "sm" })} data-testid="shopping-reorder">
                <ShoppingCart className="size-4" aria-hidden="true" />
                Reorder
              </Link>
            ) : null}
            <Button variant="secondary" size="sm" onClick={copy} disabled={items.length === 0}>
              <Copy className="size-4" aria-hidden="true" />
              Copy as text
            </Button>
          </div>
        </div>

        {copyFallback !== null ? (
          <div className="mt-3">
            <label htmlFor="shopping-copy-text" className="label">
              Copy this text
            </label>
            <textarea
              id="shopping-copy-text"
              readOnly
              value={copyFallback}
              rows={Math.min(10, copyFallback.split("\n").length + 1)}
              className="input mt-1 font-mono text-sm"
              onFocus={(e) => e.currentTarget.select()}
              autoFocus
            />
          </div>
        ) : null}

        {items.length === 0 ? (
          <EmptyState
            icon={ShoppingCart}
            title="Your shopping list is empty"
            description="Staple products land here automatically when their last sealed spool is opened, each with a store link."
          />
        ) : (
          <ul className="mt-2 flex flex-col divide-y divide-line" data-testid="shopping-items">
            {items.map((item) => (
              <ShoppingRow key={item.id} item={item} />
            ))}
          </ul>
        )}
      </Card>

      <AddItemCard products={products} />
    </>
  );
}

function ShoppingRow({ item }: { item: ShoppingListItem }) {
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  const run = (fn: () => Promise<ActionState>) =>
    startTransition(async () => {
      const r = await fn();
      if (!r.ok) toast(r.message ?? "Couldn't save that", { tone: "error" });
      else if (r.message) toast(r.message);
      requestBadgeRefresh();
    });
  // The tick shows at once; the server answer (and refresh) confirms or reverts it. A tick saved
  // offline (Phase 7 queue) stays ticked here until it syncs.
  const [queuedChecked, setQueuedChecked] = useState<boolean | null>(null);
  const [checked, setOptimisticChecked] = useOptimistic(queuedChecked ?? item.checked);
  const save = useOfflineWrite();
  const source = SOURCE_LABEL[item.source];

  return (
    <li className="flex items-start gap-2 py-2.5" data-testid={`shopping-item-${item.id}`} data-checked={checked ? "1" : "0"}>
      <label className="-ml-2 grid size-11 shrink-0 cursor-pointer place-items-center rounded-md hover:bg-hover">
        <input
          type="checkbox"
          className="size-5 cursor-pointer accent-[var(--hotend)]"
          checked={checked}
          disabled={pending}
          aria-label={`Ticked off: ${item.title}`}
          onChange={(e) => {
            const next = e.target.checked;
            run(() => {
              setOptimisticChecked(next);
              return save("shopping.check", { id: item.id, checked: next }, `${next ? "Tick off" : "Untick"} ${item.title}`).then((r) => {
                if (r.ok && r.queued) setQueuedChecked(next);
                else if (r.ok) setQueuedChecked(null);
                // Online the tick is quiet (the list shows it); offline the toast says it waits.
                return r.ok ? { ok: true, message: r.queued ? r.message : undefined } : { ok: false, message: r.message };
              });
            });
          }}
        />
      </label>

      {item.thumb ? <ProductThumb product={item.thumb} picture={item.thumb.picture} className="mt-1.5" /> : null}

      <div className="min-w-0 flex-1 pt-2.5">
        <p className={cn("text-sm font-medium break-words text-fg", checked && "text-fg-muted line-through")}>{item.title}</p>
        {item.swatch ? (
          <div className="mt-1">
            <Swatch name={item.swatch.colorName} hex={item.swatch.hex} size="sm" layout="inline" />
          </div>
        ) : null}
        <p className="muted mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          {source ? <Pill tone="amber">{source}</Pill> : null}
          {item.detail ? <span className="tabular">{item.detail}</span> : null}
          {item.note ? <span>{item.note}</span> : null}
        </p>
        {item.suggestion ? <SuggestionLines suggestion={item.suggestion} /> : null}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-md border border-line" role="group" aria-label={`Quantity of ${item.title}`}>
            <button
              type="button"
              className="grid size-11 place-items-center text-fg-2 hover:bg-hover disabled:opacity-40 lg:size-9"
              aria-label="One less"
              disabled={pending || item.quantity <= 1}
              onClick={() => run(() => setShoppingQuantityAction({ id: item.id, quantity: item.quantity - 1 }))}
            >
              <Minus className="size-4" aria-hidden="true" />
            </button>
            <span className="min-w-8 text-center text-sm font-medium tabular" data-testid="shopping-qty">
              {item.quantity}
            </span>
            <button
              type="button"
              className="grid size-11 place-items-center text-fg-2 hover:bg-hover disabled:opacity-40 lg:size-9"
              aria-label="One more"
              disabled={pending || item.quantity >= 999}
              onClick={() => run(() => setShoppingQuantityAction({ id: item.id, quantity: item.quantity + 1 }))}
            >
              <Plus className="size-4" aria-hidden="true" />
            </button>
          </div>
          {item.storeUrl ? (
            <a
              href={item.storeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: "secondary", size: "sm" })}
            >
              Store
              <ExternalLink className="size-3.5" aria-hidden="true" />
              <span className="sr-only"> for {item.title} (opens in a new tab)</span>
            </a>
          ) : null}
        </div>
      </div>

      <button
        type="button"
        className="-mr-2 grid size-11 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-hover hover:text-fg"
        aria-label={`Remove: ${item.title}`}
        title={item.source === "manual" ? "Remove" : "Remove until it's restocked"}
        disabled={pending}
        onClick={() => run(() => removeShoppingItemAction({ id: item.id }))}
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </li>
  );
}

/** Any-brand staple: which product to buy (bought last), what else fits, and the rule's page. */
function SuggestionLines({ suggestion }: { suggestion: NonNullable<ShoppingListItem["suggestion"]> }) {
  return (
    <div className="mt-1 flex flex-col gap-0.5 text-xs text-fg-2" data-testid="shopping-suggestion">
      <p>
        {suggestion.buyLabel ? (
          <>
            Buy: <span className="font-medium text-fg">{suggestion.buyLabel}</span> (bought last)
          </>
        ) : (
          "No product of this type and color in the catalog yet."
        )}
      </p>
      {suggestion.others.length > 0 ? (
        <p>
          Also fits:{" "}
          {suggestion.others.map((o, i) => (
            <span key={o.productId}>
              {i > 0 ? ", " : null}
              {o.storeUrl ? (
                <a href={o.storeUrl} target="_blank" rel="noopener noreferrer" className="link">
                  {o.label}
                  <span className="sr-only"> (store, opens in a new tab)</span>
                </a>
              ) : (
                o.label
              )}
            </span>
          ))}
        </p>
      ) : null}
      <Link href={`/staples/${suggestion.groupId}`} className="link inline-flex min-h-11 items-center self-start lg:min-h-0">
        Edit any-brand rule
      </Link>
    </div>
  );
}

function AddItemCard({ products }: { products: readonly ProductPickerItem[] }) {
  const { toast } = useToast();
  const [formKey, setFormKey] = useState(0);
  const [state, formAction] = useActionState(async (prev: ActionState, formData: FormData) => {
    const result = await addShoppingItemAction(prev, formData);
    if (result.ok) {
      toast(result.message ?? "Added");
      setFormKey((k) => k + 1); // a fresh, empty form
      requestBadgeRefresh();
    }
    return result;
  }, INITIAL_ACTION_STATE);

  return (
    <Card aria-labelledby="shopping-add-title">
      <CardTitle id="shopping-add-title">Add an item</CardTitle>
      <p className="muted mt-1 text-sm">Anything you need: filament, a spare part, glue sticks. Pick a product to use its store link.</p>
      <form key={formKey} action={formAction} className="mt-4 flex flex-col gap-4">
        <Field label="What to buy" error={fieldError(state, "title")} hint="Leave blank when you pick a product below.">
          <Input name="title" defaultValue={fieldValue(state, "title")} maxLength={200} autoComplete="off" />
        </Field>
        <Field label="Product" optional error={fieldError(state, "productId")}>
          <ProductPicker items={products} name="productId" defaultValue={fieldValue(state, "productId")} footer={null} placeholder="Search your products" />
        </Field>
        <div className="flex flex-wrap gap-4">
          <Field label="How many?" error={fieldError(state, "quantity")}>
            <QuantityStepper name="quantity" defaultValue={Number(fieldValue(state, "quantity")) || 1} min={1} max={999} />
          </Field>
        </div>
        <Field label="Store link" optional error={fieldError(state, "storeUrl")} hint="For a product, its own store link is used when this is blank.">
          <Input name="storeUrl" type="url" inputMode="url" placeholder="https://" defaultValue={fieldValue(state, "storeUrl")} autoComplete="off" />
        </Field>
        <Field label="Note" optional error={fieldError(state, "note")}>
          <Input name="note" defaultValue={fieldValue(state, "note")} maxLength={500} autoComplete="off" />
        </Field>
        {!state.ok ? <FormMessage state={state} /> : null}
        <SubmitButton pendingLabel="Adding…" size="block">
          Add to list
        </SubmitButton>
      </form>
    </Card>
  );
}
