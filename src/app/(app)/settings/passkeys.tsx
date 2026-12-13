"use client";

import { Fingerprint, Pencil, Plus } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Field, Input } from "@/components/forms/field";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Pill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { PASSKEY_NICKNAME_MAX_LENGTH } from "@/lib/auth/constants";
import type { PasskeySummary } from "@/lib/auth/types";
import { formatDate } from "@/lib/format";

async function readError(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    return typeof body.error === "string" && body.error ? body.error : fallback;
  } catch {
    return fallback;
  }
}

/**
 * The signed-in person's own passkeys: rename and delete through /api/auth/passkeys/[id] (which
 * only ever touches the caller's). The owner's password always stays as a fallback; a household
 * member without a password can't delete their last passkey (the route refuses it).
 */
export function Passkeys({ initial, hasPassword = true }: { initial: PasskeySummary[]; hasPassword?: boolean }) {
  const { toast } = useToast();
  const [passkeys, setPasskeys] = useState(initial);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);

  async function rename(id: string, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nickname = String(new FormData(event.currentTarget).get("nickname") ?? "").trim();
    setBusy(id);
    setError(null);
    try {
      const response = await fetch(`/api/auth/passkeys/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nickname }),
      });
      if (!response.ok) {
        setError({ id, message: await readError(response, "Couldn't rename the passkey.") });
        return;
      }
      const body = (await response.json()) as { passkey: PasskeySummary };
      setPasskeys((list) => list.map((p) => (p.id === id ? body.passkey : p)));
      setEditing(null);
      toast("Passkey renamed");
    } catch {
      setError({ id, message: "Couldn't reach the server. Try again." });
    } finally {
      setBusy(null);
    }
  }

  async function remove(id: string) {
    setBusy(id);
    setError(null);
    try {
      const response = await fetch(`/api/auth/passkeys/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!response.ok) {
        setError({ id, message: await readError(response, "Couldn't delete the passkey.") });
        return;
      }
      setPasskeys((list) => list.filter((p) => p.id !== id));
      toast("Passkey deleted");
    } catch {
      setError({ id, message: "Couldn't reach the server. Try again." });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {passkeys.length === 0 ? (
        <p className="muted text-sm">No passkeys yet. You sign in with your password.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {passkeys.map((p) => (
            <li key={p.id} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0">
              {editing === p.id ? (
                <form onSubmit={(e) => rename(p.id, e)} className="flex flex-col gap-3 sm:flex-row sm:items-end">
                  <Field label="Name" className="flex-1" error={error?.id === p.id ? error.message : undefined}>
                    <Input
                      name="nickname"
                      defaultValue={p.nickname}
                      maxLength={PASSKEY_NICKNAME_MAX_LENGTH}
                      autoComplete="off"
                      autoFocus
                      required
                    />
                  </Field>
                  <div className="flex gap-2">
                    <Button type="submit" variant="primary" disabled={busy === p.id}>
                      {busy === p.id ? "Saving…" : "Save"}
                    </Button>
                    <Button variant="ghost" onClick={() => setEditing(null)}>
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="grid size-9 shrink-0 place-items-center rounded-[0.5rem] bg-sunken text-fg-2">
                      <Fingerprint className="size-[1.125rem]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
                        <span className="truncate">{p.nickname}</span>
                        {p.backedUp ? <Pill tone="zinc">Synced</Pill> : null}
                      </p>
                      <p className="muted text-xs">
                        Added {formatDate(new Date(p.createdAt))}
                        {" · "}
                        {p.lastUsedAt ? `last used ${formatDate(new Date(p.lastUsedAt))}` : "never used"}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setError(null);
                        setEditing(p.id);
                      }}
                    >
                      <Pencil className="size-4" aria-hidden="true" />
                      Rename
                      <span className="sr-only"> {p.nickname}</span>
                    </Button>
                    <ConfirmButton
                      size="sm"
                      variant="danger"
                      confirmLabel="Tap again to delete"
                      onConfirm={() => void remove(p.id)}
                      disabled={busy === p.id}
                    >
                      Delete
                      <span className="sr-only"> {p.nickname}</span>
                    </ConfirmButton>
                  </div>
                </div>
              )}
              {editing !== p.id && error?.id === p.id ? (
                <p className="field-error mt-0" role="alert">
                  {error.message}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <p className="muted text-xs">
        {hasPassword
          ? "Your password always works as a fallback, even with no passkeys."
          : "You have no password, so keep at least one passkey (or set a password below)."}
      </p>
      <div>
        <Link href="/setup/passkey?next=/settings" className={buttonVariants({ variant: "secondary" })}>
          <Plus className="size-4" aria-hidden="true" />
          Add a passkey
        </Link>
      </div>
    </div>
  );
}
