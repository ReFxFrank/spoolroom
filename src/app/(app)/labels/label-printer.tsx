"use client";

import { Printer, RotateCcw, TriangleAlert } from "lucide-react";
import { useActionState, useMemo, useState } from "react";
import { INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { Field, Select } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { ProductThumb } from "@/components/pictures/product-thumb";
import { Swatch } from "@/components/swatch";
import type { PictureRef } from "@/lib/pictures/types";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Sheet } from "@/components/ui/sheet";
import { StatusPill } from "@/components/ui/status-pill";
import { QuantityStepper } from "@/components/ui/stepper";
import { useToast } from "@/components/ui/toast";
import type { SpoolStatus } from "@/db/schema/inventory";
import {
  labelsPdfUrl,
  openLabelsPdf,
  prepareLabelsPdf,
  type LabelsPdfOptions,
  type OpenPdfResult,
  type PreparedPdf,
} from "@/lib/labels/client";
import { cellsPerSheet, getLabelTemplate, LABEL_TEMPLATES, type LabelTemplateId } from "@/lib/labels/templates";
import { cn } from "@/lib/utils";
import { markLabelsPrintedAction, type MarkPrintedState } from "./actions";
import { usePreparedPdf, useStandaloneIos } from "./_components/pdf-hooks";
import { PdfOutcomeNotice, type PdfOutcome } from "./_components/pdf-outcome";
import { SheetPicker } from "./_components/sheet-picker";
import {
  batchFromPrepared,
  clampStartCell,
  describeStart,
  MAX_LABELS_PER_PRINT,
  nextStartNote,
  printButtonLabel,
  printSummary,
  startCellFor,
  type PrintedBatch,
} from "./labels-logic";

export interface LabelRow {
  spoolId: number;
  code: string;
  /** "Bambu Lab PLA Basic". */
  title: string;
  colorName: string;
  hex: string | null;
  /** The product's picture and what its drawing needs (the swatch still shows). */
  thumb: { storeHex: string | null; colorHexes: string[]; format: "spool" | "refill" | "bulk"; picture: PictureRef | null };
  status: SpoolStatus;
  /** Received date, else added date, formatted. */
  dateLabel: string;
}

export interface LabelPrinterProps {
  rows: LabelRow[];
  defaultTemplateId: LabelTemplateId;
  nextCell: { templateId: string; index: number } | null;
}

/**
 * Print labels: pick spools, the sheet and the first free label, print, then confirm. Desktop and
 * Android open the PDF in a new tab straight from the tap; the iOS home-screen app fetches the PDF
 * ahead of time and hands it to the share sheet on the tap. Nothing is marked printed until the owner
 * says the sheet came out right.
 */
