"use client";

import { LoaderCircle } from "lucide-react";
import { useActionState, useId } from "react";
import { PASSWORD_MIN_LENGTH } from "@/lib/auth/constants";
import { completeSetup, type SetupState } from "./actions";

const initialState: SetupState = { error: null, fieldErrors: {} };

export function SetupForm() {
  const [state, formAction, pending] = useActionState(completeSetup, initialState);
  const ids = { token: useId(), password: useId(), confirm: useId(), hint: useId() };
  const errorId = (field: keyof SetupState["fieldErrors"]) => `${ids[field]}-error`;

  return (
    <div className="space-y-6">
      <p className="muted text-sm">1 of 2: password, then a passkey</p>

      <form action={formAction} className="space-y-4" noValidate>
        <input type="text" name="username" value="spoolroom" autoComplete="username" readOnly hidden />

        <div className="space-y-1.5">
          <label htmlFor={ids.token} className="label">
            Setup token
          </label>
          <input
            id={ids.token}
            name="token"
            type="password"
            className="input min-h-11 w-full"
            autoComplete="off"
            spellCheck={false}
            required
            aria-invalid={state.fieldErrors.token ? true : undefined}
            aria-describedby={state.fieldErrors.token ? errorId("token") : undefined}
          />
          {state.fieldErrors.token ? (
            <p id={errorId("token")} className="field-error" role="alert">
              {state.fieldErrors.token}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <label htmlFor={ids.password} className="label">
            Password
          </label>
          <input
            id={ids.password}
            name="password"
            type="password"
            className="input min-h-11 w-full"
            autoComplete="new-password"
            minLength={PASSWORD_MIN_LENGTH}
            required
            aria-invalid={state.fieldErrors.password ? true : undefined}
            aria-describedby={[ids.hint, state.fieldErrors.password ? errorId("password") : null].filter(Boolean).join(" ")}
          />
          <p id={ids.hint} className="muted text-xs">
            At least {PASSWORD_MIN_LENGTH} characters. This stays as a fallback after you add a passkey.
          </p>
          {state.fieldErrors.password ? (
            <p id={errorId("password")} className="field-error" role="alert">
              {state.fieldErrors.password}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <label htmlFor={ids.confirm} className="label">
            Confirm password
          </label>
          <input
            id={ids.confirm}
            name="confirm"
            type="password"
            className="input min-h-11 w-full"
            autoComplete="new-password"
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

        {state.error ? (
          <p className="field-error" role="alert">
            {state.error}
          </p>
        ) : null}

        <button type="submit" className="btn btn-primary flex min-h-11 w-full items-center justify-center gap-2" disabled={pending}>
          {pending ? <LoaderCircle aria-hidden className="size-5 animate-spin" /> : null}
          Create account and continue
        </button>
      </form>
    </div>
  );
}
