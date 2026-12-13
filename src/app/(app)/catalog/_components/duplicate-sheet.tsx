"use client";

import { Copy } from "lucide-react";
import { useActionState, useState } from "react";
import { INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { ColorInput } from "@/components/forms/color-input";
import { Field, Input } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { duplicateProductAction } from "../actions";

type FormState = ActionState & { seq?: number };

/**
 * "Duplicate and change color": copies brand, line, material, weights, temperatures and price
 * into a new product, asking only for the new color. Goes to the new product on save.
 */
export function DuplicateSheet({ productId, label }: { productId: number; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="block" onClick={() => setOpen(true)}>
        <Copy className="size-4" aria-hidden="true" />
        Duplicate and change color
      </Button>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title="Duplicate and change color"
        description={`Copies ${label} with a new color. Everything else stays the same and can be edited after.`}
      >
        {open ? <DuplicateForm productId={productId} onCancel={() => setOpen(false)} /> : null}
      </Sheet>
    </>
  );
}

function DuplicateForm({ productId, onCancel }: { productId: number; onCancel: () => void }) {
  const [state, formAction] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await duplicateProductAction(prev, formData);
    return { ...result, seq: (prev.seq ?? 0) + 1 };
  }, INITIAL_ACTION_STATE);
  const values = state.values ?? {};
  const errors = state.fieldErrors ?? {};

  return (
    <form action={formAction} noValidate className="flex flex-col gap-5 pb-2">
      <input type="hidden" name="id" value={productId} />
      <DuplicateFields key={state.seq ?? 0} values={values} errors={errors} />
      <FormMessage state={state} />
      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <SubmitButton size="block" className="sm:w-auto" pendingLabel="Creating…">
          Create copy
        </SubmitButton>
      </div>
    </form>
  );
}

function DuplicateFields({ values, errors }: { values: Record<string, string>; errors: Record<string, string> }) {
  const [colorName, setColorName] = useState(values.colorName ?? "");
  return (
    <>
      <Field label="New color name" required error={errors.colorName}>
        <Input
          name="colorName"
          value={colorName}
          onChange={(e) => setColorName(e.target.value)}
          autoComplete="off"
          maxLength={120}
          autoFocus
        />
      </Field>
      <ColorInput
        name="storeHex"
        label="Color hex"
        optional
        defaultValue={values.storeHex}
        swatchName={colorName.trim() || "Preview"}
        error={errors.storeHex}
        hint="Leave blank if you don't know it."
      />
      <Field
        label="Bambu color code"
        optional
        error={errors.bambuColorCode}
        hint="Bambu Lab only, 5 digits. Leave blank for other brands."
      >
        <Input
          name="bambuColorCode"
          defaultValue={values.bambuColorCode}
          inputMode="numeric"
          maxLength={5}
          autoComplete="off"
          className="mono max-w-[10rem]"
        />
      </Field>
    </>
  );
}