export function LabelPrinter({ rows, defaultTemplateId, nextCell }: LabelPrinterProps) {
  const { toast } = useToast();
  const ios = useStandaloneIos();
  const [selected, setSelected] = useState<boolean[]>(() => rows.map(() => true));
  const [templateId, setTemplateId] = useState<LabelTemplateId>(defaultTemplateId);
  const [start, setStart] = useState(() => startCellFor(nextCell, defaultTemplateId));
  const [outline, setOutline] = useState(false);
  const [outcome, setOutcome] = useState<PdfOutcome>(null);
  const [confirm, setConfirm] = useState<PrintedBatch | null>(null);
  // Bumped each time the confirm sheet opens from closed, so it starts without the last error.
  const [confirmRun, setConfirmRun] = useState(0);

  const template = getLabelTemplate(templateId);
  const perSheet = cellsPerSheet(template);
  const chosen = rows.filter((_, i) => selected[i]);
  const overCap = chosen.length > MAX_LABELS_PER_PRINT;
  const ids = chosen.slice(0, MAX_LABELS_PER_PRINT).map((r) => r.spoolId);
  const count = ids.length;
  const idsKey = ids.join(",");

  const options = useMemo<LabelsPdfOptions>(
    () => ({ ids: idsKey ? idsKey.split(",").map(Number) : [], template: templateId, start, outline }),
    [idsKey, templateId, start, outline],
  );
  const url = count > 0 ? labelsPdfUrl(options) : null;
  const prep = usePreparedPdf(ios && url ? { url, run: (signal) => prepareLabelsPdf(options, { signal }) } : null);

  const requested: PrintedBatch = { spoolIds: ids, templateId, start, count };

  // Any change to what would print drops a stale fallback (its PDF no longer matches).
  function changed() {
    setOutcome(null);
  }

  function pickTemplate(id: string) {
    const t = getLabelTemplate(id);
    setTemplateId(t.id as LabelTemplateId);
    setStart(startCellFor(nextCell, t.id));
    changed();
  }

  function pickStart(index: number) {
    setStart(clampStartCell(template, index));
    changed();
  }

  function toggleRow(i: number) {
    setSelected((list) => list.map((v, j) => (j === i ? !v : v)));
    changed();
  }

  function toggleAll() {
    const all = selected.every(Boolean);
    setSelected(rows.map(() => !all));
    changed();
  }

  function openConfirm(batch: PrintedBatch) {
    if (!confirm) setConfirmRun((n) => n + 1);
    setConfirm(batch);
  }

  function handleResult(result: OpenPdfResult, batch: PrintedBatch) {
    switch (result.status) {
      case "opened":
        setOutcome(null);
        openConfirm(batch);
        break;
      case "shared":
        setOutcome(null);
        openConfirm(batchFromPrepared(result.prepared, batch));
        break;
      case "cancelled":
        setOutcome(null);
        break;
      case "needs-tap":
        setOutcome({ status: "needs-tap", prepared: result.prepared });
        break;
      case "blocked":
        setOutcome({ status: "blocked", url: result.url });
        break;
      case "unsupported":
        setOutcome({ status: "unsupported" });
        break;
      case "error":
        setOutcome({ status: "error", error: result.error });
        break;
    }
  }

  // Desktop: openLabelsPdf calls window.open before its first await, so this must run straight
  // from the tap with nothing awaited first. iOS: share the PDF prepared ahead of time.
  function print() {
    if (count === 0) return;
    const batch = requested;
    const pending = ios ? openLabelsPdf(options, { prepared: prep.prepared, share: true }) : openLabelsPdf(options, { share: false });
    void pending.then((result) => handleResult(result, batch));
  }

  function shareAgain(prepared: PreparedPdf) {
    const batch = requested;
    void openLabelsPdf(options, { prepared, share: true }).then((result) => handleResult(result, batch));
  }

  const printDisabled = count === 0 || (ios && !prep.prepared);
  const printLabel = ios && count > 0 && prep.preparing ? "Preparing labels…" : printButtonLabel(count);
  const allSelected = rows.length > 0 && selected.every(Boolean);
  const someSelected = selected.some(Boolean);

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:gap-5">
      <Card aria-labelledby="labels-spools-title">
        <CardHeader>
          <CardTitle id="labels-spools-title">Spools</CardTitle>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-fg-2 lg:min-h-8">
            <input
              type="checkbox"
              className="size-5 accent-[var(--hotend)]"
              checked={allSelected}
              ref={(el) => {
                if (el) el.indeterminate = someSelected && !allSelected;
              }}
              onChange={toggleAll}
            />
            Select all ({rows.length})
          </label>
        </CardHeader>
        <ul className="-mx-2 flex flex-col" aria-label="Spools to label">
          {rows.map((row, i) => (
            <li key={`${row.spoolId}-${i}`}>
              <label
                className={cn(
                  "flex min-h-14 cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-hover",
                  selected[i] ? "" : "opacity-70",
                )}
              >
                <input
                  type="checkbox"
                  className="size-5 shrink-0 accent-[var(--hotend)]"
                  checked={selected[i] ?? false}
                  onChange={() => toggleRow(i)}
                  aria-label={`${row.code}, ${row.title} ${row.colorName}`}
                />
                <ProductThumb product={row.thumb} picture={row.thumb.picture} size="xs" />
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="mono shrink-0 text-xs text-fg-2">{row.code}</span>
                    <span className="truncate text-sm text-fg-2">{row.title}</span>
                  </span>
                  <Swatch name={row.colorName} hex={row.hex} size="sm" layout="inline" />
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  {row.status !== "sealed" ? <StatusPill status={row.status} /> : null}
                  <span className="text-xs text-fg-muted tabular">{row.dateLabel}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        {overCap ? (
          <p className="mt-3 text-sm text-warning">
            {chosen.length} picked. This print takes the first {MAX_LABELS_PER_PRINT}; print again for the rest.
          </p>
        ) : null}
      </Card>

      <div className="flex flex-col gap-4">
        <Card aria-labelledby="labels-sheet-title">
          <CardTitle id="labels-sheet-title">Label sheet</CardTitle>
          <div className="mt-4 flex flex-col gap-4">
            <Field label="Sheet" hint="Your usual sheet is set in Settings.">
              <Select name="template" value={templateId} onChange={(e) => pickTemplate(e.target.value)}>
                {LABEL_TEMPLATES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.qrCapable ? "" : " (no QR)"}
                  </option>
                ))}
              </Select>
            </Field>
            <p className="-mt-2 text-sm text-fg-2">{template.description}</p>
            {!template.qrCapable ? (
              <p className="flex items-start gap-2 text-sm text-warning" role="note">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>
                  {template.warning ?? "These labels print text only."} Scanning them won&rsquo;t open the spool, so
                  pick a QR sheet for spools you&rsquo;ll scan.
                </span>
              </p>
            ) : null}

            <div className="flex flex-col gap-3">
              <p className="text-sm font-medium text-fg">Where to start</p>
              <p className="-mt-2 text-sm text-fg-2">Using a partly used sheet? Tap its first free label.</p>
              <SheetPicker template={template} start={start} count={count} onPick={pickStart} />
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Start at label #" className="w-auto">
                  <QuantityStepper
                    name="startLabel"
                    min={1}
                    max={perSheet}
                    value={start + 1}
                    onChange={(n) => pickStart(n - 1)}
                  />
                </Field>
                <Button variant="ghost" onClick={() => pickStart(0)} disabled={start === 0}>
                  <RotateCcw className="size-4" aria-hidden="true" />
                  New sheet
                </Button>
              </div>
              <p className="text-sm text-fg-2" aria-live="polite" data-testid="label-start-summary">
                Starts at {describeStart(template, start)}. {printSummary(template, count, start)}
              </p>
            </div>

            <label className="flex min-h-11 cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                className="mt-0.5 size-5 shrink-0 accent-[var(--hotend)]"
                checked={outline}
                onChange={(e) => {
                  setOutline(e.target.checked);
                  changed();
                }}
              />
              <span className="flex flex-col">
                <span className="text-base text-fg lg:text-sm">Draw label outlines</span>
                <span className="text-xs text-fg-muted">A thin box around each label, to check the alignment.</span>
              </span>
            </label>
          </div>
        </Card>

        <div className="sticky-actions flex flex-col gap-2">
          <PdfOutcomeNotice
            outcome={outcome}
            noun="labels"
            onShare={shareAgain}
            onLinkOpened={() => {
              setOutcome(null);
              openConfirm(requested);
            }}
          />
          {ios && prep.error ? (
            <div className="flex flex-col gap-2">
              <p role="alert" className="notice-error">
                {prep.error}
              </p>
              <Button onClick={prep.retry}>Try again</Button>
            </div>
          ) : null}
          <Button variant="primary" size="block" onClick={print} disabled={printDisabled} data-testid="print-labels">
            <Printer className="size-[1.125rem]" aria-hidden="true" />
            {printLabel}
          </Button>
        </div>
      </div>

      <ConfirmPrintedSheet
        key={confirmRun}
        batch={confirm}
        onClose={() => setConfirm(null)}
        onReprint={print}
        onMarked={(message) => {
          toast(message);
          setConfirm(null);
        }}
      />
    </div>
  );
}

