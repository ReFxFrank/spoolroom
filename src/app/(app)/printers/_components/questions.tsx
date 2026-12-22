"use client";

import Link from "next/link";
import { useId, useState, type ReactNode } from "react";
import { CatalogPickerSheet } from "@/components/catalog-picker/catalog-picker-sheet";
import { Field, Input } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import type { FilamentSpec } from "@/components/pictures/drawn";
import { ItemPicture } from "@/components/pictures/item-picture";
import { PrintEnglish } from "@/components/print-english";
import { formatClock, trayMaterial, type SpoolOption } from "@/components/printer-sync/printer-sync-logic";
import { SwatchHex } from "@/components/swatch";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Sheet } from "@/components/ui/sheet";
import { Pill, StatusPill } from "@/components/ui/status-pill";
import { formatGrams } from "@/lib/format";
import type { AssignPromptView, ClaimPromptView, PrintJobView, SetupPromptView } from "@/lib/printer-sync/view";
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
import { PickRow } from "./pick-row";
import { useOpenSlotSheet } from "./slot-sheet";
import { chipDrawing, trayDrawing, withoutColor } from "./spool-look";
import { SpoolPickerSheet } from "./spool-picker-sheet";
import { useActionRunner } from "./use-action-runner";

/**
 * The open questions on the Printers screen: each a row with the picture of what it is about and its
 * choices right there. `lead`: the first one, whose main choice is the screen's one ink button.
 */
type Lead = { lead?: boolean };

function Question({ testId, title, sub, children, choices, error }: { testId: string; title: ReactNode; sub: ReactNode; children?: ReactNode; choices: ReactNode; error?: ReactNode }) {
  return (
    <li className="printers-question" data-testid={testId}>
      <div className="min-w-0">
        <p className="row-title">{title}</p>
        <p className="row-sub">{sub}</p>
      </div>
      {children}
      <div className="printers-choices">{choices}</div>
      {error}
    </li>
  );
}

function NotNow({ promptId, disabled }: { promptId: number; disabled?: boolean }) {
  const { run, pending, error } = useActionRunner();
  return (
    <>
      <Button variant="ghost" size="sm" className="px-1 lg:px-3" disabled={disabled || pending} onClick={() => run(() => dismissPromptAction({ promptId }))}>
        {pending ? "Working…" : "Not now"}
      </Button>
      {error ? <FormMessage state={error} className="basis-full" /> : null}
    </>
  );
}

const SidePicture = ({ drawing }: { drawing: FilamentSpec }) => <ItemPicture picture={null} drawing={drawing} alt="" size="md" decorative />;

// ---------------------------------------------------------------------------
// Printer setup ("ask once")
// ---------------------------------------------------------------------------

/** A printer reported AMS units SPOOLROOM doesn't have: link it to a printer it knows or add it. */
export function SetupQuestion({ q, lead }: { q: SetupPromptView } & Lead) {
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
    <Question
      testId={`setup-${q.serial}`}
      title={q.linkedPrinterId !== null ? `${name} reports new AMS units` : `Set up ${name}`}
      sub={`${q.productName && q.productName !== name ? `${q.productName}. ` : ""}It reports ${units.join(", ")}. Setting it up lets SPOOLROOM put spools into its slots as the printer reads them.`}
      choices={
        <>
          <Button
            variant={lead ? "primary" : "secondary"}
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
        </>
      }
      error={error ? <FormMessage state={error} /> : null}
    >
      {q.linkedPrinterId === null ? (
        <fieldset className="max-w-md" aria-labelledby={groupId}>
          <legend id={groupId} className="label mb-0">
            Which printer is this?
          </legend>
          {linkable.map((p) => (
            <label key={p.id} className="printers-radio">
              <input type="radio" name={`setup-${q.promptId}`} value={p.id} checked={choice === String(p.id)} onChange={() => setChoice(String(p.id))} />
              <span>
                {p.name} <span className="printers-aside">{[p.model === p.name ? null : p.model, p.recommended ? "likely this one" : null].filter(Boolean).join(", ")}</span>
              </span>
            </label>
          ))}
          <label className="printers-radio">
            <input type="radio" name={`setup-${q.promptId}`} value="new" checked={choice === "new"} onChange={() => setChoice("new")} />
            <span>Add it as a new printer</span>
          </label>
          {choice === "new" ? (
            <Field label="Name" className="mt-1">
              <Input value={newName} maxLength={80} onChange={(e) => setNewName(e.target.value)} autoComplete="off" />
            </Field>
          ) : null}
        </fieldset>
      ) : null}
    </Question>
  );
}

