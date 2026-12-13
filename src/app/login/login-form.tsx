"use client";

import { Fingerprint, LoaderCircle } from "lucide-react";
import { useActionState, useEffect, useId, useState } from "react";
import {
  AuthRequestError,
  WebAuthnAbortService,
  browserSupportsWebAuthnAutofill,
  describePasskeyError,
  isPasskeyCancellation,
  signInWithPasskey,
} from "@/lib/auth/browser";
import { useWebAuthnSupport } from "./_components/use-webauthn-support";
import { passwordLogin, type PasswordLoginState } from "./actions";

const initialState: PasswordLoginState = { error: null };

export function LoginForm({ next }: { next: string }) {
  const [state, formAction, pending] = useActionState(passwordLogin, initialState);
  const webauthnSupported = useWebAuthnSupport();
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const passwordId = useId();
  const nameId = useId();
  const nameHintId = useId();
  const passwordErrorId = useId();
  const passkeyErrorId = useId();

  // Conditional UI: offer the passkey in the password field's autofill menu where supported.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!(await browserSupportsWebAuthnAutofill()) || cancelled) return;
      try {
        const redirectTo = await signInWithPasskey({ next, autofill: true });
        if (!cancelled) window.location.assign(redirectTo);
      } catch (error) {
        // Only surface a failed verification; aborts and setup errors stay silent in autofill mode.
        if (!cancelled && error instanceof AuthRequestError && error.status === 401) setPasskeyError(error.message);
      }
    })();
    return () => {
      cancelled = true;
      WebAuthnAbortService.cancelCeremony();
    };
  }, [next]);

  async function handlePasskey() {
    setPasskeyBusy(true);
    setPasskeyError(null);
    try {
      const redirectTo = await signInWithPasskey({ next });
      window.location.assign(redirectTo);
    } catch (error) {
      setPasskeyError(isPasskeyCancellation(error) ? null : describePasskeyError(error));
      setPasskeyBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <button
          type="button"
          className="btn btn-primary flex min-h-11 w-full items-center justify-center gap-2"
          onClick={handlePasskey}
          disabled={passkeyBusy || !webauthnSupported}
          aria-describedby={passkeyError ? passkeyErrorId : undefined}
        >
          {passkeyBusy ? (
            <LoaderCircle aria-hidden className="size-5 animate-spin" />
          ) : (
            <Fingerprint aria-hidden className="size-5" />
          )}
          Sign in with passkey
        </button>
        {!webauthnSupported ? (
          <p className="muted text-xs">This browser doesn&apos;t support passkeys. Use your password below.</p>
        ) : null}
        {passkeyError ? (
          <p id={passkeyErrorId} className="field-error" role="alert">
            {passkeyError}
          </p>
        ) : null}
      </div>

      <div className="flex items-center gap-3" aria-hidden>
        <span className="h-px flex-1 bg-line" />
        <span className="muted text-xs">or use your password</span>
        <span className="h-px flex-1 bg-line" />
      </div>

      <form action={formAction} className="space-y-4" noValidate>
        <input type="hidden" name="next" value={next} />
        {/*
          Blank Name = the owner, as before members existed. A password manager that saved the
          owner's login under "spoolroom" may fill that in: it also means the owner.
        */}
        <div className="space-y-1.5">
          <label htmlFor={nameId} className="label">
            Name <span className="muted font-normal">(optional)</span>
          </label>
          <input
            id={nameId}
            name="name"
            type="text"
            className="input min-h-11 w-full"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={64}
            defaultValue={state.name ?? ""}
            aria-describedby={nameHintId}
          />
          <p id={nameHintId} className="muted text-xs">
            Household members: your sign-in name. Owner: leave it blank.
          </p>
        </div>
        <div className="space-y-1.5">
          <label htmlFor={passwordId} className="label">
            Password
          </label>
          <input
            id={passwordId}
            name="password"
            type="password"
            className="input min-h-11 w-full"
            autoComplete="current-password webauthn"
            required
            aria-invalid={state.error ? true : undefined}
            aria-describedby={state.error ? passwordErrorId : undefined}
          />
          {state.error ? (
            <p id={passwordErrorId} className="field-error" role="alert">
              {state.error}
            </p>
          ) : null}
        </div>
        <button type="submit" className="btn btn-secondary flex min-h-11 w-full items-center justify-center gap-2" disabled={pending}>
          {pending ? <LoaderCircle aria-hidden className="size-5 animate-spin" /> : null}
          Sign in with password
        </button>
      </form>

      <p className="muted text-center text-xs">
        No passkey yet? Sign in with your password and you&apos;ll be offered one.
      </p>
    </div>
  );
}
