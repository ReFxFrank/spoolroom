"use client";

import { CircleCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";
import { Field, Input } from "@/components/forms/field";
import { buttonVariants } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { writeSessionEntries } from "../inventory/count/session-store";
import { describeRestoreCounts, interpretRestoreResponse, type RestoreResponse } from "./settings-logic";

const CONFIRM_WORD = "RESTORE";
const MAX_BYTES = 25 * 1024 * 1024;

/**
 * Restore from a JSON backup. Posts multipart (file + confirm) to /api/backup/restore, which saves
 * a copy of the current database first and then replaces all inventory data in one transaction.
 */
export function RestoreForm() {
  const router = useRouter();
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RestoreResponse | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const resultId = useId();

  const ready = file !== null && confirm.trim() === CONFIRM_WORD && !busy && !fileError;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || !file) return;
    setBusy(true);
    setResult(null);
    const body = new FormData();
    body.append("file", file);
    body.append("confirm", CONFIRM_WORD);
    let outcome: RestoreResponse;
    try {
      const response = await fetch("/api/backup/restore", { method: "POST", body, credentials: "same-origin" });
      let json: unknown = null;
      try {
        json = await response.json();
      } catch {
        json = null;
      }
      outcome = interpretRestoreResponse(response.status, json);
    } catch {
      outcome = { ok: false, error: "Couldn't reach the server. Check your connection and try again." };
    }
    setBusy(false);
    setResult(outcome);
    if (outcome.ok) {
      toast("Backup restored");
      // The count-mode session list refers to spools from before the restore.
      writeSessionEntries([]);
      setFile(null);
      setConfirm("");
      if (fileRef.current) fileRef.current.value = "";
      router.refresh();
    } else {
      toast("Restore failed", { tone: "error" });
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4" aria-describedby={result ? resultId : undefined}>
      <p className="muted text-sm leading-relaxed">
        Replaces every brand, product, spool, purchase, location and printer with the contents of a backup file.
        Your sign-in and passkeys are not touched. A copy of the current database is saved on the server first, so
        a restore can be undone from there.
      </p>

      <Field label="Backup file" hint="A spoolroom-backup-….json file, up to 25 MB." error={fileError}>
        <Input
          ref={fileRef}
          type="file"
          name="file"
          accept="application/json,.json"
          className="py-2 file:mr-3 file:rounded-md file:border-0 file:bg-sunken file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-fg"
          onChange={(e) => {
            const next = e.target.files?.[0] ?? null;
            setFile(next);
            setResult(null);
            setFileError(next && next.size > MAX_BYTES ? "That file is larger than 25 MB." : null);
          }}
        />
      </Field>

      <Field label={`Type ${CONFIRM_WORD} to confirm`} hint="This replaces all inventory data.">
        <Input
          name="confirm"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          placeholder={CONFIRM_WORD}
          className="uppercase"
        />
      </Field>

      <div>
        <button type="submit" className={cn(buttonVariants({ variant: "danger" }))} disabled={!ready}>
          {busy ? "Restoring…" : "Restore from backup"}
        </button>
      </div>

      <div id={resultId} aria-live="polite">
        {result?.ok ? (
          <div className="notice-success flex-col items-start gap-1.5" role="status">
            <p className="flex items-center gap-2 font-medium">
              <CircleCheck className="size-4 shrink-0 text-success" aria-hidden="true" />
              Backup restored
            </p>
            <p className="text-sm">{describeRestoreCounts(result.counts).join(", ")}.</p>
            {result.snapshot ? (
              <p className="muted text-xs">
                The previous data was saved on the server as {result.snapshot}.
              </p>
            ) : null}
          </div>
        ) : result ? (
          <p className="notice-error" role="alert">
            {result.error}
          </p>
        ) : null}
      </div>
    </form>
  );
}
