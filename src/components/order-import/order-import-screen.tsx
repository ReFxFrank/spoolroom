"use client";

import { CircleAlert, FileText, ImageIcon, Search, Undo2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { CatalogPicker, CatalogPickRow } from "@/components/catalog-picker/catalog-picker";
import { pickTitle } from "@/components/catalog-picker/catalog-picker-logic";
import { Field, Input, NumberInput, Textarea } from "@/components/forms/field";
import { downscaleLabelPhoto } from "@/components/label-photo/downscale";
import { resetDateText } from "@/components/label-photo/label-photo-logic";
import { Button, buttonVariants } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented";
import { Sheet } from "@/components/ui/sheet";
import { ProductThumb } from "@/components/pictures/product-thumb";
import { spoolScene } from "@/components/pictures/specs";
import { Shelf } from "@/components/spools/stand";
import { StudioView } from "@/components/studio/studio-view";
import { SwatchHex } from "@/components/swatch";
import { Pill, type PillTone } from "@/components/ui/status-pill";
import type { CatalogPick, CatalogSelection } from "@/lib/catalog/types";
import { formatMoney } from "@/lib/format";
import type { PictureRef } from "@/lib/pictures/types";
import type { LabelPhotoStatus } from "@/lib/label-photo/types";
import { orderImportStatusAction, saveOrderImportAction } from "@/lib/order-import/actions";
import { MIN_ORDER_RESERVATION_CENTS } from "@/lib/order-import/cost";
import {
  ORDER_IMAGE_MAX_COUNT,
  ORDER_PDF_MAX_BYTES,
  ORDER_TEXT_MAX_CHARS,
  type OrderDuplicate,
  type OrderReadResult,
} from "@/lib/order-import/types";
import { uploadOrder } from "./order-import-client";
import {
  buildSavePayload,
  draftFromResult,
  draftTotals,
  LINE_STATE_LABEL,
  lineState,
  lineTotalCents,
  orderImportBlock,
  readSummary,
  selectionFromCandidate,
  spoolCount,
  unresolvedLines,
  type HeaderDraft,
  type LineDraft,
  type LineSelection,
  type LineState,
  type OrderDraft,
} from "./order-import-logic";

type Source = "text" | "images" | "pdf";

type Phase =
  | { kind: "input" }
  | { kind: "reading" }
  | { kind: "review"; result: OrderReadResult; draft: OrderDraft }
  | { kind: "saved"; purchaseId: number; spoolCount: number; addedToExisting: boolean; lines: LineDraft[] };

const STATE_TONE: Readonly<Record<LineState, PillTone>> = {
  matched: "neutral",
  check: "hot",
  unmatched: "outline",
  skipped: "quiet",
};

type Props = {
  currency: string;
  today: string;
};

/**
 * Import an order: paste the confirmation email, or choose screenshots or a PDF; SPOOLROOM reads it
 * (POST /api/order-import) and shows every line with its match, editable. Nothing is saved until
 * "Add as ordered": then one purchase and the spools in "ordered" are created, ready to be
 * received by scanning the boxes when they arrive. Screenshots are downscaled on this device; the
 * text, screenshots and PDF are held in memory only.
 */
export function OrderImportScreen({ currency, today }: Props) {
  const [status, setStatus] = useState<LabelPhotoStatus | null>(null);
  const [source, setSource] = useState<Source>("text");
  const [text, setText] = useState("");
  const [images, setImages] = useState<File[]>([]);
  const [pdf, setPdf] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "input" });
  const [error, setError] = useState<string | null>(null);
  const inflight = useRef<AbortController | null>(null);
  const imagesRef = useRef<HTMLInputElement>(null);
  const pdfRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    void orderImportStatusAction()
      .then((s) => live && setStatus(s))
      .catch(() => undefined);
    return () => {
      live = false;
      inflight.current?.abort();
    };
  }, []);

  const block = orderImportBlock(status, MIN_ORDER_RESERVATION_CENTS, resetDateText);
  const ready = source === "text" ? text.trim().length >= 20 : source === "images" ? images.length > 0 : pdf !== null;

  async function read() {
    setError(null);
    const form = new FormData();
    form.set("kind", source);
    setPhase({ kind: "reading" });
    if (source === "text") form.set("text", text);
    else if (source === "pdf" && pdf) form.set("pdf", pdf, "order.pdf");
    else if (source === "images") {
      for (const [i, file] of images.entries()) {
        const shrunk = await downscaleLabelPhoto(file);
        if (!shrunk.ok) {
          setPhase({ kind: "input" });
          setError(`Screenshot ${i + 1} couldn't be opened. Choose JPEG or PNG screenshots.`);
          return;
        }
        form.append("image", new File([shrunk.blob], `screenshot-${i + 1}.jpg`, { type: shrunk.blob.type || "image/jpeg" }));
      }
    }
    inflight.current?.abort();
    const controller = new AbortController();
    inflight.current = controller;
    const response = await uploadOrder(form, controller.signal);
    if (inflight.current === controller) inflight.current = null;
    void orderImportStatusAction()
      .then(setStatus)
      .catch(() => undefined);
    if (!response.ok) {
      if (response.code === "aborted") return;
      setPhase({ kind: "input" });
      setError(response.message || "Couldn't reach SPOOLROOM. Check the connection and try again.");
      return;
    }
    setPhase({ kind: "review", result: response.result, draft: draftFromResult(response.result, { currency, today }) });
  }

  function cancel() {
    inflight.current?.abort();
    inflight.current = null;
    setPhase({ kind: "input" });
  }

  if (phase.kind === "saved") {
    return (
      <section className="flex flex-col gap-5" data-testid="order-import-saved" aria-live="polite">
        <div>
          <h2 className="headline">On the way</h2>
          <p className="mt-1 text-fg">
            {phase.spoolCount === 1 ? "1 spool" : `${phase.spoolCount} spools`} added as ordered
            {phase.addedToExisting ? " to the existing purchase" : ""}.
          </p>
          <p className="muted mt-1 text-sm">When the boxes arrive, scan each one: SPOOLROOM offers to mark these spools received.</p>
        </div>
        <OrderedShelf lines={phase.lines} />
        <div className="flex flex-wrap gap-2">
          <Link href={`/purchases/${phase.purchaseId}`} className={buttonVariants({ variant: "primary" })} data-testid="order-import-open-purchase">
            Open the purchase
          </Link>
          <Button
            onClick={() => {
              setText("");
              setImages([]);
              setPdf(null);
              setPhase({ kind: "input" });
            }}
          >
            Import another
          </Button>
        </div>
      </section>
    );
  }

  if (phase.kind === "review") {
    return (
      <OrderReview
        result={phase.result}
        draft={phase.draft}
        onDraft={(draft) => setPhase({ ...phase, draft })}
        onBack={() => setPhase({ kind: "input" })}
        onSaved={(r) => setPhase({ kind: "saved", ...r, lines: phase.draft.lines.filter((l) => !l.skip) })}
      />
    );
  }

  const reading = phase.kind === "reading";
  return (
    <section className="flex max-w-2xl flex-col gap-4" data-testid="order-import-input">
      {block ? (
        <p className="notice-error" role="note" data-testid="order-import-blocked">
          <CircleAlert className="size-4 shrink-0 text-hot" aria-hidden="true" />
          <span>
            {block}{" "}
            <Link href="/settings#settings-label-photos" className="link">
              Settings
            </Link>
          </span>
        </p>
      ) : null}
      {reading ? (
        <div className="flex flex-col items-start gap-3 py-6" role="status">
          <p className="headline">Reading the order</p>
          <p className="text-fg-2">Claude is reading it. Nothing is saved until you check the lines and confirm.</p>
          <Button onClick={cancel}>Cancel</Button>
        </div>
      ) : (
        <>
          <SegmentedControl<Source>
            name="order-source"
            aria-label="What to import from"
            value={source}
            onChange={(v) => {
              setSource(v);
              setError(null);
            }}
            options={[
              { value: "text", label: "Paste email" },
              { value: "images", label: "Screenshots" },
              { value: "pdf", label: "PDF" },
            ]}
          />

          {source === "text" ? (
            <Field
              label="Order confirmation"
              hint="Paste the whole email: the order number, every line, shipping, tax and total."
            >
              <Textarea
                rows={10}
                value={text}
                maxLength={ORDER_TEXT_MAX_CHARS * 4}
                onChange={(e) => setText(e.target.value)}
                placeholder="Paste the order email here"
                data-testid="order-import-text"
              />
            </Field>
          ) : null}

          {source === "images" ? (
            <div className="flex flex-col gap-2">
              <Button className="self-start" onClick={() => imagesRef.current?.click()} data-testid="order-import-choose-images">
                <ImageIcon className="size-4" aria-hidden="true" />
                Choose screenshots
              </Button>
              <p className="muted text-sm">
                {images.length
                  ? `${images.length} screenshot${images.length === 1 ? "" : "s"} chosen, read top to bottom in this order.`
                  : `Up to ${ORDER_IMAGE_MAX_COUNT} screenshots of one order. They're shrunk on this device before sending.`}
              </p>
              <input
                ref={imagesRef}
                type="file"
                accept="image/*"
                multiple
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                data-testid="order-import-images-input"
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = "";
                  setError(files.length > ORDER_IMAGE_MAX_COUNT ? `Choose at most ${ORDER_IMAGE_MAX_COUNT} screenshots.` : null);
                  setImages(files.slice(0, ORDER_IMAGE_MAX_COUNT));
                }}
              />
            </div>
          ) : null}

          {source === "pdf" ? (
            <div className="flex flex-col gap-2">
              <Button className="self-start" onClick={() => pdfRef.current?.click()} data-testid="order-import-choose-pdf">
                <FileText className="size-4" aria-hidden="true" />
                Choose a PDF
              </Button>
              <p className="muted text-sm">{pdf ? pdf.name : `One PDF, up to ${ORDER_PDF_MAX_BYTES / (1024 * 1024)} MB and 10 pages.`}</p>
              <input
                ref={pdfRef}
                type="file"
                accept="application/pdf,.pdf"
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                data-testid="order-import-pdf-input"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  e.target.value = "";
                  if (file && file.size > ORDER_PDF_MAX_BYTES) {
                    setError(`That PDF is too large (the limit is ${ORDER_PDF_MAX_BYTES / (1024 * 1024)} MB).`);
                    setPdf(null);
                    return;
                  }
                  setError(null);
                  setPdf(file);
                }}
              />
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="notice-error" data-testid="order-import-error">
              <CircleAlert className="size-4 shrink-0 text-hot" aria-hidden="true" />
              <span>{error}</span>
            </p>
          ) : null}

          <Button
            variant="primary"
            className="min-h-12 self-stretch sm:min-h-11 sm:self-start"
            disabled={!ready || block !== null}
            onClick={() => void read()}
            data-testid="order-import-read"
          >
            Read the order
          </Button>
          <p className="muted text-xs leading-relaxed">
            The order is sent to Anthropic to read it and is not stored by SPOOLROOM. Its estimated cost counts toward the
            monthly limit shared with label photos. Nothing is saved until you check the lines and confirm.
          </p>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Review
