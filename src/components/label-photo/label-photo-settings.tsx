"use client";

import { useActionState } from "react";
import { INITIAL_ACTION_STATE, fieldError, fieldValue, type ActionState } from "@/components/forms/action-state";
import { Field, NumberInput } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Pill } from "@/components/ui/status-pill";
import { updateLabelPhotoSettingsAction } from "@/lib/label-photo/actions";
import type { LabelPhotoStatus } from "@/lib/label-photo/types";
import { invalidateLabelPhotoStatus } from "./label-photo-client";
import { callsText, capDollarsText, capMeter, labelPhotoBlock, resetDateText, statusHeadline } from "./label-photo-logic";

/** Saves, then drops the photo buttons' cached status so the change shows on the next screen at once. */
async function saveSettings(prev: ActionState, formData: FormData): Promise<ActionState> {
  const result = await updateLabelPhotoSettingsAction(prev, formData);
  if (result.ok) invalidateLabelPhotoStatus();
  return result;
}

/**
 * Settings > Label photos: whether reading is set up and on, the month's estimated spend against
 * the hard cap (a meter), reads this month, the reset day, the last error, the on/off switch and
 * the monthly cap in dollars. The API key itself is never shown or entered here: it lives only in
 * the server's .env.
 */
export function LabelPhotoSettings({
  status,
  canEdit = true,
  readOnlyNote,
}: {
  status: LabelPhotoStatus;
  /** False for household members: they see the status, not the switch or the cap (owner-only). */
  canEdit?: boolean;
  /** Shown instead of the form when `canEdit` is false, e.g. "Ask the owner to change these." */
  readOnlyNote?: string;
}) {
  const [state, formAction] = useActionState(saveSettings, INITIAL_ACTION_STATE);
  const meter = capMeter(status);
  const block = labelPhotoBlock(status);
  // After a failed save the form keeps what was typed (an unticked box is simply absent).
  const enabledDefault = state.values ? Boolean(state.values.enabled) : status.enabled;
  const capDefault = fieldValue(state, "capDollars") ?? capDollarsText(status.capCents);

  return (
    <div className="flex flex-col gap-4" data-testid="label-photo-settings">
      <div className="surface-raised flex flex-col gap-3 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium text-fg" data-testid="label-photo-headline">
            {statusHeadline(status)}
          </p>
          <Pill tone={!status.configured ? "muted" : block ? "amber" : "green"}>
            {!status.configured ? "Not configured" : !status.enabled ? "Off" : block ? "Paused" : "Configured"}
          </Pill>
        </div>
        <div className="flex flex-col gap-1.5">
          <div
            role="meter"
            aria-label="Spent this month"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={meter.pct}
            aria-valuetext={meter.text}
            className="gauge gauge-lg w-full"
            data-tone={meter.tone}
          >
            <span className="gauge-fill" style={{ width: `${meter.pct}%` }} />
          </div>
          <p className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 text-sm text-fg-2 tabular">
            <span data-testid="label-photo-spend">{meter.text}</span>
            <span className="text-fg-muted">
              {callsText(status.calls)} · resets {resetDateText(status.resetsAt)}
            </span>
          </p>
        </div>
        {status.lastError ? (
          <p className="notice-error text-xs" role="note" data-testid="label-photo-last-error">
            Last read failed: {status.lastError}
          </p>
        ) : null}
      </div>

      {!status.configured && canEdit ? (
        <p className="text-sm leading-relaxed text-fg-2">
          To turn it on, add <span className="mono">ANTHROPIC_API_KEY</span> to the server&apos;s <span className="mono">.env</span> and
          restart SPOOLROOM. The key stays on the server and is never shown here.
        </p>
      ) : null}

      {!canEdit ? (
        <p className="text-sm leading-relaxed text-fg-2" data-testid="label-photo-owner-only">
          {readOnlyNote ?? "Only the owner can change these settings."}
        </p>
      ) : (
      <form action={formAction} className="flex flex-col gap-4" noValidate>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-fg lg:min-h-0">
          <input
            type="checkbox"
            name="enabled"
            value="on"
            defaultChecked={enabledDefault}
            key={`enabled-${enabledDefault}`}
            className="size-5 shrink-0 accent-[var(--hotend)] lg:size-4"
            data-testid="label-photo-enabled"
          />
          Read label photos and order imports
        </label>
        <Field
          label="Monthly limit"
          hint="A hard limit from $1 to $500, by estimated cost, shared by label photos and order imports. Once a month's reads reach it, both are off until the 1st (UTC)."
          error={fieldError(state, "capDollars")}
          className="max-w-xs"
        >
          <NumberInput name="capDollars" unit="$" defaultValue={capDefault} key={`cap-${capDefault}`} data-testid="label-photo-cap" />
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
          <FormMessage state={state} />
        </div>
      </form>
      )}

      <p className="muted text-xs leading-relaxed">
        Photos and imported orders are sent to Anthropic to read them and are not stored by SPOOLROOM. Only the estimated
        cost of each read is kept, for the monthly limit.
      </p>
    </div>
  );
}
