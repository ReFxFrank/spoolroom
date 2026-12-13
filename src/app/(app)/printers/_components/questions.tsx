"use client";

import { PrintEnglish } from "@/components/print-english";
import { Check, Library, Printer, Search } from "lucide-react";
import Link from "next/link";
import { useId, useState, type ReactNode } from "react";
import { Field, Input } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { CatalogPickerSheet } from "@/components/catalog-picker/catalog-picker-sheet";
import { Swatch } from "@/components/swatch";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Sheet } from "@/components/ui/sheet";
import { Pill, StatusPill } from "@/components/ui/status-pill";
import { formatClock, trayMaterial, type SpoolOption } from "@/components/printer-sync/printer-sync-logic";
import type { AssignPromptView, ClaimPromptView, PrintJobView, SetupPromptView } from "@/lib/printer-sync/view";
import { formatGrams } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  assignSlotAction,
  bookUnbookedSlotAction,
  claimNewSpoolAction,
  confirmClaimAction,
  confirmPrinterSetupAction,
  dismissPrintJobAction,
  dismissPromptAction,
  lookupPrintAgainAction,
} from "../actions";
import { useOpenSlotSheet } from "./slot-sheet";
import { SpoolPickerSheet } from "./spool-picker-sheet";
import { useActionRunner } from "./use-action-runner";

function QuestionCard({ children, testId, className }: { children: ReactNode; testId: string; className?: string }) {
  return (
    <li className={cn("surface-raised flex flex-col gap-3 p-3", className)} data-testid={testId}>
      {children}
    </li>
  );
}

