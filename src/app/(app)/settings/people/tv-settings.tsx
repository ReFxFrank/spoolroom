"use client";

import { Check, Pencil, Search, Tv, X } from "lucide-react";
import { useActionState, useState, useSyncExternalStore } from "react";
import { INITIAL_ACTION_STATE, fieldError, fieldValue, type ActionState } from "@/components/forms/action-state";
import { Field, Input } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Pill } from "@/components/ui/status-pill";
import { formatDate } from "@/lib/format";
import { formatPairCode } from "@/lib/tv/codes";
import type { TvSummary } from "@/lib/tv/pairing";
import {
  approveTvAction,
  cancelPendingTvCodesAction,
  declineTvAction,
  lookupTvCodeAction,
  renameTvAction,
  revokeTvAction,
  type TvCodeState,
} from "./tv-actions";

const INITIAL_CODE: TvCodeState = { ok: false };

const noSubscribe = () => () => {};
const onClient = () => true;
const onServer = () => false;
const timeFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Wraps an approve/decline action so a success reaches the parent in the same transition (it resets the form). */
function onSuccess(action: (prev: TvCodeState, fd: FormData) => Promise<TvCodeState>, done: (message: string) => void) {
  return async (prev: TvCodeState, fd: FormData) => {
    const result = await action(prev, fd);
    if (result.ok && result.message) done(result.message);
    return result;
  };
}

/**
 * Settings › People › TVs (owner only): pair a Roku TV by the 6-character code it shows (Find TV ->
 * check the name and model it sent -> Approve or Decline), and the paired TVs with Rename and
 * Revoke, and "Cancel all waiting codes" while any TV is showing a code. The TV gets a view-only
 * token on its next poll; nothing here ever shows a token.
 */
export function TvSettings({ tvs, pendingCodes = 0 }: { tvs: TvSummary[]; pendingCodes?: number }) {
  const [round, setRound] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <section aria-labelledby="people-tvs" className="flex flex-col gap-3" data-testid="tv-settings">
      <h3 id="people-tvs" className="label flex items-center gap-1.5">
        <Tv className="size-4" aria-hidden="true" />
        TVs
      </h3>
      <p className="muted text-xs leading-relaxed">
        Show printers, AMS slots and low stock on a Roku TV with the SPOOLROOM channel. The TV gets a view-only key that you
        can revoke here; it never sees your password or passkeys.
      </p>
      {notice ? <FormMessage state={{ ok: true, message: notice }} /> : null}
      <PairTv
        key={round}
        onDone={(message) => {
          setNotice(message);
          setRound((r) => r + 1);
        }}
        onStart={() => setNotice(null)}
      />
      {pendingCodes > 0 ? <CancelWaitingCodes count={pendingCodes} onDone={setNotice} /> : null}
      {tvs.length > 0 ? (
        <ul className="surface-raised divide-y divide-line" aria-label="Paired TVs">
          {tvs.map((tv) => (
            <TvRow key={tv.id} tv={tv} onRevoked={setNotice} />
          ))}
        </ul>
      ) : (
        <p className="muted text-sm" data-testid="tv-none">
          No TVs paired yet.
        </p>
      )}
    </section>
  );
}

/** Every code TVs are showing stops working at once (two taps); a TV that still wants to pair shows a new one. */
function CancelWaitingCodes({ count, onDone }: { count: number; onDone: (message: string) => void }) {
  const [state, action] = useActionState(async () => {
    const result = await cancelPendingTvCodesAction();
    if (result.ok && result.message) onDone(result.message);
    return result;
  }, INITIAL_ACTION_STATE);
  return (
    <form action={action} className="flex flex-wrap items-center justify-between gap-2" data-testid="tv-waiting-codes">
      <p className="muted text-xs">
        {count === 1 ? "1 TV code is" : `${count} TV codes are`} waiting for approval. Didn&apos;t start them? Cancel them all.
      </p>
      <ConfirmButton submit size="sm" variant="ghost" confirmLabel="Tap again to cancel them" pendingLabel="Cancelling…">
        <X className="size-4" aria-hidden="true" />
        Cancel all waiting codes
      </ConfirmButton>
      {!state.ok && state.message ? <FormMessage state={state} /> : null}
    </form>
  );
}