// ---------------------------------------------------------------------------
// RFID claim: "Is this your S-0042?"
// ---------------------------------------------------------------------------

function identityLine(q: { type: string | null; subBrands: string | null; colorCode: string | null; weightG?: number | null }): string {
  return [trayMaterial(q), q.colorCode ? `code ${q.colorCode}` : null, q.weightG ? formatGrams(q.weightG) : null].filter(Boolean).join(", ");
}

/** One side of the comparison: the spool the AMS read, or the one it may be. */
function Side({ heading, picture, name, hex, children }: { heading: string; picture: ReactNode; name: string; hex: string | readonly string[] | null; children: ReactNode }) {
  return (
    <div className="printers-side">
      {picture}
      <div className="min-w-0">
        <p className="caption">{heading}</p>
        <p className="row-title">{name}</p>
        <SwatchHex name={name} hex={hex} />
        <p className="row-sub">{children}</p>
      </div>
    </div>
  );
}

/** An unknown RFID spool was read: one tap links it to the best candidate; or pick another / add it as new. */
export function ClaimQuestion({ q, lead }: { q: ClaimPromptView } & Lead) {
  const { run, pending, error } = useActionRunner();
  const [sheetOpen, setSheetOpen] = useState(false);
  const top = q.candidates[0] ?? null;
  const single = !top && q.catalog.length === 1 ? q.catalog[0] : null;
  const main = lead ? "primary" : "secondary";

  return (
    <Question
      testId={`claim-${q.promptId}`}
      title={top ? `Is this your ${top.spool.code}?` : "New RFID spool in the AMS"}
      sub={`${q.printerName}, ${q.slotLabel}`}
      choices={
        <>
          {top ? (
            <Button variant={main} size="sm" disabled={pending} onClick={() => run(() => confirmClaimAction({ promptId: q.promptId, spoolId: top.spool.id }))}>
              {pending ? "Linking…" : `Yes, it's ${top.spool.code}`}
            </Button>
          ) : single ? (
            <Button variant={main} size="sm" disabled={pending} onClick={() => run(() => claimNewSpoolAction({ promptId: q.promptId, catalogItemId: single.catalogItemId }))}>
              {pending ? "Adding…" : `Add it: ${single.colorName}`}
            </Button>
          ) : null}
          <Button variant={top || single ? "secondary" : main} size="sm" disabled={pending} onClick={() => setSheetOpen(true)}>
            {top || single ? "Something else" : "Choose the spool"}
          </Button>
          <NotNow promptId={q.promptId} disabled={pending} />
        </>
      }
      error={error ? <FormMessage state={error} /> : null}
    >
      <div className="printers-sides">
        <Side heading="The AMS read" picture={<SidePicture drawing={trayDrawing(q.hex, q.remainPct)} />} name={q.colorName ?? "AMS color"} hex={q.hex}>
          {identityLine(q)}
        </Side>
        {top ? (
          <Side heading="Your spool" picture={<SidePicture drawing={chipDrawing(top.spool)} />} name={top.spool.colorName} hex={top.spool.swatchHex}>
            {top.spool.code}, {withoutColor(top.spool.productLabel, top.spool.colorName)}, {formatGrams(top.spool.remainingG)}. {top.reason}
          </Side>
        ) : null}
      </div>
      {q.archivedSpool ? (
        <p className="caption max-w-xl">
          This tag belongs to{" "}
          <Link href={`/inventory/${q.archivedSpool.code}`} className="link">
            {q.archivedSpool.code}
          </Link>
          , which is archived. Restore it there to link it again, or pick another spool: the tag then moves to that spool.
        </p>
      ) : null}
      <ClaimSheet q={q} open={sheetOpen} onOpenChange={setSheetOpen} />
    </Question>
  );
}

