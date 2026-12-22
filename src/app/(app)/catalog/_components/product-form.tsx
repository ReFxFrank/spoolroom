"use client";

import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useActionState, useId, useState } from "react";
import { INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { ColorInput } from "@/components/forms/color-input";
import { Field, Input, NumberInput, Textarea } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { filamentScene } from "@/components/pictures/specs";
import { finishFromName } from "@/components/studio/scene";
import { StudioView } from "@/components/studio/studio-view";
import { normalizeHex, Swatch } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { FilterChips } from "@/components/ui/filter-chips";
import { SegmentedControl } from "@/components/ui/segmented";
import { PRODUCT_FORMATS } from "@/db/schema/inventory";
import { formatGrams } from "@/lib/format";
import { saveProductAction } from "../actions";
import { BrandField, type BrandChoice, type BrandOption } from "./brand-field";
import {
  COMMON_MATERIALS,
  DIAMETER_OPTIONS,
  FORMAT_LABEL,
  hasDetailErrors,
  hasDetailValues,
  hasTag,
  MODIFIER_SUGGESTIONS,
  NET_WEIGHT_CHIPS,
  splitHexList,
  toggleTag,
} from "./catalog-helpers";

type FormState = ActionState & { seq?: number };

type ProductFormProps = {
  mode: "create" | "edit";
  productId?: number;
  /** Starting values as form strings (productToFormValues / newProductFormValues). */
  initialValues: Record<string, string>;
  brands: readonly BrandOption[];
  /** Material suggestions (in use first, then common ones). */
  materials: readonly string[];
  /** Validated by the page; the action checks it again. */
  returnTo?: string | null;
  cancelHref: string;
  /** Label of the catalog source when the product was imported. */
  importedFrom?: string | null;
};

/**
 * Add / edit product. The quick part asks only what every filament has (brand, material, color
 * name, net weight, plus an optional hex); everything else, Bambu codes included, sits under
 * "More details" and is never required.
 *
 * After a failed save the fields remount (keyed by submit count) with what was typed, so
 * controlled and uncontrolled inputs alike show the echoed values next to their errors.
 */
export function ProductForm({
  mode,
  productId,
  initialValues,
  brands,
  materials,
  returnTo,
  cancelHref,
  importedFrom,
}: ProductFormProps) {
  const [detailsOpen, setDetailsOpen] = useState(() => hasDetailValues(initialValues));
  const [state, formAction] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await saveProductAction(prev, formData);
    if (hasDetailErrors(result.fieldErrors)) setDetailsOpen(true);
    return { ...result, seq: (prev.seq ?? 0) + 1 };
  }, INITIAL_ACTION_STATE);

  const values = state.values ?? initialValues;

  return (
    <form action={formAction} noValidate className="catalog-form">
      {productId ? <input type="hidden" name="id" value={productId} /> : null}
      {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}

      {mode === "edit" ? (
        <p className="muted text-sm">
          {importedFrom ? `Imported from ${importedFrom}. Your changes are kept if the catalog is imported again. ` : ""}
          Spools you already have keep their own starting weight.
        </p>
      ) : null}

      <ProductFields
        key={state.seq ?? 0}
        values={values}
        errors={state.fieldErrors ?? {}}
        brands={brands}
        materials={materials}
        detailsOpen={detailsOpen}
        onDetailsToggle={setDetailsOpen}
      />

      <FormMessage state={state} />

      <div className="catalog-actions sticky-actions">
        <Link href={cancelHref} className={buttonVariants({ variant: "secondary" })}>
          Cancel
        </Link>
        <SubmitButton size="block" className="lg:w-auto" pendingLabel={mode === "create" ? "Adding…" : "Saving…"}>
          {mode === "create" ? "Add product" : "Save changes"}
        </SubmitButton>
      </div>
    </form>
  );
}

function initialChoice(values: Record<string, string>, brands: readonly BrandOption[]): BrandChoice {
  const brand = brands.find((b) => String(b.id) === values.brandId);
  if (brand) return { kind: "existing", brand };
  if (values.brandName?.trim()) return { kind: "new", name: values.brandName.trim() };
  return { kind: "none" };
}

function emptySpoolHint(choice: BrandChoice): string {
  if (choice.kind === "existing" && choice.brand.defaultEmptySpoolWeightG !== null) {
    return `Leave blank to use the ${choice.brand.name} default (${formatGrams(choice.brand.defaultEmptySpoolWeightG)}).`;
  }
  return "What the empty spool weighs. Needed to weigh spools: set it here, or once on the brand for all its products.";
}

