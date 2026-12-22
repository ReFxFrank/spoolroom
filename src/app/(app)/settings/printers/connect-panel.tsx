"use client";

import { CircleAlert, KeyRound, Mail, RefreshCw, Unplug } from "lucide-react";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { Field, Input } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { useToast } from "@/components/ui/toast";
import { formatDay } from "@/components/printer-sync/printer-sync-logic";
import { connectBambuAction, disconnectBambuAction, refreshBambuPrintersAction, sendBambuCodeAction } from "./actions";
import type { PrinterSyncActionResult } from "./connect-types";

export interface ConnectPanelAccount {
  email: string;
  obtainedAt: number;
  expiresAt: number;
  daysLeft: number;
  expired: boolean;
  rejected: boolean;
  expiringSoon: boolean;
}

type ConnectPanelProps = {
  account: ConnectPanelAccount | null;
  /** The saved sign-in can't be used any more (refused, expired, unreadable): show the connect form. */
  needsReconnect: boolean;
  /** SPOOLROOM_SECRETS_KEY problem on this server (connecting is refused before any Bambu request). */
  keyMessage: string | null;
  printerCount: number;
  /** Open the email-code form right away (the banners' "Reconnect" link). */
  startReconnecting?: boolean;
};

/**
 * Settings > Printers > Bambu account: the connected account (expiry, refresh printers, reconnect,
 * disconnect) or the connect form. Connecting is email-code only: Bambu emails a code, the owner types
 * it here. No password field exists anywhere in SPOOLROOM.
 */
export function ConnectPanel({ account, needsReconnect, keyMessage, printerCount, startReconnecting = false }: ConnectPanelProps) {
  const [reconnecting, setReconnecting] = useState(startReconnecting && Boolean(account));
  const showForm = !account || needsReconnect || reconnecting;

  // The banners' "Reconnect" link opened the form (?reconnect=1): drop the flag from the address so
  // a reload or the next refresh doesn't open it again.
  useEffect(() => {
    if (!startReconnecting) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("reconnect")) return;
    url.searchParams.delete("reconnect");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [startReconnecting]);

  return (
    <div className="flex flex-col gap-4" id="connect">
      {account ? (
        <AccountSummary
          account={account}
          printerCount={printerCount}
          needsReconnect={needsReconnect}
          onReconnect={() => setReconnecting(true)}
          reconnecting={reconnecting}
        />
      ) : null}
      {showForm ? (
        <ConnectFlow
          initialEmail={account?.email ?? ""}
          keyMessage={keyMessage}
          title={account ? "Reconnect with a new code" : null}
          onCancel={account && !needsReconnect ? () => setReconnecting(false) : undefined}
          onConnected={() => setReconnecting(false)}
        />
      ) : null}
    </div>
  );
}

function AccountSummary({
  account,
  printerCount,
  needsReconnect,
  reconnecting,
  onReconnect,
}: {
  account: ConnectPanelAccount;
  printerCount: number;
  needsReconnect: boolean;
  reconnecting: boolean;
  onReconnect: () => void;
}) {
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<PrinterSyncActionResult | null>(null);

  function run(action: () => Promise<PrinterSyncActionResult>) {
    setResult(null);
    startTransition(async () => {
      const r = await action();
      if (r.ok) toast(r.message ?? "Done", { tone: "success" });
      else setResult(r);
    });
  }

  return (
    <div className="flex flex-col gap-3" data-testid="bambu-account">
      <dl className="kv-list">
        <div className="kv-item">
          <dt className="kv-label">Bambu account</dt>
          <dd className="kv-value break-all">{account.email}</dd>
        </div>
        <div className="kv-item">
          <dt className="kv-label">Printers</dt>
          <dd className="kv-value">{printerCount === 1 ? "1 printer" : `${printerCount} printers`}</dd>
        </div>
        <div className="kv-item">
          <dt className="kv-label">Connected</dt>
          <dd className="kv-value">{formatDay(account.obtainedAt)}</dd>
        </div>
        <div className="kv-item">
          <dt className="kv-label">Sign-in valid until</dt>
          <dd className={account.expired || account.expiringSoon ? "kv-value text-hot" : "kv-value"}>
            {formatDay(account.expiresAt)}
            {account.expired ? " (expired)" : ` (${account.daysLeft} ${account.daysLeft === 1 ? "day" : "days"} left)`}
          </dd>
        </div>
      </dl>
      <p className="muted text-xs leading-relaxed">
        Bambu&rsquo;s sign-in lasts about 90 days and can&rsquo;t be renewed by itself. SPOOLROOM warns you a week before it
        ends; reconnecting takes one email code. Disconnecting removes the saved sign-in, and SPOOLROOM hears nothing from your
        printers until you connect again.
      </p>
      <div className="settings-actions">
        <Button variant="secondary" size="sm" disabled={pending || needsReconnect} onClick={() => run(refreshBambuPrintersAction)}>
          <RefreshCw className="size-4" aria-hidden="true" />
          {pending ? "Working…" : "Refresh printers"}
        </Button>
        {!needsReconnect && !reconnecting ? (
          <Button variant="secondary" size="sm" disabled={pending} onClick={onReconnect}>
            <KeyRound className="size-4" aria-hidden="true" />
            Reconnect
          </Button>
        ) : null}
        <ConfirmButton
          size="sm"
          variant="ghost"
          confirmLabel="Tap again to disconnect"
          disabled={pending}
          onConfirm={() => run(disconnectBambuAction)}
        >
          <span className="inline-flex items-center gap-2">
            <Unplug className="size-4" aria-hidden="true" />
            Disconnect
          </span>
        </ConfirmButton>
      </div>
      {result && !result.ok ? <FormMessage state={result} /> : null}
    </div>
  );
}