/**
 * "Did they print correctly?" Yes marks the spools labeled and remembers the next free cell (one
 * Server Action); Reprint opens the same PDF again and changes nothing.
 */
function ConfirmPrintedSheet({
  batch,
  onClose,
  onReprint,
  onMarked,
}: {
  batch: PrintedBatch | null;
  onClose: () => void;
  onReprint: () => void;
  onMarked: (message: string) => void;
}) {
  const [state, formAction, pending] = useActionState(async (prev: MarkPrintedState, formData: FormData) => {
    const result = await markLabelsPrintedAction(prev, formData);
    if (result.ok) onMarked(result.message ?? "Labels marked printed");
    return result;
  }, INITIAL_ACTION_STATE);

  const template = batch ? getLabelTemplate(batch.templateId) : null;
  const noun = batch?.count === 1 ? "1 label" : `${batch?.count ?? 0} labels`;

  return (
    <Sheet
      open={batch !== null}
      onOpenChange={(open) => (open ? null : onClose())}
      title="Did they print correctly?"
      description={
        batch && template
          ? `${noun} on ${template.sku} sheets from label #${batch.start + 1}. ${nextStartNote(template, batch.count, batch.start)}`
          : undefined
      }
      footer={
        <>
          <Button onClick={onReprint}>
            <Printer className="size-4" aria-hidden="true" />
            Reprint
          </Button>
          <button
            type="submit"
            form="labels-mark-printed"
            disabled={pending}
            className={buttonVariants({ variant: "primary" })}
            data-testid="labels-mark-printed"
          >
            {pending ? "Saving…" : "Yes, mark printed"}
          </button>
        </>
      }
    >
      <form id="labels-mark-printed" action={formAction} className="flex flex-col gap-3 pb-2">
        {batch ? (
          <>
            <input type="hidden" name="spoolIds" value={batch.spoolIds.join(",")} />
            <input type="hidden" name="templateId" value={batch.templateId} />
            <input type="hidden" name="start" value={batch.start} />
            <input type="hidden" name="count" value={batch.count} />
          </>
        ) : null}
        <p className="text-sm text-fg-2">
          Check that each QR code and spool code sits inside its label. If the print is shifted, set the nudge in
          Settings &rsaquo; Labels and reprint. Closing this leaves the spools on the unlabeled list.
        </p>
        {state.ok ? null : <FormMessage state={state} />}
      </form>
    </Sheet>
  );
}
