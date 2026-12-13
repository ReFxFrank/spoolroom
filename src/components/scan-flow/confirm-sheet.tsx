"use client";

import { PackageCheck } from "lucide-react";
import Link from "next/link";
import { useId, useState, useTransition, type FormEvent } from "react";
import { addScannedSpoolsAction, receiveScannedSpoolsAction } from "@/app/(app)/scan/actions";
import { fieldError, INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { ProductThumb } from "@/components/pictures/product-thumb";
import { Swatch } from "@/components/swatch";
import { Button } from "@/components/ui/button";
import { Field, Input, NumberInput, Select } from "@/components/ui/field";
import { Sheet } from "@/components/ui/sheet";
import { QuantityStepper } from "@/components/ui/stepper";
import { formatGrams, formatMoney } from "@/lib/format";
import { pickerSwatchHex } from "@/lib/inventory/product-search";
import { addButtonLabel, packagingSwitchLabel, receiveButtonLabel, receiveCount } from "./flow-logic";
import type { KnownScanView, ScanSaveState } from "./flow-types";

export type ConfirmSaved = { kind: "added" | "received"; codes: string[]; spoolIds: number[] };

type ConfirmSheetProps = {
  open: boolean;
  view: KnownScanView;
  /** Lives in the flow so scanning the same box again can add one. */
  quantity: number;
  onQuantityChange: (quantity: number) => void;
  onDismiss: () => void;
  /** A link in the sheet leads elsewhere: end the scan flow and close the camera first. */
  onLeave: () => void;
  onSaved: (saved: ConfirmSaved) => void;
  /**
   * "Not this? Pick the product": the barcode is saved for the wrong product (for example a
   * catalog code learned as a spool that turns out to be on a refill box). Opens the learn sheet,
   * which re-points the code to the product the owner picks.
   */
  onNotThis?: () => void;
  /**
   * The code is a catalog GTIN learned for this packaging (view.packagingSwitch): "It's a refill,
   * not a spool" reopens the catalog color with the other packaging selected.
   */
  onSwitchPackaging?: () => void;
};

/**
 * The confirm sheet: one screen between a known scan and a saved spool. Everything is prefilled
 * (quantity 1, last price paid, sticky shelf), so the only required tap is the big primary button
 * at the bottom. When the product has spools on order, "Mark received" leads and "Add as new
 * spool instead" is the way out. "Not this? Pick the product" fixes a barcode saved for the
 * wrong product.
 */
export function ConfirmSheet({
  open,
  view,
  quantity,
  onQuantityChange,
  onDismiss,
  onLeave,
  onSaved,
  onNotThis,
  onSwitchPackaging,
}: ConfirmSheetProps) {
  const switchFrom = view.packagingSwitch?.repoint.fromFormat ?? null;
  const ordered = view.orderedSpools;
  const [mode, setMode] = useState<"receive" | "add">(ordered.length > 0 ? "receive" : "add");
  const [state, setState] = useState<ScanSaveState>(INITIAL_ACTION_STATE);
  const [pending, startTransition] = useTransition();
  const formId = `scan-confirm-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const product = view.product;
  const receiving = mode === "receive" && ordered.length > 0;
  const receiveN = receiveCount(ordered.length, quantity);
  const blocked = product.archived && !receiving;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || blocked) return;
    const formData = new FormData(event.currentTarget);
    formData.set("productId", String(product.id));
    if (receiving) {
      formData.set("spoolIds", ordered.slice(0, receiveN).map((s) => s.id).join(","));
    }
    startTransition(async () => {
      let result: ScanSaveState;
      try {
        result = receiving
          ? await receiveScannedSpoolsAction(INITIAL_ACTION_STATE, formData)
          : await addScannedSpoolsAction(INITIAL_ACTION_STATE, formData);
      } catch {
        result = { ok: false, message: "Couldn't reach Spoolroom, so nothing was saved. Check the connection and try again." };
      }
      setState(result);
      if (result.ok && result.codes && result.spoolIds) {
        onSaved({ kind: receiving ? "received" : "added", codes: result.codes, spoolIds: result.spoolIds });
      }
    });
  }

  const primaryLabel = receiving ? receiveButtonLabel(receiveN) : addButtonLabel(quantity);
  const lastPaid = view.defaults.lastPricePaidCents;

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        // Closing while a save is in flight is fine: the save still finishes and its toast shows.
        if (!o) onDismiss();
      }}
      title={receiving ? "On order" : "Add to inventory"}
      description={
        <>
          Barcode <span className="mono">{view.display}</span>
        </>
      }
      footer={
        <div className="flex w-full flex-col gap-2">
          {ordered.length > 0 ? (
            <Button
              variant="ghost"
              size="block"
              disabled={pending}
              onClick={() => {
                setState(INITIAL_ACTION_STATE);
                setMode(receiving ? "add" : "receive");
              }}
            >
              {receiving ? "Add as new spool instead" : "Mark the ordered spool received instead"}
            </Button>
          ) : null}
          <Button type="submit" form={formId} variant="primary" size="block" disabled={pending || blocked} data-testid="scan-confirm-primary">
            {pending ? (receiving ? "Saving…" : "Adding…") : primaryLabel}
          </Button>
        </div>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="flex flex-col gap-4 pb-1" noValidate>
        {/* Product card: the swatch always shows its color name and hex next to it. */}
        <div className="flex items-center gap-3 rounded-[var(--radius-control)] border border-line p-3" data-testid="scan-confirm-product">
          <ProductThumb product={product} picture={product.picture} size="md" />
          {/* The swatch keeps its full color name and hex (it wraps, never cut off); the product line sits under it. */}
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Swatch name={product.colorName} hex={pickerSwatchHex(product)} size="lg" wrap />
            <div className="min-w-0">
              <p className="text-sm font-medium break-words text-fg">
                {[product.brandName, product.line ?? product.material].filter(Boolean).join(" ")}
              </p>
              <p className="muted text-xs break-words">
                {[product.line ? product.material : null, formatGrams(product.netWeightG), product.format !== "spool" ? product.format : null]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
          </div>
        </div>

        {blocked ? (
          <p className="notice-error" role="alert">
            <span>
              This product is archived.{" "}
              <Link href={`/catalog/${product.id}`} className="link" onClick={onLeave}>
                Unarchive it in the catalog
              </Link>{" "}
              to add spools.
            </span>
          </p>
        ) : null}

        {receiving ? (
          <p className="flex items-start gap-2 text-sm text-fg-2">
            <PackageCheck className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" />
            <span>
              {ordered.length === 1 ? "1 spool" : `${ordered.length} spools`} of this on order:{" "}
              <span className="mono">{ordered.map((s) => s.code).join(", ")}</span>
            </span>
          </p>
        ) : null}

        <Field label={receiving ? "How many arrived?" : "How many?"} error={fieldError(state, "quantity") ?? fieldError(state, "spoolIds")}>
          <QuantityStepper
            name="quantity"
            value={receiving ? receiveN : quantity}
            onChange={onQuantityChange}
            min={1}
            max={receiving ? ordered.length : 100}
          />
        </Field>

        {receiving ? null : (
          <Field
            label="Price paid"
            hint={lastPaid !== null ? `Per spool. Last paid ${formatMoney(lastPaid, view.defaults.currency)}.` : "Per spool."}
            error={fieldError(state, "pricePaidCents")}
            optional
          >
            <NumberInput
              name="pricePaidCents"
              unit={view.defaults.currencyUnit}
              defaultValue={view.defaults.priceText}
              placeholder="0.00"
              enterKeyHint="done"
            />
          </Field>
        )}

        <Field label="Location" error={fieldError(state, "locationId")}>
          <Select name="locationId" defaultValue={view.defaults.locationId === null ? "" : String(view.defaults.locationId)}>
            <option value="">No location</option>
            {view.locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </Select>
        </Field>

        {receiving ? null : (
          <details className="group" open={Boolean(fieldError(state, "batchNumber")) || undefined}>
            <summary className="link inline-flex min-h-11 cursor-pointer items-center text-sm lg:min-h-0">More</summary>
            <div className="mt-3 flex flex-col gap-4">
              <Field label="Batch number" error={fieldError(state, "batchNumber")} optional>
                <Input name="batchNumber" autoComplete="off" autoCapitalize="characters" />
              </Field>
              <p className="muted text-sm">
                Unboxing a whole order with shipping and tax?{" "}
                <Link href="/receive" className="link" onClick={onLeave}>
                  Receive a delivery
                </Link>
              </p>
            </div>
          </details>
        )}

        {state.message && !state.ok ? (
          <p className="notice-error" role="alert">
            {state.message}
          </p>
        ) : null}

        {onSwitchPackaging && switchFrom ? (
          <p className="muted text-sm">
            Other packaging?{" "}
            <button
              type="button"
              className="link inline-flex min-h-11 items-center lg:min-h-0"
              disabled={pending}
              onClick={onSwitchPackaging}
              data-testid="scan-known-switch-packaging"
            >
              {packagingSwitchLabel(switchFrom)}
            </button>
          </p>
        ) : null}

        {onNotThis ? (
          <p className="muted text-sm">
            Box doesn&apos;t match?{" "}
            <button
              type="button"
              className="link inline-flex min-h-11 items-center lg:min-h-0"
              disabled={pending}
              onClick={onNotThis}
              data-testid="scan-known-not-this"
            >
              Not this? Pick the product
            </button>
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}
