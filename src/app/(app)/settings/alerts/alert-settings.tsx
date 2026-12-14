"use client";

import { BellOff, BellRing, Send } from "lucide-react";
import { useActionState, useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { INITIAL_ACTION_STATE, fieldError, type ActionState } from "@/components/forms/action-state";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Field, Input, Select } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { SubmitButton } from "@/components/ui/submit-button";
import { useToast } from "@/components/ui/toast";
import { ALERT_CHANNELS, ALERT_GROUPS, type AlertRoutes } from "@/db/schema/inventory";
import { ALERT_GROUP_LABEL } from "@/lib/alerts/logic";
import { hourText, WEEKDAY_NAMES } from "@/lib/weekly-summary/schedule";
import {
  removeDiscordWebhookAction,
  removePushDeviceAction,
  saveDiscordWebhookAction,
  savePushSubscriptionAction,
  saveWeeklyScheduleAction,
  sendTestPushAction,
  sendTestWeeklySummaryAction,
  setAlertRoutesAction,
  setMyPrintPushAction,
  setMySalePushAction,
  setMyWeeklyPushAction,
  testDiscordWebhookAction,
} from "./actions";

export interface PushDeviceItem {
  id: number;
  label: string;
  createdAt: number;
  lastSuccessAt: number | null;
  lastError: string | null;
  endpoint: string;
}

type Props = {
  push: { configured: boolean; publicKey: string | null; message: string | null };
  devices: readonly PushDeviceItem[];
  /** The signed-in person's own choice: print-done pushes on their devices. */
  printPushOn: boolean;
  /** The signed-in person's own choice: the weekly summary on their devices. */
  weeklyPushOn: boolean;
  /** The signed-in person's own choice: sale alerts (a staple's price dropped, back in stock) on their devices. */
  salePushOn: boolean;
  /** When the weekly summary goes out (server time), in words, and the next one. */
  weekly: { day: number; hour: number; text: string; next: string };
  isOwner: boolean;
  askOwner: string;
  discord: { masked: string | null; lastTestAt: number | null; lastResult: string | null };
  routes: AlertRoutes;
};

const CHANNEL_LABEL = { push: "Push", discord: "Discord" } as const;

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

function date(ms: number | null): string {
  return ms ? new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never";
}

type PushSupport = "unknown" | "supported" | "ios-needs-install" | "unsupported";

function detectSupport(): PushSupport {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (ios && !standalone) return "ios-needs-install";
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window ? "supported" : "unsupported";
}

const noop = () => () => {};

