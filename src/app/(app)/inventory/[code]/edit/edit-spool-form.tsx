"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState } from "react";
import { INITIAL_ACTION_STATE, fieldError, fieldValue } from "@/components/forms/action-state";
import { Field, Input, NumberInput, Select, Textarea } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { ProductPicker } from "@/components/forms/product-picker";
import { SubmitButton } from "@/components/forms/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import type { ProductPickerItem } from "@/lib/inventory/product-search";
import type { NavigatingActionState } from "../../_lib/action-helpers";
import { updateSpoolAction } from "./actions";

export interface EditableSpool {
  id: number;
  code: string;
  productId: number;
  pricePaid: string;
  purchaseId: string;
  batchNumber: string;
  notes: string;
  orderedAt: string;
  receivedAt: string;
  openedAt: string;
  emptiedAt: string;
  driedAt: string;
  showEmptied: boolean;
}

/** Edit price, purchase, batch, dates and notes. The location changes with "Move" on the detail page. */
export function EditSpoolForm({
  spool,
  productArchived,
  items,
  purchases,
  currencyUnit,
  today,
}: {
  spool: EditableSpool;
  /** The spool's product is archived, so it isn't in the picker: the product field is left out. */
  productArchived: boolean;
  items: readonly ProductPickerItem[];
  purchases: readonly { id: number; label: string }[];
  currencyUnit: string;
  today: string;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [state, formAction] = useActionState(async (prev: NavigatingActionState, formData: FormData) => {
    const result = await updateSpoolAction(prev, formData);
    if (result.ok) {
      toast(result.message ?? "Saved");
      if (result.redirectTo) router.push(result.redirectTo);
    }
    return result;
  }, INITIAL_ACTION_STATE);

  const value = (name: keyof EditableSpool) => fieldValue(state, name) ?? String(spool[name]);
  const detailHref = `/inventory/${spool.code}`;

  return (
    <form action={formAction} className="flex max-w-2xl flex-col gap-4" noValidate>
      <input type="hidden" name="spoolId" value={spool.id} />

      <section className="surface flex flex-col gap-5 p-4 lg:p-5" aria-label="Product and price">
        {productArchived ? (
          <p className="muted text-sm">
            This spool&rsquo;s product is archived, so it can&rsquo;t be changed here. Unarchive it in the catalog first.
          </p>
        ) : (
          <Field
            label="Product"
            hint="Fix a wrong pick here. An estimated remaining weight is rescaled to the new product."
            error={fieldError(state, "productId")}
            required
          >
            <ProductPicker items={items} name="productId" defaultValue={spool.productId} footer={null} />
          </Field>
        )}

        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Price paid" hint="Per spool" error={fieldError(state, "pricePaidCents")} optional>
            <NumberInput
              name="pricePaidCents"
              unit={currencyUnit}
              placeholder="0.00"
              defaultValue={value("pricePaid")}
            />
          </Field>
          <Field label="Purchase" error={fieldError(state, "purchaseId")} optional>
            <Select name="purchaseId" defaultValue={value("purchaseId")}>
              <option value="">Not linked to an order</option>
              {purchases.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </section>

      <section className="surface flex flex-col gap-5 p-4 lg:p-5" aria-label="Dates">
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Ordered" error={fieldError(state, "orderedAt")} optional>
            <Input type="date" name="orderedAt" max={today} defaultValue={value("orderedAt")} />
          </Field>
          <Field label="Received" error={fieldError(state, "receivedAt")} optional>
            <Input type="date" name="receivedAt" max={today} defaultValue={value("receivedAt")} />
          </Field>
          <Field label="Opened" error={fieldError(state, "openedAt")} optional>
            <Input type="date" name="openedAt" max={today} defaultValue={value("openedAt")} />
          </Field>
          {spool.showEmptied ? (
            <Field label="Emptied" error={fieldError(state, "emptiedAt")} optional>
              <Input type="date" name="emptiedAt" max={today} defaultValue={value("emptiedAt")} />
            </Field>
          ) : null}
          <Field label="Dried" error={fieldError(state, "driedAt")} optional>
            <Input type="date" name="driedAt" max={today} defaultValue={value("driedAt")} />
          </Field>
        </div>
      </section>

      <section className="surface flex flex-col gap-5 p-4 lg:p-5" aria-label="Batch and notes">
        <Field label="Batch number" error={fieldError(state, "batchNumber")} optional>
          <Input name="batchNumber" autoComplete="off" defaultValue={value("batchNumber")} />
        </Field>
        <Field label="Notes" error={fieldError(state, "notes")} optional>
          <Textarea name="notes" defaultValue={value("notes")} />
        </Field>
      </section>

      <FormMessage state={state.ok ? null : state} />

      <div className="sticky-actions grid grid-cols-2 gap-2 lg:flex">
        <Link href={detailHref} className={buttonVariants({ variant: "secondary" })}>
          Cancel
        </Link>
        <SubmitButton>Save changes</SubmitButton>
      </div>
    </form>
  );
}