type ProductFieldsProps = {
  values: Record<string, string>;
  errors: Record<string, string>;
  brands: readonly BrandOption[];
  materials: readonly string[];
  detailsOpen: boolean;
  onDetailsToggle: (open: boolean) => void;
};

function ProductFields({ values, errors, brands, materials, detailsOpen, onDetailsToggle }: ProductFieldsProps) {
  const listId = useId();
  const [brandChoice, setBrandChoice] = useState<BrandChoice>(() => initialChoice(values, brands));
  const [material, setMaterial] = useState(values.material ?? "");
  const [colorName, setColorName] = useState(values.colorName ?? "");
  const [netWeight, setNetWeight] = useState(values.netWeightG ?? "1000");
  const [storeHex, setStoreHex] = useState<string | null>(() => normalizeHex(values.storeHex ?? ""));
  const [modifiers, setModifiers] = useState(values.modifiers ?? "");
  const [extraHexes, setExtraHexes] = useState(values.extraHexes ?? "");

  const extras = splitHexList(extraHexes);
  const validExtras = extras.map((h) => normalizeHex(h)).filter((h): h is string => h !== null);
  const previewHexes = [...(storeHex ? [storeHex] : []), ...validExtras];

  return (
    <>
      <section className="catalog-group" aria-label="Basics">
        <BrandField
          brands={brands}
          defaultBrandId={values.brandId}
          defaultBrandName={values.brandName}
          error={errors.brandId}
          onChoiceChange={setBrandChoice}
        />

        <div className="flex flex-col gap-2">
          <Field label="Material" required error={errors.material} hint="Base material. Pick one below or type any.">
            <Input
              name="material"
              list={`${listId}-materials`}
              value={material}
              onChange={(e) => setMaterial(e.target.value)}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="PLA"
              maxLength={60}
            />
          </Field>
          <datalist id={`${listId}-materials`}>
            {materials.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <FilterChips
            label="Common materials"
            chips={COMMON_MATERIALS.map((m) => ({
              key: m,
              label: m,
              selected: material.trim().toLowerCase() === m.toLowerCase(),
              onSelect: () => setMaterial(m),
            }))}
          />
        </div>

        <Field label="Color name" required error={errors.colorName} hint="As printed on the label.">
          <Input
            name="colorName"
            value={colorName}
            onChange={(e) => setColorName(e.target.value)}
            autoComplete="off"
            maxLength={120}
          />
        </Field>

        <div className="catalog-preview" data-testid="color-preview">
          <StudioView
            scene={filamentScene(
              { kind: "filament", hexes: previewHexes, format: "spool", finish: finishFromName(values.line, material, modifiers) },
              { zoom: 3.4 },
            )}
            turn="drag"
            className="catalog-preview-spool"
          />
          <Swatch name={colorName.trim() || "No name yet"} hex={previewHexes} size="lg" wrap />
        </div>

        <ColorInput
          name="storeHex"
          className="catalog-hex"
          label="Color hex"
          optional
          defaultValue={values.storeHex}
          swatchName={colorName.trim() || "Preview"}
          error={errors.storeHex}
          hint="Leave blank if you don't know it. Colors are never guessed."
          onValueChange={setStoreHex}
        />

        <div className="flex flex-col gap-2">
          <Field label="Net weight" required error={errors.netWeightG} hint="Filament only, without the spool.">
            <NumberInput
              name="netWeightG"
              unit="g"
              value={netWeight}
              onChange={(e) => setNetWeight(e.target.value)}
              className="max-w-[12rem]"
            />
          </Field>
          <FilterChips
            label="Common net weights"
            chips={NET_WEIGHT_CHIPS.map((c) => ({
              key: c.value,
              label: c.label,
              selected: netWeight.trim().replace(/,/g, "") === c.value,
              onSelect: () => setNetWeight(c.value),
            }))}
          />
        </div>
      </section>

      <details
        className="catalog-more group"
        open={detailsOpen}
        onToggle={(e) => onDetailsToggle(e.currentTarget.open)}
      >
        <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 py-3 [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            <span className="section-title block">More details</span>
            <span className="muted block text-sm">Line, extra colors, temperatures, price, Bambu codes</span>
          </span>
          <ChevronDown
            className="size-5 shrink-0 text-fg-muted transition-transform group-open:rotate-180"
            aria-hidden="true"
          />
        </summary>

        <div className="grid gap-5 pt-2 pb-5 md:grid-cols-2">
          <Field label="Line" optional error={errors.line} hint="Product line from the label, if any.">
            <Input name="line" defaultValue={values.line} autoComplete="off" maxLength={120} />
          </Field>

          <div className="flex min-w-0 flex-col gap-2">
            <Field label="Modifiers" optional error={errors.modifiers} hint="Comma separated, e.g. matte, silk.">
              <Input
                name="modifiers"
                value={modifiers}
                onChange={(e) => setModifiers(e.target.value)}
                autoComplete="off"
                autoCapitalize="none"
              />
            </Field>
            <FilterChips
              label="Suggested modifiers"
              chips={MODIFIER_SUGGESTIONS.map((m) => ({
                key: m,
                label: m,
                selected: hasTag(modifiers, m),
                onSelect: () => setModifiers((cur) => toggleTag(cur, m)),
              }))}
            />
          </div>

          <div className="flex min-w-0 flex-col gap-2 md:col-span-2">
            <Field
              label="Extra colors"
              optional
              error={errors.extraHexes}
              hint="Multi-color filament only: the other hex codes, comma separated. The color hex above comes first."
            >
              <Input
                name="extraHexes"
                value={extraHexes}
                onChange={(e) => setExtraHexes(e.target.value.toUpperCase())}
                placeholder="#RRGGBB, #RRGGBB"
                autoComplete="off"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                className="mono"
              />
            </Field>
          </div>

          <Field label="Format" error={errors.format}>
            <SegmentedControl
              name="format"
              defaultValue={(PRODUCT_FORMATS as readonly string[]).includes(values.format) ? values.format : "spool"}
              options={PRODUCT_FORMATS.map((f) => ({ value: f, label: FORMAT_LABEL[f] }))}
            />
          </Field>

          <Field label="Diameter" error={errors.diameterMm}>
            <SegmentedControl
              name="diameterMm"
              defaultValue={values.diameterMm === "2.85" ? "2.85" : "1.75"}
              options={DIAMETER_OPTIONS}
            />
          </Field>

          <Field label="Empty spool weight" optional error={errors.emptySpoolWeightG} hint={emptySpoolHint(brandChoice)}>
            <NumberInput name="emptySpoolWeightG" unit="g" defaultValue={values.emptySpoolWeightG} className="max-w-[12rem]" />
          </Field>

          <Field label="Density" optional error={errors.density}>
            <NumberInput name="density" unit="g/cm³" defaultValue={values.density} className="max-w-[12rem]" />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Nozzle min" optional error={errors.nozzleTempMinC}>
              <NumberInput name="nozzleTempMinC" unit="°C" inputMode="numeric" defaultValue={values.nozzleTempMinC} />
            </Field>
            <Field label="Nozzle max" optional error={errors.nozzleTempMaxC}>
              <NumberInput name="nozzleTempMaxC" unit="°C" inputMode="numeric" defaultValue={values.nozzleTempMaxC} />
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Bed min" optional error={errors.bedTempMinC}>
              <NumberInput name="bedTempMinC" unit="°C" inputMode="numeric" defaultValue={values.bedTempMinC} />
            </Field>
            <Field label="Bed max" optional error={errors.bedTempMaxC}>
              <NumberInput name="bedTempMaxC" unit="°C" inputMode="numeric" defaultValue={values.bedTempMaxC} />
            </Field>
          </div>

          <Field label="Typical price" optional error={errors.defaultPriceCents} hint="Per spool.">
            <NumberInput name="defaultPriceCents" unit="$" defaultValue={values.defaultPriceCents} className="max-w-[12rem]" />
          </Field>

          <Field label="Store link" optional error={errors.storeUrl} hint="Where you buy it, for reordering.">
            <Input
              name="storeUrl"
              type="url"
              inputMode="url"
              defaultValue={values.storeUrl}
              placeholder="https://"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </Field>

          <fieldset className="flex min-w-0 flex-col gap-4 md:col-span-2">
            <legend className="section-title mb-3">Bambu Lab only</legend>
            <p className="muted -mt-2 text-sm">Leave these blank for other brands. They help match Bambu boxes and AMS data later.</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Bambu color code" optional error={errors.bambuColorCode} hint="5 digits from the box label.">
                <Input
                  name="bambuColorCode"
                  defaultValue={values.bambuColorCode}
                  inputMode="numeric"
                  maxLength={5}
                  autoComplete="off"
                  className="mono max-w-[10rem]"
                />
              </Field>
              <Field label="Bambu filament ID" optional error={errors.bambuFilamentId}>
                <Input
                  name="bambuFilamentId"
                  defaultValue={values.bambuFilamentId}
                  maxLength={20}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  className="mono max-w-[10rem]"
                />
              </Field>
            </div>
          </fieldset>

          <Field label="Notes" optional error={errors.notes} className="md:col-span-2">
            <Textarea name="notes" defaultValue={values.notes} rows={3} />
          </Field>
        </div>
      </details>
    </>
  );
}
