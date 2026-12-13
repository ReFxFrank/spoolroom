"use client";

import type { ReactNode } from "react";
import { useFieldContext } from "@/components/forms/field";
import { cn } from "@/lib/utils";

export type SegmentedOption<V extends string = string> = {
  value: V;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
};

type SegmentedControlProps<V extends string> = {
  /** Form field name: the selected value submits like any radio group. */
  name: string;
  options: readonly SegmentedOption<V>[];
  /** Controlled value. Omit (and use defaultValue) for an uncontrolled form field. */
  value?: V;
  defaultValue?: V;
  onChange?: (value: V) => void;
  size?: "md" | "sm";
  /** Accessible name when not inside a <Field> (Field labels it automatically). */
  "aria-label"?: string;
  disabled?: boolean;
  className?: string;
};

/**
 * Segmented control (2-5 short options). Native radio inputs under the hood,
 * so arrow keys, form submission and screen readers behave like a radio group
 * with no extra wiring.
 *
 *   <SegmentedControl name="status" value={status} onChange={setStatus}
 *     options={[{ value: "sealed", label: "Sealed" }, { value: "open", label: "Open" }]} />
 */
export function SegmentedControl<V extends string>({
  name,
  options,
  value,
  defaultValue,
  onChange,
  size = "md",
  disabled,
  className,
  ...rest
}: SegmentedControlProps<V>) {
  const field = useFieldContext();
  const controlled = value !== undefined;

  return (
    <div
      role="radiogroup"
      aria-label={rest["aria-label"]}
      aria-labelledby={rest["aria-label"] ? undefined : field?.labelId}
      aria-describedby={field?.describedBy}
      aria-invalid={field?.invalid || undefined}
      className={cn("segmented", size === "sm" && "segmented-sm", className)}
      // min-content: a column is never narrower than its longest word, so labels wrap, never truncate.
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(min-content, 1fr))` }}
    >
      {options.map((opt) => (
        <label key={opt.value} className="segmented-option" data-disabled={disabled || opt.disabled || undefined}>
          <input
            type="radio"
            name={name}
            value={opt.value}
            className="sr-only"
            disabled={disabled || opt.disabled}
            {...(controlled
              ? { checked: value === opt.value, onChange: () => onChange?.(opt.value) }
              : { defaultChecked: defaultValue === opt.value, onChange: () => onChange?.(opt.value) })}
          />
          {opt.icon ? <span aria-hidden="true">{opt.icon}</span> : null}
          <span className="segmented-label">{opt.label}</span>
        </label>
      ))}
    </div>
  );
}