function ClaimSheet({ q, open, onOpenChange }: { q: ClaimPromptView; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { run, pending, error } = useActionRunner();
  const [catalogOpen, setCatalogOpen] = useState(false);
  const id = useId();
  const close = () => onOpenChange(false);

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={onOpenChange}
        title={`Which spool is in ${q.slotLabel}?`}
        description={`${q.printerName} read an RFID spool: ${identityLine(q) || "Bambu filament"}. The spool you pick is linked to its tag.`}
      >
        <div className="flex flex-col gap-6">
          {error ? <FormMessage state={error} /> : null}
          <section aria-labelledby={`${id}-yours`}>
            <h3 id={`${id}-yours`} className="section-title mb-2">
              Your spools that match
            </h3>
            {q.candidates.length === 0 ? (
              <p className="caption">None of your unlinked spools has this filament and color.</p>
            ) : (
              <ul className="rows">
                {q.candidates.map((c) => (
                  <PickRow
                    key={c.spool.id}
                    name={c.spool.colorName}
                    code={c.spool.code}
                    hex={c.spool.swatchHex}
                    drawing={chipDrawing(c.spool)}
                    product={withoutColor(c.spool.productLabel, c.spool.colorName)}
                    note={[c.locationLabel, c.reason].filter(Boolean).join(". ")}
                    value={formatGrams(c.spool.remainingG)}
                    valueSub={<StatusPill status={c.spool.status} />}
                    disabled={pending}
                    onPick={() => run(() => confirmClaimAction({ promptId: q.promptId, spoolId: c.spool.id }), close)}
                  />
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby={`${id}-new`}>
            <h3 id={`${id}-new`} className="section-title mb-2">
              Or add it as a new spool
            </h3>
            {q.catalog.length > 0 ? (
              <ul className="rows">
                {q.catalog.map((c) => (
                  <PickRow
                    key={c.catalogItemId}
                    name={c.colorName}
                    code={c.makerCode}
                    hex={c.hex}
                    drawing={trayDrawing(c.hex)}
                    product={c.label}
                    value={c.netWeightG ? formatGrams(c.netWeightG) : "New"}
                    valueSub={c.netWeightG ? "New spool" : "spool"}
                    disabled={pending}
                    onPick={() => run(() => claimNewSpoolAction({ promptId: q.promptId, catalogItemId: c.catalogItemId }), close)}
                  />
                ))}
              </ul>
            ) : null}
            <Button
              className="mt-3"
              disabled={pending}
              onClick={() => {
                onOpenChange(false);
                setCatalogOpen(true);
              }}
            >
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
export function AssignQuestion({ q, lead }: { q: AssignPromptView } & Lead) {
  const { run, pending, error } = useActionRunner();
  const openSlot = useOpenSlotSheet();
  const prev = q.previousSpool;
  const main = lead ? "primary" : "secondary";
  return (
    <Question
      testId={`assign-${q.promptId}`}
      title={`Which spool is in ${q.slotLabel}?`}
      sub={q.printerName}
      choices={
        <>
          {prev && q.locationId !== null ? (
            <Button variant={main} size="sm" disabled={pending} onClick={() => run(() => assignSlotAction({ locationId: q.locationId!, spoolId: prev.id }))}>
              {pending ? "Saving…" : `Still ${prev.code}`}
            </Button>
          ) : null}
          {q.locationId !== null ? (
            <Button variant={prev ? "secondary" : main} size="sm" disabled={pending} onClick={() => openSlot(q.locationId!)}>
              Choose the spool
            </Button>
          ) : null}
          <NotNow promptId={q.promptId} disabled={pending} />
        </>
      }
      error={error ? <FormMessage state={error} /> : null}
    >
      <div className="printers-sides">
        <Side heading="The AMS reports" picture={<SidePicture drawing={trayDrawing(q.hex)} />} name={q.type ?? "Unknown filament"} hex={q.hex}>
          No RFID tag
        </Side>
        {prev ? (
          <Side heading="Before, this slot held" picture={<SidePicture drawing={chipDrawing(prev)} />} name={prev.colorName} hex={prev.swatchHex}>
            {prev.code}, {withoutColor(prev.productLabel, prev.colorName)}, {formatGrams(prev.remainingG)}
          </Side>
        ) : null}
      </div>
    </Question>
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
  const ended = `${job.result ? RESULT_LABEL[job.result] : "Ended"}${job.result === "FAILED" && job.lastPercent !== null ? ` at ${job.lastPercent}%` : ""}`;

  return (
    <Question
      testId={`review-${job.jobId}`}
      title={
        <>
          Check print &ldquo;{job.name}&rdquo;
          <PrintEnglish english={job.nameEnglish} className="font-normal" />
        </>
      }
      sub={[job.printerName, ended, formatClock(job.endedAt ?? job.startedAt, now), job.cloudWeightG !== null ? `slicer estimate ${formatGrams(job.cloudWeightG)}` : null].filter(Boolean).join(", ")}
      choices={
        <>
          {job.canLookup ? (
            <Button size="sm" disabled={pending} onClick={() => run(() => lookupPrintAgainAction({ jobId: job.jobId }))}>
              {pending ? "Looking…" : "Look it up again"}
            </Button>
          ) : null}
          <ConfirmButton size="sm" variant="ghost" disabled={pending} confirmLabel="Tap again: book nothing more" onConfirm={() => run(() => dismissPrintJobAction({ jobId: job.jobId }))}>
            {job.usage.some((u) => u.status === "booked") ? "Dismiss, book nothing more" : "Dismiss, book nothing"}
          </ConfirmButton>
        </>
      }
      error={error ? <FormMessage state={error} /> : null}
    >
      {job.reviewReason ? <p className="max-w-xl text-[0.9375rem] leading-[1.375rem] text-pretty">{job.reviewReason}</p> : null}
      {job.usage.length > 0 ? (
        <ul className="rows">
          {job.usage.map((u) => (
            <li key={`${u.unit}:${u.tray}`} className="row min-h-13 flex-wrap justify-between py-2">
              <span className="row-text basis-48">
                <span className="row-title">
                  {u.slotLabel}, {formatGrams(u.grams)}
                  <span className="printers-aside">
                    {u.filamentType ? ` ${u.filamentType}` : ""}
                    {u.factor < 1 ? `, scaled to ${Math.round(u.factor * 100)}%` : ""}
                  </span>
                </span>
                {u.spool ? <SpoolLine spool={u.spool} /> : null}
                {u.reason ? <span className="row-sub">{u.reason}</span> : null}
              </span>
              {u.status === "unbooked" ? (
                <Button size="sm" disabled={pending} onClick={() => setPicking(u)}>
                  Pick the spool
                </Button>
              ) : (
                <Pill tone={u.status === "booked" ? "neutral" : "outline"}>{u.status === "booked" ? "Booked" : "Skipped"}</Pill>
              )}
            </li>
          ))}
        </ul>
      ) : job.slotsUsed.length > 0 ? (
        <div>
          <p className="label">{job.slotsUsedFrom === "timeline" ? "It printed from" : "Loaded when it started"}</p>
          <ul className="rows">
            {job.slotsUsed.map((s) => (
              <li key={s.key} className="row min-h-13 py-2">
                <span className="row-text">
                  <span className="row-title">{s.slotLabel}</span>
                  {s.spool ? <SpoolLine spool={s.spool} /> : <span className="row-sub">No spool on record</span>}
                </span>
                {s.spool ? (
                  <Link href={`/inventory/${s.spool.code}?do=weigh`} className="link inline-flex min-h-11 items-center text-sm lg:min-h-6">
                    Weigh it
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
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
    </Question>
  );
}

function SpoolLine({ spool }: { spool: { code: string; colorName: string; swatchHex: string | readonly string[] | null } }) {
  return (
    <span className="row-sub printers-hexline">
      <span>
        {spool.code} {spool.colorName}
      </span>{" "}
      <SwatchHex name={spool.colorName} hex={spool.swatchHex} />
    </span>
  );
}
