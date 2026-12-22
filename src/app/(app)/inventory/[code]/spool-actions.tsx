"use client";

import {
  Archive,
  Droplets,
  Ellipsis,
  PackageOpen,
  PencilLine,
  Printer,
  Scale,
  SlidersHorizontal,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useActionState, useEffect, useId, useRef, useState, type Ref } from "react";
import { INITIAL_ACTION_STATE, fieldError } from "@/components/forms/action-state";
import { Field, Input, NumberInput, useFieldControlProps } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { StartDryingSheet, type DryableSpool } from "@/components/drying/start-drying-sheet";
import { Figure } from "@/components/motion/rolling-number";
import { useOfflineWrite } from "@/components/offline/offline-provider";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { SegmentedControl } from "@/components/ui/segmented";
import { Sheet } from "@/components/ui/sheet";
import { TileLink, Tiles } from "@/components/ui/tile";
import { useToast } from "@/components/ui/toast";
import type { SpoolStatus } from "@/db/schema/inventory";
import { formatGrams } from "@/lib/format";
import { statusActionLabel } from "@/lib/inventory/status";
import { FILL_LABEL, FILL_LEVELS, remainingFromFill } from "@/lib/inventory/weights";
import { movePayload, outcomeState, remainingPayload, weighInPayload, type QueuedActionState } from "@/lib/offline/form-payloads";
import { LocationChoices, type MoveLocation } from "../_components/location-choices";
import { formatDelta, weighInPreview } from "../_lib/weigh-preview";
import { actionPlan, arrivalSheet, DO_PARAM, stepWord, type ArrivalSheet } from "./action-plan";
import { DryTile, MoveTile, StepTile, useSpoolStep, WeighTile } from "./action-tiles";
import { gramsNumber } from "./grams-number";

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
  /** Null: a spool in this state can't go in a dryer. */
  drying: SpoolDrying | null;
}

export interface SpoolDrying {
  /** The session it is in now, or null. */
  runningKey: string | null;
  methods: readonly string[];
  spool: DryableSpool;
}

type Panel = null | ArrivalSheet | "remaining" | "more";

function gramsText(g: number | null): string {
  return g === null ? "" : String(Math.round(g * 10) / 10);
}

/**
 * Opens the sheet named by ?do= and drops it from the address at once (history.replaceState), so
 * neither closing it nor Back or a reload brings it up again.
 */
function useArrivalSheet(open: (sheet: ArrivalSheet) => void) {
  const wanted = arrivalSheet(useSearchParams().get(DO_PARAM));
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });
  useEffect(() => {
    if (!wanted) return;
    // A moment later: the sheet's own dialog has to be there first.
    const timer = setTimeout(() => {
      openRef.current(wanted);
      const url = new URL(window.location.href);
      url.searchParams.delete(DO_PARAM);
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }, 0);
    return () => clearTimeout(timer);
  }, [wanted]);
}

/**
 * What to do with this spool: four tiles for its state, everything else under "More actions". Every
 * action saves through the offline write queue (src/lib/offline/engine.ts): online it is applied at
 * once and the page refreshes; offline it is kept on the phone and synced later, and the toast says so.
 */
export function SpoolActions({
  spool,
  allowedNextStatuses,
  emptySpool,
  locations,
  drying,
  editHref,
  labelHref,
  dryingId,
}: SpoolActionsProps & {
  editHref: string;
  labelHref: string;
  /** The id of the page's Drying section, where a running session is. */
  dryingId: string;
}) {
  const [panel, setPanel] = useState<Panel>(null);
  const { step, pending, error } = useSpoolStep(spool);
  const plan = actionPlan(spool.status, allowedNextStatuses);
  const close = () => setPanel(null);

  useArrivalSheet((sheet) => {
    if (sheet === "dry" ? drying && !drying.runningKey : spool.status !== "archived") setPanel(sheet);
  });

  return (
    <div className="flex flex-col gap-2">
      <Tiles className="spool-tiles">
        {plan.tiles.map((t, i) => {
          if (t === "weigh") return <WeighTile key={t} ink={i === 0} onClick={() => setPanel("weigh")} />;
          if (t === "move") return <MoveTile key={t} onClick={() => setPanel("move")} />;
          if (t === "dry") {
            if (!drying) return null;
            return drying.runningKey ? (
              <TileLink key={t} icon={Droplets} href={`#${dryingId}`}>
                Drying
              </TileLink>
            ) : (
              <DryTile key={t} onClick={() => setPanel("dry")} />
            );
          }
          return (
            <StepTile
              key={t.to}
              from={spool.status}
              to={t.to}
              word={stepWord(spool.status, t.to)}
              ink={i === 0 && spool.status !== "archived"}
              disabled={pending}
              onStep={step}
            />
          );
        })}
      </Tiles>
      <Button className="w-full" onClick={() => setPanel("more")}>
        <Ellipsis className="size-[1.125rem]" aria-hidden="true" />
        More actions
      </Button>
      {error ? <FormMessage state={{ ok: false, message: error }} /> : null}

      <WeighInSheet open={panel === "weigh"} onClose={close} spool={spool} emptySpool={emptySpool} />
      <MoveSheet open={panel === "move"} onClose={close} spool={spool} locations={locations} />
      {drying ? <StartDryingSheet open={panel === "dry"} onClose={close} spools={[drying.spool]} methods={drying.methods} /> : null}
      <RemainingSheet open={panel === "remaining"} onClose={close} spool={spool} />
      <MoreSheet
        open={panel === "more"}
        onClose={close}
        spool={spool}
        steps={plan.moreSteps}
        onWeigh={plan.weighInMore ? () => setPanel("weigh") : null}
        onSetRemaining={() => setPanel("remaining")}
        editHref={editHref}
        labelHref={labelHref}
      />
    </div>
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
  const formId = `${formIdPrefix}weigh-${useId()}`;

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
          <ScaleInput ref={grossRef} value={gross} onChange={setGross} />
        </Field>

        <div aria-live="polite">
          <p className="spool-net-line caption">
            <span className="font-semibold text-fg">Left on the spool</span>
            <span>
              {preview ? `${formatDelta(preview.deltaG, formatGrams)}, was ` : "Now "}
              {formatGrams(spool.remainingG)}
            </span>
          </p>
          <Figure value={preview ? gramsNumber(preview.remainingG) : "—"} unit={preview ? "g" : undefined} size="min(4.5rem, 18vw)" className={preview ? "mt-3" : "mt-3 text-fg-muted"} />
          {preview?.warnings.map((w) => (
            <p key={w} className="spool-net-warning">
              <TriangleAlert className="mt-px size-4 shrink-0" aria-hidden="true" />
              <span>{w}</span>
            </p>
          ))}
        </div>

        <div className="spool-empty-weight">
          <Field label="Empty spool weight" hint={emptyHint} error={fieldError(state, "emptySpoolG")} required>
            <NumberInput name="emptySpoolG" unit="g" value={empty} onChange={(e) => setEmpty(e.target.value)} />
          </Field>
        </div>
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

        <Field label="Note" error={fieldError(state, "note")} optional>
          <Input name="note" autoComplete="off" />
        </Field>
        {state.ok ? null : <FormMessage state={state} />}
      </form>
    </Sheet>
  );
}

