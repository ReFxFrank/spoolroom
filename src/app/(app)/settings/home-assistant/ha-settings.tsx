"use client";

import { Check, Copy, KeyRound, Pencil, Plus } from "lucide-react";
import { useActionState, useState, useSyncExternalStore } from "react";
import { INITIAL_ACTION_STATE, fieldError, fieldValue, type ActionState } from "@/components/forms/action-state";
import { Field, Input } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { useToast } from "@/components/ui/toast";
import { formatDate } from "@/lib/format";
import type { HaTokenSummary } from "@/lib/ha/tokens";
import { createHaTokenAction, renameHaTokenAction, revokeHaTokenAction, type HaTokenActionState } from "./actions";

const INITIAL_TOKEN: HaTokenActionState = { ok: false };

const noSubscribe = () => () => {};
const onClient = () => true;
const onServer = () => false;
const timeFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

type FreshToken = { token: string; name: string };

/**
 * Settings › Home Assistant (owner only): make a named read-only token (shown once, with Copy),
 * the tokens with Rename and Revoke, and a short Home Assistant example with this server's address.
 * Nothing here shows a token again after it was made.
 */
export function HaSettings({ tokens, stateUrl, max }: { tokens: HaTokenSummary[]; stateUrl: string; max: number }) {
  const [fresh, setFresh] = useState<FreshToken | null>(null);
  const [round, setRound] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="flex max-w-3xl flex-col gap-4 lg:gap-5" data-testid="ha-settings">
      <Card aria-labelledby="ha-tokens">
        <CardTitle id="ha-tokens">Tokens</CardTitle>
        <p className="muted mt-1 text-sm leading-relaxed">
          Home Assistant reads SPOOLROOM with a token: it can see your spools, printers and maintenance, and change nothing. Make
          one per Home Assistant, and revoke it here when you stop using it.
        </p>
        <div className="mt-4 flex flex-col gap-4">
          {fresh ? <FreshTokenPanel key={fresh.token} fresh={fresh} stateUrl={stateUrl} /> : null}
          {notice ? <FormMessage state={{ ok: true, message: notice }} /> : null}
          {tokens.length < max ? (
            <MakeToken
              key={round}
              onMade={(made) => {
                setNotice(null);
                setFresh(made);
                setRound((r) => r + 1);
              }}
            />
          ) : (
            <p className="muted text-sm" data-testid="ha-token-limit">
              You have {max} tokens, the most SPOOLROOM keeps. Revoke one you no longer use to make another.
            </p>
          )}
          {tokens.length > 0 ? (
            <ul className="surface-raised divide-y divide-line" aria-label="Home Assistant tokens">
              {tokens.map((t) => (
                <TokenRow
                  key={t.id}
                  token={t}
                  onRevoked={(message) => {
                    setFresh(null);
                    setNotice(message);
                  }}
                />
              ))}
            </ul>
          ) : (
            <p className="muted text-sm" data-testid="ha-none">
              No tokens yet.
            </p>
          )}
        </div>
      </Card>

      <Card aria-labelledby="ha-setup">
        <CardTitle id="ha-setup">Set up Home Assistant</CardTitle>
        <p className="muted mt-1 text-sm leading-relaxed">
          Add a RESTful sensor to <span className="mono">configuration.yaml</span> and put the token in{" "}
          <span className="mono">secrets.yaml</span> as <span className="mono">spoolroom_auth: &quot;Bearer spha_…&quot;</span>. The
          SPOOLROOM guide <span className="mono">docs/home-assistant.md</span> has more sensors and every field.
        </p>
        <pre className="surface-raised mono mt-3 overflow-x-auto p-3 text-xs leading-relaxed" data-testid="ha-example" tabIndex={0} aria-label="Home Assistant example">
          {exampleYaml(stateUrl)}
        </pre>
      </Card>
    </div>
  );
}

function exampleYaml(url: string): string {
  return [
    "rest:",
    `  - resource: ${url}`,
    "    scan_interval: 60",
    "    headers:",
    "      Authorization: !secret spoolroom_auth",
    "    sensor:",
    "      - name: SPOOLROOM spools on hand",
    "        unique_id: spoolroom_spools_on_hand",
    '        value_template: "{{ value_json.summary.spoolsOnHand }}"',
    "        unit_of_measurement: spools",
    "      - name: SPOOLROOM low stock",
    "        unique_id: spoolroom_low_stock",
    '        value_template: "{{ value_json.summary.lowStockCount }}"',
    '        json_attributes_path: "$"',
    "        json_attributes:",
    "          - lowStock",
  ].join("\n");
}

