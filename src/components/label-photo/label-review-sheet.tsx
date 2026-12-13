"use client";

import { Camera, ChevronLeft, CircleAlert, ImageIcon, LoaderCircle, Pencil, Search, Settings, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from "react";
import { CatalogPicker, CatalogPickConfirm, CatalogPickRow } from "@/components/catalog-picker/catalog-picker";
import { catalogSelection, pickTitle, productSelection, type CatalogColorPick } from "@/components/catalog-picker/catalog-picker-logic";
import { Field, Input, NumberInput } from "@/components/forms/field";
import { normalizeHexInput, uppercaseHexDraft } from "@/components/forms/hex";
import { Swatch } from "@/components/swatch";
import { Button, buttonVariants } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented";
import { Sheet } from "@/components/ui/sheet";
import { Pill } from "@/components/ui/status-pill";
import { materializeCatalogAction } from "@/lib/catalog/actions";
import type { CatalogFormat, CatalogPick, CatalogSelection } from "@/lib/catalog/types";
import { LABEL_FIELD_NAMES, type LabelCandidate, type LabelFieldName, type LabelReadResult } from "@/lib/label-photo/types";
import { cn } from "@/lib/utils";
import {
  CONFIDENCE_LABEL,
  CONFIDENCE_TONE,
  FIELD_LABELS,
  LABEL_PHOTO_SETTINGS_HREF,
  READER_ERRORS,
  barcodeMismatch,
  catalogConfirmDefaults,
  confidenceLevel,
  draftFromFields,
  editedFields,
  formatReadCost,
  mergePickerPrefill,
  pickerSearch,
  prefillFromDraft,
  readAnnouncement,
  type LabelConfirmed,
  type LabelDraft,
  type ReaderErrorAction,
  type ReaderPhase,
} from "./label-photo-logic";

type LabelReviewSheetProps = {
  phase: ReaderPhase;
  /** Closes the sheet; while reading it stops waiting for the answer. */
  onClose: () => void;
  /** Another photo was taken or chosen from the error state. */
  onFile: (file: File) => void;
  /** Sends the same photo again. */
  onRetry: () => void;
  /** The owner chose a match or "Enter it yourself". */
  onConfirm: (confirmed: LabelConfirmed) => void;
  /** Turn a chosen catalog color into the owner's product before onConfirm (the catalog picker's materialize). */
  materialize: boolean;
  /** The barcode that was scanned (learn sheet): a different code on the label gets a warning. */
  scannedCode?: string | null;
  /** What happens after "Use this" on this screen. */
  description?: string;
};

/**
 * The label photo sheet: "Reading the label…" with Cancel, then either a friendly error with the
 * right next step, or the review: the photo, ranked matches (swatch, hex, name, code and why) with
 * "Use this", "None of these" (catalog search or a prefilled manual form) and every field read
 * from the label, editable, with its confidence. Nothing is saved here: a catalog color is only
 * turned into a product after the owner confirms it (and only when `materialize` is set).
 */
export function LabelReviewSheet({
  phase,
  onClose,
  onFile,
  onRetry,
  onConfirm,
  materialize,
  scannedCode,
  description = "Nothing is saved until you choose.",
}: LabelReviewSheetProps) {
  const open = phase.kind !== "idle";
  const title =
    phase.kind === "error"
      ? READER_ERRORS[phase.code].title
      : phase.kind === "review"
        ? "Check the label"
        : "Reading the label";
  const announcement =
    phase.kind === "preparing"
      ? "Getting the photo ready."
      : phase.kind === "reading"
        ? "Reading the label. This usually takes a few seconds."
        : phase.kind === "review"
          ? readAnnouncement(phase.result)
          : "";

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      description={phase.kind === "review" ? description : undefined}
      footer={
        phase.kind === "preparing" || phase.kind === "reading" ? (
          <Button size="block" onClick={onClose} data-testid="label-photo-cancel">
            Cancel
          </Button>
        ) : phase.kind === "error" ? (
          <ErrorActions actions={READER_ERRORS[phase.code].actions} onFile={onFile} onRetry={onRetry} onClose={onClose} />
        ) : undefined
      }
    >
      {/* One live region for the whole sheet, so each phase change is announced once. */}
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      {phase.kind === "preparing" || phase.kind === "reading" ? (
        <ReadingBody thumbUrl={phase.kind === "reading" ? phase.thumbUrl : null} preparing={phase.kind === "preparing"} />
      ) : phase.kind === "error" ? (
        <ErrorBody thumbUrl={phase.thumbUrl} message={phase.message || READER_ERRORS[phase.code].fallback} />
      ) : phase.kind === "review" ? (
        <ReviewBody
          key={phase.readId}
          thumbUrl={phase.thumbUrl}
          result={phase.result}
          materialize={materialize}
          scannedCode={scannedCode ?? null}
          onConfirm={onConfirm}
        />
      ) : null}
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// Reading and errors
// ---------------------------------------------------------------------------

function useFocusOnMount<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  return ref;
}

function Thumbnail({ url, large = false }: { url: string; large?: boolean }) {
  return (
    // An object URL of the photo on this device; it never goes through the image optimizer.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt="Your label photo"
      className={cn(
        "rounded-[var(--radius-control)] border border-line bg-sunken",
        large ? "max-h-[45vh] w-full object-contain" : "size-20 shrink-0 object-cover",
      )}
    />
  );
}

function ReadingBody({ thumbUrl, preparing }: { thumbUrl: string | null; preparing: boolean }) {
  const ref = useFocusOnMount<HTMLParagraphElement>();
  return (
    <div className="flex flex-col gap-4 pb-1" data-testid="label-photo-reading">
      <div className="flex items-center gap-4">
        {thumbUrl ? <Thumbnail url={thumbUrl} /> : <div className="size-20 shrink-0 rounded-[var(--radius-control)] border border-line bg-sunken" />}
        <p ref={ref} tabIndex={-1} className="flex items-center gap-2 text-[0.9375rem] font-medium text-fg outline-none">
          <LoaderCircle className="size-5 shrink-0 animate-spin text-fg-muted motion-reduce:animate-none" aria-hidden="true" />
          {preparing ? "Getting the photo ready…" : "Reading the label…"}
        </p>
      </div>
      <p className="muted text-sm leading-relaxed">
        Usually a few seconds. Cancel stops waiting and you can carry on here; the read still finishes on the server and counts
        toward the monthly limit.
      </p>
    </div>
  );
}

function ErrorBody({ thumbUrl, message }: { thumbUrl: string | null; message: string }) {
  const ref = useFocusOnMount<HTMLDivElement>();
  return (
    <div className="flex flex-col gap-4 pb-1" data-testid="label-photo-error">
      <div ref={ref} tabIndex={-1} role="alert" className="notice-error items-start outline-none">
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
        <span>{message}</span>
      </div>
      {thumbUrl ? <Thumbnail url={thumbUrl} /> : null}
    </div>
  );
}

function ErrorActions({
  actions,
  onFile,
  onRetry,
  onClose,
}: {
  actions: readonly ReaderErrorAction[];
  onFile: (file: File) => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  // The file inputs live inside the dialog: everything outside a modal dialog is inert.
  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);
  const onRetake = () => cameraRef.current?.click();
  const onChoosePhoto = () => libraryRef.current?.click();
  function handle(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) onFile(file);
  }
  const buttons: ReactNode[] = [];
  actions.forEach((action, i) => {
    const variant = i === 0 ? "primary" : "secondary";
    if (action === "retry") {
      buttons.push(
        <Button key="retry" variant={variant} size="block" onClick={onRetry} data-testid="label-photo-retry">
          Try again
        </Button>,
      );
    } else if (action === "retake") {
      buttons.push(
        <Button key="retake" variant={variant} size="block" onClick={onRetake} data-testid="label-photo-retake">
          <Camera className="size-4" aria-hidden="true" />
          Take another photo
        </Button>,
        <Button key="choose" variant="secondary" size="block" onClick={onChoosePhoto}>
          <ImageIcon className="size-4" aria-hidden="true" />
          Choose a photo
        </Button>,
      );
    } else {
      buttons.push(
        <Link key="settings" href={LABEL_PHOTO_SETTINGS_HREF} className={buttonVariants({ variant, size: "block" })} onClick={onClose}>
          <Settings className="size-4" aria-hidden="true" />
          Open Settings
        </Link>,
      );
    }
  });
  return (
    <div className="flex w-full flex-col gap-2">
      {buttons}
      <Button variant="ghost" size="block" onClick={onClose}>
        Close
      </Button>
      {actions.includes("retake") ? (
        <>
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={handle} />
          <input ref={libraryRef} type="file" accept="image/*" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={handle} />
        </>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Review
// ---------------------------------------------------------------------------

type ReviewMode =
  | { kind: "list" }
  | { kind: "confirm"; pick: CatalogColorPick; format: CatalogFormat; weight: string }
  | { kind: "search" };

/** Enter in a review field must not submit a form the sheet sits in (the Sheet renders in place). */
function keepEnter(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
}

/** The review's text fields, in order (radios and buttons skipped). */
const TEXT_FIELDS = 'input[data-label-field]:not([disabled])';

/**
 * The fields' return key: "next" moves to the next field, "done" on the last one closes the
 * keyboard. Enter never submits a form the sheet sits in.
 */
function nextFieldOnEnter(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement)) return;
  event.preventDefault();
  const fields = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement>(TEXT_FIELDS));
  const at = fields.indexOf(event.target);
  if (at < 0) return;
  const next = fields[at + 1];
  if (next) next.focus();
  else event.target.blur();
}

function ReviewBody({
  thumbUrl,
  result,
  materialize,
  scannedCode,
  onConfirm,
}: {
  thumbUrl: string;
  result: LabelReadResult;
  materialize: boolean;
  scannedCode: string | null;
  onConfirm: (confirmed: LabelConfirmed) => void;
}) {
  const original = useMemo(() => draftFromFields(result.fields), [result]);
  const [draft, setDraft] = useState<LabelDraft>(original);
  const [mode, setMode] = useState<ReviewMode>({ kind: "list" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bigPhoto, setBigPhoto] = useState(false);
  const headingRef = useFocusOnMount<HTMLHeadingElement>();
  const id = useId();
  const edited = editedFields(draft, original);
  const cost = formatReadCost(result.estCostCents);
  const mismatch = barcodeMismatch(draft.barcode, scannedCode);

  async function finish(selection: CatalogSelection, pick: CatalogPick) {
    if (busy) return;
    const prefill = prefillFromDraft(draft);
    if (selection.kind === "product") {
      onConfirm({ kind: "pick", selection, pick, productId: selection.productId, prefill });
      return;
    }
    if (!materialize) {
      onConfirm({ kind: "pick", selection, pick, productId: null, prefill });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await materializeCatalogAction({
        catalogItemId: selection.catalogItemId,
        format: selection.format,
        netWeightG: selection.netWeightG,
      });
      if (r.ok) onConfirm({ kind: "pick", selection, pick, productId: r.productId, prefill });
      else setError(r.message);
    } catch {
      setError("Couldn't reach SPOOLROOM. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  function chooseCandidate(c: LabelCandidate) {
    if (busy) return;
    setError(null);
    if (c.kind === "product") {
      void finish(productSelection(c), c);
      return;
    }
    setMode({ kind: "confirm", pick: c, ...catalogConfirmDefaults(draft, c) });
  }

  function manual(picker?: { brandName: string | null; line: string | null; material: string | null }) {
    if (busy) return;
    const prefill = prefillFromDraft(draft);
    onConfirm({ kind: "manual", prefill: picker ? mergePickerPrefill(prefill, picker) : prefill });
  }

  if (mode.kind === "confirm") {
    return (
      <div className="flex flex-col gap-4 pb-1" onKeyDown={keepEnter} data-testid="label-review-confirm">
        <CatalogPickConfirm
          pick={mode.pick}
          format={mode.format}
          weight={mode.weight}
          busy={busy}
          error={error}
          onFormat={(format) => setMode((m) => (m.kind === "confirm" ? { ...m, format } : m))}
          onWeight={(weight) => setMode((m) => (m.kind === "confirm" ? { ...m, weight } : m))}
          onBack={() => {
            setError(null);
            setMode({ kind: "list" });
          }}
          onConfirm={() => void finish(catalogSelection(mode.pick, mode), mode.pick)}
          confirmLabel="Use this color"
        />
      </div>
    );
  }

  if (mode.kind === "search") {
    const search = pickerSearch(draft);
    return (
      <div className="flex flex-col gap-3 pb-1" onKeyDown={keepEnter} data-testid="label-review-search">
        <Button
          variant="ghost"
          className="-ml-2 self-start"
          disabled={busy}
          onClick={() => {
            setError(null);
            setMode({ kind: "list" });
          }}
        >
          <ChevronLeft className="size-4" aria-hidden="true" />
          Back to the label
        </Button>
        {error ? (
          <p role="alert" className="notice-error">
            <CircleAlert className="size-4 shrink-0 text-danger" aria-hidden="true" />
            <span>{error}</span>
          </p>
        ) : null}
        <CatalogPicker
          initialQuery={search.query}
          initialBrandName={search.brandName}
          busy={busy}
          onSelect={(selection, pick) => void finish(selection, pick)}
          onManual={(p) => manual(p)}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 pb-1" onKeyDown={nextFieldOnEnter} data-testid="label-review">
      <div className="flex items-start gap-3">
        <button
          type="button"
          className="shrink-0 rounded-[var(--radius-control)]"
          aria-expanded={bigPhoto}
          aria-label={bigPhoto ? "Make the photo smaller" : "Show the photo larger"}
          onClick={() => setBigPhoto((b) => !b)}
        >
          {bigPhoto ? null : <Thumbnail url={thumbUrl} />}
          {bigPhoto ? <span className="link inline-flex min-h-11 items-center text-sm">Hide photo</span> : null}
        </button>
        <div className="min-w-0 pt-0.5">
          <h3 ref={headingRef} tabIndex={-1} className="text-[0.9375rem] font-medium text-fg outline-none">
            {readAnnouncement(result)}
          </h3>
          {cost ? (
            <p className="muted mt-1 text-xs" data-testid="label-review-cost">
              {cost}
            </p>
          ) : null}
        </div>
      </div>
      {bigPhoto ? <Thumbnail url={thumbUrl} large /> : null}

      {mismatch ? (
        <p className="flex items-start gap-2 rounded-[var(--radius-control)] border border-line bg-sunken p-3 text-sm text-fg" role="note">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
          <span>
            The label shows barcode <span className="mono">{draft.barcode.replace(/\D/g, "")}</span>, but you scanned{" "}
            <span className="mono">{scannedCode}</span>. Check it&apos;s the same box.
          </span>
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="notice-error">
          <CircleAlert className="size-4 shrink-0 text-danger" aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : null}

      <section aria-labelledby={`${id}-matches`} className="flex flex-col gap-2">
        <h3 id={`${id}-matches`} className="label">
          {result.candidates.length > 0 ? "Is it one of these?" : "No match found"}
        </h3>
        {result.candidates.length > 0 ? (
          <ul className="surface-raised divide-y divide-line overflow-hidden" data-testid="label-candidates">
            {result.candidates.map((c, i) => (
              <li key={c.kind === "product" ? `p${c.productId}` : `c${c.catalogItemId}`} className="flex flex-col gap-2.5 p-3" data-testid="label-candidate">
                <CatalogPickRow pick={c} />
                <p className="text-xs leading-relaxed text-fg-2">
                  {i === 0 ? <span className="font-medium text-fg">Best match · </span> : null}
                  {c.matchReason}
                </p>
                <Button
                  variant={i === 0 ? "primary" : "secondary"}
                  className="w-full sm:w-auto sm:self-start"
                  disabled={busy}
                  aria-label={`Use ${pickTitle(c)} ${c.colorName}`}
                  onClick={() => chooseCandidate(c)}
                  data-testid="label-candidate-use"
                >
                  {busy ? "Adding…" : "Use this"}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="surface-raised px-3 py-2.5 text-sm text-fg-2">
            Nothing in your products or the catalog matches what was read. Search the catalog, or enter it yourself.
          </p>
        )}
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button className="flex-1" disabled={busy} onClick={() => setMode({ kind: "search" })} data-testid="label-review-none">
            <Search className="size-4" aria-hidden="true" />
            {result.candidates.length > 0 ? "None of these: search" : "Search the catalog"}
          </Button>
          <Button variant="ghost" className="flex-1" disabled={busy} onClick={() => manual()} data-testid="label-review-manual">
            <Pencil className="size-4" aria-hidden="true" />
            Enter it yourself
          </Button>
        </div>
      </section>

      <section aria-labelledby={`${id}-fields`} className="flex flex-col gap-3 border-t border-line pt-4">
        <div>
          <h3 id={`${id}-fields`} className="section-title">
            What the label says
          </h3>
          <p className="field-hint mt-1">
            Fix anything that&apos;s wrong; your changes fill in the manual form and the packaging. Blank means it wasn&apos;t printed
            or couldn&apos;t be read.
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {LABEL_FIELD_NAMES.map((name) => (
            <LabelFieldInput
              key={name}
              name={name}
              value={draft[name]}
              level={confidenceLevel(result.fields[name])}
              edited={edited.has(name)}
              colorName={draft.colorName}
              onChange={(v) => setDraft((d) => ({ ...d, [name]: v }))}
            />
          ))}
        </div>
      </section>
    </div>
  );
}

function ConfidenceBadge({ level, edited }: { level: ReturnType<typeof confidenceLevel>; edited: boolean }) {
  if (edited) {
    return (
      <Pill tone="blue">
        <span className="sr-only">, </span>Edited
      </Pill>
    );
  }
  return (
    <Pill tone={CONFIDENCE_TONE[level]}>
      <span className="sr-only">{level === "none" ? ", " : ", confidence "}</span>
      {CONFIDENCE_LABEL[level]}
    </Pill>
  );
}

const FORMAT_OPTIONS = [
  { value: "spool", label: "Spool" },
  { value: "refill", label: "Refill" },
  { value: "", label: "Not shown" },
] as const;

function LabelFieldInput({
  name,
  value,
  level,
  edited,
  colorName,
  onChange,
}: {
  name: LabelFieldName;
  value: string;
  level: ReturnType<typeof confidenceLevel>;
  edited: boolean;
  colorName: string;
  onChange: (value: string) => void;
}) {
  const radioName = `label-format-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const label = (
    <span className="inline-flex flex-wrap items-center gap-2">
      {FIELD_LABELS[name]}
      <ConfidenceBadge level={level} edited={edited} />
    </span>
  );
  const testId = `label-field-${name}`;

  if (name === "format") {
    return (
      <Field label={label} className="sm:col-span-2">
        <SegmentedControl
          name={radioName}
          options={FORMAT_OPTIONS}
          value={value === "spool" || value === "refill" ? value : ""}
          onChange={onChange}
        />
      </Field>
    );
  }
  if (name === "netWeightG" || name === "diameterMm") {
    return (
      <Field label={label} hint={name === "netWeightG" ? "Filament only, in grams." : undefined}>
        <NumberInput
          unit={name === "netWeightG" ? "g" : "mm"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          enterKeyHint="next"
          data-label-field=""
          data-testid={testId}
        />
      </Field>
    );
  }
  if (name === "hexOnLabel") {
    const hex = normalizeHexInput(value);
    return (
      <Field label={label} hint="Only a hex printed on the label. Colors are never taken from the photo." className="sm:col-span-2">
        <div className="flex items-center gap-3">
          <Input
            value={value}
            onChange={(e) => onChange(uppercaseHexDraft(e.target.value))}
            placeholder="#RRGGBB"
            maxLength={7}
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            className="max-w-[10rem]"
            data-label-field=""
            data-testid={testId}
          />
          {hex ? <Swatch name={colorName.trim() || "Color on the label"} hex={hex} size="md" /> : null}
        </div>
      </Field>
    );
  }
  return (
    <Field label={label}>
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        autoCapitalize={name === "material" ? "characters" : name === "makerCode" || name === "barcode" ? "none" : "words"}
        inputMode={name === "barcode" ? "numeric" : undefined}
        // The last field: the return key closes the keyboard (see nextFieldOnEnter).
        enterKeyHint={name === LABEL_FIELD_NAMES[LABEL_FIELD_NAMES.length - 1] ? "done" : "next"}
        data-label-field=""
        data-testid={testId}
      />
    </Field>
  );
}
