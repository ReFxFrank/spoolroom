"use client";

import { Plus, X } from "lucide-react";
import { useActionState, useState } from "react";
import { INITIAL_ACTION_STATE, fieldError } from "@/components/forms/action-state";
import { Field, NumberInput, Select } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Button } from "@/components/ui/button";
import type { DryingOpenDays } from "@/db/schema/inventory";
import { saveDryingSettingsAction } from "./drying-actions";

type Row = { id: number; name: string; days: string };

/**
 * Settings › Drying: after how many days an open spool that hasn't been dried is flagged. One
 * SPOOLROOM default for every type (30 days, our own number), plus optional per-type values the
 * owner picks. No maker drying temperatures or times are suggested anywhere.
 */
export function DryingSettings({
  value,
  types,
  canEdit,
  readOnlyNote,
}: {
  value: DryingOpenDays;
  /** Filament types in the catalog ("PLA", "PETG HF"), for the per-type rows. */
  types: readonly string[];
  canEdit: boolean;
  readOnlyNote: string;
}) {
  const [state, formAction] = useActionState(saveDryingSettingsAction, INITIAL_ACTION_STATE);
  const [rows, setRows] = useState<Row[]>(() => Object.entries(value.byType).map(([name, days], i) => ({ id: i, name, days: String(days) })));
  const [nextId, setNextId] = useState(rows.length);
  const overrides = Object.entries(value.byType);

  if (!canEdit) {
    return (
      <div className="flex flex-col gap-2 text-sm text-fg-2" data-testid="drying-settings-readonly">
        <p>
          Open spools are flagged after <span className="font-medium text-fg">{value.defaultDays} days</span> without drying
          {overrides.length ? ` (${overrides.map(([n, d]) => `${n}: ${d} days`).join(", ")})` : ""}.
        </p>
        <p className="muted">{readOnlyNote}</p>
      </div>
    );
  }

  const options = [...new Set([...types, ...rows.map((r) => r.name).filter(Boolean)])].sort((a, b) => a.localeCompare(b));

  return (
    <form action={formAction} className="flex flex-col gap-4" data-testid="drying-settings">
      <Field
        label="Flag open spools after"
        hint="SPOOLROOM's own default is 30 days, for every type. It isn't a maker's figure."
        error={fieldError(state, "defaultDays")}
        required
      >
        <div className="max-w-52">
          <NumberInput name="defaultDays" unit="days" inputMode="numeric" defaultValue={state.values?.defaultDays ?? String(value.defaultDays)} />
        </div>
      </Field>

      <fieldset className="flex flex-col gap-2">
        <legend className="settings-sub mb-1">Different for some types</legend>
        {rows.length === 0 ? <p className="muted text-sm">None. Every type uses the default.</p> : null}
        {rows.map((row, i) => (
          <div key={row.id} className="flex items-end gap-2">
            <Field label={`Type ${i + 1}`} className="flex-1">
              <Select name="typeName" value={row.name} onChange={(e) => setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, name: e.target.value } : r)))}>
                <option value="">Pick a type</option>
                {options.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Days" className="w-28">
              <NumberInput
                name="typeDays"
                unit="d"
                inputMode="numeric"
                value={row.days}
                onChange={(e) => setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, days: e.target.value } : r)))}
              />
            </Field>
            <Button variant="ghost" size="icon" aria-label={`Remove type ${i + 1}`} onClick={() => setRows((rs) => rs.filter((r) => r.id !== row.id))}>
              <X className="size-4" aria-hidden="true" />
            </Button>
          </div>
        ))}
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => {
            setRows((rs) => [...rs, { id: nextId, name: "", days: String(value.defaultDays) }]);
            setNextId((n) => n + 1);
          }}
        >
          <Plus className="size-4" aria-hidden="true" />
          Add a type
        </Button>
      </fieldset>

      <p className="muted text-sm">Spools in a location of type “dry box” and spools drying right now are never flagged.</p>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton variant="secondary" pendingLabel="Saving…">
          Save drying settings
        </SubmitButton>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
