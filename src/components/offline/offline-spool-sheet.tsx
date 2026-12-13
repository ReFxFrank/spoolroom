"use client";

import { MapPin, PackageCheck, Scale } from "lucide-react";
import { useState } from "react";
import { MoveSheet, WeighInSheet } from "@/app/(app)/inventory/[code]/spool-actions";
import { Swatch } from "@/components/swatch";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { RemainingGauge } from "@/components/ui/gauge";
import { Sheet } from "@/components/ui/sheet";
import { StatusPill } from "@/components/ui/status-pill";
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
  spool,
  snapshotAt,
  onDismiss,
}: {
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
        open={panel === null}
        onOpenChange={(o) => {
          if (!o && panel === null) onDismiss();
        }}
        title={`Scanned ${spool.code}`}
        description={snapshotAt ? `Offline · as of ${whenText(snapshotAt, now)}` : "Offline"}
      >
        <div className="flex flex-col gap-4 pb-2" data-testid="offline-spool-sheet">
          <div className="flex items-center gap-3">
            <Swatch name={spool.colorName} hex={pickerSwatchHex(spool)} size="lg" />
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-2">
                <span className="mono text-xs text-fg-2">{spool.code}</span>
                <StatusPill status={spool.status} />
              </p>
              <p className="truncate text-sm font-medium text-fg">{spool.productLabel}</p>
            </div>
          </div>
          <RemainingGauge remainingG={spool.remainingG} initialNetG={spool.initialNetG} />
          {spool.locationLabel ? (
            <p className="flex items-center gap-1.5 text-sm text-fg-2">
              <MapPin className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
              <span className="truncate">{spool.locationLabel}</span>
            </p>
          ) : null}
          {usable ? (
            <div className="grid grid-cols-2 gap-2">
              <Button variant="primary" onClick={() => setPanel("weigh")}>
                <Scale className="size-[1.125rem]" aria-hidden="true" />
                Weigh in
              </Button>
              <Button onClick={() => setPanel("move")}>
                <MapPin className="size-[1.125rem]" aria-hidden="true" />
                Move
              </Button>
            </div>
          ) : null}
          {steps.length > 0 ? (
            <div className={steps.length > 1 ? "grid grid-cols-2 gap-2" : "grid grid-cols-1 gap-2"}>
              {steps.map((to) =>
                to === "empty" ? (
                  <ConfirmButton key={to} variant="secondary" disabled={busy} confirmLabel="Tap again: mark empty" onConfirm={() => void step(to)}>
                    {statusActionLabel(spool.status, to)}
                  </ConfirmButton>
                ) : (
                  <Button key={to} disabled={busy} onClick={() => void step(to)}>
                    {spool.status === "ordered" && to === "sealed" ? <PackageCheck className="size-[1.125rem]" aria-hidden="true" /> : null}
                    {statusActionLabel(spool.status, to)}
                  </Button>
                ),
              )}
            </div>
          ) : null}
          <p className="muted text-xs">Changes are saved on this phone and sync when you&apos;re back online.</p>
        </div>
      </Sheet>
      <WeighInSheet
        open={panel === "weigh"}
        onClose={onDismiss}
        spool={actionSpool}
        emptySpool={{ grams: spool.emptySpoolG, source: spool.emptySpoolSource, brandName: spool.brandName }}
        formIdPrefix="offline-"
      />
      <MoveSheet open={panel === "move"} onClose={onDismiss} spool={actionSpool} locations={locations} formIdPrefix="offline-" />
    </>
  );
}