function PairTv({ onDone, onStart }: { onDone: (message: string) => void; onStart: () => void }) {
  const [found, lookupAction] = useActionState(lookupTvCodeAction, INITIAL_CODE);
  const [approved, approveAction] = useActionState(onSuccess(approveTvAction, onDone), INITIAL_CODE);
  const [declined, declineAction] = useActionState(onSuccess(declineTvAction, onDone), INITIAL_CODE);
  const pairing = found.ok ? found.pairing : undefined;
  const decisionError = (!approved.ok && approved.message ? approved : null) ?? (!declined.ok && declined.message ? declined : null);

  if (!pairing) {
    return (
      <form action={lookupAction} onSubmit={onStart} className="flex flex-col gap-3 sm:flex-row sm:items-end" data-testid="tv-pair-form">
        <Field
          label="Code on the TV"
          hint="Open SPOOLROOM on the TV; it shows a 6-character code like ACD 479."
          error={fieldError(found, "code")}
          className="flex-1 sm:max-w-xs"
        >
          <Input
            name="code"
            defaultValue={fieldValue(found, "code")}
            maxLength={12}
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            placeholder="ACD 479"
            className="mono uppercase tracking-widest"
            required
          />
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton pendingLabel="Looking…">
            <Search className="size-4" aria-hidden="true" />
            Find TV
          </SubmitButton>
          {!found.ok && found.message && !found.fieldErrors ? <FormMessage state={found} /> : null}
        </div>
      </form>
    );
  }

  return (
    <form className="surface-raised flex flex-col gap-3 p-3" data-testid="tv-pair-confirm">
      <input type="hidden" name="code" value={pairing.pairCode} />
      <p className="text-sm text-fg">
        The TV showing <span className="mono font-medium">{formatPairCode(pairing.pairCode)}</span> is{" "}
        <span className="font-medium" data-testid="tv-pair-device-name">
          {pairing.deviceName}
        </span>
        {pairing.deviceModel ? (
          <>
            {" "}
            (<span data-testid="tv-pair-device-model">{pairing.deviceModel}</span>)
          </>
        ) : null}
        . Approve it only if that&apos;s your TV.
      </p>
      <Field label="Name in SPOOLROOM" error={fieldError(approved, "name")} className="sm:max-w-xs">
        <Input name="name" defaultValue={fieldValue(approved, "name") ?? pairing.deviceName} maxLength={60} autoComplete="off" required />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton formAction={approveAction} pendingLabel="Approving…">
          <Check className="size-4" aria-hidden="true" />
          Approve
        </SubmitButton>
        <SubmitButton formAction={declineAction} variant="ghost" pendingLabel="Declining…" formNoValidate>
          <X className="size-4" aria-hidden="true" />
          Decline
        </SubmitButton>
      </div>
      {decisionError ? <FormMessage state={decisionError} /> : null}
    </form>
  );
}

/** A paired TV. Its "removed" message goes to the section (`onRevoked`): the row itself disappears. */
function TvRow({ tv, onRevoked }: { tv: TvSummary; onRevoked: (message: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [renamed, renameAction] = useActionState(async (prev: ActionState, fd: FormData) => {
    const result = await renameTvAction(prev, fd);
    if (result.ok) setEditing(false);
    return result;
  }, INITIAL_ACTION_STATE);
  const [revoked, revokeAction] = useActionState(async (prev: ActionState, fd: FormData) => {
    const result = await revokeTvAction(prev, fd);
    if (result.ok && result.message) onRevoked(result.message);
    return result;
  }, INITIAL_ACTION_STATE);
  // Times with the hour are formatted only in the browser (its time zone); the server shows the date.
  const onBrowser = useSyncExternalStore(noSubscribe, onClient, onServer);
  const when = (at: number) => (onBrowser ? timeFormat.format(new Date(at)) : formatDate(new Date(at)));
  const error = (!renamed.ok && renamed.message && !renamed.fieldErrors ? renamed : null) ?? (!revoked.ok && revoked.message ? revoked : null);

  return (
    <li className="flex flex-col gap-2 px-3 py-3" data-testid="tv-row">
      {editing ? (
        <form action={renameAction} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <input type="hidden" name="tvId" value={tv.id} />
          <Field label="TV name" error={fieldError(renamed, "name")} className="flex-1 sm:max-w-xs">
            <Input name="name" defaultValue={fieldValue(renamed, "name") ?? tv.name} maxLength={60} autoComplete="off" required autoFocus />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <SubmitButton size="sm" pendingLabel="Saving…">
              Save
            </SubmitButton>
            <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
              <span className="truncate" data-testid="tv-name">
                {tv.name}
              </span>
              {tv.status === "waiting" ? <Pill tone="amber">Waiting for the TV</Pill> : null}
            </p>
            <p className="muted flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              {tv.model ? <span>{tv.model}</span> : null}
              <span>Paired {formatDate(new Date(tv.pairedAt))}</span>
              <span data-testid="tv-last-seen">{tv.lastSeenAt ? `Last seen ${when(tv.lastSeenAt)}` : "Not seen yet"}</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
              <Pencil className="size-4" aria-hidden="true" />
              Rename
              <span className="sr-only"> {tv.name}</span>
            </Button>
            <form action={revokeAction}>
              <input type="hidden" name="tvId" value={tv.id} />
              <ConfirmButton submit size="sm" variant="danger" confirmLabel="Tap again to revoke" pendingLabel="Revoking…">
                Revoke
                <span className="sr-only"> {tv.name}</span>
              </ConfirmButton>
            </form>
          </div>
        </div>
      )}
      {renamed.ok && renamed.message && !editing ? <FormMessage state={renamed} /> : null}
      {error ? <FormMessage state={error} /> : null}
    </li>
  );
}
