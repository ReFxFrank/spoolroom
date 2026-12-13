"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { fieldError, fieldValue } from "@/components/forms/action-state";
import { ColorInput } from "@/components/forms/color-input";
import { Field, Input, NumberInput } from "@/components/forms/field";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented";
import { Sheet } from "@/components/ui/sheet";
import type { ProductPickerItem } from "@/lib/inventory/product-search";
import { quickCreateProduct, type QuickProductState } from "./actions";

type QuickProductSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Brand to pre-fill (the selected product's, else the last one used here). */
  defaultBrand: string;
  brandNames: string[];
  materials: string[];
  onCreated: (item: ProductPickerItem) => void;
  /** Starting values from a label photo ("Enter it yourself"); the brand comes from defaultBrand. */
  prefill?: QuickProductPrefill | null;
};

/** What a label photo read hands the quick form. Blank values keep the usual defaults. */
export type QuickProductPrefill = {
  line?: string | null;
  material?: string | null;
  colorName?: string | null;
  netWeightG?: number | null;
  storeHex?: string | null;
  format?: "spool" | "refill" | null;
  diameterMm?: number | null;
  /** Bambu 5-digit color code (Bambu Lab labels only). */
  bambuColorCode?: string | null;
};

const PACK_OPTIONS = [
  { value: "spool", label: "Spool" },
  { value: "refill", label: "Refill" },
] as const;

/**
 * Quick add of a product without leaving the counting screen: brand, material, color name and
 * net weight are all it needs (third-party filament is first-class), plus an optional hex.
 * Unknown colors stay blank; nothing is guessed.
 */
export function QuickProductSheet(props: QuickProductSheetProps) {
  // Remount the form every time the sheet opens, so it starts clean with the current brand.
  const [openCount, setOpenCount] = useState(0);
  const [wasOpen, setWasOpen] = useState(props.open);
  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    if (props.open) setOpenCount((n) => n + 1);
  }
  const formId = `quick-product-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [pending, startTransition] = useTransition();

  return (
    <Sheet
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Add a product"
      description="Just the basics. You can fill in the rest later in the catalog."
      footer={
        <div className="flex w-full gap-3">
          <Button variant="secondary" className="flex-1" onClick={() => props.onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" className="flex-1" disabled={pending}>
            {pending ? "Adding…" : "Add product"}
          </Button>
        </div>
      }
    >
      <QuickProductForm key={openCount} formId={formId} startTransition={startTransition} {...props} />
    </Sheet>
  );
}

function QuickProductForm({
  formId,
  startTransition,
  defaultBrand,
  brandNames,
  materials,
  onCreated,
  prefill,
}: QuickProductSheetProps & { formId: string; startTransition: (fn: () => Promise<void>) => void }) {
  const [state, setState] = useState<QuickProductState>({ ok: false });
  const [colorName, setColorName] = useState(prefill?.colorName ?? "");
  const fromLabel = [
    prefill?.line?.trim() || null,
    prefill?.diameterMm === 1.75 || prefill?.diameterMm === 2.85 ? `${prefill.diameterMm} mm` : null,
    prefill?.bambuColorCode ? `code ${prefill.bambuColorCode}` : null,
  ].filter(Boolean);
  const listId = useId().replace(/[^a-zA-Z0-9_-]/g, "");

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await quickCreateProduct(formData);
      setState(result);
      if (result.ok && result.item) onCreated(result.item);
    });
  }

  return (
    <form id={formId} onSubmit={handleSubmit} className="flex flex-col gap-4 pb-1" noValidate>
      <Field label="Brand" required error={fieldError(state, "brandName")}>
        <Input
          name="brandName"
          list={`${listId}-brands`}
          defaultValue={fieldValue(state, "brandName") ?? defaultBrand}
          autoComplete="off"
          autoCapitalize="words"
          enterKeyHint="next"
          placeholder="e.g. Polymaker"
        />
      </Field>
      <datalist id={`${listId}-brands`}>
        {brandNames.map((b) => (
          <option key={b} value={b} />
        ))}
      </datalist>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Material" required error={fieldError(state, "material")}>
          <Input
            name="material"
            list={`${listId}-materials`}
            defaultValue={fieldValue(state, "material") ?? prefill?.material ?? "PLA"}
            autoComplete="off"
            autoCapitalize="characters"
            enterKeyHint="next"
          />
        </Field>
        <Field label="Net weight" required error={fieldError(state, "netWeightG")}>
          <NumberInput
            name="netWeightG"
            unit="g"
            defaultValue={fieldValue(state, "netWeightG") ?? (prefill?.netWeightG ? String(prefill.netWeightG) : "1000")}
            enterKeyHint="next"
          />
        </Field>
      </div>
      <datalist id={`${listId}-materials`}>
        {materials.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>

      <Field label="Color name" required hint="As printed on the label." error={fieldError(state, "colorName")}>
        <Input
          name="colorName"
          defaultValue={fieldValue(state, "colorName") ?? prefill?.colorName ?? ""}
          onChange={(e) => setColorName(e.target.value)}
          autoComplete="off"
          autoCapitalize="words"
          enterKeyHint="next"
          placeholder="e.g. Teal"
        />
      </Field>

      <ColorInput
        name="storeHex"
        label="Hex"
        optional
        hint="Leave blank if you don't know it."
        defaultValue={fieldValue(state, "storeHex") ?? prefill?.storeHex ?? ""}
        swatchName={colorName.trim() || "New color"}
        error={fieldError(state, "storeHex")}
      />

      <Field label="Spool or refill" error={fieldError(state, "format")}>
        <SegmentedControl
          name="format"
          options={PACK_OPTIONS}
          defaultValue={(fieldValue(state, "format") ?? prefill?.format) === "refill" ? "refill" : "spool"}
        />
      </Field>
      {/* Read from a label photo and checked there; kept as they were read. */}
      {prefill?.line?.trim() ? <input type="hidden" name="line" value={prefill.line.trim()} /> : null}
      {prefill?.diameterMm === 1.75 || prefill?.diameterMm === 2.85 ? (
        <input type="hidden" name="diameterMm" value={String(prefill.diameterMm)} />
      ) : null}
      {prefill?.bambuColorCode ? <input type="hidden" name="bambuColorCode" value={prefill.bambuColorCode} /> : null}
      {fromLabel.length ? <p className="muted text-sm">Also from the label: {fromLabel.join(" · ")}.</p> : null}

      {state.message && !state.ok ? (
        <p className="notice-error" role="alert">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
