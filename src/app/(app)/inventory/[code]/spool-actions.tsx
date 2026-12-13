"use client";

import { Droplets, Ellipsis, MapPin, PencilLine, Scale, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";
import { INITIAL_ACTION_STATE, fieldError, type ActionState } from "@/components/forms/action-state";
import { Field, Input, NumberInput } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { SegmentedControl } from "@/components/ui/segmented";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import type { SpoolStatus } from "@/db/schema/inventory";
import { formatGrams } from "@/lib/format";
import { statusActionLabel } from "@/lib/inventory/status";
import { FILL_LABEL, FILL_LEVELS, remainingFromFill } from "@/lib/inventory/weights";
import { cn } from "@/lib/utils";
import { LocationChoices, type MoveLocation } from "../_components/location-choices";
import { formatDelta, weighInPreview } from "../_lib/weigh-preview";
import { useOfflineWrite } from "@/components/offline/offline-provider";
import { movePayload, outcomeState, remainingPayload, weighInPayload, type QueuedActionState } from "@/lib/offline/form-payloads";

export interface SpoolActionsProps {
  spool: {
    id: number;
    code: string;
    status: SpoolStatus;
    remainingG: number;
    initialNetG: number;
    locationId: number | null;
  };
  allowedNextStatuses: readonly SpoolStatus[];
  emptySpool: { grams: number | null; source: "product" | "brand" | null; brandName: string };
  locations: readonly MoveLocation[];
  editHref: string;
}

type Panel = null | "weigh" | "move" | "remaining" | "more";

function gramsText(g: number | null): string {
  return g === null ? "" : String(Math.round(g * 10) / 10);
}

/**
 * Thumb-sized actions on the spool detail page: weigh in, move, status steps, and an overflow
 * with "Set remaining" and "Mark dried". Every action saves through the offline write queue
 * (src/lib/offline/engine.ts): online it is applied at once and the page refreshes; offline it is
 * kept on the phone and synced later, and the toast says so.
 */
export function SpoolActions({ spool, allowedNextStatuses, emptySpool, locations, editHref }: SpoolActionsProps) {
  const [panel, setPanel] = useState<Panel>(null);
  const archived = spool.status === "archived";
  const close = () => setPanel(null);

  return (
    <div className="flex flex-col gap-2">
      {archived ? null : (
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
      )}

      <StatusButtons spool={spool} allowed={allowedNextStatuses} />

      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" className="flex-1" onClick={() => setPanel("more")}>
          <Ellipsis className="size-[1.125rem]" aria-hidden="true" />
          More actions
        </Button>
        <Link href={editHref} className={cn(buttonVariants({ variant: "ghost" }), "flex-1")}>
          <PencilLine className="size-[1.125rem]" aria-hidden="true" />
          Edit details
        </Link>
      </div>

      <WeighInSheet open={panel === "weigh"} onClose={close} spool={spool} emptySpool={emptySpool} />
      <MoveSheet open={panel === "move"} onClose={close} spool={spool} locations={locations} />
      <RemainingSheet open={panel === "remaining"} onClose={close} spool={spool} />
      <MoreSheet
        open={panel === "more"}
        onClose={close}
        spool={spool}
        onSetRemaining={() => setPanel("remaining")}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Status buttons
// ---------------------------------------------------------------------------

function StatusButtons({ spool, allowed }: { spool: SpoolActionsProps["spool"]; allowed: readonly SpoolStatus[] }) {
  const { toast } = useToast();
  const save = useOfflineWrite();
  const [state, formAction, pending] = useActionState(async (_prev: ActionState, formData: FormData) => {
    const to = formData.get("to");
    const target = typeof to === "string" ? (to as SpoolStatus) : spool.status;
    const result = outcomeState(
      await save("spool.status", { spoolId: spool.id, to: target }, `${statusActionLabel(spool.status, target)}: ${spool.code}`),
    );
    toast(result.message ?? (result.ok ? "Saved" : "Couldn't change the status"), { tone: result.ok ? (result.queued ? "info" : "success") : "error" });
    return result;
  }, INITIAL_ACTION_STATE);

  if (allowed.length === 0) return null;
  // Forward steps first, archive last; empty and archive need a second tap.
  const steps = allowed.filter((s) => s !== "archived");
  const canArchive = allowed.includes("archived");

  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="spoolId" value={spool.id} />
      <div className={cn("grid gap-2", steps.length > 1 ? "grid-cols-2" : "grid-cols-1")}>
        {steps.map((to) =>
          to === "empty" && spool.status !== "archived" ? (
            <ConfirmButton
              key={to}
              submit
              name="to"
              value={to}
              variant="secondary"
              confirmLabel="Tap again: mark empty"
            >
              {statusActionLabel(spool.status, to)}
            </ConfirmButton>
          ) : (
            <button
              key={to}
              type="submit"
              name="to"
              value={to}
              disabled={pending}
              className={buttonVariants({ variant: "secondary" })}
            >
              {statusActionLabel(spool.status, to)}
            </button>
          ),
        )}
      </div>
      {canArchive ? (
        <ConfirmButton submit name="to" value="archived" variant="ghost" confirmLabel="Tap again to archive">
          Archive spool
        </ConfirmButton>
      ) : null}
      {state.ok ? null : <FormMessage state={state} />}
    </form>
  );
}

// ---------------------------------------------------------------------------
// Weigh in
// ---------------------------------------------------------------------------

/** Scale reading -> remaining. Exported for the label quick actions; give each instance its own `formIdPrefix`. */
export function WeighInSheet({
  open,
  onClose,
  spool,
  emptySpool,
  formIdPrefix = "",
}: {
  open: boolean;
  onClose: () => void;
  spool: SpoolActionsProps["spool"];
  emptySpool: SpoolActionsProps["emptySpool"];
  formIdPrefix?: string;
}) {
  const { toast } = useToast();
  const grossRef = useRef<HTMLInputElement>(null);
  const [gross, setGross] = useState("");
  const [empty, setEmpty] = useState(gramsText(emptySpool.grams));
  const [save, setSave] = useState<"none" | "product" | "brand">(emptySpool.grams === null ? "brand" : "none");
  const formId = `${formIdPrefix}weigh-${spool.id}`;

  const saveWrite = useOfflineWrite();
  const [state, formAction, pending] = useActionState(async (_prev: QueuedActionState, formData: FormData) => {
    const payload = weighInPayload(formData);
    const label = `Weigh-in ${spool.code}${payload.grossG ? `: ${payload.grossG} g on the scale` : ""}`;
    const result = outcomeState(await saveWrite("spool.weigh_in", payload, label), formData);
    if (result.ok) {
      toast(result.message ?? "Weigh-in saved", { tone: result.queued ? "info" : "success" });
      setGross("");
      onClose();
    }
    return result;
  }, INITIAL_ACTION_STATE as QueuedActionState);

  // Focus the scale reading once the dialog is open (the Sheet opens it in its own effect first).
  useEffect(() => {
    if (open) grossRef.current?.focus();
  }, [open]);

  const preview = weighInPreview({
    grossText: gross,
    emptyText: empty,
    initialNetG: spool.initialNetG,
    previousRemainingG: spool.remainingG,
  });
  const emptyChanged = emptySpool.grams === null || empty.trim() !== gramsText(emptySpool.grams);
  const emptyHint =
    emptySpool.source === "product"
      ? "Saved for this product."
      : emptySpool.source === "brand"
        ? `${emptySpool.brandName}'s default.`
        : "Not known yet. Weigh an empty spool of this brand once and it's remembered.";

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => (o ? null : onClose())}
      title={`Weigh ${spool.code}`}
      description="Put the whole spool on the scale and type the reading."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <button type="submit" form={formId} disabled={pending} className={buttonVariants({ variant: "primary" })}>
            {pending ? "Saving…" : "Save weigh-in"}
          </button>
        </>
      }
    >
      <form id={formId} action={formAction} className="flex flex-col gap-5" noValidate>
        <input type="hidden" name="spoolId" value={spool.id} />
        <Field label="Scale reading" error={fieldError(state, "grossG")} required>
          <NumberInput
            ref={grossRef}
            name="grossG"
            unit="g"
            enterKeyHint="done"
            value={gross}
            onChange={(e) => setGross(e.target.value)}
          />
        </Field>
        <Field label="Empty spool weight" hint={emptyHint} error={fieldError(state, "emptySpoolG")} required>
          <NumberInput name="emptySpoolG" unit="g" value={empty} onChange={(e) => setEmpty(e.target.value)} />
        </Field>
        {emptyChanged && empty.trim() !== "" ? (
          <Field label="Remember this empty spool weight">
            <SegmentedControl
              name="saveEmptySpoolWeightTo"
              value={save}
              onChange={setSave}
              size="sm"
              options={[
                { value: "brand", label: `All ${emptySpool.brandName}` },
                { value: "product", label: "This product" },
                { value: "none", label: "Just this time" },
              ]}
            />
          </Field>
        ) : null}

        <div className="surface-raised flex flex-col gap-2 p-3" aria-live="polite">
          {preview ? (
            <>
              <p className="flex items-baseline justify-between gap-3">
                <span className="text-sm text-fg-2">Remaining</span>
                <span className="text-lg font-semibold text-fg tabular">{formatGrams(preview.remainingG)}</span>
              </p>
              <p className="flex items-baseline justify-between gap-3 text-xs text-fg-muted">
                <span>Was {formatGrams(spool.remainingG)}</span>
                <span className="tabular">{formatDelta(preview.deltaG, formatGrams)}</span>
              </p>
              {preview.warnings.map((w) => (
                <p key={w} className="flex items-start gap-2 text-sm text-warning">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>{w}</span>
                </p>
              ))}
            </>
          ) : (
            <p className="text-sm text-fg-muted">
              Remaining = scale reading − empty spool weight. Now {formatGrams(spool.remainingG)}.
            </p>
          )}
        </div>

        <Field label="Note" error={fieldError(state, "note")} optional>
          <Input name="note" autoComplete="off" />
        </Field>
        {state.ok ? null : <FormMessage state={state} />}
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// Move
// ---------------------------------------------------------------------------

/** Location picker. Exported for the label quick actions; give each instance its own `formIdPrefix`. */
export function MoveSheet({
  open,
  onClose,
  spool,
  locations,
  formIdPrefix = "",
}: {
  open: boolean;
  onClose: () => void;
  spool: SpoolActionsProps["spool"];
  locations: SpoolActionsProps["locations"];
  formIdPrefix?: string;
}) {
  const { toast } = useToast();
  const formId = `${formIdPrefix}move-${spool.id}`;
  const save = useOfflineWrite();
  const [state, formAction, pending] = useActionState(async (_prev: QueuedActionState, formData: FormData) => {
    const payload = movePayload(formData);
    const where = payload.locationId === null ? "no location" : (locations.find((l) => l.id === payload.locationId)?.label ?? "a location");
    const result = outcomeState(await save("spool.move", payload, `Move ${spool.code} to ${where}`), formData);
    if (result.ok) {
      toast(result.message ?? "Moved", { tone: result.queued ? "info" : "success" });
      onClose();
    }
    return result;
  }, INITIAL_ACTION_STATE as QueuedActionState);

  const current = spool.locationId === null ? "" : String(spool.locationId);
  // Same rules as moveSpool: a slot holds one spool, and only sealed, open or loaded spools go in.
  const slotsAllowed = spool.status === "sealed" || spool.status === "open" || spool.status === "loaded";

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => (o ? null : onClose())}
      title={`Move ${spool.code}`}
      description="Putting a spool in a printer slot marks it loaded; taking it out marks it open."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <button type="submit" form={formId} disabled={pending} className={buttonVariants({ variant: "primary" })}>
            {pending ? "Moving…" : "Move here"}
          </button>
        </>
      }
    >
      <form id={formId} action={formAction} className="flex flex-col gap-4">
        <input type="hidden" name="spoolId" value={spool.id} />
        <LocationChoices
          locations={locations}
          current={current}
          slotsAllowed={slotsAllowed}
          slotsNote="Only sealed, open or loaded spools can go in a printer slot."
        />
        {state.ok ? null : <FormMessage state={state} />}
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// Set remaining by hand
// ---------------------------------------------------------------------------

