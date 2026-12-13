"use client";

import { Minus, Plus } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { useFieldControlProps } from "@/components/forms/field";
import { cn } from "@/lib/utils";
import { clampInt, parseQuantity } from "./stepper-logic";

type QuantityStepperProps = {
  name: string;
  /** Controlled value. Omit (and use defaultValue) for an uncontrolled form field. */
  value?: number;
  defaultValue?: number;
  onChange?: (value: number) => void;
  min?: number;
  max?: number;
  /** Accessible name when not inside a <Field>. */
  "aria-label"?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
};

/**
 * Big − / + buttons around a typeable number (spinbutton). Arrow keys,
 * PageUp/PageDown (±10), Home/End work in the field. Clamps on blur.
 *
 *   <Field label="How many?"><QuantityStepper name="quantity" value={qty} onChange={setQty} /></Field>
 */
export function QuantityStepper({
  name,
  value,
  defaultValue,
  onChange,
  min = 1,
  max = 100,
  id,
  disabled,
  className,
  ...rest
}: QuantityStepperProps) {
  const [inner, setInner] = useState(() => clampInt(defaultValue ?? min, min, max));
  const current = value ?? inner;
  // While typing, show the raw text; null means "show the current value".
  const [draft, setDraft] = useState<string | null>(null);
  const a11y = useFieldControlProps({ id });

  function commit(next: number) {
    const clamped = clampInt(next, min, max);
    if (value === undefined) setInner(clamped);
    onChange?.(clamped);
  }

  function handleText(raw: string) {
    setDraft(raw);
    const parsed = parseQuantity(raw);
    if (parsed !== null && parsed >= min && parsed <= max) commit(parsed);
  }

  function handleBlur() {
    if (draft !== null) {
      const parsed = parseQuantity(draft);
      commit(parsed ?? current);
      setDraft(null);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const steps: Record<string, number> = { ArrowUp: 1, ArrowDown: -1, PageUp: 10, PageDown: -10 };
    if (event.key in steps) {
      event.preventDefault();
      setDraft(null);
      commit(current + steps[event.key]);
    } else if (event.key === "Home") {
      event.preventDefault();
      setDraft(null);
      commit(min);
    } else if (event.key === "End") {
      event.preventDefault();
      setDraft(null);
      commit(max);
    }
  }

  return (
    <div className={cn("stepper", className)}>
      <button
        type="button"
        className="stepper-button"
        aria-label="Decrease"
        disabled={disabled || current <= min}
        onClick={() => {
          setDraft(null);
          commit(current - 1);
        }}
      >
        <Minus className="size-5" aria-hidden="true" />
      </button>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        name={name}
        role="spinbutton"
        aria-valuenow={current}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-label={rest["aria-label"]}
        {...a11y}
        disabled={disabled}
        value={draft ?? String(current)}
        onChange={(e) => handleText(e.target.value)}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onFocus={(e) => e.currentTarget.select()}
        className="stepper-input tabular"
      />
      <button
        type="button"
        className="stepper-button"
        aria-label="Increase"
        disabled={disabled || current >= max}
        onClick={() => {
          setDraft(null);
          commit(current + 1);
        }}
      >
        <Plus className="size-5" aria-hidden="true" />
      </button>
    </div>
  );
}
