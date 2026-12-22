"use client";

import { useRouter } from "next/navigation";
import { useActionState, useMemo, useState } from "react";
import { INITIAL_ACTION_STATE, fieldError, fieldValue } from "@/components/forms/action-state";
import { Field, Input, NumberInput, Select, Textarea } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { mergeProductItems, pickerItemFromCatalog } from "@/components/catalog-picker/catalog-picker-logic";
import { ProductCatalogPicker } from "@/components/catalog-picker/product-catalog-picker";
import { LabelPhotoButton } from "@/components/label-photo/label-photo-button";
import { labelManualProductHref, type LabelConfirmed } from "@/components/label-photo/label-photo-logic";
import { SegmentedControl } from "@/components/ui/segmented";
import { QuantityStepper } from "@/components/ui/stepper";
import { useToast } from "@/components/ui/toast";
import type { LocationOption } from "@/lib/inventory/locations";
import type { ProductPickerItem } from "@/lib/inventory/product-search";
import type { NewSpoolStatus } from "@/lib/inventory/schemas";
import { ProductSpool } from "../_components/product-spool";
import type { NavigatingActionState } from "../_lib/action-helpers";
import { centsToInput } from "../_lib/currency";
import { addSpoolsAction } from "./actions";

export interface AddSpoolsInitial {
  productId: number | null;
  status: NewSpoolStatus;
  priceCents: number | null;
  /** "" = no purchase, "new" = new order from vendor + order number, else a purchase id. */
  purchaseChoice: string;
  vendor: string;
  locationId: number | null;
}

const STATUS_OPTIONS: readonly { value: NewSpoolStatus; label: string }[] = [
  { value: "sealed", label: "Sealed" },
  { value: "ordered", label: "Ordered" },
  { value: "open", label: "Open" },
  { value: "loaded", label: "Loaded" },
];