// ---------------------------------------------------------------------------

function OrderReview({
  result,
  draft,
  onDraft,
  onBack,
  onSaved,
}: {
  result: OrderReadResult;
  draft: OrderDraft;
  onDraft: (d: OrderDraft) => void;
  onBack: () => void;
  onSaved: (r: { purchaseId: number; spoolCount: number; addedToExisting: boolean }) => void;
}) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [duplicate, setDuplicate] = useState<OrderDuplicate | null>(result.duplicate);
  const [pickerFor, setPickerFor] = useState<number | null>(null);
  const cur = draft.header.currency.trim().toUpperCase() || "USD";

  const setHeader = (patch: Partial<HeaderDraft>) => onDraft({ ...draft, header: { ...draft.header, ...patch } });
  const setLine = (key: number, patch: Partial<LineDraft>) =>
    onDraft({ ...draft, lines: draft.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) });

  const totals = draftTotals(draft);
  const open = unresolvedLines(draft);
  const count = spoolCount(draft);
  const kept = draft.lines.filter((l) => !l.skip).length;

  async function save() {
    setMessage(null);
    const built = buildSavePayload(draft);
    if (!built.ok) {
      setErrors(built.errors);
      setMessage(built.message);
      return;
    }
    setErrors({});
    setSaving(true);
    try {
      const r = await saveOrderImportAction(built.payload);
      if (r.ok) {
        onSaved({ purchaseId: r.purchaseId, spoolCount: r.spoolCount, addedToExisting: r.addedToExisting });
        return;
      }
      setMessage(r.message);
      if (r.duplicate && !duplicate) {
        setDuplicate({ purchaseId: 0, vendor: draft.header.vendor, orderNumber: draft.header.orderNumber, spoolCount: 0, sameVendor: true });
      }
      if (r.fieldErrors) setErrors(r.fieldErrors);
    } catch {
      setMessage("Couldn't reach SPOOLROOM. Check the connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  const pickerLine = pickerFor === null ? null : (draft.lines.find((l) => l.key === pickerFor) ?? null);

  return (
    <section className="flex max-w-3xl flex-col gap-7" data-testid="order-review">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="headline">Check the order</h2>
        <Button variant="ghost" onClick={onBack} disabled={saving}>
          <Undo2 className="size-4" aria-hidden="true" />
          Start over
        </Button>
      </div>

      {duplicate ? (
        <div className="flex flex-col gap-2" role="note" data-testid="order-duplicate">
          <p className="flex items-start gap-2 text-sm text-fg">
            <Pill tone="hot">Duplicate</Pill>
            <span>
              Order <span className="mono">{duplicate.orderNumber}</span> from {duplicate.vendor} is already in Purchases
              {duplicate.spoolCount ? ` (${duplicate.spoolCount === 1 ? "1 spool" : `${duplicate.spoolCount} spools`})` : ""}.{" "}
              {duplicate.purchaseId ? (
                <Link href={`/purchases/${duplicate.purchaseId}`} className="link">
                  Open it
                </Link>
              ) : null}
            </span>
          </p>
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-fg lg:min-h-6">
            <input
              type="checkbox"
              checked={draft.confirmDuplicate}
              onChange={(e) => onDraft({ ...draft, confirmDuplicate: e.target.checked })}
              className="size-5 shrink-0 lg:size-4"
              data-testid="order-duplicate-confirm"
            />
            {duplicate.sameVendor ? "Import anyway and add these spools to that purchase" : "Import anyway as a separate purchase"}
          </label>
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Vendor" error={errors.vendor}>
          <Input value={draft.header.vendor} onChange={(e) => setHeader({ vendor: e.target.value })} data-testid="order-vendor" />
        </Field>
        <Field label="Order number" error={errors.orderNumber}>
          <Input value={draft.header.orderNumber} onChange={(e) => setHeader({ orderNumber: e.target.value })} className="mono" data-testid="order-number" />
        </Field>
        <Field label="Order date" error={errors.orderedAt}>
          <Input type="date" value={draft.header.orderDate} onChange={(e) => setHeader({ orderDate: e.target.value })} data-testid="order-date" />
        </Field>
        <Field label="Currency" error={errors.currency}>
          <Input value={draft.header.currency} maxLength={3} onChange={(e) => setHeader({ currency: e.target.value })} className="mono uppercase" data-testid="order-currency" />
        </Field>
      </div>

      <section aria-labelledby="order-lines-title">
        <h3 id="order-lines-title" className="section-title mb-2">
          Lines ({draft.lines.length})
        </h3>
        <ul className="rows rows-closed" data-testid="order-lines">
          {draft.lines.map((l, i) => (
            <OrderLineCard
              key={l.key}
              line={l}
              index={i}
              pictures={result.pictures}
              currency={cur}
              errors={errors}
              onChange={(patch) => setLine(l.key, patch)}
              onPick={() => setPickerFor(l.key)}
            />
          ))}
        </ul>
      </section>

      <section aria-labelledby="order-totals-title" className="flex flex-col gap-3" data-testid="order-totals">
        <h3 id="order-totals-title" className="section-title">
          Totals
        </h3>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Field label="Shipping" error={errors.shipping}>
            <NumberInput unit={cur === "USD" ? "$" : undefined} value={draft.header.shipping} onChange={(e) => setHeader({ shipping: e.target.value })} data-testid="order-shipping" />
          </Field>
          <Field label="Tax" error={errors.tax}>
            <NumberInput unit={cur === "USD" ? "$" : undefined} value={draft.header.tax} onChange={(e) => setHeader({ tax: e.target.value })} data-testid="order-tax" />
          </Field>
          <Field label="Discount" error={errors.discount}>
            <NumberInput unit={cur === "USD" ? "$" : undefined} value={draft.header.discount} onChange={(e) => setHeader({ discount: e.target.value })} data-testid="order-discount" />
          </Field>
          <Field label="Order total" error={errors.total}>
            <NumberInput unit={cur === "USD" ? "$" : undefined} value={draft.header.total} onChange={(e) => setHeader({ total: e.target.value })} data-testid="order-total" />
          </Field>
        </div>
        <p className="text-base font-semibold text-fg" data-testid="order-totals-sum">
          Lines + shipping + tax − discount = {formatMoney(totals.computedCents, cur)}
        </p>
        {!totals.ok && totals.differenceCents !== null ? (
          <p className="flex items-start gap-2 text-sm text-fg" role="note" data-testid="order-totals-warning">
            <Pill tone="hot">Check</Pill>
            <span>
              That&apos;s {formatMoney(Math.abs(totals.differenceCents), cur)} {totals.differenceCents > 0 ? "more" : "less"} than the
              order total of {formatMoney(totals.totalCents, cur)}. A misread line or price? You can still save.
            </span>
          </p>
        ) : totals.totalCents !== null ? (
          <p className="muted text-sm" data-testid="order-totals-ok">
            Adds up to the order total.
          </p>
        ) : null}
      </section>

      {message ? (
        <p role="alert" className="notice-error" data-testid="order-save-error">
          <CircleAlert className="size-4 shrink-0 text-hot" aria-hidden="true" />
          <span>{message}</span>
        </p>
      ) : null}

      <p className="muted -mt-4 text-xs">
        Read by {result.model} · estimated cost {formatMoney(Math.ceil(result.estCostCents), "USD")}
      </p>

      <div className="sticky-actions flex flex-col gap-2">
        <p className="text-sm font-semibold text-fg">
          {kept - open.length} of {kept} {kept === 1 ? "line" : "lines"} ready
        </p>
        {open.length ? (
          <p className="text-sm text-(--hot)" data-testid="order-unresolved">
            {open.length === 1 ? "1 line needs" : `${open.length} lines need`} a filament picked, or skip {open.length === 1 ? "it" : "them"}.
          </p>
        ) : null}
        <Button
          variant="primary"
          className="min-h-12 sm:min-h-11 sm:self-start"
          disabled={saving || open.length > 0 || count === 0 || (duplicate !== null && !draft.confirmDuplicate)}
          onClick={() => void save()}
          data-testid="order-import-save"
        >
          {saving ? "Saving…" : `Add ${count === 1 ? "1 spool" : `${count} spools`} as ordered`}
        </Button>
      </div>

      <Sheet
        open={pickerLine !== null}
        onOpenChange={(next) => {
          if (!next) setPickerFor(null);
        }}
        title="Pick the filament"
        description={pickerLine ? pickerLine.read.title : undefined}
      >
        {pickerLine ? (
          <CatalogPicker
            initialBrandName={pickerLine.read.brand}
            initialQuery={[pickerLine.read.colorCode ?? "", pickerLine.read.colorName ?? ""].filter(Boolean).join(" ") || undefined}
            onSelect={(selection: CatalogSelection, pick: CatalogPick) => {
              const s: LineSelection =
                selection.kind === "product"
                  ? { kind: "product", productId: selection.productId, pick }
                  : { kind: "catalog", catalogItemId: selection.catalogItemId, format: selection.format, netWeightG: selection.netWeightG, pick };
              setLine(pickerLine.key, { selection: s, chosen: true, skip: false });
              setPickerFor(null);
            }}
          />
        ) : null}
      </Sheet>
    </section>
  );
}

/** A matched color with its picture (the product's, else the drawing in its color); the swatch row stays. */
function PickWithThumb({ pick, pictures }: { pick: CatalogPick; pictures: Record<number, PictureRef> | undefined }) {
  const hexes = pick.hexes && pick.hexes.length > 1 ? pick.hexes : pick.hex ? [pick.hex] : [];
  const format = pick.kind === "product" && (pick.format === "refill" || pick.format === "bulk") ? pick.format : "spool";
  return (
    <div className="flex items-start gap-3">
      <ProductThumb
        size="md"
        product={{ storeHex: null, colorHexes: hexes, format }}
        picture={pick.kind === "product" ? pictures?.[pick.productId] : null}
      />
      <CatalogPickRow pick={pick} />
    </div>
  );
}

function OrderLineCard({
  line,
  index,
  pictures,
  currency,
  errors,
  onChange,
  onPick,
}: {
  line: LineDraft;
  index: number;
  pictures: Record<number, PictureRef> | undefined;
  currency: string;
  errors: Record<string, string>;
  onChange: (patch: Partial<LineDraft>) => void;
  onPick: () => void;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const state = lineState(line);
  const read = line.read;
  const summary = readSummary(read);
  const total = lineTotalCents(line);
  const others = read.match.candidates.filter((c) => !sameSelection(c, line.selection));
  const lineError = errors[`line.${index}`] ?? errors[`lines.${index}.productId`];

  return (
    <li
      className="orders-line"
      data-testid="order-line"
      data-state={state}
      aria-labelledby={`${id}-title`}
    >
      <div className="orders-line-head">
        <div className="min-w-0 flex-1 basis-48">
          <p id={`${id}-title`} className="text-sm font-medium break-words text-fg" data-testid="order-line-title">
            {read.title}
          </p>
          {summary ? <p className="muted mt-0.5 text-xs break-words">{summary}</p> : null}
          {!read.isFilament ? <p className="muted mt-0.5 text-xs">Not filament.</p> : null}
        </div>
        <Pill tone={STATE_TONE[state]}>
          <span data-testid="order-line-state">{LINE_STATE_LABEL[state]}</span>
        </Pill>
      </div>

      {!line.skip ? (
        <>
          {line.selection ? (
            <div className="flex flex-col gap-1.5" data-testid="order-line-selection">
              <PickWithThumb pick={line.selection.pick} pictures={pictures} />
              {line.selection.kind === "catalog" ? (
                <p className="muted text-xs">
                  Catalog color, added to your products as a {line.selection.format} when you confirm.
                </p>
              ) : null}
              {!line.chosen && read.match.candidates[0] ? <p className="text-xs text-fg-2">{read.match.candidates[0].matchReason}</p> : null}
            </div>
          ) : (
            <div data-testid="order-line-unmatched">
              <p className="text-sm font-semibold text-(--hot)">Pick the filament</p>
              <p className="text-sm text-fg-2">Not matched. Pick it by hand, or skip it. Nothing is guessed.</p>
            </div>
          )}
          {read.match.note && !line.chosen ? <p className="text-xs text-fg-2">{read.match.note}</p> : null}
          {lineError ? <p className="field-error">{lineError}</p> : null}

          {others.length ? (
            <details className="text-sm">
              <summary className="link inline-flex min-h-11 cursor-pointer items-center lg:min-h-6">Other matches ({others.length})</summary>
              <ul className="rows mt-1">
                {others.map((c) => (
                  <li key={c.kind === "product" ? `p${c.productId}` : `c${c.catalogItemId}`} className="flex flex-col gap-2 py-3">
                    <PickWithThumb pick={c} pictures={pictures} />
                    <p className="text-xs text-fg-2">{c.matchReason}</p>
                    <Button
                      size="sm"
                      className="self-start"
                      aria-label={`Use ${pickTitle(c)} ${c.colorName}`}
                      onClick={() => onChange({ selection: selectionFromCandidate(c, read), chosen: true })}
                    >
                      Use this
                    </Button>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field label="Quantity" error={errors[`line.${index}.quantity`] ?? errors[`lines.${index}.quantity`]}>
              <NumberInput
                inputMode="numeric"
                value={line.quantity}
                onChange={(e) => onChange({ quantity: e.target.value })}
                data-testid="order-line-quantity"
              />
            </Field>
            <Field label="Price per spool" error={errors[`line.${index}.unitPrice`] ?? errors[`lines.${index}.unitPriceCents`]}>
              <NumberInput
                unit={currency === "USD" ? "$" : undefined}
                value={line.unitPrice}
                onChange={(e) => onChange({ unitPrice: e.target.value })}
                data-testid="order-line-price"
              />
            </Field>
            <div className="col-span-2 flex flex-col justify-end sm:col-span-1">
              <p className="label">Line total</p>
              <p className="flex min-h-11 items-center text-base font-semibold text-fg" data-testid="order-line-total">
                {formatMoney(total, currency)}
              </p>
            </div>
          </div>
        </>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {!line.skip ? (
          <Button size="sm" onClick={onPick} data-testid="order-line-pick">
            <Search className="size-4" aria-hidden="true" />
            {line.selection ? "Pick another" : "Pick by hand"}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={() => onChange({ skip: !line.skip })} data-testid="order-line-skip">
          {line.skip ? "Include this line" : "Skip this line"}
        </Button>
      </div>
    </li>
  );
}

/** What was just ordered, as spools on a board: one per matched color, with how many. */
function OrderedShelf({ lines }: { lines: readonly LineDraft[] }) {
  return (
    <Shelf className="orders-shelf">
      {lines.map((l) => {
        const pick = l.selection?.pick;
        if (!pick) return null;
        const hexes = pick.hexes && pick.hexes.length > 1 ? pick.hexes : pick.hex ? [pick.hex] : [];
        const format = pick.kind === "product" && (pick.format === "refill" || pick.format === "bulk") ? pick.format : "spool";
        return (
          <li key={l.key}>
            <span className="stand">
              <span className="stand-spool">
                <StudioView scene={spoolScene({ storeHex: null, colorHexes: hexes, format }, { zoom: 3.4 })} turn="row" className="h-full" />
              </span>
            </span>
            <span className="stand-text">
              <span className="stand-name">{pick.colorName}</span>
              <SwatchHex name={pick.colorName} hex={hexes} />
              <span className="stand-grams">× {l.quantity}</span>
            </span>
          </li>
        );
      })}
    </Shelf>
  );
}

function sameSelection(c: CatalogPick, s: LineSelection | null): boolean {
  if (!s) return false;
  if (c.kind === "product") return s.kind === "product" && s.productId === c.productId;
  return s.kind === "catalog" && s.catalogItemId === c.catalogItemId;
}