export function AlertSettings(props: Props) {
  return (
    <div className="flex flex-col gap-6">
      <PushPanel push={props.push} devices={props.devices} printPushOn={props.printPushOn} weeklyPushOn={props.weeklyPushOn} salePushOn={props.salePushOn} />
      <DiscordPanel isOwner={props.isOwner} askOwner={props.askOwner} discord={props.discord} />
      <RoutesPanel isOwner={props.isOwner} askOwner={props.askOwner} routes={props.routes} />
      <WeeklyPanel isOwner={props.isOwner} askOwner={props.askOwner} weekly={props.weekly} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Push (each person's own devices)
// ---------------------------------------------------------------------------

function PushPanel({ push, devices, printPushOn, weeklyPushOn, salePushOn }: Pick<Props, "push" | "devices" | "printPushOn" | "weeklyPushOn" | "salePushOn">) {
  const { toast } = useToast();
  const support = useSyncExternalStore<PushSupport>(noop, detectSupport, () => "unknown");
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (support !== "supported") return;
    let alive = true;
    void navigator.serviceWorker.getRegistration().then(async (reg) => {
      const sub = await reg?.pushManager.getSubscription();
      if (alive) setEndpoint(sub?.endpoint ?? null);
    });
    return () => {
      alive = false;
    };
  }, [support]);

  const thisDevice = endpoint ? devices.find((d) => d.endpoint === endpoint) : undefined;
  const report = (r: ActionState) => toast(r.message ?? (r.ok ? "Done" : "That didn't work"), { tone: r.ok ? "success" : "error" });

  function turnOn() {
    startTransition(async () => {
      try {
        if (!push.publicKey) return;
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
          toast("Notifications are blocked for SPOOLROOM. Allow them in the browser or phone settings, then try again.", { tone: "error" });
          return;
        }
        const reg = await Promise.race([
          navigator.serviceWorker.ready,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000)),
        ]);
        if (!reg) {
          toast("The app's service worker isn't running. Reload the page and try again.", { tone: "error" });
          return;
        }
        const sub =
          (await reg.pushManager.getSubscription()) ??
          (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(push.publicKey) }));
        const r = await savePushSubscriptionAction(sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } });
        if (r.ok) setEndpoint(sub.endpoint);
        report(r);
      } catch {
        toast("This browser couldn't turn on notifications.", { tone: "error" });
      }
    });
  }

  function turnOff() {
    startTransition(async () => {
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = await reg?.pushManager.getSubscription();
        const ep = sub?.endpoint ?? endpoint;
        await sub?.unsubscribe();
        setEndpoint(null);
        report(ep ? await removePushDeviceAction({ endpoint: ep }) : { ok: true, message: "Notifications are off." });
      } catch {
        toast("Couldn't turn notifications off here.", { tone: "error" });
      }
    });
  }

  return (
    <section aria-labelledby="alerts-push" data-testid="alerts-push">
      <h3 id="alerts-push" className="section-title">
        Notifications on your devices
      </h3>
      {!push.configured ? (
        <p className="muted mt-1 text-sm" data-testid="push-not-configured">
          {push.message ?? "Not configured."}
        </p>
      ) : (
        <>
          <p className="muted mt-1 text-sm leading-relaxed">
            Each person turns them on for their own phone or computer. On iPhone, add SPOOLROOM to the Home Screen first (Share ›
            Add to Home Screen) and open it from there: iOS only allows notifications for installed apps.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {support === "ios-needs-install" ? (
              <p className="notice-error text-sm">Open SPOOLROOM from your Home Screen to turn on notifications on this iPhone.</p>
            ) : support === "unsupported" ? (
              <p className="muted text-sm">This browser can&apos;t receive notifications.</p>
            ) : thisDevice ? (
              <>
                <Button variant="secondary" disabled={pending} onClick={() => startTransition(async () => report(await sendTestPushAction()))}>
                  <Send className="size-4" aria-hidden="true" />
                  Send a test notification
                </Button>
                <Button variant="ghost" disabled={pending} onClick={turnOff}>
                  <BellOff className="size-4" aria-hidden="true" />
                  Turn off on this device
                </Button>
              </>
            ) : (
              <Button variant="primary" disabled={pending || support !== "supported"} onClick={turnOn}>
                <BellRing className="size-4" aria-hidden="true" />
                Turn on notifications on this device
              </Button>
            )}
          </div>
        </>
      )}
      {devices.length > 0 ? (
        <ul className="surface-raised mt-3 divide-y divide-line" aria-label="Your devices">
          {devices.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0 text-sm">
                <p className="font-medium text-fg">
                  {d.label}
                  {d.endpoint === endpoint ? <span className="muted font-normal"> (this device)</span> : null}
                </p>
                <p className="muted text-xs">
                  Added {date(d.createdAt)} · last delivered {date(d.lastSuccessAt)}
                  {d.lastError ? ` · last error: ${d.lastError}` : ""}
                </p>
              </div>
              <ConfirmButton
                variant="ghost"
                size="sm"
                confirmLabel="Tap again to remove"
                onConfirm={() => startTransition(async () => report(await removePushDeviceAction({ id: d.id })))}
              >
                Remove
              </ConfirmButton>
            </li>
          ))}
        </ul>
      ) : null}
      {push.configured ? (
        <>
          <PrintPushChoice on={printPushOn} />
          <WeeklyPushChoice on={weeklyPushOn} />
          <SalePushChoice on={salePushOn} />
        </>
      ) : null}
    </section>
  );
}