export function AddSpoolsForm({
  items,
  locations,
  purchases,
  vendors,
  priceDefaults,
  initial,
  today,
  currencyUnit,
  returnPurchaseId = null,
}: {
  items: readonly ProductPickerItem[];
  locations: readonly LocationOption[];
  purchases: readonly { id: number; label: string }[];
  vendors: readonly string[];
  priceDefaults: Readonly<Record<number, number>>;
  initial: AddSpoolsInitial;
  /** Local "YYYY-MM-DD" from the server, so date defaults don't depend on render timing. */
  today: string;
  currencyUnit: string;
  /** Opened from a purchase page: go back there after saving if the spools joined that order. */
  returnPurchaseId?: number | null;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [productId, setProductId] = useState<number | null>(initial.productId);
  const [status, setStatus] = useState<NewSpoolStatus>(initial.status);
  const [quantity, setQuantity] = useState(1);
  const [price, setPrice] = useState(centsToInput(initial.priceCents));
  const [priceTouched, setPriceTouched] = useState(false);
  const [purchaseChoice, setPurchaseChoice] = useState(initial.purchaseChoice);
  const [locationId, setLocationId] = useState(initial.locationId === null ? "" : String(initial.locationId));
  const [statusNote, setStatusNote] = useState<string | null>(null);
  /** Products chosen from a label photo that the server list doesn't have yet (until the refresh lands). */
  const [labelItems, setLabelItems] = useState<ProductPickerItem[]>([]);
  const pickerItems = useMemo(() => mergeProductItems(items, labelItems), [items, labelItems]);

  const [state, formAction] = useActionState(async (prev: NavigatingActionState, formData: FormData) => {
    const result = await addSpoolsAction(prev, formData);
    if (result.ok) {
      toast(result.message ?? "Spools added");
      if (result.redirectTo) router.push(result.redirectTo);
    }
    return result;
  }, INITIAL_ACTION_STATE);

  const manualLocations = locations.filter((l) => l.printerId === null);
  const slotLocations = locations.filter((l) => l.printerId !== null);
  const ordered = status === "ordered";
  const opened = status === "open" || status === "loaded";
  // A printer slot holds one spool (the server enforces it too).
  const inSlot = slotLocations.some((l) => String(l.id) === locationId);

  function handleProduct(item: ProductPickerItem | null) {
    setProductId(item?.id ?? null);
    // Prefill the price for the new product unless one was typed.
    if (!priceTouched) setPrice(centsToInput(item ? priceDefaults[item.id] : null));
  }

  /** "Read a label": the confirmed product is selected (a catalog color was already added as a product). */
  function handleLabel(confirmed: LabelConfirmed) {
    if (confirmed.kind === "manual") {
      router.push(labelManualProductHref(confirmed.prefill, "/inventory/new"));
      return;
    }
    const chosenId = confirmed.productId;
    if (chosenId === null) return;
    const known = pickerItems.find((it) => it.id === chosenId);
    const netWeightG = confirmed.selection.kind === "catalog" ? confirmed.selection.netWeightG : null;
    const item = known ?? (confirmed.pick.kind === "catalog" ? pickerItemFromCatalog(chosenId, confirmed.pick, netWeightG) : null);
    if (item) {
      if (!known) setLabelItems((prev) => [...prev.filter((it) => it.id !== chosenId), item]);
      handleProduct(item);
    } else {
      setProductId(chosenId);
    }
    router.refresh();
  }

  function handleLocation(value: string) {
    setLocationId(value);
    const loc = locations.find((l) => String(l.id) === value);
    if (loc && loc.printerId !== null) setQuantity(1);
    if (loc && loc.printerId !== null && (status === "sealed" || status === "open")) {
      setStatus("loaded");
      setStatusNote("Spools in a printer slot are marked loaded.");
    } else {
      setStatusNote(null);
    }
  }

  return (
    <form action={formAction} className="inventory-new" noValidate>
      {returnPurchaseId !== null ? <input type="hidden" name="returnPurchaseId" value={returnPurchaseId} /> : null}
      <section className="flex flex-col gap-5" aria-label="Product and quantity">
        <ProductSpool item={pickerItems.find((it) => it.id === productId) ?? null} fill={1} />
        <LabelPhotoButton
          className="inventory-label-photo"
          label="Read a label"
          reviewDescription="Pick the product and it's filled in below. Nothing is saved until you add the spools."
          onConfirm={handleLabel}
        />
        <Field
          label="Product"
          error={fieldError(state, "productId")}
          hint={productId === null ? "Type to search your products and the filament catalog." : undefined}
          required
        >
          <ProductCatalogPicker
            items={pickerItems}
            name="productId"
            value={productId}
            onSelect={handleProduct}
            addProductHref={`/catalog/new?returnTo=${encodeURIComponent("/inventory/new")}`}
            autoFocus={initial.productId === null}
            hideSummary
          />
        </Field>

        <div className="inventory-pair">
          <Field
            label="How many"
            hint={inSlot ? "A printer slot holds one spool." : undefined}
            error={fieldError(state, "quantity")}
          >
            <QuantityStepper name="quantity" value={quantity} onChange={setQuantity} min={1} max={inSlot ? 1 : 100} />
          </Field>
          <Field label="Price paid" hint="Per spool" error={fieldError(state, "pricePaidCents")} optional>
            <NumberInput
              name="pricePaidCents"
              unit={currencyUnit}
              placeholder="0.00"
              value={price}
              onChange={(e) => {
                setPrice(e.target.value);
                setPriceTouched(true);
              }}
            />
          </Field>
        </div>

        <Field
          label="Status"
          error={fieldError(state, "status")}
          hint={statusNote ?? (ordered ? "Not here yet. Mark it received when it arrives." : undefined)}
        >
          <SegmentedControl
            name="status"
            options={STATUS_OPTIONS}
            value={status}
            onChange={(v) => {
              setStatus(v);
              setStatusNote(null);
            }}
          />
        </Field>
      </section>

      <section className="flex flex-col gap-5" aria-label="Where and when">
        <Field
          label="Location"
          error={fieldError(state, "locationId")}
          hint={status === "loaded" && slotLocations.length > 0 ? "Pick the AMS slot it's loaded in." : undefined}
          optional
        >
          <Select name="locationId" value={locationId} onChange={(e) => handleLocation(e.target.value)}>
            <option value="">No location</option>
            {manualLocations.length > 0 ? (
              <optgroup label="Shelves and boxes">
                {manualLocations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {slotLocations.length > 0 ? (
              <optgroup label="Printer slots">
                {slotLocations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </Select>
        </Field>

        <div className="inventory-pair">
          {ordered ? (
            <Field label="Ordered on" error={fieldError(state, "orderedAt")} key="orderedAt">
              <Input type="date" name="orderedAt" defaultValue={fieldValue(state, "orderedAt") ?? today} max={today} />
            </Field>
          ) : (
            <Field label="Received on" error={fieldError(state, "receivedAt")} key="receivedAt">
              <Input type="date" name="receivedAt" defaultValue={fieldValue(state, "receivedAt") ?? today} max={today} />
            </Field>
          )}
          {opened ? (
            <Field label="Opened on" error={fieldError(state, "openedAt")} key="openedAt">
              <Input type="date" name="openedAt" defaultValue={fieldValue(state, "openedAt") ?? today} max={today} />
            </Field>
          ) : null}
        </div>

        <Field label="Purchase" error={fieldError(state, "purchaseId")} optional>
          <Select name="purchaseId" value={purchaseChoice} onChange={(e) => setPurchaseChoice(e.target.value)}>
            <option value="">Not linked to an order</option>
            <option value="new">New order…</option>
            {purchases.length > 0 ? (
              <optgroup label="Recent orders">
                {purchases.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </Select>
        </Field>

        {purchaseChoice === "new" ? (
          <div className="inventory-pair">
            <Field label="Vendor" error={fieldError(state, "vendor")} required>
              <Input
                name="vendor"
                list="vendor-suggestions"
                autoComplete="off"
                defaultValue={fieldValue(state, "vendor") ?? initial.vendor}
                placeholder="Bambu Lab store"
              />
            </Field>
            <Field
              label="Order number"
              hint="An order you already entered is reused."
              error={fieldError(state, "orderNumber")}
              optional
            >
              <Input
                name="orderNumber"
                autoComplete="off"
                defaultValue={fieldValue(state, "orderNumber") ?? ""}
              />
            </Field>
            <datalist id="vendor-suggestions">
              {vendors.map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
          </div>
        ) : null}

        <details className="group" open={Boolean(fieldError(state, "batchNumber") || fieldError(state, "notes")) || undefined}>
          <summary className="link inline-flex min-h-11 cursor-pointer items-center text-sm lg:min-h-6">
            Batch number and notes
          </summary>
          <div className="mt-3 flex flex-col gap-5">
            <Field label="Batch number" error={fieldError(state, "batchNumber")} optional>
              <Input name="batchNumber" autoComplete="off" defaultValue={fieldValue(state, "batchNumber") ?? ""} />
            </Field>
            <Field label="Notes" error={fieldError(state, "notes")} optional>
              <Textarea name="notes" defaultValue={fieldValue(state, "notes") ?? ""} />
            </Field>
          </div>
        </details>
      </section>

      <FormMessage state={state.ok ? null : state} />

      <div className="sticky-actions">
        <SubmitButton size="block" className="lg:w-auto" pendingLabel="Adding…">
          {quantity === 1 ? "Add spool" : `Add ${quantity} spools`}
        </SubmitButton>
      </div>
    </form>
  );
}
