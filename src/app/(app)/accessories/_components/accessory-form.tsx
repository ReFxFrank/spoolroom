"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { fieldError, fieldValue, INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { Field, Input, NumberInput, Select, Textarea } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented";
import { ACCESSORY_KINDS, NOZZLE_DIAMETERS, NOZZLE_MATERIALS, PLATE_TYPES, type AccessoryKind } from "@/db/schema/accessories";
import { formatDiameter, KIND_LABEL, NOZZLE_MATERIAL_LABEL, PLATE_TYPE_LABEL } from "@/lib/accessories/spec";
import type { AccessoryCatalogPick } from "@/lib/accessories/catalog-shared";
import { AccessoryCatalogPicker } from "./catalog-picker";

export type AccessoryFormValues = {
  id?: number;
  kind: AccessoryKind;
  label?: string | null;
  nozzleDiameterMm?: number | null;
  nozzleMaterial?: string | null;
  plateType?: string | null;
  fitsModels?: string[];
  locationId?: number | null;
  startHours?: number;
  notes?: string | null;
  /** Editing an installed item: no location field. */
  installed?: boolean;
};

type Props = {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  initial: AccessoryFormValues;
  editing?: boolean;
  fitsOptions: string[];
  locations: { id: number; label: string }[];
  /** Install the new item on this printer right away (from the nozzle check or a printer card). */
  installOn?: { printerId: number; printerName: string } | null;
  returnTo?: string;
  cancelHref: string;
  submitLabel: string;
  /** The seeded hotend / build plate catalog (adding only): pick instead of typing. */
  catalog?: readonly AccessoryCatalogPick[];
};

