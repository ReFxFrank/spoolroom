"use client";

import { useState } from "react";
import { stepWord } from "@/app/(app)/inventory/[code]/action-plan";
import { MoveTile, StepTile, WeighTile } from "@/app/(app)/inventory/[code]/action-tiles";
import { MoveSheet, WeighInSheet } from "@/app/(app)/inventory/[code]/spool-actions";
import { spoolScene } from "@/components/pictures/specs";
import { StudioView } from "@/components/studio/studio-view";
import { Swatch } from "@/components/swatch";
import { RemainingGauge } from "@/components/ui/gauge";
import { Sheet } from "@/components/ui/sheet";
import { StatusPill } from "@/components/ui/status-pill";
import { Tiles } from "@/components/ui/tile";
import { useToast } from "@/components/ui/toast";
import type { SpoolStatus } from "@/db/schema/inventory";
import { pickerSwatchHex } from "@/lib/inventory/product-search";
import { SPOOL_TRANSITIONS, statusActionLabel } from "@/lib/inventory/status";
import { snapshotLocations, snapshotOccupants } from "@/lib/offline/engine";
import { outcomeState } from "@/lib/offline/form-payloads";
import type { OfflineSnapshotSpool } from "@/lib/offline/snapshot-types";
import { whenText } from "@/lib/offline/status-text";
import { useMinuteClock, useOfflineWrite } from "./offline-provider";

/** Status steps offered offline: the everyday ones (archive and restore need the spool page). */
const OFFLINE_STEPS: readonly SpoolStatus[] = ["sealed", "open", "empty"];

/**
 * A scanned spool label with no connection (Phase 7): the spool as this phone last saw it, from the
 * offline snapshot, with its quick actions (weigh in, move or load into a slot, mark received,
 * opened, empty). Every action goes into the offline write queue and syncs later with its own time.
 */
export function OfflineSpoolSheet({
  open,
  spool,
  snapshotAt,
  onDismiss,
}: {
  open: boolean;
  spool: OfflineSnapshotSpool;
  snapshotAt: number | null;
  onDismiss: () => void;
}) {
  const [panel, setPanel] = useState<null | "weigh" | "move">(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();
  const save = useOfflineWrite();
  const now = useMinuteClock();

  const actionSpool = {
    id: spool.id,
    code: spool.code,
    status: spool.status,
    remainingG: spool.remainingG,
    initialNetG: spool.initialNetG,
    locationId: spool.locationId,
  };
  // The snapshot's own spool list tells which slots are taken (as of the last sync).
  const occupants = snapshotOccupants(spool.id);
  const locations = snapshotLocations().map((l) => ({ id: l.id, label: l.label, printerId: l.printerId, occupants: occupants.get(l.id) ?? [] }));
  const steps = (SPOOL_TRANSITIONS[spool.status] ?? []).filter((s) => OFFLINE_STEPS.includes(s));
  const usable = spool.status !== "archived" && spool.status !== "empty" && spool.status !== "ordered";

  async function step(to: SpoolStatus) {
    setBusy(true);
    try {
      const r =
        spool.status === "ordered" && to === "sealed"
          ? await save("spool.receive", { spoolId: spool.id }, `Mark ${spool.code} received`)
          : await save("spool.status", { spoolId: spool.id, to }, `${statusActionLabel(spool.status, to)}: ${spool.code}`);
      const state = outcomeState(r);
      toast(state.message ?? "Saved", { tone: state.ok ? (state.queued ? "info" : "success") : "error" });
      if (state.ok) onDismiss();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Sheet
        open={open && panel === null}
        onOpenChange={(o) => {
          if (!o && panel === null) onDismiss();
        }}
        title={`Scanned ${spool.code}`}
        description={snapshotAt ? `Offline · as of ${whenText(snapshotAt, now)}` : "Offline"}
      >
        <div className="flex flex-col gap-4 pb-1" data-testid="offline-spool-sheet">
          <div>
            <StudioView scene={spoolScene({ ...spool, format: "spool" }, { zoom: 2.6 })} className="h-44" />
            <Swatch name={spool.colorName} hex={pickerSwatchHex(spool)} size="lg" wrap nameClassName="text-2xl leading-7 font-bold tracking-tight" />
            <p className="scan-box-facts">
              <span className="min-w-0">
                <span className="block font-semibold text-fg">{spool.productLabel}</span>
                <span className="mt-0.5 flex flex-wrap items-center gap-x-2.5 text-sm text-fg-2">
                  <span className="mono">{spool.code}</span>
                  <StatusPill status={spool.status} />
                  {spool.locationLabel ? <span className="break-words">{spool.locationLabel}</span> : null}
                </span>
              </span>
            </p>
          </div>
          <RemainingGauge remainingG={spool.remainingG} initialNetG={spool.initialNetG} size="lg" tint={spool.colorHexes.length > 0 ? spool.colorHexes : (spool.storeHex ?? undefined)} />
          {usable || steps.length > 0 ? (
            <Tiles>
              {usable ? <WeighTile onClick={() => setPanel("weigh")} /> : null}
              {usable ? <MoveTile onClick={() => setPanel("move")} /> : null}
              {steps.map((to, i) => (
                <StepTile key={to} from={spool.status} to={to} word={stepWord(spool.status, to)} ink={!usable && i === 0} disabled={busy} onStep={(s) => void step(s)} />
              ))}
            </Tiles>
          ) : null}
          <p className="muted text-sm">Changes are saved on this phone and sync when you&apos;re back online.</p>
        </div>
      </Sheet>
      <WeighInSheet
        open={open && panel === "weigh"}
        onClose={onDismiss}
        spool={actionSpool}
        emptySpool={{ grams: spool.emptySpoolG, source: spool.emptySpoolSource, brandName: spool.brandName }}
        formIdPrefix="offline-"
      />
      <MoveSheet open={open && panel === "move"} onClose={onDismiss} spool={actionSpool} locations={locations} formIdPrefix="offline-" />
    </>
  );
}
