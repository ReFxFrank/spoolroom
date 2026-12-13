"use client";

import { LoaderCircle, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { useActionState, useId } from "react";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/auth/constants";
import { completeRecovery, type RecoverState } from "../actions";

const initialState: RecoverState = { error: null, fieldErrors: {} };

/** The one answer for an unknown, used, revoked or expired link (the message comes from the server). */
export function RecoveryLinkInvalid({ message }: { message: string }) {
  return (
    <div className="space-y-4" data-testid="recover-invalid">
      <p className="text-sm text-fg-2" role="alert">
        {message}
      </p>
      <Link href="/login" className="btn btn-secondary flex min-h-11 w-full items-center justify-center">
        Go to sign in
      </Link>
    </div>
  );
}

/**
 * Step 1 of a recovery: a new owner password (and whether to remove the owner's old passkeys).
 * On success the action signs this browser in and goes on to step 2, /setup/passkey?recovered=1.
 */
export function RecoverForm({ token, passkeyCount }: { token: string; passkeyCount: number }) {
  const [state, formAction, pending] = useActionState(completeRecovery, initialState);
  const ids = { password: useId(), confirm: useId(), hint: useId() };
  const errorId = (field: keyof RecoverState["fieldErrors"]) => `${ids[field]}-error`;

  if (state.invalid && state.error) return <RecoveryLinkInvalid message={state.error} />;

  return (
    <div className="space-y-6">
      <ol className="flex items-center gap-2 text-xs" aria-label="Recovery steps">
        <li className="flex items-center gap-1.5 font-medium" aria-current="step">
          <span className="grid size-5 place-items-center rounded-full bg-hotend text-[11px] font-semibold text-on-hotend">1</span>
          New password
        </li>
        <li aria-hidden className="h-px flex-1 bg-line" />
        <li className="muted flex items-center gap-1.5">
          <span className="grid size-5 place-items-center rounded-full border border-line-strong text-[11px] font-semibold">2</span>
          Passkey
        </li>
      </ol>

      <p className="flex gap-2 text-sm text-fg-2">
        <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        <span>This link was made on the server and works once. If you didn&apos;t make it, close this page and cancel it there.</span>
      </p>

      <form action={formAction} className="space-y-4" noValidate data-testid="recover-form">
        <input type="hidden" name="token" value={token} />
        <input type="text" name="username" value="spoolroom" autoComplete="username" readOnly hidden />

        <div className="space-y-1.5">
          <label htmlFor={ids.password} className="label">
            New password
          </label>
          <input
            id={ids.password}
            name="password"
            type="password"
            className="input min-h-11 w-full"
            autoComplete="new-password"
            minLength={PASSWORD_MIN_LENGTH}
            maxLength={PASSWORD_MAX_LENGTH}
            required
            aria-invalid={state.fieldErrors.password ? true : undefined}
            aria-describedby={[ids.hint, state.fieldErrors.password ? errorId("password") : null].filter(Boolean).join(" ")}
          />
          <p id={ids.hint} className="muted text-xs">
            At least {PASSWORD_MIN_LENGTH} characters. It replaces the old owner password.
          </p>
          {state.fieldErrors.password ? (
            <p id={errorId("password")} className="field-error" role="alert">
              {state.fieldErrors.password}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <label htmlFor={ids.confirm} className="label">
            Confirm new password
          </label>
          <input
            id={ids.confirm}
            name="confirm"
            type="password"
            className="input min-h-11 w-full"
            autoComplete="new-password"
            maxLength={PASSWORD_MAX_LENGTH}
            required
            aria-invalid={state.fieldErrors.confirm ? true : undefined}
            aria-describedby={state.fieldErrors.confirm ? errorId("confirm") : undefined}
          />
          {state.fieldErrors.confirm ? (
            <p id={errorId("confirm")} className="field-error" role="alert">
              {state.fieldErrors.confirm}
            </p>
          ) : null}
        </div>

        {passkeyCount > 0 ? (
          <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1 text-sm text-fg">
            <input
              type="checkbox"
              name="removePasskeys"
              defaultChecked
              className="mt-0.5 size-5 shrink-0 accent-[var(--hotend)]"
              data-testid="recover-remove-passkeys"
            />
            <span>
              Also remove the owner&apos;s {passkeyCount === 1 ? "passkey" : `${passkeyCount} passkeys`}
              <span className="muted block text-xs">Recommended when a phone or computer was lost. You add a new one next.</span>
            </span>
          </label>
        ) : null}

        {state.error ? (
          <p className="field-error" role="alert">
            {state.error}
          </p>
        ) : null}

        <button type="submit" className="btn btn-primary flex min-h-11 w-full items-center justify-center gap-2" disabled={pending}>
          {pending ? <LoaderCircle aria-hidden className="size-5 animate-spin" /> : null}
          Set password and sign in
        </button>
      </form>
    </div>
  );
}