/** Each person's own switch for print pushes: done, failed, may run out (saved at once; the owner's switches below still apply). */
function PrintPushChoice({ on }: { on: boolean }) {
  const { toast } = useToast();
  const [value, setValue] = useState(on);
  const [pending, startTransition] = useTransition();
  return (
    <div className="mt-4" data-testid="print-push-choice">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-fg">
        <input
          type="checkbox"
          className="size-5 shrink-0 accent-[var(--hotend)]"
          checked={value}
          disabled={pending}
          data-testid="print-push-on"
          onChange={(e) => {
            const next = e.target.checked;
            setValue(next);
            startTransition(async () => {
              const r = await setMyPrintPushAction({ on: next });
              if (!r.ok) setValue(!next);
              toast(r.message ?? (r.ok ? "Saved" : "Couldn't save"), { tone: r.ok ? "success" : "error" });
            });
          }}
        />
        Tell me when a print finishes, fails or may run out
      </label>
      <p className="muted text-xs leading-relaxed">
        For your devices only: which printer, how long it took, the grams per spool and the filament cost (tapping it opens the print), and
        an early warning while a print runs when its spool may not hold what is still to print (opens Printers).
      </p>
    </div>
  );
}

/** Each person's own switch for sale alerts (saved at once; the owner's switches still apply). */
function SalePushChoice({ on }: { on: boolean }) {
  const { toast } = useToast();
  const [value, setValue] = useState(on);
  const [pending, startTransition] = useTransition();
  return (
    <div className="mt-3" data-testid="sale-push-choice">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-fg">
        <input
          type="checkbox"
          className="size-5 shrink-0 accent-[var(--hotend)]"
          checked={value}
          disabled={pending}
          data-testid="sale-push-on"
          onChange={(e) => {
            const next = e.target.checked;
            setValue(next);
            startTransition(async () => {
              const r = await setMySalePushAction({ on: next });
              if (!r.ok) setValue(!next);
              toast(r.message ?? (r.ok ? "Saved" : "Couldn't save"), { tone: r.ok ? "success" : "error" });
            });
          }}
        />
        Tell me when a staple goes on sale or is back in stock
      </label>
      <p className="muted text-xs leading-relaxed">
        For your devices only: SPOOLROOM checks the store page of each staple with a store link once a day. Tapping it opens the
        product.
      </p>
    </div>
  );
}

