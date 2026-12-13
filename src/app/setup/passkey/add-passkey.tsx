"use client";

import { CircleCheck, Fingerprint, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { PASSKEY_NICKNAME_MAX_LENGTH } from "@/lib/auth/constants";
import { addPasskey, describePasskeyError, isPasskeyCancellation } from "@/lib/auth/browser";
import type { PasskeySummary } from "@/lib/auth/types";
import { useWebAuthnSupport } from "../../login/_components/use-webauthn-support";

type Status = { kind: "idle" } | { kind: "busy" } | { kind: "done"; passkey: PasskeySummary } | { kind: "error"; message: string };

export function AddPasskey({ next, notice, existingCount }: { next: string; notice: string | null; existingCount: number }) {
  const supported = useWebAuthnSupport();
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [nickname, setNickname] = useState("");
  const nicknameId = useId();
  const errorId = useId();

  async function handleAdd() {
    setStatus({ kind: "busy" });
    try {
      const passkey = await addPasskey(nickname);
      setStatus({ kind: "done", passkey });
    } catch (error) {
      setStatus(isPasskeyCancellation(error) ? { kind: "idle" } : { kind: "error", message: describePasskeyError(error) });
    }
  }

  if (status.kind === "done") {
    return (
      <div className="space-y-5" role="status">
        <p className="flex items-center gap-2 text-sm font-medium">
          <CircleCheck aria-hidden className="size-5 text-success" />
          Passkey &ldquo;{status.passkey.nickname}&rdquo; added.
        </p>
        <p className="muted text-sm">Next time, tap &ldquo;Sign in with passkey&rdquo; on the sign-in screen.</p>
        <Link href={next} className="btn btn-primary flex min-h-11 w-full items-center justify-center">
          Continue to SPOOLROOM
        </Link>
      </div>
    );
  }

  const busy = status.kind === "busy";
  return (
    <div className="space-y-5">
      {notice ? (
        <p className="notice-success" data-testid="passkey-step-notice">
          <CircleCheck aria-hidden className="size-[1.125rem] shrink-0 text-success" />
          {notice}
        </p>
      ) : null}
      {existingCount > 0 ? (
        <p className="muted text-sm">
          You have {existingCount} passkey{existingCount === 1 ? "" : "s"}. Add one for each device you use.
        </p>
      ) : null}

      <div className="space-y-1.5">
        <label htmlFor={nicknameId} className="label">
          Name <span className="muted font-normal">(optional)</span>
        </label>
        <input
          id={nicknameId}
          className="input min-h-11 w-full"
          placeholder="e.g. iPhone, work laptop"
          maxLength={PASSKEY_NICKNAME_MAX_LENGTH}
          value={nickname}
          onChange={(e) => setNickname(e.target.value)}
          autoComplete="off"
        />
      </div>

      <button
        type="button"
        className="btn btn-primary flex min-h-11 w-full items-center justify-center gap-2"
        onClick={handleAdd}
        disabled={busy || !supported}
        aria-describedby={status.kind === "error" ? errorId : undefined}
      >
        {busy ? <LoaderCircle aria-hidden className="size-5 animate-spin" /> : <Fingerprint aria-hidden className="size-5" />}
        Add a passkey
      </button>
      {!supported ? <p className="muted text-xs">This browser doesn&apos;t support passkeys.</p> : null}
      {status.kind === "error" ? (
        <p id={errorId} className="field-error" role="alert">
          {status.message}
        </p>
      ) : null}

      <Link href={next} className="btn btn-ghost flex min-h-11 w-full items-center justify-center">
        Skip for now
      </Link>
    </div>
  );
}
