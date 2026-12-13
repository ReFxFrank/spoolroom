"use client";

import { ChevronDown } from "lucide-react";
import { createContext, useContext, useId, type ComponentProps, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Labelled form field. The label is always visible; hint and error render
 * under the control, and the control inside gets id / aria-describedby /
 * aria-invalid wired automatically through context.
 *
 *   <Field label="Price paid" hint="Per spool" error={fieldError(state, "pricePaid")} optional>
 *     <NumberInput name="pricePaid" unit="$" />
 *   </Field>
 *
 * Works for Input, Textarea, Select, NumberInput, Combobox and SegmentedControl
 * (the last one is labelled via aria-labelledby).
 */

type FieldContextValue = {
  id: string;
  labelId: string;
  describedBy: string | undefined;
  invalid: boolean;
  required: boolean;
};

const FieldContext = createContext<FieldContextValue | null>(null);

/** Field wiring for custom controls. Null outside a Field. */
export function useFieldContext(): FieldContextValue | null {
  return useContext(FieldContext);
}

type A11yProps = {
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean | "true" | "false" | "grammar" | "spelling";
  "aria-required"?: boolean | "true" | "false";
};

/** Merges a control's own a11y props with the surrounding Field's (own props win). */
export function useFieldControlProps(props: A11yProps): A11yProps {
  const ctx = useContext(FieldContext);
  if (!ctx) return {};
  const describedBy = [ctx.describedBy, props["aria-describedby"]].filter(Boolean).join(" ") || undefined;
  return {
    id: props.id ?? ctx.id,
    "aria-describedby": describedBy,
    "aria-invalid": props["aria-invalid"] ?? (ctx.invalid ? true : undefined),
    "aria-required": props["aria-required"] ?? (ctx.required ? true : undefined),
  };
}

type FieldProps = {
  label: ReactNode;
  /** id of the control. Generated when omitted. */
  htmlFor?: string;
  hint?: ReactNode;
  error?: string | null;
  /** Marks the control aria-required and adds a hidden "(required)" to the label. */
  required?: boolean;
  /** Shows a muted "Optional" next to the label. */
  optional?: boolean;
  children: ReactNode;
  className?: string;
};

export function Field({ label, htmlFor, hint, error, required, optional, children, className }: FieldProps) {
  const autoId = useId();
  const id = htmlFor ?? `f${autoId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const labelId = `${id}-label`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;

  return (
    <FieldContext.Provider value={{ id, labelId, describedBy, invalid: Boolean(error), required: Boolean(required) }}>
      <div className={cn("min-w-0", className)}>
        <label id={labelId} htmlFor={id} className="label flex items-baseline justify-between gap-2">
          <span>
            {label}
            {required ? <span className="sr-only"> (required)</span> : null}
          </span>
          {optional ? <span className="text-xs font-normal text-fg-muted">Optional</span> : null}
        </label>
        {children}
        {hint ? (
          <p id={hintId} className="field-hint">
            {hint}
          </p>
        ) : null}
        {error ? (
          <p id={errorId} className="field-error">
            {error}
          </p>
        ) : null}
      </div>
    </FieldContext.Provider>
  );
}

/** Text input with the global `.input` style. */
export function Input({ className, ...props }: ComponentProps<"input">) {
  const a11y = useFieldControlProps(props);
  return <input {...props} {...a11y} className={cn("input", className)} />;
}

/** Multi-line text, grows vertically. */
export function Textarea({ className, rows = 3, ...props }: ComponentProps<"textarea">) {
  const a11y = useFieldControlProps(props);
  return <textarea rows={rows} {...props} {...a11y} className={cn("input textarea", className)} />;
}

/** Native select (best on phones), styled like `.input` with a chevron. Pass <option> children. */
export function Select({ className, children, ...props }: ComponentProps<"select">) {
  const a11y = useFieldControlProps(props);
  return (
    <div className="relative">
      <select {...props} {...a11y} className={cn("input select", className)}>
        {children}
      </select>
      <ChevronDown
        className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-fg-muted"
        aria-hidden="true"
      />
    </div>
  );
}

const LEADING_UNITS = new Set(["$", "€", "£", "¥"]);

type NumberInputProps = Omit<ComponentProps<"input">, "type"> & {
  /** Short unit shown inside the field, e.g. "g" or "$". */
  unit?: string;
  /** Where the unit sits. Defaults to start for currency symbols, end otherwise. */
  unitPosition?: "start" | "end";
};

/**
 * Decimal number field: text input with inputMode="decimal" (the phone shows
 * a number pad with a decimal point; no spinner arrows, no scroll-to-change).
 * Parse on the server; the value is submitted as typed.
 */
export function NumberInput({ unit, unitPosition, className, inputMode = "decimal", ...props }: NumberInputProps) {
  const a11y = useFieldControlProps(props);
  const position = unitPosition ?? (unit && LEADING_UNITS.has(unit) ? "start" : "end");
  const input = (
    <input
      type="text"
      inputMode={inputMode}
      autoComplete="off"
      {...props}
      {...a11y}
      className={cn("input tabular", unit && (position === "start" ? "pl-8" : "pr-12"), className)}
    />
  );
  if (!unit) return input;
  return (
    <div className="relative">
      {input}
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute top-1/2 -translate-y-1/2 text-base text-fg-muted lg:text-sm",
          position === "start" ? "left-3.5" : "right-3.5",
        )}
      >
        {unit}
      </span>
    </div>
  );
}
