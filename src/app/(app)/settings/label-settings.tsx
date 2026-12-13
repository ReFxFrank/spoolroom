"use client";

import { Minus, Plus, Printer, Ruler, Tags } from "lucide-react";
import Link from "next/link";
import { useActionState, useState } from "react";
import { fieldError, INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { Field, Select, useFieldControlProps } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  alignmentTestUrl,
  openAlignmentTest,
  prepareAlignmentTest,
  type OpenPdfResult,
  type PreparedPdf,
} from "@/lib/labels/client";
import {
  getLabelTemplate,
  LABEL_NUDGE_LIMIT_MM,
  LABEL_NUDGE_STEP_MM,
  LABEL_TEMPLATES,
  type NudgeMm,
} from "@/lib/labels/templates";
import { usePreparedPdf, useStandaloneIos } from "../labels/_components/pdf-hooks";
import { PdfOutcomeNotice, type PdfOutcome } from "../labels/_components/pdf-outcome";
import { formatNudge, parseNudgeText, stepNudge } from "../labels/labels-logic";
import { resetLabelNextCellAction, saveLabelSettings } from "./actions";

export interface LabelSettingsProps {
  templateId: string;
  nudge: NudgeMm;
  nextCell: { templateId: string; index: number } | null;
}

/**
 * Settings > Labels: the usual sheet, the printer calibration nudge with an alignment test page
 * (printed with the values on screen, before saving), and the remembered next free label.
 */
export function LabelSettings({ templateId, nudge, nextCell }: LabelSettingsProps) {
  const [state, formAction] = useActionState(saveLabelSettings, INITIAL_ACTION_STATE);
  const [template, setTemplate] = useState(templateId);
  const [x, setX] = useState(nudge.x);
  const [y, setY] = useState(nudge.y);
  const [outcome, setOutcome] = useState<PdfOutcome>(null);
  const ios = useStandaloneIos();

  const test = { template, nudge: { x, y } };
  const testUrl = alignmentTestUrl(test);
  const prep = usePreparedPdf(ios ? { url: testUrl, run: (signal) => prepareAlignmentTest(test, { signal }) } : null);

  function handleResult(result: OpenPdfResult) {
    if (result.status === "needs-tap") setOutcome({ status: "needs-tap", prepared: result.prepared });
    else if (result.status === "blocked") setOutcome({ status: "blocked", url: result.url });
    else if (result.status === "unsupported") setOutcome({ status: "unsupported" });
    else if (result.status === "error") setOutcome({ status: "error", error: result.error });
    else setOutcome(null);
  }

  // Desktop: window.open runs before any await, straight from the tap.
  function printTest() {
    setOutcome(null);
    void openAlignmentTest(test, ios ? { prepared: prep.prepared, share: true } : { share: false }).then(handleResult);
  }

  function shareAgain(prepared: PreparedPdf) {
    void openAlignmentTest(test, { prepared, share: true }).then(handleResult);
  }

  const dirty = template !== templateId || x !== nudge.x || y !== nudge.y;
  const t = getLabelTemplate(template);

  return (
    <div className="flex flex-col gap-6">
      <form action={formAction} className="flex flex-col gap-4">
        <Field label="Usual label sheet" hint={t.description} error={fieldError(state, "label_template")}>
          <Select
            name="label_template"
            value={template}
            onChange={(e) => {
              setTemplate(e.target.value);
              setOutcome(null);
            }}
          >
            {LABEL_TEMPLATES.map((tpl) => (
              <option key={tpl.id} value={tpl.id}>
                {tpl.name}
                {tpl.qrCapable ? "" : " (no QR)"}
              </option>
            ))}
          </Select>
        </Field>

        <fieldset className="flex flex-col gap-3">
          <legend className="label mb-1">Printer calibration</legend>
          <p className="-mt-1 text-sm text-fg-2">
            Moves everything on the sheet, for printers that feed a little off. Steps of {LABEL_NUDGE_STEP_MM} mm, up
            to {LABEL_NUDGE_LIMIT_MM} mm either way.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <NudgeControl
              label="Left / right (X)"
              hint="Millimetres. + moves the print right."
              name="label_nudge_x"
              value={x}
              onChange={(v) => {
                setX(v);
                setOutcome(null);
              }}
              error={fieldError(state, "label_nudge_mm") ?? fieldError(state, "label_nudge_mm.x")}
            />
            <NudgeControl
              label="Up / down (Y)"
              hint="Millimetres. + moves the print down."
              name="label_nudge_y"
              value={y}
              onChange={(v) => {
                setY(v);
                setOutcome(null);
              }}
              error={fieldError(state, "label_nudge_mm.y")}
            />
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton pendingLabel="Saving…">
            Save
          </SubmitButton>
          <FormMessage state={state} />
        </div>
      </form>

      <div className="surface-raised flex flex-col gap-3 p-3">
        <p className="flex items-center gap-2 text-sm font-medium text-fg">
          <Ruler className="size-4 text-fg-muted" aria-hidden="true" />
          Check the alignment
        </p>
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-fg-2">
          <li>Print the test page on plain paper. In the print dialog pick Actual size or 100%, not Fit to page.</li>
          <li>
            Measure the 100 mm ruler. If it isn&rsquo;t exactly 100 mm the scale is off: fix that in the print dialog,
            not here.
          </li>
          <li>
            Lay the printout on a blank label sheet and hold both up to a window. If the crosshairs sit left of the
            label centers, raise X; if they sit high, raise Y.
          </li>
          <li>Print the test again with the new values (no need to save first). Save once the crosshairs are centered.</li>
        </ol>
        <PdfOutcomeNotice outcome={outcome} noun="test page" onShare={shareAgain} onLinkOpened={() => setOutcome(null)} />
        {ios && prep.error ? (
          <p role="alert" className="notice-error">
            {prep.error}
          </p>
        ) : null}
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Button onClick={printTest} disabled={ios && !prep.prepared} data-testid="print-alignment-test">
            <Printer className="size-4" aria-hidden="true" />
            {ios && prep.preparing ? "Preparing test page…" : "Print alignment test page"}
          </Button>
          {ios && prep.error ? <Button onClick={prep.retry}>Try again</Button> : null}
        </div>
        <p className="text-xs text-fg-muted">
          Test page for {t.sku} with X {formatNudge(x)} and Y {formatNudge(y)}
          {dirty ? " (not saved yet)" : ""}.
        </p>
      </div>

      <NextCell nextCell={nextCell} />

      <Link href="/labels" className={buttonVariants({ variant: "secondary" })}>
        <Tags className="size-4" aria-hidden="true" />
        Print labels
      </Link>
    </div>
  );
}