/** The reading, in the numbers of the big figure. */
function ScaleInput({ ref, value, onChange }: { ref: Ref<HTMLInputElement>; value: string; onChange: (value: string) => void }) {
  const a11y = useFieldControlProps({});
  return (
    <div className="spool-scale">
      <input
        ref={ref}
        type="text"
        name="grossG"
        inputMode="decimal"
        enterKeyHint="done"
        autoComplete="off"
        placeholder="0"
        className="spool-scale-input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        {...a11y}
      />
      <span className="spool-scale-unit" aria-hidden="true">
        g
      </span>
    </div>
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
  const formId = `${formIdPrefix}move-${useId()}`;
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
  const formId = `remaining-${useId()}`;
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
// Everything else
// ---------------------------------------------------------------------------

function MoreSheet({
  open,
  onClose,
  spool,
  steps,
  onWeigh,
  onSetRemaining,
  editHref,
  labelHref,
}: {
  open: boolean;
  onClose: () => void;
  spool: SpoolActionsProps["spool"];
  steps: readonly SpoolStatus[];
  onWeigh: (() => void) | null;
  onSetRemaining: () => void;
  editHref: string;
  labelHref: string;
}) {
  const { toast } = useToast();
  const save = useOfflineWrite();
  const { step, pending: stepping, error } = useSpoolStep(spool);
  const [state, formAction, pending] = useActionState(async () => {
    const result = outcomeState(await save("spool.dried", { spoolId: spool.id }, `Mark ${spool.code} dried`));
    if (result.ok) {
      toast(result.message ?? "Saved", { tone: result.queued ? "info" : "success" });
      onClose();
    }
    return result;
  }, INITIAL_ACTION_STATE as QueuedActionState);
  const others = steps.filter((s) => s !== "archived");

  return (
    <Sheet open={open} onOpenChange={(o) => (o ? null : onClose())} title={`More for ${spool.code}`}>
      <ul className="rows spool-more">
        {onWeigh ? (
          <li>
            <button type="button" className="spool-more-item" onClick={onWeigh}>
              <Scale aria-hidden="true" />
              Weigh in
            </button>
          </li>
        ) : null}
        {spool.status === "archived" ? null : (
          <li>
            <button type="button" className="spool-more-item" onClick={onSetRemaining}>
              <SlidersHorizontal aria-hidden="true" />
              Set remaining by hand
            </button>
          </li>
        )}
        <li>
          <form action={formAction}>
            <button type="submit" className="spool-more-item" disabled={pending}>
              <Droplets aria-hidden="true" />
              {pending ? "Saving…" : "Mark dried today"}
            </button>
          </form>
        </li>
        {others.map((to) => (
          <li key={to}>
            <button type="button" className="spool-more-item" disabled={stepping} onClick={() => step(to, onClose)}>
              <PackageOpen aria-hidden="true" />
              {statusActionLabel(spool.status, to)}
            </button>
          </li>
        ))}
        <li>
          <Link href={labelHref} className="spool-more-item" onClick={onClose}>
            <Printer aria-hidden="true" />
            Print label
          </Link>
        </li>
        <li>
          <Link href={editHref} className="spool-more-item" onClick={onClose}>
            <PencilLine aria-hidden="true" />
            Edit details
          </Link>
        </li>
        {steps.includes("archived") ? (
          <li>
            <ConfirmButton
              variant="ghost"
              className="spool-more-item"
              confirmLabel="Tap again to archive"
              disabled={stepping}
              onConfirm={() => step("archived", onClose)}
            >
              <Archive aria-hidden="true" />
              Archive spool
            </ConfirmButton>
          </li>
        ) : null}
      </ul>
      {state.ok ? null : <FormMessage state={state} className="mt-3" />}
      {error ? <FormMessage state={{ ok: false, message: error }} className="mt-3" /> : null}
    </Sheet>
  );
}
