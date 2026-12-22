"use client";

import { useActionState } from "react";
import { INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { setTranslateEnabledAction } from "@/lib/translate/actions";

/**
 * Settings > Label photos, "Print names": translating print names in other languages to English.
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
    <div className="flex flex-col gap-3" data-testid="translate-settings">
      <p className="settings-sub">Print names in other languages</p>
      <p className="text-sm leading-relaxed text-fg-2" data-testid="translate-summary">
        Names in French, German, Chinese, Russian and other languages get a short English title next to the original, on Home,
        Prints, Printers and the TV. Each new name is looked at once; English ones stay as they are. It uses the same key and monthly limit as label photos (a name costs a small fraction of a
        cent, once). {translated} translated{waiting > 0 ? `, ${waiting} waiting` : ""}.
      </p>
      {canEdit ? (
        <form action={formAction} className="flex flex-col items-start gap-2" noValidate>
          <label className="settings-check self-stretch">
            <span className="row-title">Translate print names to English</span>
            <input type="checkbox" name="enabled" value="on" defaultChecked={on} key={`translate-${on}`} data-testid="translate-enabled" />
          </label>
          <SubmitButton variant="secondary" pendingLabel="Saving…">
            Save
          </SubmitButton>
          <FormMessage state={state} />
        </form>
      ) : (
        <p className="text-sm text-fg-2">{readOnlyNote ?? "Only the owner can change this."}</p>
      )}
      <p className="muted text-xs leading-relaxed">Only the name text is sent to Anthropic. Translations are kept on this server and are not part of the backup.</p>
    </div>
  );
}
