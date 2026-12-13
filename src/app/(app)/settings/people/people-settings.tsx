"use client";

import { Check, Copy, Fingerprint, KeyRound, Link2, Share2, UserPlus } from "lucide-react";
import { useActionState, useState, useSyncExternalStore } from "react";
import { INITIAL_ACTION_STATE, fieldError, fieldValue } from "@/components/forms/action-state";
import { Field, Input } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Pill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import type { InviteSummary, MemberSummary } from "@/lib/auth/household";
import { formatDate } from "@/lib/format";
import {
  createInviteAction,
  reissueInviteAction,
  removeMemberAction,
  revokeInviteAction,
  saveOwnerNameAction,
  type InviteActionState,
} from "./actions";

const INITIAL_INVITE: InviteActionState = { ok: false };

const noSubscribe = () => () => {};
const browserCanShare = () => typeof navigator !== "undefined" && typeof navigator.share === "function";
const onClient = () => true;
const onServer = () => false;

type FreshLink = { url: string; name: string; inviteId: number };
type OnLink = (link: FreshLink) => void;

/**
 * Wraps an invite action so a fresh link reaches the parent inside the same transition. (An effect
 * would miss it for "New link": the refreshed list unmounts the old row in that same commit.)
 */
function withLink(action: (prev: InviteActionState, fd: FormData) => Promise<InviteActionState>, onLink: OnLink) {
  return async (prev: InviteActionState, fd: FormData) => {
    const result = await action(prev, fd);
    if (result.ok && result.url && result.invite) onLink({ url: result.url, name: result.invite.displayName, inviteId: result.invite.id });
    return result;
  };
}

const timeFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * Settings > People (owner only): your name, current members (Remove), open invites (New link,
 * Revoke) and "Invite someone". A new link is shown once with Copy and Share; afterwards only its
 * hash exists, so an open invite offers "New link" (which replaces the old one) instead of Copy.
 */