function MakeToken({ onMade }: { onMade: (made: FreshToken) => void }) {
  const [state, action] = useActionState(async (prev: HaTokenActionState, fd: FormData) => {
    const result = await createHaTokenAction(prev, fd);
    if (result.ok && result.token) onMade({ token: result.token, name: result.name ?? "" });
    return result;
  }, INITIAL_TOKEN);
  return (
    <form action={action} className="flex flex-col gap-3 sm:flex-row sm:items-end" data-testid="ha-make-form">
      <Field label="Token name" hint="What uses it, like Home Assistant." error={fieldError(state, "name")} className="flex-1 sm:max-w-xs">
        <Input name="name" defaultValue={fieldValue(state, "name") ?? "Home Assistant"} maxLength={60} autoComplete="off" required />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Making…">
          <Plus className="size-4" aria-hidden="true" />
          Make token
        </SubmitButton>
        {!state.ok && state.message && !state.fieldErrors ? <FormMessage state={state} /> : null}
      </div>
    </form>
  );
}

/** The new token with Copy. Keyed by the token in the parent, so "Copied" resets for every new one. */
function FreshTokenPanel({ fresh, stateUrl }: { fresh: FreshToken; stateUrl: string }) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(fresh.token);
      setCopied(true);
      toast("Token copied");
    } catch {
      toast("Couldn't copy. Select the token and copy it yourself.");
    }
  }

  return (
    <div className="surface-raised flex flex-col gap-3 p-3" role="status" data-testid="ha-fresh-token">
      <p className="flex gap-2 text-sm text-fg">
        <KeyRound className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>
          <span className="font-medium">{fresh.name}</span> is ready. Copy the token now: SPOOLROOM shows it only once. Anyone
          with it can read your inventory, so keep it in Home Assistant&apos;s <span className="mono">secrets.yaml</span>.
        </span>
      </p>
      <input
        readOnly
        value={fresh.token}
        aria-label={`Token for ${fresh.name}`}
        className="input mono w-full text-[1rem] lg:text-sm"
        onFocus={(e) => e.currentTarget.select()}
        data-testid="ha-token-value"
      />
      <p className="muted text-xs leading-relaxed">
        Address: <span className="mono break-all" data-testid="ha-state-url">{stateUrl}</span>, with the header{" "}
        <span className="mono">Authorization: Bearer</span> and the token.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => void copy()}>
          {copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
          {copied ? "Copied" : "Copy token"}
        </Button>
      </div>
    </div>
  );
}

function TokenRow({ token, onRevoked }: { token: HaTokenSummary; onRevoked: (message: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [renamed, renameAction] = useActionState(async (prev: ActionState, fd: FormData) => {
    const result = await renameHaTokenAction(prev, fd);
    if (result.ok) setEditing(false);
    return result;
  }, INITIAL_ACTION_STATE);
  const [revoked, revokeAction] = useActionState(async (prev: ActionState, fd: FormData) => {
    const result = await revokeHaTokenAction(prev, fd);
    if (result.ok && result.message) onRevoked(result.message);
    return result;
  }, INITIAL_ACTION_STATE);
  // Times with the hour are formatted only in the browser (its time zone); the server shows the date.
  const onBrowser = useSyncExternalStore(noSubscribe, onClient, onServer);
  const when = (at: number) => (onBrowser ? timeFormat.format(new Date(at)) : formatDate(new Date(at)));
  const error = (!renamed.ok && renamed.message && !renamed.fieldErrors ? renamed : null) ?? (!revoked.ok && revoked.message ? revoked : null);

  return (
    <li className="flex flex-col gap-2 px-3 py-3" data-testid="ha-token-row">
      {editing ? (
        <form action={renameAction} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <input type="hidden" name="tokenId" value={token.id} />
          <Field label="Token name" error={fieldError(renamed, "name")} className="flex-1 sm:max-w-xs">
            <Input name="name" defaultValue={fieldValue(renamed, "name") ?? token.name} maxLength={60} autoComplete="off" required autoFocus />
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
            <p className="truncate text-sm font-medium text-fg" data-testid="ha-token-name">
              {token.name}
            </p>
            <p className="muted flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span>Made {formatDate(new Date(token.createdAt))}</span>
              <span data-testid="ha-token-last-used">{token.lastUsedAt ? `Last used ${when(token.lastUsedAt)}` : "Not used yet"}</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
              <Pencil className="size-4" aria-hidden="true" />
              Rename
              <span className="sr-only"> {token.name}</span>
            </Button>
            <form action={revokeAction}>
              <input type="hidden" name="tokenId" value={token.id} />
              <ConfirmButton submit size="sm" variant="danger" confirmLabel="Tap again to revoke" pendingLabel="Revoking…">
                Revoke
                <span className="sr-only"> {token.name}</span>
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
