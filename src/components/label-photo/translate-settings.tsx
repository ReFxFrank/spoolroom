"use client";

import { useActionState } from "react";
import { INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { setTranslateEnabledAction } from "@/lib/translate/actions";

/**
 * Settings > Label photos, "Print names": translating print names in other scripts to English.
 * It uses the label photo key, switch, hourly limit and monthly cap; this is only its own switch.
 */
export function TranslateSettings({
  enabled,
  translated,
  waiting,
  canEdit,
  readOnlyNote,
}: {
  enabled: boolean;
  translated: number;
  waiting: number;
  canEdit: boolean;
  readOnlyNote?: string;
}) {
  const [state, formAction] = useActionState(setTranslateEnabledAction, INITIAL_ACTION_STATE);
  const on = state.values ? Boolean(state.values.enabled) : enabled;
  return (
    <div className="surface-raised flex flex-col gap-3 p-3" data-testid="translate-settings">
      <p className="text-sm font-medium text-fg">Print names in other languages</p>
      <p className="text-sm leading-relaxed text-fg-2" data-testid="translate-summary">
        Names in Chinese, Japanese, Korean, Russian and other non-Latin scripts get a short English title next to the original,
        on Prints, Printers and the TV. It uses the same key and monthly limit as label photos (a name costs a small fraction of a
        cent, once). {translated} translated{waiting > 0 ? `, ${waiting} waiting` : ""}.
      </p>
      {canEdit ? (
        <form action={formAction} className="flex flex-wrap items-center gap-3" noValidate>
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-fg lg:min-h-0">
            <input
              type="checkbox"
              name="enabled"
              value="on"
              defaultChecked={on}
              key={`translate-${on}`}
              className="size-5 shrink-0 accent-[var(--hotend)] lg:size-4"
              data-testid="translate-enabled"
            />
            Translate print names to English
          </label>
          <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
          <FormMessage state={state} />
        </form>
      ) : (
        <p className="text-sm text-fg-2">{readOnlyNote ?? "Only the owner can change this."}</p>
      )}
      <p className="muted text-xs leading-relaxed">Only the name text is sent to Anthropic. Translations are kept on this server and are not part of the backup.</p>
    </div>
  );
}