function NotNow({ promptId, disabled }: { promptId: number; disabled?: boolean }) {
  const { run, pending, error } = useActionRunner();
  return (
    <>
      <Button variant="ghost" size="sm" disabled={disabled || pending} onClick={() => run(() => dismissPromptAction({ promptId }))}>
        {pending ? "Working…" : "Not now"}
      </Button>
      {error ? <FormMessage state={error} className="basis-full" /> : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Printer setup ("ask once")
// ---------------------------------------------------------------------------

/** A printer reported AMS units SPOOLROOM doesn't have: link it to one of the owner's printers or add it. */
export function SetupQuestion({ q }: { q: SetupPromptView }) {
  const { run, pending, error } = useActionRunner();
  const name = q.deviceName ?? q.productName ?? "Bambu printer";
  const linkable = q.printers;
  const [choice, setChoice] = useState<string>(
    q.linkedPrinterId !== null ? String(q.linkedPrinterId) : (linkable.find((p) => p.recommended)?.id.toString() ?? "new"),
  );
  const [newName, setNewName] = useState(name);
  const groupId = useId();
  const units = (q.linkedPrinterId !== null ? q.missingUnits : q.units).map((u) => `${u.label} (${u.trayCount === 1 ? "1 slot" : `${u.trayCount} slots`})`);

  return (
    <QuestionCard testId={`setup-${q.serial}`}>
      <div className="flex items-start gap-3">
        <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-full bg-sunken text-fg-muted">
          <Printer className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-fg">
            {q.linkedPrinterId !== null ? `${name} reports new AMS units` : `Set up ${name}`}
          </p>
          <p className="muted mt-0.5 text-sm leading-relaxed">
            {q.productName ? `${q.productName} · ` : ""}It reports {units.join(", ")}. Setting it up lets SPOOLROOM put spools into its
            slots as the printer reads them.
          </p>
        </div>
      </div>
      {q.linkedPrinterId === null ? (
        <fieldset className="flex flex-col gap-1" aria-labelledby={groupId}>
          <legend id={groupId} className="label">
            Which printer is this?
          </legend>
          {linkable.map((p) => (
            <label key={p.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-1 hover:bg-hover">
              <input type="radio" name={`setup-${q.promptId}`} value={p.id} checked={choice === String(p.id)} onChange={() => setChoice(String(p.id))} className="size-4 accent-[var(--hotend)]" />
              <span className="text-sm text-fg">
                {p.name} <span className="text-fg-muted">· {p.model}</span>
                {p.recommended ? <span className="ml-1 text-xs font-medium text-success">Likely this one</span> : null}
              </span>
            </label>
          ))}
          <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-1 hover:bg-hover">
            <input type="radio" name={`setup-${q.promptId}`} value="new" checked={choice === "new"} onChange={() => setChoice("new")} className="size-4 accent-[var(--hotend)]" />
            <span className="text-sm text-fg">Add it as a new printer</span>
          </label>
          {choice === "new" ? (
            <Field label="Name" className="mt-1 pl-7">
              <Input value={newName} maxLength={80} onChange={(e) => setNewName(e.target.value)} autoComplete="off" />
            </Field>
          ) : null}
        </fieldset>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          size="sm"
          disabled={pending || (choice === "new" && newName.trim() === "")}
          onClick={() =>
            run(() =>
              confirmPrinterSetupAction({
                promptId: q.promptId,
                printerId: q.linkedPrinterId ?? (choice === "new" ? null : Number(choice)),
                name: newName,
              }),
            )
          }
        >
          {pending ? "Setting up…" : q.linkedPrinterId !== null ? "Add the units" : "Set up"}
        </Button>
        <NotNow promptId={q.promptId} disabled={pending} />
      </div>
      {error ? <FormMessage state={error} /> : null}
    </QuestionCard>
  );
}

// ---------------------------------------------------------------------------
// RFID claim: "Is this your S-0042?"
// ---------------------------------------------------------------------------

function identityLine(q: { type: string | null; subBrands: string | null; colorCode: string | null; weightG?: number | null }): string {
  return [trayMaterial(q), q.colorCode ? `code ${q.colorCode}` : null, q.weightG ? formatGrams(q.weightG) : null].filter(Boolean).join(" · ");
}

/** An unknown RFID spool was read: one tap links it to the best candidate; or pick another / add it as new. */
export function ClaimQuestion({ q }: { q: ClaimPromptView }) {
  const { run, pending, error } = useActionRunner();
  const [sheetOpen, setSheetOpen] = useState(false);
  const top = q.candidates[0] ?? null;
  const single = !top && q.catalog.length === 1 ? q.catalog[0] : null;

  return (
    <QuestionCard testId={`claim-${q.promptId}`}>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-semibold text-fg">
          {top ? `Is this your ${top.spool.code}?` : "New RFID spool in the AMS"}
          <span className="font-normal text-fg-muted">
            {" "}
            · {q.printerName} · {q.slotLabel}
          </span>
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="text-xs text-fg-muted">The AMS read</span>
          <Swatch name={q.colorName ?? "AMS color"} hex={q.hex} size="md" layout="inline" />
          <span className="text-sm text-fg-2">{identityLine(q)}</span>
        </div>
        {top ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="text-xs text-fg-muted">Your spool</span>
            <Swatch name={top.spool.colorName} hex={top.spool.swatchHex} size="md" layout="inline" />
            <span className="text-sm text-fg-2">
              <span className="mono">{top.spool.code}</span> · {top.spool.productLabel} · {formatGrams(top.spool.remainingG)}
            </span>
            <span className="text-xs font-medium text-success">{top.reason}</span>
          </div>
        ) : null}
        {q.archivedSpool ? (
          <p className="text-sm text-fg-2">
            This tag belongs to{" "}
            <Link href={`/inventory/${q.archivedSpool.code}`} className="link mono">
              {q.archivedSpool.code}
            </Link>
            , which is archived. Restore it there to link it again, or pick another spool: the tag then moves to that spool.
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {top ? (
          <Button variant="primary" size="sm" disabled={pending} onClick={() => run(() => confirmClaimAction({ promptId: q.promptId, spoolId: top.spool.id }))}>
            <Check className="size-4" aria-hidden="true" />
            {pending ? "Linking…" : `Yes, it's ${top.spool.code}`}
          </Button>
        ) : single ? (
          <Button
            variant="primary"
            size="sm"
            disabled={pending}
            onClick={() => run(() => claimNewSpoolAction({ promptId: q.promptId, catalogItemId: single.catalogItemId }))}
          >
            {pending ? "Adding…" : `Add it: ${single.colorName}`}
          </Button>
        ) : null}
        <Button variant="secondary" size="sm" disabled={pending} onClick={() => setSheetOpen(true)}>
          {top || single ? "Something else" : "Choose the spool"}
        </Button>
        <NotNow promptId={q.promptId} disabled={pending} />
      </div>
      {error ? <FormMessage state={error} /> : null}
      <ClaimSheet q={q} open={sheetOpen} onOpenChange={setSheetOpen} />
    </QuestionCard>
  );
}

function ClaimSheet({ q, open, onOpenChange }: { q: ClaimPromptView; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { run, pending, error } = useActionRunner();
  const [catalogOpen, setCatalogOpen] = useState(false);
  const close = () => onOpenChange(false);

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={onOpenChange}
        title={`Which spool is in ${q.slotLabel}?`}
        description={`${q.printerName} read an RFID spool: ${identityLine(q) || "Bambu filament"}. The spool you pick is linked to its tag.`}
      >
        <div className="flex flex-col gap-4">
          {error ? <FormMessage state={error} /> : null}
          <section aria-labelledby={`claim-cands-${q.promptId}`}>
            <h3 id={`claim-cands-${q.promptId}`} className="label">
              Your spools that match
            </h3>
            {q.candidates.length === 0 ? (
              <p className="muted text-sm">None of your unlinked spools has this filament and color.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {q.candidates.map((c) => (
                  <li key={c.spool.id}>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => run(() => confirmClaimAction({ promptId: q.promptId, spoolId: c.spool.id }), close)}
                      className="flex min-h-14 w-full items-center gap-3 rounded-md px-1 py-2.5 text-left hover:bg-hover active:bg-press disabled:opacity-60"
                    >
                      <Swatch name={c.spool.colorName} hex={c.spool.swatchHex} size="md" className="w-36 shrink-0 sm:w-44" />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate text-sm text-fg">{c.spool.productLabel}</span>
                        <span className="flex flex-wrap gap-x-2 text-xs text-fg-muted">
                          <span className="mono">{c.spool.code}</span>
                          <span className="tabular">{formatGrams(c.spool.remainingG)}</span>
                          {c.locationLabel ? <span className="truncate">{c.locationLabel}</span> : null}
                        </span>
                        <span className="text-xs font-medium text-success">{c.reason}</span>
                      </span>
                      <StatusPill status={c.spool.status} className="shrink-0" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby={`claim-new-${q.promptId}`}>
            <h3 id={`claim-new-${q.promptId}`} className="label">
              Or add it as a new spool
            </h3>
            {q.catalog.length > 0 ? (
              <ul className="flex flex-col divide-y divide-line">
                {q.catalog.map((c) => (
                  <li key={c.catalogItemId}>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => run(() => claimNewSpoolAction({ promptId: q.promptId, catalogItemId: c.catalogItemId }), close)}
                      className="flex min-h-14 w-full items-center gap-3 rounded-md px-1 py-2.5 text-left hover:bg-hover active:bg-press disabled:opacity-60"
                    >
                      <Swatch name={c.colorName} hex={c.hex} size="md" className="w-36 shrink-0 sm:w-44" />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate text-sm text-fg">{c.label}</span>
                        <span className="text-xs text-fg-muted">
                          {c.makerCode ? <span className="mono">{c.makerCode} · </span> : null}
                          New spool{c.netWeightG ? `, ${formatGrams(c.netWeightG)}` : ""}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <Button variant="secondary" className="mt-2" disabled={pending} onClick={() => {
                onOpenChange(false);
                setCatalogOpen(true);
              }}>
              <Library className="size-4" aria-hidden="true" />
              Find it in the catalog
            </Button>
          </section>
        </div>
      </Sheet>
      <CatalogPickerSheet
        open={catalogOpen}
        onOpenChange={setCatalogOpen}
        title="Add the RFID spool"
        description="Pick its brand, line and color. SPOOLROOM adds it at what the AMS reads is left, linked to the tag."
        initialBrandName="Bambu Lab"
        onPicked={({ productId }) =>
          run(
            () => claimNewSpoolAction({ promptId: q.promptId, productId }),
            () => setCatalogOpen(false),
          )
        }
      />
      {error && !open ? <FormMessage state={error} /> : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Third-party slot: "This slot holds ..."
// ---------------------------------------------------------------------------

/** A spool without RFID was read in a slot: which spool is it? */
export function AssignQuestion({ q }: { q: AssignPromptView }) {
  const { run, pending, error } = useActionRunner();
  const openSlot = useOpenSlotSheet();
  const prev = q.previousSpool;
  return (
    <QuestionCard testId={`assign-${q.promptId}`}>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-semibold text-fg">
          Which spool is in {q.slotLabel}?<span className="font-normal text-fg-muted"> · {q.printerName}</span>
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="text-xs text-fg-muted">The AMS reports</span>
          <Swatch name="AMS color" hex={q.hex} size="md" layout="inline" />
          {q.type ? <span className="text-sm text-fg-2">{q.type}</span> : null}
          <span className="text-xs text-fg-muted">No RFID tag</span>
        </div>
        {prev ? (
          <p className="text-sm text-fg-2">
            Before, this slot held <span className="mono">{prev.code}</span> ({prev.colorName}).
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {prev && q.locationId !== null ? (
          <Button
            variant="primary"
            size="sm"
            disabled={pending}
            onClick={() => run(() => assignSlotAction({ locationId: q.locationId!, spoolId: prev.id }))}
          >
            <Check className="size-4" aria-hidden="true" />
            {pending ? "Saving…" : `Still ${prev.code}`}
          </Button>
        ) : null}
        {q.locationId !== null ? (
          <Button
            variant={prev ? "secondary" : "primary"}
            size="sm"
            disabled={pending}
            onClick={() =>
              openSlot({
                locationId: q.locationId!,
                title: `${q.printerName} · ${q.slotLabel}`,
                type: q.type,
                hex: q.hex,
                colorName: null,
                rfid: false,
                current: null,
              })
            }
          >
            <Search className="size-4" aria-hidden="true" />
            Choose the spool
          </Button>
        ) : null}
        <NotNow promptId={q.promptId} disabled={pending} />
      </div>
      {error ? <FormMessage state={error} /> : null}
    </QuestionCard>
  );
}

// ---------------------------------------------------------------------------
// Print review
// ---------------------------------------------------------------------------

const RESULT_LABEL: Record<string, string> = { FINISH: "Finished", FAILED: "Failed or cancelled", UNKNOWN: "Ended while SPOOLROOM wasn't listening" };

/** A print SPOOLROOM couldn't book on its own: book the unbooked slots, look it up again, or dismiss. */
export function ReviewQuestion({ job, options, now }: { job: PrintJobView; options: readonly SpoolOption[]; now: number }) {
  const { run, pending, error } = useActionRunner();
  const [picking, setPicking] = useState<PrintJobView["usage"][number] | null>(null);

  return (
    <QuestionCard testId={`review-${job.jobId}`}>
      <div className="flex flex-col gap-1">
        <p className="text-sm font-semibold text-fg">
          Check print &ldquo;{job.name}&rdquo;<PrintEnglish english={job.nameEnglish} className="font-normal" /><span className="font-normal text-fg-muted"> · {job.printerName}</span>
        </p>
        <p className="muted text-xs">
          {job.result ? RESULT_LABEL[job.result] : "Ended"}
          {job.result === "FAILED" && job.lastPercent !== null ? ` at ${job.lastPercent}%` : ""} · {formatClock(job.endedAt ?? job.startedAt, now)}
          {job.cloudWeightG !== null ? ` · slicer estimate ${formatGrams(job.cloudWeightG)}` : ""}
        </p>
        {job.reviewReason ? <p className="text-sm leading-relaxed text-fg-2">{job.reviewReason}</p> : null}
      </div>
      {job.usage.length > 0 ? (
        <ul className="flex flex-col divide-y divide-line">
          {job.usage.map((u) => (
            <li key={`${u.unit}:${u.tray}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm text-fg">
                  {u.slotLabel} · <span className="tabular">{formatGrams(u.grams)}</span>
                  {u.factor < 1 ? <span className="text-fg-muted"> (estimate, {Math.round(u.factor * 100)}%)</span> : null}
                  {u.filamentType ? <span className="text-fg-muted"> · {u.filamentType}</span> : null}
                </span>
                {u.spool ? <Swatch name={`${u.spool.code} ${u.spool.colorName}`} hex={u.spool.swatchHex} size="xs" layout="inline" /> : null}
                {u.reason ? <span className="text-xs text-fg-muted">{u.reason}</span> : null}
              </span>
              {u.status === "unbooked" ? (
                <Button size="sm" variant="secondary" disabled={pending} onClick={() => setPicking(u)}>
                  Pick the spool
                </Button>
              ) : (
                <Pill tone={u.status === "booked" ? "green" : "zinc"}>{u.status === "booked" ? "Booked" : "Skipped"}</Pill>
              )}
            </li>
          ))}
        </ul>
      ) : job.slotsUsed.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p className="label">{job.slotsUsedFrom === "timeline" ? "It printed from" : "Loaded when it started"}</p>
          <ul className="flex flex-col divide-y divide-line">
            {job.slotsUsed.map((s) => (
              <li key={s.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm text-fg">{s.slotLabel}</span>
                  {s.spool ? (
                    <Swatch name={`${s.spool.code} ${s.spool.colorName}`} hex={s.spool.swatchHex} size="xs" layout="inline" />
                  ) : (
                    <span className="text-xs text-fg-muted">No spool on record</span>
                  )}
                </span>
                {s.spool ? (
                  <Link href={`/inventory/${s.spool.code}`} className="link inline-flex min-h-11 items-center text-sm lg:min-h-0">
                    Weigh it
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {job.canLookup ? (
          <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(() => lookupPrintAgainAction({ jobId: job.jobId }))}>
            {pending ? "Looking…" : "Look it up again"}
          </Button>
        ) : null}
        <ConfirmButton
          size="sm"
          variant="ghost"
          disabled={pending}
          confirmLabel="Tap again: book nothing more"
          onConfirm={() => run(() => dismissPrintJobAction({ jobId: job.jobId }))}
        >
          {job.usage.some((u) => u.status === "booked") ? "Dismiss, book nothing more" : "Dismiss, book nothing"}
        </ConfirmButton>
      </div>
      {error ? <FormMessage state={error} /> : null}
      <SpoolPickerSheet
        open={picking !== null}
        onOpenChange={(o) => {
          if (!o) setPicking(null);
        }}
        title={picking ? `Which spool printed from ${picking.slotLabel}?` : "Pick the spool"}
        description={picking ? `${formatGrams(picking.grams)} of ${picking.filamentType ?? "filament"} for "${job.name}" go to the spool you pick.` : undefined}
        options={options}
        rankBy={{ type: picking?.filamentType ?? null, hex: null, locationId: null }}
        onPick={(spoolId) => bookUnbookedSlotAction({ jobId: job.jobId, unit: picking!.unit, tray: picking!.tray, spoolId })}
      />
    </QuestionCard>
  );
}
