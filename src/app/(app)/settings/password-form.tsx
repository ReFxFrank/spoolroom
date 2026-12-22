"use client";

import { useActionState } from "react";
import { INITIAL_ACTION_STATE, fieldError } from "@/components/forms/action-state";
import { Field, Input } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/auth/constants";
import { changePasswordAction } from "./security-actions";

/**
 * Your own password: change it (current password required) or, for a passkey-only household
 * member, set a first one. Other devices are signed out after a change.
 */
export function PasswordForm({ hasPassword, loginName }: { hasPassword: boolean; loginName: string }) {
  const [state, formAction] = useActionState(changePasswordAction, INITIAL_ACTION_STATE);
  return (
    <form action={formAction} className="flex flex-col gap-4" key={state.ok ? "done" : "form"} data-testid="password-form">
      {/* Lets password managers file the new password under the right sign-in name. */}
      <input type="text" name="username" value={loginName} autoComplete="username" readOnly hidden />
      <div className="grid gap-4 md:grid-cols-3">
        {hasPassword ? (
          <Field label="Current password" error={fieldError(state, "currentPassword")}>
            <Input name="currentPassword" type="password" autoComplete="current-password" required />
          </Field>
        ) : null}
        <Field label={hasPassword ? "New password" : "Password"} hint={`At least ${PASSWORD_MIN_LENGTH} characters.`} error={fieldError(state, "newPassword")}>
          <Input name="newPassword" type="password" autoComplete="new-password" minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} required />
        </Field>
        <Field label="Repeat it" error={fieldError(state, "confirmPassword")}>
          <Input name="confirmPassword" type="password" autoComplete="new-password" maxLength={PASSWORD_MAX_LENGTH} required />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton variant="secondary" pendingLabel="Saving…">{hasPassword ? "Change password" : "Set password"}</SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
