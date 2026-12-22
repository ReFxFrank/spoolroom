"use client";

import Link from "next/link";
import { fieldError } from "@/components/forms/action-state";
import { Button } from "@/components/ui/button";
import { Field, Input, NumberInput, Select } from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented";
import { QuantityStepper } from "@/components/ui/stepper";
import { formatMoney } from "@/lib/format";
import { addButtonLabel, placesFitInARow, receiveButtonLabel } from "./flow-logic";
import type { ConfirmDefaultsView, LocationChoice, OrderedSpoolView, ScanSaveState } from "./flow-types";

/**
 * How many, for how much, and where to: the part both confirm sheets share. Every field has a
 * value already, so nothing here has to be touched.
 */
export function ConfirmFields({
  state,
  defaults,
  locations,
  ordered,
  receiving,
  receiveN,
  quantity,
  onQuantityChange,
  onLeave,
}: {
  state: ScanSaveState;
  defaults: ConfirmDefaultsView;
  locations: LocationChoice[];
  ordered: OrderedSpoolView[];
  /** The box is one that was ordered: count what arrived instead of adding. */
  receiving: boolean;
  receiveN: number;
  quantity: number;
  onQuantityChange: (quantity: number) => void;
  onLeave: () => void;
}) {
  const lastPaid = defaults.lastPricePaidCents;
  const place = defaults.locationId === null ? "" : String(defaults.locationId);
  const inARow = placesFitInARow(locations.map((l) => l.label));
  return (
    <div className="scan-fields">
      {receiving ? (
        <p className="py-3 text-sm text-fg-2">
          {ordered.length === 1 ? "1 spool" : `${ordered.length} spools`} of this on order:{" "}
          <span className="mono text-fg">{ordered.map((s) => s.code).join(", ")}</span>
        </p>
      ) : null}

      <Field
        className="scan-field"
        label={receiving ? "How many arrived?" : "How many?"}
        error={fieldError(state, "quantity") ?? fieldError(state, "spoolIds")}
      >
        <QuantityStepper
          name="quantity"
          value={receiving ? receiveN : quantity}
          onChange={onQuantityChange}
          min={1}
          max={receiving ? ordered.length : 100}
          className="scan-stepper"
        />
      </Field>

      {receiving ? null : (
        <Field
          className="scan-field"
          label="Price paid"
          hint={lastPaid !== null ? `Per spool. Last paid ${formatMoney(lastPaid, defaults.currency)}.` : "Per spool."}
          error={fieldError(state, "pricePaidCents")}
          optional
        >
          <NumberInput name="pricePaidCents" unit={defaults.currencyUnit} defaultValue={defaults.priceText} placeholder="0.00" enterKeyHint="done" />
        </Field>
      )}

      <Field className="scan-field" label="Location" error={fieldError(state, "locationId")}>
        {inARow ? (
          <SegmentedControl
            name="locationId"
            defaultValue={place}
            options={[...locations.map((l) => ({ value: String(l.id), label: l.label })), { value: "", label: "No location" }]}
            className="scan-field-wide"
          />
        ) : (
          <Select name="locationId" defaultValue={place}>
            <option value="">No location</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </Select>
        )}
      </Field>

      {receiving ? null : (
        <details open={Boolean(fieldError(state, "batchNumber")) || undefined}>
          <summary className="scan-more">More</summary>
          <div className="flex flex-col gap-4 pb-4">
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
    </div>
  );
}

/** The sheet's way out: one ink button, below it the other thing an ordered box can be, above it why saving failed. */
export function ConfirmFooter({
  formId,
  pending,
  disabled,
  receiving,
  hasOrder,
  onSwitch,
  count,
  label,
  error,
}: {
  formId: string;
  pending: boolean;
  disabled: boolean;
  receiving: boolean;
  hasOrder: boolean;
  onSwitch: () => void;
  count: number;
  /** Instead of "Add spool" / "Mark received", while something has to be picked first. */
  label?: string;
  /** Here and not in the form, where it can be out of sight. */
  error?: string | null;
}) {
  return (
    <div className="flex w-full flex-col gap-1">
      {error ? (
        <p className="notice-error mb-2" role="alert">
          {error}
        </p>
      ) : null}
      <Button
        type="submit"
        form={formId}
        variant="primary"
        size="block"
        className="min-h-[3.25rem] text-base"
        disabled={pending || disabled}
        data-testid="scan-confirm-primary"
      >
        {pending ? (receiving ? "Saving…" : "Adding…") : (label ?? (receiving ? receiveButtonLabel(count) : addButtonLabel(count)))}
      </Button>
      {hasOrder ? (
        <Button variant="ghost" size="block" disabled={pending} onClick={onSwitch}>
          {receiving ? "Add as new spool instead" : "Mark the ordered spool received instead"}
        </Button>
      ) : null}
    </div>
  );
}

/** "Box doesn't match? Not this? Pick the product": a question and the way to answer it. */
export function OtherwiseLine({
  question,
  action,
  disabled,
  onClick,
  testId,
}: {
  question: string;
  action: string;
  disabled: boolean;
  onClick: () => void;
  testId: string;
}) {
  return (
    <p className="muted text-sm">
      {question}{" "}
      <button type="button" className="link inline-flex min-h-11 items-center lg:min-h-8" disabled={disabled} onClick={onClick} data-testid={testId}>
        {action}
      </button>
    </p>
  );
}
