"use client";

import { Fingerprint, LoaderCircle } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { AuthRequestError, describePasskeyError, isPasskeyCancellation, joinHousehold } from "@/lib/auth/browser";
import { LOGIN_NAME_MAX_LENGTH, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/auth/constants";
import { useWebAuthnSupport } from "../../login/_components/use-webauthn-support";

type Errors = Partial<Record<"loginName" | "password" | "confirm" | "passkey" | "form", string>>;

/**
 * Accepting an invite: pick a sign-in name, then create a passkey (preferred, on by default where
 * the browser supports it) and/or a password. On success the new member is signed in.
 */
export function JoinForm({ token, displayName, ownerName }: { token: string; displayName: string; ownerName: string }) {
  const supported = useWebAuthnSupport();
  const [withPasskey, setWithPasskey] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const ids = { name: useId(), password: useId(), confirm: useId(), passkey: useId() };
  const usePasskey = supported && withPasskey;
  const inviter = ownerName.trim() && ownerName.trim().toLowerCase() !== "owner" ? ownerName.trim() : "The owner";

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const loginName = String(data.get("loginName") ?? "").trim().toLowerCase();
    const password = String(data.get("password") ?? "");
    const confirm = String(data.get("confirm") ?? "");
    const next: Errors = {};
    if (!loginName) next.loginName = "Pick a sign-in name.";
    if (!usePasskey && !password) next.password = "Create a password (or a passkey).";
    if (password && password.length < PASSWORD_MIN_LENGTH) next.password = `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
    if (password && password !== confirm) next.confirm = "Passwords don't match.";
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    setBusy(true);
    try {
      const redirectTo = await joinHousehold({ token, loginName, password, confirm, withPasskey: usePasskey });
      window.location.assign(redirectTo);
    } catch (error) {
      setBusy(false);
      if (isPasskeyCancellation(error)) {
        setErrors({ passkey: "Passkey creation was cancelled. Try again, or untick it and use a password." });
      } else if (error instanceof AuthRequestError && error.field && error.field !== "displayName") {
        setErrors({ [error.field]: error.message });
      } else {
        setErrors({ form: describePasskeyError(error) });
      }
    }
  }

  const describe = (key: keyof Errors, id: string) => (errors[key] ? { "aria-invalid": true, "aria-describedby": `${id}-error` } : {});

  return (
    <form onSubmit={onSubmit} className="space-y-5" noValidate data-testid="join-form">
      <p className="text-sm text-fg" data-testid="join-invited">
        {inviter} invited you to SPOOLROOM as <span className="font-semibold">{displayName}</span>.
      </p>

      <div className="space-y-1.5">
        <label htmlFor={ids.name} className="label">
          Sign-in name
        </label>
        <input
          id={ids.name}
          name="loginName"
          className="input min-h-11 w-full"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={LOGIN_NAME_MAX_LENGTH}
          placeholder={displayName.toLowerCase().replace(/[^a-z0-9]/g, "") || "e.g. alex"}
          required
          {...describe("loginName", ids.name)}
        />
        <p className="muted text-xs">Lowercase letters and digits. You type it with your password.</p>
        {errors.loginName ? (
          <p id={`${ids.name}-error`} className="field-error" role="alert">
            {errors.loginName}
          </p>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-fg">
          <input
            type="checkbox"
            checked={usePasskey}
            disabled={!supported}
            onChange={(e) => setWithPasskey(e.target.checked)}
            className="size-5 shrink-0 accent-[var(--hotend)]"
            data-testid="join-with-passkey"
          />
          <span className="inline-flex items-center gap-1.5">
            <Fingerprint aria-hidden className="size-4" />
            Create a passkey (Face ID, Touch ID, Windows Hello)
          </span>
        </label>
        {!supported ? <p className="muted text-xs">This browser doesn&apos;t support passkeys. Use a password.</p> : null}
        {errors.passkey ? (
          <p className="field-error" role="alert">
            {errors.passkey}
          </p>
        ) : null}
      </div>

      <fieldset className="space-y-3">
        <legend className="label">
          Password <span className="muted font-normal">{usePasskey ? "(optional fallback)" : ""}</span>
        </legend>
        <div className="space-y-1.5">
          <label htmlFor={ids.password} className="sr-only">
            Password
          </label>
          <input
            id={ids.password}
            name="password"
            type="password"
            className="input min-h-11 w-full"
            autoComplete="new-password"
            placeholder={`At least ${PASSWORD_MIN_LENGTH} characters`}
            maxLength={PASSWORD_MAX_LENGTH}
            {...describe("password", ids.password)}
          />
          {errors.password ? (
            <p id={`${ids.password}-error`} className="field-error" role="alert">
              {errors.password}
            </p>
          ) : null}
        </div>
        <div className="space-y-1.5">
          <label htmlFor={ids.confirm} className="sr-only">
            Repeat the password
          </label>
          <input
            id={ids.confirm}
            name="confirm"
            type="password"
            className="input min-h-11 w-full"
            autoComplete="new-password"
            placeholder="Repeat the password"
            maxLength={PASSWORD_MAX_LENGTH}
            {...describe("confirm", ids.confirm)}
          />
          {errors.confirm ? (
            <p id={`${ids.confirm}-error`} className="field-error" role="alert">
              {errors.confirm}
            </p>
          ) : null}
        </div>
      </fieldset>

      {errors.form ? (
        <p className="field-error" role="alert">
          {errors.form}
        </p>
      ) : null}

      <button type="submit" className="btn btn-primary flex min-h-11 w-full items-center justify-center gap-2" disabled={busy}>
        {busy ? <LoaderCircle aria-hidden className="size-5 animate-spin" /> : null}
        Join as {displayName}
      </button>
    </form>
  );
}