function ConnectFlow({
  initialEmail,
  keyMessage,
  title,
  onCancel,
  onConnected,
}: {
  initialEmail: string;
  keyMessage: string | null;
  title: string | null;
  onCancel?: () => void;
  /** Called after a successful connect (closes the reconnect form). */
  onConnected?: () => void;
}) {
  const { toast } = useToast();
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState(initialEmail);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [resendAfter, setResendAfter] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [result, setResult] = useState<PrinterSyncActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  const codeRef = useRef<HTMLInputElement>(null);
  const noticeId = useId();

  // Resend countdown.
  useEffect(() => {
    if (resendAfter === null || resendAfter <= Date.now()) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [resendAfter]);
  const waitS = resendAfter !== null ? Math.max(0, Math.ceil((resendAfter - now) / 1000)) : 0;

  function sendCode() {
    setResult(null);
    startTransition(async () => {
      const r = await sendBambuCodeAction({ email });
      setNow(Date.now());
      if (r.resendAfter) setResendAfter(r.resendAfter);
      if (r.ok) {
        setSentTo(r.email ?? email);
        setCode("");
        setStep("code");
        toast(r.message ?? "Code sent", { tone: "success" });
        requestAnimationFrame(() => codeRef.current?.focus());
      } else {
        setResult(r);
      }
    });
  }

  function connect() {
    setResult(null);
    startTransition(async () => {
      const r = await connectBambuAction({ email: sentTo ?? email, code });
      if (r.ok) {
        toast(r.message ?? "Connected", { tone: "success" });
        setStep("email");
        setCode("");
        onConnected?.();
      } else {
        setResult(r);
      }
    });
  }

  const tfa = result?.reason === "tfa_required";
  const emailError = result && !result.ok && result.field === "email" ? result.message : undefined;
  const codeError = result && !result.ok && result.field === "code" ? result.message : undefined;
  const formError = result && !result.ok && !result.field && !tfa ? result : null;

  if (keyMessage) {
    return (
      <p role="alert" className="notice-error items-start" data-testid="secrets-key-problem">
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
        <span className="min-w-0 break-words">{keyMessage}</span>
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="bambu-connect">
      {title ? <h3 className="settings-sub">{title}</h3> : null}
      <p className="muted text-xs">{step === "email" ? "Step 1 of 2: your email" : "Step 2 of 2: the code"}</p>
      {step === "email" ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!pending) sendCode();
          }}
          aria-describedby={noticeId}
        >
          <p id={noticeId} className="muted text-sm leading-relaxed">
            Bambu emails you a sign-in code. SPOOLROOM never asks for your Bambu password and doesn&rsquo;t store one. It only
            listens to what your printers report.
          </p>
          <Field label="Bambu account email" error={emailError}>
            <Input
              type="email"
              name="email"
              autoComplete="email"
              inputMode="email"
              autoCapitalize="none"
              spellCheck={false}
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <div className="settings-actions">
            <Button type="submit" disabled={pending || email.trim() === ""}>
              <Mail className="size-4" aria-hidden="true" />
              {pending ? "Sending…" : "Send code"}
            </Button>
            {onCancel ? (
              <Button variant="ghost" onClick={onCancel} disabled={pending}>
                Cancel
              </Button>
            ) : null}
          </div>
        </form>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!pending) connect();
          }}
        >
          <p className="text-sm leading-relaxed text-fg-2" role="status">
            Bambu sent a code to <span className="font-medium text-fg">{sentTo}</span>. It usually arrives within a minute; check spam
            if it doesn&rsquo;t.
          </p>
          <Field label="Code from the email" error={codeError}>
            <Input
              ref={codeRef}
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 \-]*"
              maxLength={12}
              required
              className="code tracking-[0.2em]"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </Field>
          <div className="settings-actions">
            <Button type="submit" disabled={pending || code.trim() === ""}>
              {pending ? "Connecting…" : "Connect"}
            </Button>
            <Button variant="secondary" disabled={pending || waitS > 0} onClick={sendCode}>
              {waitS > 0 ? `Send a new code (${waitS} s)` : "Send a new code"}
            </Button>
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => {
                setStep("email");
                setResult(null);
                setCode("");
              }}
            >
              Use a different email
            </Button>
          </div>
        </form>
      )}
      {tfa ? (
        <div role="status" className="notice-error flex-col items-start gap-1" data-testid="tfa-message">
          <p className="text-sm font-semibold text-fg">Bambu asked for the authenticator code</p>
          <p className="text-sm font-normal">{result?.message}</p>
        </div>
      ) : null}
      {formError ? <FormMessage state={formError} /> : null}
    </div>
  );
}