function NudgeControl({
  label,
  hint,
  name,
  value,
  onChange,
  error,
}: {
  label: string;
  hint: string;
  name: string;
  value: number;
  onChange: (v: number) => void;
  error?: string;
}) {
  return (
    <Field label={label} hint={hint} error={error}>
      <NudgeInput label={label} name={name} value={value} onChange={onChange} />
    </Field>
  );
}

/** − / + around a typeable mm value (inside a Field, which labels it). */
function NudgeInput({
  label,
  name,
  value,
  onChange,
}: {
  label: string;
  name: string;
  value: number;
  onChange: (v: number) => void;
}) {
  const a11y = useFieldControlProps({});
  // While typing, show the raw text; null means "show the value".
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? String(value);

  function commit() {
    if (draft === null) return;
    const parsed = parseNudgeText(draft);
    onChange(parsed ?? value);
    setDraft(null);
  }

  return (
      <div className="stepper">
        <button
          type="button"
          className="stepper-button"
          aria-label={`${label}: ${LABEL_NUDGE_STEP_MM} mm less`}
          onClick={() => {
            setDraft(null);
            onChange(stepNudge(value, -LABEL_NUDGE_STEP_MM));
          }}
          disabled={value <= -LABEL_NUDGE_LIMIT_MM}
        >
          <Minus className="size-[1.125rem]" aria-hidden="true" />
        </button>
        <input
          {...a11y}
          name={name}
          inputMode="decimal"
          autoComplete="off"
          className="stepper-input tabular"
          value={shown}
          onChange={(e) => {
            setDraft(e.target.value);
            const parsed = parseNudgeText(e.target.value);
            if (parsed !== null) onChange(parsed);
          }}
          onBlur={commit}
        />
        <button
          type="button"
          className="stepper-button"
          aria-label={`${label}: ${LABEL_NUDGE_STEP_MM} mm more`}
          onClick={() => {
            setDraft(null);
            onChange(stepNudge(value, LABEL_NUDGE_STEP_MM));
          }}
          disabled={value >= LABEL_NUDGE_LIMIT_MM}
        >
          <Plus className="size-[1.125rem]" aria-hidden="true" />
        </button>
      </div>
  );
}

function NextCell({ nextCell }: { nextCell: LabelSettingsProps["nextCell"] }) {
  const [state, formAction] = useActionState(resetLabelNextCellAction, INITIAL_ACTION_STATE);
  if (!nextCell) {
    return (
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium text-fg">Partly used sheet</p>
        <p className="text-sm text-fg-2">None. The next print starts at label #1 on a new sheet.</p>
        {state.ok ? <FormMessage state={state} /> : null}
      </div>
    );
  }
  const t = getLabelTemplate(nextCell.templateId);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <p className="text-sm font-medium text-fg">Partly used sheet</p>
      <p className="text-sm text-fg-2" data-testid="label-next-cell">
        The next {t.sku} print starts at label #{nextCell.index + 1}. Threw that sheet away? Start over on a new one.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton variant="secondary" pendingLabel="Resetting…">
          Start a new sheet
        </SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