/** Each person's own switch for the weekly summary (saved at once; the owner's switches still apply). */
function WeeklyPushChoice({ on }: { on: boolean }) {
  const { toast } = useToast();
  const [value, setValue] = useState(on);
  const [pending, startTransition] = useTransition();
  return (
    <div className="mt-3" data-testid="weekly-push-choice">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-fg">
        <input
          type="checkbox"
          className="size-5 shrink-0 accent-[var(--hotend)]"
          checked={value}
          disabled={pending}
          data-testid="weekly-push-on"
          onChange={(e) => {
            const next = e.target.checked;
            setValue(next);
            startTransition(async () => {
              const r = await setMyWeeklyPushAction({ on: next });
              if (!r.ok) setValue(!next);
              toast(r.message ?? (r.ok ? "Saved" : "Couldn't save"), { tone: r.ok ? "success" : "error" });
            });
          }}
        />
        Send me the weekly summary
      </label>
      <p className="muted text-xs leading-relaxed">
        For your devices only: once a week, what was printed, grams and money, what is running low and upkeep coming up.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Discord (owner)
// ---------------------------------------------------------------------------

function DiscordPanel({ isOwner, askOwner, discord }: Pick<Props, "isOwner" | "askOwner" | "discord">) {
  const { toast } = useToast();
  const [formKey, setFormKey] = useState(0);
  const [state, formAction] = useActionState(async (prev: ActionState, formData: FormData) => {
    const result = await saveDiscordWebhookAction(prev, formData);
    if (result.ok) {
      toast(result.message ?? "Saved");
      setFormKey((k) => k + 1); // clears the field: the URL is never kept in the page
    }
    return result;
  }, INITIAL_ACTION_STATE);
  const [pending, startTransition] = useTransition();
  const report = (r: ActionState) => toast(r.message ?? (r.ok ? "Done" : "That didn't work"), { tone: r.ok ? "success" : "error" });

  return (
    <section aria-labelledby="alerts-discord" className="border-t border-line pt-5" data-testid="alerts-discord">
      <h3 id="alerts-discord" className="section-title">
        Discord
      </h3>
      <p className="muted mt-1 text-sm" data-testid="discord-status">
        {discord.masked ? `${discord.masked} is set up.` : "No Discord webhook yet."}
        {discord.lastTestAt ? ` Last test ${date(discord.lastTestAt)}: ${discord.lastResult ?? ""}` : ""}
      </p>
      {!isOwner ? (
        <p className="muted mt-2 text-sm">{askOwner}</p>
      ) : (
        <>
          <form key={formKey} action={formAction} className="mt-3 flex flex-col gap-3">
            <Field
              label={discord.masked ? "Replace the webhook URL" : "Webhook URL"}
              hint="In Discord: Server Settings › Integrations › Webhooks › New Webhook › Copy Webhook URL. It is kept on the server and never shown again."
              error={fieldError(state, "webhookUrl")}
            >
              <Input name="webhookUrl" type="password" autoComplete="off" spellCheck={false} placeholder="https://discord.com/api/webhooks/…" />
            </Field>
            {!state.ok ? <FormMessage state={state} /> : null}
            <div className="flex flex-wrap gap-2">
              <SubmitButton variant="secondary">Save webhook</SubmitButton>
            </div>
          </form>
          {discord.masked ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="secondary" disabled={pending} onClick={() => startTransition(async () => report(await testDiscordWebhookAction()))}>
                <Send className="size-4" aria-hidden="true" />
                Send a test message
              </Button>
              <ConfirmButton
                variant="ghost"
                confirmLabel="Tap again to remove"
                onConfirm={() => startTransition(async () => report(await removeDiscordWebhookAction()))}
              >
                Remove webhook
              </ConfirmButton>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Channel switches (owner)
// ---------------------------------------------------------------------------

function RoutesPanel({ isOwner, askOwner, routes }: Pick<Props, "isOwner" | "askOwner" | "routes">) {
  const { toast } = useToast();
  const [value, setValue] = useState<AlertRoutes>(routes);
  const [pending, startTransition] = useTransition();
  const dirty = JSON.stringify(value) !== JSON.stringify(routes);

  return (
    <section aria-labelledby="alerts-routes" className="border-t border-line pt-5" data-testid="alerts-routes">
      <h3 id="alerts-routes" className="section-title">
        What goes where
      </h3>
      <p className="muted mt-1 text-sm">
        The badge on Shopping always shows every alert. Push and Discord follow these switches. Finished, failed and possibly running-out prints,
        the weekly summary and sale alerts are notifications only: no badge, nothing on the alerts list.
      </p>
      {/* Scrolls sideways on its own when large text makes it wider than the phone. */}
      <div className="mt-3 overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-fg-muted">
            <th scope="col" className="py-1 font-medium">
              Alert
            </th>
            {ALERT_CHANNELS.map((ch) => (
              <th key={ch} scope="col" className="w-20 py-1 text-center font-medium">
                {CHANNEL_LABEL[ch]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {ALERT_GROUPS.map((g) => (
            <tr key={g}>
              <th scope="row" className="py-1 pr-2 text-left font-normal text-fg-2">
                {ALERT_GROUP_LABEL[g]}
              </th>
              {ALERT_CHANNELS.map((ch) => (
                <td key={ch} className="text-center">
                  <label className="inline-grid size-11 cursor-pointer place-items-center rounded-md hover:bg-hover">
                    <input
                      type="checkbox"
                      className="size-5 accent-[var(--hotend)]"
                      checked={value[ch][g]}
                      disabled={!isOwner || pending}
                      aria-label={`${CHANNEL_LABEL[ch]}: ${ALERT_GROUP_LABEL[g]}`}
                      onChange={(e) => setValue((v) => ({ ...v, [ch]: { ...v[ch], [g]: e.target.checked } }))}
                    />
                  </label>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      {isOwner ? (
        <Button
          className="mt-3"
          variant="secondary"
          disabled={!dirty || pending}
          onClick={() =>
            startTransition(async () => {
              const r = await setAlertRoutesAction({ routes: value });
              toast(r.message ?? (r.ok ? "Saved" : "Couldn't save"), { tone: r.ok ? "success" : "error" });
            })
          }
        >
          Save switches
        </Button>
      ) : (
        <p className="muted mt-2 text-sm">{askOwner}</p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Weekly summary: day and hour (owner), test
// ---------------------------------------------------------------------------

function WeeklyPanel({ isOwner, askOwner, weekly }: Pick<Props, "isOwner" | "askOwner" | "weekly">) {
  const { toast } = useToast();
  const [day, setDay] = useState(weekly.day);
  const [hour, setHour] = useState(weekly.hour);
  const [preview, setPreview] = useState<{ title: string; body: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const dirty = day !== weekly.day || hour !== weekly.hour;

  return (
    <section aria-labelledby="alerts-weekly" className="border-t border-line pt-5" data-testid="alerts-weekly">
      <h3 id="alerts-weekly" className="section-title">
        Weekly summary
      </h3>
      <p className="muted mt-1 text-sm leading-relaxed" data-testid="weekly-schedule">
        {weekly.text}, server time. Next: {weekly.next}. The past 7 days: prints, grams and money, what is low or runs out
        soon, and upkeep that is due. Nothing is sent after a quiet week.
      </p>
      {isOwner ? (
        <>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:max-w-sm">
            <Field label="Day">
              <Select value={String(day)} disabled={pending} onChange={(e) => setDay(Number(e.target.value))} data-testid="weekly-day">
                {WEEKDAY_NAMES.map((name, i) => (
                  <option key={name} value={i}>
                    {name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Hour">
              <Select value={String(hour)} disabled={pending} onChange={(e) => setHour(Number(e.target.value))} data-testid="weekly-hour">
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {hourText(h)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              disabled={!dirty || pending}
              onClick={() =>
                startTransition(async () => {
                  const r = await saveWeeklyScheduleAction({ day, hour });
                  toast(r.message ?? (r.ok ? "Saved" : "Couldn't save"), { tone: r.ok ? "success" : "error" });
                })
              }
            >
              Save day and hour
            </Button>
            <Button
              variant="ghost"
              disabled={pending}
              data-testid="weekly-test"
              onClick={() =>
                startTransition(async () => {
                  const r = await sendTestWeeklySummaryAction();
                  if (r.preview) setPreview(r.preview);
                  toast(r.message ?? (r.ok ? "Done" : "That didn't work"), { tone: r.ok ? "success" : "error" });
                })
              }
            >
              <Send className="size-4" aria-hidden="true" />
              Send a test summary now
            </Button>
          </div>
          <p className="muted mt-1 text-xs">The test goes to your own devices only, never to Discord or anyone else.</p>
          {preview ? (
            <div className="surface-raised mt-3 px-3 py-2 text-sm" data-testid="weekly-preview">
              <p className="font-medium text-fg">{preview.title}</p>
              <p className="mt-1 whitespace-pre-line text-fg-2">{preview.body}</p>
            </div>
          ) : null}
        </>
      ) : (
        <p className="muted mt-2 text-sm">{askOwner}</p>
      )}
    </section>
  );
}
