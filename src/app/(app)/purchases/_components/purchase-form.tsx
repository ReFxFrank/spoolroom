"use client";

import Link from "next/link";
import { useActionState, useId, useState } from "react";
import { fieldError, fieldValue, INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { Field, Input, NumberInput, Textarea } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { formatMoney, parseMoneyToCents } from "@/lib/format";
import { computeFormTotalCents } from "./money";

export type PurchaseFormValues = {
  id?: number;
  vendor: string;
  orderNumber: string;
  orderedAt: string;
  receivedAt: string;
  subtotalCents: string;
  shippingCents: string;
  taxCents: string;
  discountCents: string;
  totalCents: string;
  currency: string;
  notes: string;
};

type MoneyKey = "subtotalCents" | "shippingCents" | "taxCents" | "discountCents" | "totalCents";

type PurchaseFormProps = {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  defaults: PurchaseFormValues;
  /** Sum of the linked spools' prices, used for the total when no subtotal is entered. */
  spoolsTotalCents?: number | null;
  vendorSuggestions: readonly string[];
  submitLabel: string;
  cancelHref: string;
};

/** Add / edit a purchase. Money fields take typed amounts ("24.99"); the server converts to cents. */
export function PurchaseForm({
  action,
  defaults,
  spoolsTotalCents = null,
  vendorSuggestions,
  submitLabel,
  cancelHref,
}: PurchaseFormProps) {
  const [state, formAction] = useActionState(action, INITIAL_ACTION_STATE);
  const value = (k: keyof PurchaseFormValues) => fieldValue(state, k) ?? String(defaults[k] ?? "");
  const [money, setMoney] = useState<Record<MoneyKey, string>>({
    subtotalCents: defaults.subtotalCents,
    shippingCents: defaults.shippingCents,
    taxCents: defaults.taxCents,
    discountCents: defaults.discountCents,
    totalCents: defaults.totalCents,
  });
  const [currency, setCurrency] = useState(defaults.currency || "USD");
  const vendorListId = `${useId().replace(/[^a-zA-Z0-9_-]/g, "")}-vendors`;

  const code = /^[A-Za-z]{3}$/.test(currency.trim()) ? currency.trim().toUpperCase() : "USD";
  const unit = code === "USD" ? "$" : undefined;
  const auto = computeFormTotalCents(money, spoolsTotalCents);
  const totalHint =
    auto === null
      ? "Enter the subtotal, or leave both empty to add up the spool prices."
      : parseMoneyToCents(money.totalCents) !== null
        ? `Entered total wins. Worked out from the fields: ${formatMoney(auto, code)}.`
        : `Leave empty to use ${formatMoney(auto, code)}${
            parseMoneyToCents(money.subtotalCents) === null ? " (from the spool prices)" : ""
          }.`;

  const shownTotal = parseMoneyToCents(money.totalCents) ?? auto;

  function moneyInput(name: MoneyKey) {
    return (
      <NumberInput
        name={name}
        unit={unit}
        placeholder="0.00"
        defaultValue={fieldValue(state, name) ?? defaults[name]}
        onChange={(e) => setMoney((m) => ({ ...m, [name]: e.target.value }))}
      />
    );
  }

  return (
    <form action={formAction} className="flex flex-col gap-5" noValidate>
      {defaults.id ? <input type="hidden" name="id" value={defaults.id} /> : null}
      <FormMessage state={state} />

      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Vendor" required error={fieldError(state, "vendor")}>
          <Input name="vendor" required maxLength={120} list={vendorListId} autoComplete="off" defaultValue={value("vendor")} />
        </Field>
        <datalist id={vendorListId}>
          {vendorSuggestions.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
        <Field label="Order number" optional error={fieldError(state, "orderNumber")}>
          <Input
            name="orderNumber"
            maxLength={120}
            autoComplete="off"
            spellCheck={false}
            className="mono"
            defaultValue={value("orderNumber")}
          />
        </Field>
        <Field label="Ordered" optional error={fieldError(state, "orderedAt")}>
          <Input type="date" name="orderedAt" defaultValue={value("orderedAt")} />
        </Field>
        <Field label="Received" optional error={fieldError(state, "receivedAt")} hint="Leave empty while it's on the way.">
          <Input type="date" name="receivedAt" defaultValue={value("receivedAt")} />
        </Field>
      </div>

      <fieldset className="flex flex-col gap-4">
        <legend className="section-title mb-3">Money</legend>
        {shownTotal !== null ? (
          <p className="orders-total" aria-hidden="true">
            {formatMoney(shownTotal, code)}
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Subtotal" optional error={fieldError(state, "subtotalCents")}>
            {moneyInput("subtotalCents")}
          </Field>
          <Field label="Shipping" optional error={fieldError(state, "shippingCents")}>
            {moneyInput("shippingCents")}
          </Field>
          <Field label="Tax" optional error={fieldError(state, "taxCents")}>
            {moneyInput("taxCents")}
          </Field>
          <Field label="Discount" optional error={fieldError(state, "discountCents")}>
            {moneyInput("discountCents")}
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Field label="Total paid" optional hint={totalHint} error={fieldError(state, "totalCents")}>
            {moneyInput("totalCents")}
          </Field>
          <Field label="Currency" error={fieldError(state, "currency")}>
            <Input
              name="currency"
              maxLength={3}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              className="uppercase"
              defaultValue={fieldValue(state, "currency") ?? defaults.currency}
              onChange={(e) => setCurrency(e.target.value)}
            />
          </Field>
        </div>
      </fieldset>

      <Field label="Notes" optional error={fieldError(state, "notes")}>
        <Textarea name="notes" maxLength={2000} defaultValue={value("notes")} />
      </Field>

      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Link href={cancelHref} className={buttonVariants({ variant: "secondary" })}>
          Cancel
        </Link>
        <SubmitButton className="sm:min-w-36">{submitLabel}</SubmitButton>
      </div>
    </form>
  );
}