/** Add (one or several identical) or edit a hotend or build plate. */
export function AccessoryForm({ action, initial, editing, fitsOptions, locations, installOn, returnTo, cancelHref, submitLabel, catalog }: Props) {
  const [state, formAction] = useActionState(action, INITIAL_ACTION_STATE);
  const [kind, setKind] = useState<AccessoryKind>((fieldValue(state, "kind") as AccessoryKind | undefined) ?? initial.kind);
  const echoedRef = fieldValue(state, "catalogRef");
  const [picked, setPicked] = useState<AccessoryCatalogPick | null>(() => (echoedRef && catalog?.find((c) => c.ref === echoedRef)) || null);
  // A catalog pick fills the fields below; they stay editable.
  const pick = picked && picked.kind === kind ? picked : null;
  const diameter = pick?.nozzleDiameterMm != null ? formatDiameter(pick.nozzleDiameterMm) : (fieldValue(state, "nozzleDiameterMm") ?? (initial.nozzleDiameterMm != null ? formatDiameter(initial.nozzleDiameterMm) : "0.4"));
  const material = pick?.nozzleMaterial ?? fieldValue(state, "nozzleMaterial") ?? initial.nozzleMaterial ?? "stainless_steel";
  const plate = pick?.plateType ?? fieldValue(state, "plateType") ?? initial.plateType ?? "textured_pei";
  const echoedFits = fieldValue(state, "fitsModels");
  const fits = pick ? pick.fitsModels : echoedFits !== undefined ? echoedFits.split(",") : (initial.fitsModels ?? []);
  const allFits = [...fitsOptions, ...fits.filter((f) => f && !fitsOptions.some((o) => o.toLowerCase() === f.toLowerCase()))];
  const location = fieldValue(state, "locationId") ?? String(initial.locationId ?? "");

  return (
    <form action={formAction} className="flex flex-col gap-5" noValidate>
      {initial.id ? <input type="hidden" name="id" value={initial.id} /> : null}
      {installOn ? <input type="hidden" name="installOnPrinterId" value={installOn.printerId} /> : null}
      {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}
      <FormMessage state={state} />

      {editing ? (
        <input type="hidden" name="kind" value={kind} />
      ) : (
        <Field label="What is it?" error={fieldError(state, "kind")}>
          <SegmentedControl
            name="kind"
            value={kind}
            onChange={(v) => setKind(v)}
            options={ACCESSORY_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }))}
          />
        </Field>
      )}

      {!editing && catalog && catalog.length > 0 ? (
        <>
          {pick ? <input type="hidden" name="catalogRef" value={pick.ref} /> : null}
          <AccessoryCatalogPicker key={kind} items={catalog} kind={kind} picked={pick} onPick={setPicked} />
          {fieldError(state, "catalogRef") ? <p className="field-error">{fieldError(state, "catalogRef")}</p> : null}
        </>
      ) : null}

      {kind === "hotend" ? (
        <>
          <Field label="Nozzle size" required error={fieldError(state, "nozzleDiameterMm")}>
            <SegmentedControl
              key={`d${diameter}${pick?.ref ?? ""}`}
              name="nozzleDiameterMm"
              defaultValue={diameter}
              options={NOZZLE_DIAMETERS.map((d) => ({ value: formatDiameter(d), label: `${formatDiameter(d)} mm` }))}
            />
          </Field>
          <Field label="Material" required error={fieldError(state, "nozzleMaterial")}>
            <Select name="nozzleMaterial" defaultValue={material} key={`m${material}${pick?.ref ?? ""}`}>
              {NOZZLE_MATERIALS.map((m) => (
                <option key={m} value={m}>
                  {NOZZLE_MATERIAL_LABEL[m]}
                </option>
              ))}
            </Select>
          </Field>
        </>
      ) : (
        <Field label="Plate type" required error={fieldError(state, "plateType")}>
          <Select name="plateType" defaultValue={plate} key={`p${plate}${pick?.ref ?? ""}`}>
            {PLATE_TYPES.map((p) => (
              <option key={p} value={p}>
                {PLATE_TYPE_LABEL[p]}
              </option>
            ))}
          </Select>
        </Field>
      )}

      <fieldset className="min-w-0" key={`fits${pick?.ref ?? ""}`}>
        <legend className="label">Fits</legend>
        <p className="field-hint mt-0 mb-2">Leave all unticked if it fits any printer.</p>
        <div className="flex flex-wrap gap-2">
          {allFits.map((m) => (
            <label key={m} className="surface-raised inline-flex min-h-11 cursor-pointer items-center gap-2 px-3 text-base lg:min-h-9 lg:text-sm">
              <input type="checkbox" name="fitsModels" value={m} defaultChecked={fits.some((f) => f.toLowerCase() === m.toLowerCase())} className="size-4" />
              {m}
            </label>
          ))}
        </div>
        {fieldError(state, "fitsModels") ? <p className="field-error">{fieldError(state, "fitsModels")}</p> : null}
      </fieldset>

      {!editing && !installOn ? (
        <Field label="How many" hint="Each one is tracked on its own, with its own hours." error={fieldError(state, "quantity")}>
          <NumberInput name="quantity" inputMode="numeric" defaultValue={fieldValue(state, "quantity") ?? "1"} className="max-w-28" />
        </Field>
      ) : null}

      {installOn ? (
        <p className="rounded-[0.5rem] bg-sunken px-3 py-2.5 text-sm text-fg-2">
          It goes on {installOn.printerName} right away. The one there now goes back to stock.
        </p>
      ) : null}

      {installOn ? (
        <Field label="Put the one it replaces in" optional error={fieldError(state, "previousLocationId")}>
          <Select name="previousLocationId" defaultValue={fieldValue(state, "previousLocationId") ?? ""}>
            <option value="">No place set</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </Select>
        </Field>
      ) : initial.installed ? null : (
        <Field label="Stored in" optional error={fieldError(state, "locationId")}>
          <Select name="locationId" defaultValue={location} key={`l${location}`}>
            <option value="">No place set</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </Select>
        </Field>
      )}

      <Field label="Name" optional hint="To tell identical ones apart, like “Spare 1”." error={fieldError(state, "label")}>
        <Input name="label" maxLength={80} autoComplete="off" defaultValue={fieldValue(state, "label") ?? initial.label ?? ""} />
      </Field>

      <Field
        label="Print hours before SPOOLROOM"
        optional
        hint="A rough guess is fine. SPOOLROOM adds the prints it records while it's installed."
        error={fieldError(state, "startHours")}
      >
        <div className="max-w-40">
          <NumberInput name="startHours" unit="h" defaultValue={fieldValue(state, "startHours") ?? (initial.startHours ? String(initial.startHours) : "")} />
        </div>
      </Field>

      <Field label="Notes" optional error={fieldError(state, "notes")}>
        <Textarea name="notes" maxLength={2000} defaultValue={fieldValue(state, "notes") ?? initial.notes ?? ""} />
      </Field>

      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Link href={cancelHref} className={buttonVariants({ variant: "secondary" })}>
          Cancel
        </Link>
        <SubmitButton className="sm:min-w-36">{submitLabel}</SubmitButton>
      </div>
    </form>
  );
}
