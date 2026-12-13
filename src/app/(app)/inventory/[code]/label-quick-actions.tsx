"use client";

import { MapPin, PackageCheck, QrCode, Scale, X } from "lucide-react";
import { useActionState, useEffect, useState } from "react";
import { INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { useToast } from "@/components/ui/toast";
import { FROM_LABEL_PARAM, FROM_LABEL_VALUE } from "../../s/[code]/label-target";
import { useOfflineWrite } from "@/components/offline/offline-provider";
import { outcomeState, type QueuedActionState } from "@/lib/offline/form-payloads";
import { MoveSheet, WeighInSheet, type SpoolActionsProps } from "./spool-actions";
import { SessionControls, StartDryingButton } from "@/components/drying/session-controls";
import type { DryableSpool } from "@/components/drying/start-drying-sheet";

type Props = Omit<SpoolActionsProps, "editHref"> & {
  /** The page was opened from a scanned spool label (?from=label). */
  fromLabel: boolean;
  /** Drying: the running session's key (Done drying) or null (Start drying); omitted = no button. */
  drying?: { runningKey: string | null; methods: readonly string[]; spool: DryableSpool };
};

/**
 * After a spool label scan: the likely next step first, at the top of the page. Weigh-in leads;
 * then move and mark empty. An ordered spool gets "Mark received" instead.
 *
 * The ?from=label flag is dropped from the address bar once read (history.replaceState, which the
 * Next router picks up without a server round trip), so a reload or Back doesn't bring the panel
 * back, while this visit keeps it.
 */
export function LabelQuickActions({ fromLabel, spool, allowedNextStatuses, emptySpool, locations, drying }: Props) {
  const [visible, setVisible] = useState(fromLabel);
  const [panel, setPanel] = useState<null | "weigh" | "move">(null);

  useEffect(() => {
    if (!fromLabel) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get(FROM_LABEL_PARAM) !== FROM_LABEL_VALUE) return;
    url.searchParams.delete(FROM_LABEL_PARAM);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, [fromLabel]);

  if (!visible) return null;
  const close = () => setPanel(null);
  const canEmpty = allowedNextStatuses.includes("empty");

  return (
    <Card aria-labelledby="label-quick-title" className="mb-4 lg:mb-5" data-testid="label-quick-actions">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="label-quick-title" className="section-title flex items-center gap-2">
            <QrCode className="size-4 text-fg-muted" aria-hidden="true" />
            Scanned {spool.code}
          </h2>
          <p className="muted mt-0.5 text-sm">{hintFor(spool.status)}</p>
        </div>
        <Button variant="ghost" size="icon" className="-mt-1.5 -mr-2" aria-label="Hide quick actions" onClick={() => setVisible(false)}>
          <X className="size-5" aria-hidden="true" />
        </Button>
      </div>

      {spool.status === "ordered" ? (
        <ReceiveButton spoolId={spool.id} code={spool.code} />
      ) : spool.status === "archived" || spool.status === "empty" ? null : (
        <div className="flex flex-col gap-2">
          <Button variant="primary" size="block" onClick={() => setPanel("weigh")}>
            <Scale className="size-[1.125rem]" aria-hidden="true" />
            Weigh in
          </Button>
          <div className={canEmpty ? "grid grid-cols-2 gap-2" : "grid grid-cols-1 gap-2"}>
            <Button onClick={() => setPanel("move")}>
              <MapPin className="size-[1.125rem]" aria-hidden="true" />
              Move
            </Button>
            {canEmpty ? <MarkEmptyButton spoolId={spool.id} code={spool.code} /> : null}
          </div>
          {drying ? (
            drying.runningKey ? (
              <SessionControls sessionKey={drying.runningKey} label={spool.code} />
            ) : (
              <StartDryingButton spools={[drying.spool]} methods={drying.methods} size="block" />
            )
          ) : null}
        </div>
      )}

      <WeighInSheet open={panel === "weigh"} onClose={close} spool={spool} emptySpool={emptySpool} formIdPrefix="quick-" />
      <MoveSheet open={panel === "move"} onClose={close} spool={spool} locations={locations} formIdPrefix="quick-" />
    </Card>
  );
}

function hintFor(status: SpoolActionsProps["spool"]["status"]): string {
  switch (status) {
    case "ordered":
      return "On order. Did it just arrive?";
    case "archived":
      return "This spool is archived. Restore it below to use it again.";
    case "empty":
      return "This spool is marked empty.";
    default:
      return "Weigh it, move it, or mark it empty.";
  }
}

function ReceiveButton({ spoolId, code }: { spoolId: number; code: string }) {
  const { toast } = useToast();
  const save = useOfflineWrite();
  const [state, formAction] = useActionState(async (): Promise<QueuedActionState> => {
    const result = outcomeState(await save("spool.receive", { spoolId }, `Mark ${code} received`));
    if (result.ok) toast(result.message ?? "Received", { tone: result.queued ? "info" : "success" });
    return result;
  }, INITIAL_ACTION_STATE as QueuedActionState);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="spoolId" value={spoolId} />
      <SubmitButton size="block" pendingLabel="Saving…">
        <PackageCheck className="size-[1.125rem]" aria-hidden="true" />
        Mark received
      </SubmitButton>
      {state.ok ? null : <FormMessage state={state} />}
    </form>
  );
}

function MarkEmptyButton({ spoolId, code }: { spoolId: number; code: string }) {
  const { toast } = useToast();
  const save = useOfflineWrite();
  const [state, formAction] = useActionState(async (): Promise<QueuedActionState> => {
    const result = outcomeState(await save("spool.status", { spoolId, to: "empty" }, `Mark empty: ${code}`));
    toast(result.message ?? (result.ok ? "Saved" : "Couldn't mark it empty"), { tone: result.ok ? (result.queued ? "info" : "success") : "error" });
    return result;
  }, INITIAL_ACTION_STATE as QueuedActionState);
  return (
    <form action={formAction} className="flex flex-col">
      <input type="hidden" name="spoolId" value={spoolId} />
      <ConfirmButton submit name="to" value="empty" variant="secondary" size="block" confirmLabel="Tap again: empty">
        Mark empty
      </ConfirmButton>
      {state.ok ? null : <FormMessage state={state} className="mt-2" />}
    </form>
  );
}
