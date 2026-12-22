"use client";

import Link from "next/link";
import { Minus, Plus, X } from "lucide-react";
import { useActionState, useState, useTransition, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { INITIAL_ACTION_STATE, fieldError, fieldValue, type ActionState } from "@/components/forms/action-state";
import { Figure } from "@/components/motion/rolling-number";
import { useOfflineWrite } from "@/components/offline/offline-provider";
import { ItemPicture } from "@/components/pictures/item-picture";
import { requestBadgeRefresh } from "@/components/shell/alert-badge-store";
import { StudioView } from "@/components/studio/studio-view";
import { SwatchHex } from "@/components/swatch";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { PageHeader } from "@/components/ui/page-header";
import { ProductPicker } from "@/components/ui/product-picker";
import { Rows } from "@/components/ui/rows";
import { Section } from "@/components/ui/section";
import { QuantityStepper } from "@/components/ui/stepper";
import { SubmitButton } from "@/components/ui/submit-button";
import { useToast } from "@/components/ui/toast";
import { formatMoney } from "@/lib/format";
import type { ProductPickerItem } from "@/lib/inventory/product-search";
import { itemLines, shoppingListText, toBuy, type ShoppingListItem } from "@/lib/shopping/logic";
import {
  addShoppingItemAction,
  clearCheckedShoppingAction,
  removeShoppingItemAction,
  setShoppingQuantityAction,
} from "./actions";
import { StockSpoolView } from "./stock-spool";

const SOURCE_LABEL = { staple: "Staple", accessory: "Spare part", manual: null } as const;
/** A ticked row stays where it is until its spool has wound full, then glides to the end. */
const SETTLE_MS = 900;

type Ticks = Readonly<Record<number, boolean>>;

function without(ticks: Ticks, id: number): Ticks {
  return Object.fromEntries(Object.entries(ticks).filter(([key]) => Number(key) !== id));
}

/** `children`: the alerts, under the list. */
export function ShoppingView({ items: saved, products, children }: { items: readonly ShoppingListItem[]; products: readonly ProductPickerItem[]; children?: ReactNode }) {
  const { toast } = useToast();
  const save = useOfflineWrite();
  const [copyFallback, setCopyFallback] = useState<string | null>(null);
  const [clearing, startClearing] = useTransition();

  // A tick shows at once and stays until the server says the same, also while it waits to sync. Not
  // while one is being saved: the answer to the tap before would show for a moment.
  const [ticks, setTicks] = useState<Ticks>({});
  const [saving, setSaving] = useState<Readonly<Record<number, number>>>({});
  const [held, setHeld] = useState<Ticks>({});
  const agreed = saved.find((i) => ticks[i.id] === i.checked && !saving[i.id]);
  if (agreed) setTicks(without(ticks, agreed.id));

  const items = saved
    .map((i) => ({ ...i, checked: ticks[i.id] ?? i.checked }))
    .sort((a, b) => Number(held[a.id] ?? a.checked) - Number(held[b.id] ?? b.checked) || a.createdAt - b.createdAt || a.id - b.id);
  const open = toBuy(items);
  const checkedCount = items.length - open.items;
  const canReorder = items.some((i) => i.productId !== null && !i.checked);

  async function tick(item: ShoppingListItem, next: boolean): Promise<ActionState> {
    setTicks((t) => ({ ...t, [item.id]: next }));
    setHeld((h) => ({ ...h, [item.id]: item.checked }));
    setTimeout(() => {
      // The browser forgets the focus of an element that moves in the page.
      const focused = document.activeElement;
      flushSync(() => setHeld((h) => without(h, item.id)));
      if (focused instanceof HTMLElement && focused.isConnected && focused !== document.activeElement) focused.focus({ preventScroll: true });
    }, SETTLE_MS);
    setSaving((s) => ({ ...s, [item.id]: (s[item.id] ?? 0) + 1 }));
    const r = await save("shopping.check", { id: item.id, checked: next }, `${next ? "Tick off" : "Untick"} ${item.title}`);
    setSaving((s) => ({ ...s, [item.id]: (s[item.id] ?? 1) - 1 }));
    if (!r.ok) setTicks((t) => without(t, item.id));
    // Online a tick is quiet (the list shows it); offline the toast says it waits.
    return r.ok ? { ok: true, message: r.queued ? r.message : undefined } : { ok: false, message: r.message };
  }

  async function copy() {
    const text = shoppingListText(items);
    try {
      await navigator.clipboard.writeText(text);
      const n = open.items || items.length;
      toast(n === 0 ? "Copied (the list is empty)" : `Copied ${n} item${n === 1 ? "" : "s"}`);
      setCopyFallback(null);
    } catch {
      // No clipboard access (older browser, no permission): show the text to copy by hand.
      setCopyFallback(text);
    }
  }

  return (
    <>
      <PageHeader
        title="Shopping list"
        className="shopping-head"
        actions={
          <Button size="sm" onClick={copy} disabled={items.length === 0}>
            Copy as text
          </Button>
        }
      />
      {copyFallback !== null ? (
        <div className="mb-6 max-w-2xl">
          <label htmlFor="shopping-copy-text" className="label">
            Copy this text
          </label>
          <textarea
            id="shopping-copy-text"
            readOnly
            value={copyFallback}
            rows={Math.min(10, copyFallback.split("\n").length + 1)}
            className="input textarea"
            onFocus={(e) => e.currentTarget.select()}
            autoFocus
          />
        </div>
      ) : null}

      <div className="shopping" data-empty={items.length === 0 || undefined}>
        {items.length > 0 ? (
          <>
            <p className="shopping-figure">
              <Figure value={String(open.pieces)} unit="to buy" size="min(6rem, 24vw)" />
              <span className="shopping-figure-side">
                {open.items} {open.items === 1 ? "item" : "items"}
              </span>
            </p>
            <Rows glide closed className="shopping-list" data-testid="shopping-items">
              {items.map((item) => (
                <ShoppingRow key={item.id} item={item} onTick={(next) => tick(item, next)} />
              ))}
            </Rows>
          </>
        ) : (
          <div className="shopping-empty">
            <StudioView scene={{ kind: "spool", hexes: [], fill: 0, zoom: 3.4 }} className="h-44 w-full" />
            <h2 className="headline">Nothing to buy</h2>
            <p>Staples and spare hotends or plates land here by themselves when they run low. Anything else you add by hand.</p>
            <Link href="/staples/new" className={buttonVariants()} data-testid="shopping-any-brand">
              Keep any brand stocked
            </Link>
          </div>
        )}

        <div className="shopping-side">
          {canReorder || checkedCount > 0 ? (
            <div className="shopping-dock">
              {canReorder ? (
                <Link href="/reorder?shopping=1" className={buttonVariants({ variant: "primary", className: "flex-1" })} data-testid="shopping-reorder">
                  Reorder
                </Link>
              ) : null}
              {checkedCount > 0 ? (
                <Button
                  className="flex-1"
                  disabled={clearing}
                  onClick={() =>
                    startClearing(async () => {
                      const r = await clearCheckedShoppingAction();
                      toast(r.message ?? "Done", { tone: r.ok ? "success" : "error" });
                      requestBadgeRefresh();
                    })
                  }
                >
                  Clear ticked ({checkedCount})
                </Button>
              ) : null}
            </div>
          ) : null}
          <AddItem products={products} rule={items.length > 0} />
        </div>
        {children}
      </div>
    </>
  );
}

function ShoppingRow({ item, onTick }: { item: ShoppingListItem; onTick: (next: boolean) => Promise<ActionState> }) {
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  const run = (fn: () => Promise<ActionState>) =>
    startTransition(async () => {
      const r = await fn();
      if (!r.ok) toast(r.message ?? "Couldn't save that", { tone: "error" });
      else if (r.message) toast(r.message);
      requestBadgeRefresh();
    });
  const source = SOURCE_LABEL[item.source];
  const { name, sub } = itemLines(item);

  return (
    <li className="shopping-item" data-testid={`shopping-item-${item.id}`} data-checked={item.checked ? "1" : "0"}>
      <label className="shopping-tick">
        <input type="checkbox" checked={item.checked} aria-label={`Ticked off: ${item.title}`} onChange={(e) => {
            // Started outside the transition: the tick has to show at once.
            const saving = onTick(e.target.checked);
            run(() => saving);
          }} />
      </label>

      {item.thumb ? (
        <StockSpoolView spool={item.thumb} picture={item.thumb.picture} full={item.checked} className="shopping-spool" />
      ) : item.part ? (
        <span className="shopping-spool shopping-part">
          <ItemPicture picture={item.part.picture} drawing={item.part.drawing} alt="" size="md" decorative />
        </span>
      ) : null}

      <div className="shopping-text">
        <div className="shopping-top">
          <p className="shopping-name">
            {/* Read out and found under the product's whole name; the brand stands on its own line. */}
            {name === item.title ? (
              name
            ) : (
              <>
                <span className="sr-only">{item.title}</span>
                <span aria-hidden="true">{name}</span>
              </>
            )}
          </p>
          <button
            type="button"
            className="shopping-x"
            aria-label={`Remove: ${item.title}`}
            title={item.source === "manual" ? "Remove" : "Remove until it's restocked"}
            disabled={pending}
            onClick={() => run(() => removeShoppingItemAction({ id: item.id }))}
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
        {item.swatch ? <SwatchHex name={item.swatch.colorName} hex={item.swatch.hex} /> : null}
        {sub ? <p aria-hidden={name !== item.title || undefined}>{sub}</p> : null}
        {source || item.detail ? (
          <p>
            {source ? <span>{source}</span> : null}
            {source && item.detail ? " · " : null}
            {item.detail ? <span>{item.detail}</span> : null}
          </p>
        ) : null}
        {item.note ? <p>{item.note}</p> : null}
        {item.suggestion ? <SuggestionLines suggestion={item.suggestion} /> : null}
        <div className="shopping-foot">
          <div className="min-w-0">
            {item.price ? (
              <p className="shopping-price">
                {formatMoney(item.price.cents, item.price.currency)}
                {item.price.wasCents !== null ? (
                  <span>
                    was <s>{formatMoney(item.price.wasCents, item.price.currency)}</s>
                  </span>
                ) : null}
              </p>
            ) : null}
            {item.storeUrl ? (
              <a href={item.storeUrl} target="_blank" rel="noopener noreferrer" className="link shopping-store">
                Store
                <span className="sr-only"> for {item.title} (opens in a new tab)</span>
              </a>
            ) : null}
          </div>
          <div className="stepper shopping-qty" role="group" aria-label={`Quantity of ${item.title}`}>
            <button
              type="button"
              className="stepper-button"
              aria-label="One less"
              disabled={pending || item.quantity <= 1}
              onClick={() => run(() => setShoppingQuantityAction({ id: item.id, quantity: item.quantity - 1 }))}
            >
              <Minus className="size-4" aria-hidden="true" />
            </button>
            <span className="shopping-count" data-testid="shopping-qty">
              {item.quantity}
            </span>
            <button
              type="button"
              className="stepper-button"
              aria-label="One more"
              disabled={pending || item.quantity >= 999}
              onClick={() => run(() => setShoppingQuantityAction({ id: item.id, quantity: item.quantity + 1 }))}
            >
              <Plus className="size-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </li>
  );
}

/** Any-brand staple: which product to buy (bought last), what else fits, and the rule's page. */
function SuggestionLines({ suggestion }: { suggestion: NonNullable<ShoppingListItem["suggestion"]> }) {
  return (
    <div data-testid="shopping-suggestion">
      <p>
        {suggestion.buyLabel ? (
          <>
            Buy: <span className="font-semibold text-fg">{suggestion.buyLabel}</span> (bought last)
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
      <Link href={`/staples/${suggestion.groupId}`} className="link shopping-store">
        Edit any-brand rule
      </Link>
    </div>
  );
}

/** `rule`: also offer the any-brand staple (an empty list does that by itself). */
function AddItem({ products, rule }: { products: readonly ProductPickerItem[]; rule: boolean }) {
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
  const moreTrouble = Boolean(fieldError(state, "storeUrl") || fieldError(state, "note"));

  return (
    <Section title="Add an item" className="shopping-add">
      <form key={formKey} action={formAction} className="mt-1 flex flex-col gap-4">
        <Field label="What to buy" error={fieldError(state, "title")} hint="Leave blank when you pick a product below.">
          <Input name="title" defaultValue={fieldValue(state, "title")} maxLength={200} autoComplete="off" />
        </Field>
        <Field label="Product" optional error={fieldError(state, "productId")}>
          <ProductPicker items={products} name="productId" defaultValue={fieldValue(state, "productId")} footer={null} placeholder="Search your products" />
        </Field>
        <Field label="How many?" error={fieldError(state, "quantity")}>
          <QuantityStepper name="quantity" defaultValue={Number(fieldValue(state, "quantity")) || 1} min={1} max={999} />
        </Field>
        <details open={moreTrouble || undefined}>
          <summary className="link shopping-more">More</summary>
          <div className="mt-3 flex flex-col gap-4">
            <Field label="Store link" optional error={fieldError(state, "storeUrl")} hint="For a product, its own store link is used when this is blank.">
              <Input name="storeUrl" type="url" inputMode="url" placeholder="https://" defaultValue={fieldValue(state, "storeUrl")} autoComplete="off" />
            </Field>
            <Field label="Note" optional error={fieldError(state, "note")}>
              <Input name="note" defaultValue={fieldValue(state, "note")} maxLength={500} autoComplete="off" />
            </Field>
          </div>
        </details>
        {!state.ok ? <FormMessage state={state} /> : null}
        <SubmitButton variant="secondary" pendingLabel="Adding…" size="block">
          Add to list
        </SubmitButton>
      </form>
      {rule ? (
        <Link href="/staples/new" className="link shopping-more mt-2" data-testid="shopping-any-brand">
          Keep any brand stocked
        </Link>
      ) : null}
    </Section>
  );
}
