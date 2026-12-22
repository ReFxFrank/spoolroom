"use client";

import { Pipette } from "lucide-react";
import { useState } from "react";
import { Swatch } from "@/components/swatch";
import { cn } from "@/lib/utils";
import { Field, Input } from "./field";
import { hexDraftStatus, hexSubmitValue, normalizeHexInput, uppercaseHexDraft } from "./hex";

type ColorInputProps = {
  /** Form field name. Submits "#RRGGBB", "" when empty, or the raw text when invalid (server reports it). */
  name: string;
  label: string;
  defaultValue?: string | null;
  hint?: string;
  /** Server-side error; overrides the local format check. */
  error?: string | null;
  optional?: boolean;
  required?: boolean;
  /** Name shown next to the live swatch (e.g. the color name being edited). Default "Preview". */
  swatchName?: string;
  onValueChange?: (hex: string | null) => void;
  id?: string;
  className?: string;
};

/**
 * Hex color field: type "#00AE42" or "00ae42" (uppercased as you type),
 * or pick with the native color picker. A live swatch with the hex shows
 * the result. Empty is allowed: unknown colors stay blank, never guessed.
 *
 *   <ColorInput name="storeHex" label="Hex" defaultValue={product.storeHex} swatchName={product.colorName} optional />
 */
export function ColorInput({
  name,
  label,
  defaultValue,
  hint,
  error,
  optional,
  required,
  swatchName,
  onValueChange,
  id,
  className,
}: ColorInputProps) {
  const [draft, setDraft] = useState(() => uppercaseHexDraft(defaultValue ?? ""));
  const [touched, setTouched] = useState(false);
  const status = hexDraftStatus(draft);
  const normalized = normalizeHexInput(draft);
  const localError = touched && status === "invalid" ? "Use a 6-digit hex like #00AE42." : undefined;

  function update(next: string) {
    const clean = uppercaseHexDraft(next);
    setDraft(clean);
    onValueChange?.(normalizeHexInput(clean));
  }

  return (
    <Field
      label={label}
      htmlFor={id}
      hint={hint}
      error={error || localError}
      optional={optional}
      required={required}
      className={className}
    >
      <input type="hidden" name={name} value={hexSubmitValue(draft)} />
      <div className="flex items-center gap-2">
        <Input
          type="text"
          inputMode="text"
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          placeholder="#RRGGBB"
          maxLength={7}
          value={draft}
          onChange={(e) => update(e.target.value)}
          onBlur={() => {
            setTouched(true);
            if (normalized && normalized !== draft) setDraft(normalized);
          }}
          className="mono max-w-[10rem] flex-none"
        />
        <label
          className={cn(
            "btn btn-secondary relative w-11 shrink-0 px-0 lg:w-10",
            "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--ring)]",
          )}
        >
          <Pipette className="size-4" aria-hidden="true" />
          <span className="sr-only">Pick a color for {label}</span>
          <input
            type="color"
            className="absolute inset-0 size-full cursor-pointer opacity-0"
            value={(normalized ?? "#000000").toLowerCase()}
            onChange={(e) => {
              setTouched(true);
              update(e.target.value);
            }}
          />
        </label>
        <Swatch name={swatchName || "Preview"} hex={normalized} size="md" className="ml-1 min-w-0" />
      </div>
    </Field>
  );
}
