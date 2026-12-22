"use client";

import { PackageCheck, X } from "lucide-react";
import { useActionState, useEffect, useId, useState } from "react";
import { SessionControls } from "@/components/drying/session-controls";
import { StartDryingSheet } from "@/components/drying/start-drying-sheet";
import { INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { useOfflineWrite } from "@/components/offline/offline-provider";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tiles } from "@/components/ui/tile";
import { useToast } from "@/components/ui/toast";
import { outcomeState, type QueuedActionState } from "@/lib/offline/form-payloads";
import { FROM_LABEL_PARAM, FROM_LABEL_VALUE } from "../../s/[code]/label-target";
import { DryTile, MoveTile, StepTile, useSpoolStep, WeighTile } from "./action-tiles";
import { MoveSheet, WeighInSheet, type SpoolActionsProps } from "./spool-actions";

type Props = SpoolActionsProps & {
  /** The page was opened from a scanned spool label (?from=label). */
  fromLabel: boolean;
};

/**
 * After a spool label scan: the likely next step first, at the top of the page. Weigh-in leads;
 * then move, dry and mark empty. An ordered spool gets "Mark received" instead.
 *
 * The ?from=label flag is dropped from the address bar once read (history.replaceState, which the
 * Next router picks up without a server round trip), so a reload or Back doesn't bring the panel
 * back, while this visit keeps it.
 */
export function LabelQuickActions({ fromLabel, spool, allowedNextStatuses, emptySpool, locations, drying }: Props) {
  const [visible, setVisible] = useState(fromLabel);
  const [panel, setPanel] = useState<null | "weigh" | "move" | "dry">(null);
  const titleId = useId();
  const { step, pending, error } = useSpoolStep(spool);

  useEffect(() => {
    if (!fromLabel) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get(FROM_LABEL_PARAM) !== FROM_LABEL_VALUE) return;
    url.searchParams.delete(FROM_LABEL_PARAM);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, [fromLabel]);

  if (!visible) return null;
  const close = () => setPanel(null);

  return (
    <Card aria-labelledby={titleId} className="mb-5 lg:mb-8" data-testid="label-quick-actions">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={titleId} className="headline">
            Scanned {spool.code}
          </h2>
          <p className="caption mt-0.5">{hintFor(spool.status)}</p>
        </div>
        <Button variant="ghost" size="icon" className="-mt-2 -mr-2.5" aria-label="Hide quick actions" onClick={() => setVisible(false)}>
          <X className="size-5" strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </div>

      {spool.status === "ordered" ? (
        <ReceiveButton spoolId={spool.id} code={spool.code} />
      ) : spool.status === "archived" || spool.status === "empty" ? null : (
        <div className="flex flex-col gap-3">
          <Tiles className="spool-tiles">
            <WeighTile onClick={() => setPanel("weigh")} />
            <MoveTile onClick={() => setPanel("move")} />
            {drying && !drying.runningKey ? <DryTile onClick={() => setPanel("dry")} /> : null}
            {allowedNextStatuses.includes("empty") ? (
              <StepTile from={spool.status} to="empty" word="Empty" confirmLabel="Tap again: empty" disabled={pending} onStep={step} />
            ) : null}
          </Tiles>
          {error ? <FormMessage state={{ ok: false, message: error }} /> : null}
          {drying?.runningKey ? <SessionControls sessionKey={drying.runningKey} label={spool.code} /> : null}
        </div>
      )}

      <WeighInSheet open={panel === "weigh"} onClose={close} spool={spool} emptySpool={emptySpool} formIdPrefix="quick-" />
      <MoveSheet open={panel === "move"} onClose={close} spool={spool} locations={locations} formIdPrefix="quick-" />
      {drying ? <StartDryingSheet open={panel === "dry"} onClose={close} spools={[drying.spool]} methods={drying.methods} /> : null}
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
      <SubmitButton size="block" pendingLabel="Saving…">
        <PackageCheck className="size-[1.125rem]" aria-hidden="true" />
        Mark received
      </SubmitButton>
      {state.ok ? null : <FormMessage state={state} />}
    </form>
  );
}