export function PeopleSettings({
  ownerName,
  members,
  invites,
}: {
  ownerName: string;
  members: MemberSummary[];
  invites: InviteSummary[];
}) {
  // The latest link made on this page (invite or new link), shown until another replaces it, and
  // only while its invite is still open: once it is revoked, used or expired (the list refreshes),
  // the card goes away instead of offering a dead link.
  const [link, setLink] = useState<FreshLink | null>(null);
  const liveLink = link && invites.some((i) => i.id === link.inviteId) ? link : null;

  return (
    <div className="flex flex-col gap-6" data-testid="people-settings">
      <OwnerNameForm ownerName={ownerName} />

      <section aria-labelledby="people-members" className="flex flex-col gap-3">
        <h3 id="people-members" className="label">
          Members
        </h3>
        {members.length === 0 ? (
          <p className="muted text-sm">Nobody else yet. Invite someone below and they get their own sign-in.</p>
        ) : (
          <ul className="surface-raised divide-y divide-line" aria-label="Household members">
            {members.map((m) => (
              <MemberRow key={m.id} member={m} />
            ))}
          </ul>
        )}
        <p className="muted text-xs leading-relaxed">
          Members can scan, add, load, weigh and edit everything, and manage their own passkeys and password. Only you can
          invite or remove people, change label-photo settings, download or restore backups and connect printers.
        </p>
      </section>

      <section aria-labelledby="people-invite" className="flex flex-col gap-3">
        <h3 id="people-invite" className="label">
          Invite someone
        </h3>
        <InviteForm onLink={setLink} />
        {liveLink ? <InviteLink key={liveLink.url} url={liveLink.url} name={liveLink.name} /> : null}
      </section>

      {invites.length > 0 ? (
        <section aria-labelledby="people-pending" className="flex flex-col gap-3">
          <h3 id="people-pending" className="label">
            Open invites
          </h3>
          <ul className="surface-raised divide-y divide-line" aria-label="Open invites">
            {invites.map((i) => (
              <InviteRow key={i.id} invite={i} onLink={setLink} />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function OwnerNameForm({ ownerName }: { ownerName: string }) {
  const [state, formAction] = useActionState(saveOwnerNameAction, INITIAL_ACTION_STATE);
  return (
    <form action={formAction} className="flex flex-col gap-3 sm:flex-row sm:items-end">
      <Field
        label="Your name"
        hint="Shown as “by …” next to what you add, and on invite pages."
        error={fieldError(state, "ownerName")}
        className="flex-1 sm:max-w-xs"
      >
        <Input name="ownerName" defaultValue={fieldValue(state, "ownerName") ?? ownerName} maxLength={40} autoComplete="name" required />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

function MemberRow({ member: m }: { member: MemberSummary }) {
  const [state, formAction] = useActionState(removeMemberAction, INITIAL_ACTION_STATE);
  return (
    <li className="flex flex-col gap-2 px-3 py-3" data-testid={`member-${m.loginName}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
            <span className="truncate">{m.displayName}</span>
            <span className="mono text-xs text-fg-muted">{m.loginName}</span>
          </p>
          <p className="muted flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span className="inline-flex items-center gap-1">
              <Fingerprint className="size-3.5" aria-hidden="true" />
              {m.passkeyCount} {m.passkeyCount === 1 ? "passkey" : "passkeys"}
            </span>
            <span className="inline-flex items-center gap-1">
              <KeyRound className="size-3.5" aria-hidden="true" />
              {m.hasPassword ? "Password set" : "No password"}
            </span>
            <span>{m.lastSeenAt ? `Last seen ${formatDate(new Date(m.lastSeenAt))}` : "Never signed in"}</span>
          </p>
        </div>
        <form action={formAction}>
          <input type="hidden" name="memberId" value={m.id} />
          <ConfirmButton submit size="sm" variant="danger" confirmLabel={`Tap again to remove ${m.displayName}`} pendingLabel="Removing…">
            Remove
            <span className="sr-only"> {m.displayName}</span>
          </ConfirmButton>
        </form>
      </div>
      {!state.ok && state.message ? <FormMessage state={state} /> : null}
    </li>
  );
}

function InviteForm({ onLink }: { onLink: OnLink }) {
  const [state, formAction] = useActionState(withLink(createInviteAction, onLink), INITIAL_INVITE);
  return (
    <form action={formAction} className="flex flex-col gap-3 sm:flex-row sm:items-end" key={state.ok ? state.url : "invite"}>
      <Field
        label="Their name"
        hint="How they'll appear in SPOOLROOM. The link works once, for 24 hours."
        error={fieldError(state, "displayName")}
        className="flex-1 sm:max-w-xs"
      >
        <Input
          name="displayName"
          defaultValue={state.ok ? "" : fieldValue(state, "displayName")}
          maxLength={40}
          autoComplete="off"
          placeholder="e.g. Alex"
          required
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Creating…">
          <UserPlus className="size-4" aria-hidden="true" />
          Create invite link
        </SubmitButton>
        {!state.ok && state.message && !state.fieldErrors ? <FormMessage state={state} /> : null}
      </div>
    </form>
  );
}

function InviteRow({ invite: i, onLink }: { invite: InviteSummary; onLink: OnLink }) {
  const [newLink, newLinkAction] = useActionState(withLink(reissueInviteAction, onLink), INITIAL_INVITE);
  const [revoked, revokeAction] = useActionState(revokeInviteAction, INITIAL_ACTION_STATE);
  // The hour is formatted only in the browser (its time zone); the server render shows the date.
  const onBrowser = useSyncExternalStore(noSubscribe, onClient, onServer);
  const expires = new Date(i.expiresAt);
  const error = (!newLink.ok && newLink.message ? newLink : null) ?? (!revoked.ok && revoked.message ? revoked : null);
  return (
    <li className="flex flex-col gap-2 px-3 py-3" data-testid="pending-invite">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
            <span className="truncate">{i.displayName}</span>
            <Pill tone="amber">Waiting</Pill>
          </p>
          <p className="muted text-xs">Link works until {onBrowser ? timeFormat.format(expires) : formatDate(expires)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <form action={newLinkAction}>
            <input type="hidden" name="inviteId" value={i.id} />
            <SubmitButton variant="ghost" size="sm" pendingLabel="Making…">
              <Link2 className="size-4" aria-hidden="true" />
              New link
              <span className="sr-only"> for {i.displayName}</span>
            </SubmitButton>
          </form>
          <form action={revokeAction}>
            <input type="hidden" name="inviteId" value={i.id} />
            <ConfirmButton submit size="sm" variant="danger" confirmLabel="Tap again to revoke" pendingLabel="Revoking…">
              Revoke
              <span className="sr-only"> invite for {i.displayName}</span>
            </ConfirmButton>
          </form>
        </div>
      </div>
      {error ? <FormMessage state={error} /> : null}
    </li>
  );
}

/** The fresh invite link with Copy and (where the browser has it) the native Share sheet. */
function InviteLink({ url, name }: { url: string; name: string }) {
  const { toast } = useToast();
  // Keyed by url in the parent, so "Copied" resets for every new link.
  const [copied, setCopied] = useState(false);
  const canShare = useSyncExternalStore(noSubscribe, browserCanShare, () => false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast("Link copied");
    } catch {
      toast("Couldn't copy. Select the link and copy it yourself.");
    }
  }

  async function share() {
    try {
      await navigator.share({ title: "SPOOLROOM invite", text: `Your SPOOLROOM invite, ${name}`, url });
    } catch {
      // Dismissed or not allowed: nothing to do.
    }
  }

  return (
    <div className="surface-raised flex flex-col gap-3 p-3" role="status" data-testid="invite-link">
      <p className="text-sm text-fg">
        Send this link to <span className="font-medium">{name}</span>. It works once, for 24 hours, and isn&apos;t shown
        again after you leave this page.
      </p>
      <input
        readOnly
        value={url}
        aria-label={`Invite link for ${name}`}
        className="input mono w-full text-[1rem] lg:text-sm"
        onFocus={(e) => e.currentTarget.select()}
        data-testid="invite-url"
      />
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => void copy()}>
          {copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
          {copied ? "Copied" : "Copy link"}
        </Button>
        {canShare ? (
          <Button onClick={() => void share()}>
            <Share2 className="size-4" aria-hidden="true" />
            Share
          </Button>
        ) : null}
      </div>
    </div>
  );
}