function RemainingSheet({
  open,
  onClose,
  spool,
}: {
  open: boolean;
  onClose: () => void;
  spool: SpoolActionsProps["spool"];
}) {
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(gramsText(spool.remainingG));
  const formId = `remaining-${spool.id}`;
  const save = useOfflineWrite();
  const [state, formAction, pending] = useActionState(async (_prev: QueuedActionState, formData: FormData) => {
    const payload = remainingPayload(formData);
    const result = outcomeState(await save("spool.set_remaining", payload, `Set ${spool.code} to ${payload.remainingG} g left`), formData);
    if (result.ok) {
      toast(result.message ?? "Saved", { tone: result.queued ? "info" : "success" });
      onClose();
    }
    return result;
  }, INITIAL_ACTION_STATE as QueuedActionState);

  useEffect(() => {
    if (open) inputRef.current?.select();
  }, [open]);

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => (o ? null : onClose())}
      title="Set remaining"
      description="For a rough guess without a scale. A weigh-in is more accurate."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <button type="submit" form={formId} disabled={pending} className={buttonVariants({ variant: "primary" })}>
            {pending ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <form id={formId} action={formAction} className="flex flex-col gap-5" noValidate>
        <input type="hidden" name="spoolId" value={spool.id} />
        <Field
          label="Remaining"
          hint={`Holds ${formatGrams(spool.initialNetG)} new.`}
          error={fieldError(state, "remainingG")}
          required
        >
          <NumberInput ref={inputRef} name="remainingG" unit="g" value={value} onChange={(e) => setValue(e.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Quick fill">
          {FILL_LEVELS.map((f) => (
            <button
              key={f}
              type="button"
              className="chip"
              onClick={() => setValue(gramsText(remainingFromFill(spool.initialNetG, f)))}
            >
              {FILL_LABEL[f]}
            </button>
          ))}
        </div>
        <Field label="Note" error={fieldError(state, "note")} optional>
          <Input name="note" autoComplete="off" />
        </Field>
        {state.ok ? null : <FormMessage state={state} />}
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// Overflow
// ---------------------------------------------------------------------------

function MoreSheet({
  open,
  onClose,
  spool,
  onSetRemaining,
}: {
  open: boolean;
  onClose: () => void;
  spool: SpoolActionsProps["spool"];
  onSetRemaining: () => void;
}) {
  const { toast } = useToast();
  const save = useOfflineWrite();
  const [state, formAction, pending] = useActionState(async () => {
    const result = outcomeState(await save("spool.dried", { spoolId: spool.id }, `Mark ${spool.code} dried`));
    if (result.ok) {
      toast(result.message ?? "Saved", { tone: result.queued ? "info" : "success" });
      onClose();
    }
    return result;
  }, INITIAL_ACTION_STATE as QueuedActionState);

  return (
    <Sheet open={open} onOpenChange={(o) => (o ? null : onClose())} title={`More for ${spool.code}`}>
      <div className="flex flex-col gap-2 pb-2">
        <Button className="justify-start" onClick={onSetRemaining} disabled={spool.status === "archived"}>
          <PencilLine className="size-[1.125rem]" aria-hidden="true" />
          Set remaining by hand
        </Button>
        <form action={formAction}>
          <input type="hidden" name="spoolId" value={spool.id} />
          <button type="submit" disabled={pending} className={cn(buttonVariants({ variant: "secondary" }), "w-full justify-start")}>
            <Droplets className="size-[1.125rem]" aria-hidden="true" />
            {pending ? "Saving…" : "Mark dried today"}
          </button>
        </form>
        {state.ok ? null : <FormMessage state={state} />}
      </div>
    </Sheet>
  );
}
