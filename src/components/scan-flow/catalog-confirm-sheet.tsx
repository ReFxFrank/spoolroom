"use client";

import { BookOpenCheck, PackageCheck } from "lucide-react";
import Link from "next/link";
import { useId, useState, useTransition, type FormEvent } from "react";
import { addCatalogScanAction } from "@/app/(app)/scan/actions";
import { fieldError, INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { Swatch } from "@/components/swatch";
import { Button } from "@/components/ui/button";
import { Field, Input, NumberInput, Select } from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented";
import { Sheet } from "@/components/ui/sheet";
import { Pill } from "@/components/ui/status-pill";
import { QuantityStepper } from "@/components/ui/stepper";
import type { CatalogFormat } from "@/lib/catalog/types";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ConfirmSaved } from "./confirm-sheet";
import {
  addButtonLabel,
  catalogDetail,
  catalogHeading,
  catalogProvenance,
  defaultPackFormat,
  effectivePackFormat,
  initialCandidateId,
  ownedInPackaging,
  packagingHint,
  receiveButtonLabel,
  receiveCount,
} from "./flow-logic";
import type { CatalogCandidateView, CatalogScanView, ScanSaveState } from "./flow-types";

type CatalogConfirmSheetProps = {
  open: boolean;
  view: CatalogScanView;
  /** Lives in the flow so scanning the same box again can add one. */
  quantity: number;
  onQuantityChange: (quantity: number) => void;
  onDismiss: () => void;
  /** A link in the sheet leads elsewhere: end the scan flow and close the camera first. */
  onLeave: () => void;
  onSaved: (saved: ConfirmSaved, productLabel: string) => void;
  /** "Not this? Pick the product": the catalog match is wrong, learn the code by hand instead. */
  onNotThis: () => void;
  /**
   * Repeat scans of this code that were not counted because it is on both spool and refill boxes
   * (see catalogRepeatScan): above 0, the sheet asks which packaging the other box is.
   */
  uncountedRepeats?: number;
};

const PACK_OPTIONS = [
  { value: "spool", label: "Spool" },
  { value: "refill", label: "Refill" },
] as const;

function swatchHex(c: CatalogCandidateView): string | readonly string[] | null {
  return c.hexes.length > 1 ? c.hexes : (c.hex ?? c.hexes[0] ?? null);
}

/**
 * Confirm sheet for a box whose barcode isn't saved yet but the catalog knows (an Open Filament
 * Database GTIN). Shows the color with where the match comes from, so the owner checks it against the
 * box. One match and a known packaging: Add is the only tap (Scan, Add). Several matches (rebadged
 * products share a GTIN): pick one first. Packaging unknown: a Spool / Refill switch (Spool by
 * default, Refill when the owner only has the refill) that adds no tap. Add materializes the color into a
 * product, saves the barcode as confirmed (for an unknown packaging, with the one the owner chose, so
 * the next scan is a known box) and adds the spools in one transaction. Only a GTIN the catalog
 * lists for both a spool and a refill (formatConflict) is left unsaved and asks every time.
 *
 * When the color + packaging is already their product with spools on order, "Mark received" leads
 * (like the known-product sheet). "Not this? Pick the product" leaves for the learn sheet when the
 * catalog match is wrong; the code learned there wins over the catalog from then on.
 */
export function CatalogConfirmSheet({
  open,
  view,
  quantity,
  onQuantityChange,
  onDismiss,
  onLeave,
  onSaved,
  onNotThis,
  uncountedRepeats = 0,
}: CatalogConfirmSheetProps) {
  const candidates = view.candidates;
  const repoint = view.repoint ?? null;
  const [chosenId, setChosenId] = useState<number | null>(() => initialCandidateId(candidates));
  const [packFormat, setPackFormat] = useState<CatalogFormat>(
    () => repoint?.packFormat ?? defaultPackFormat(candidates.length === 1 ? candidates[0] : null),
  );
  // From the known sheet's packaging switch: is the code on both boxes? Ticked by default, because
  // asking every time can never record the wrong packaging, while a wrong pin can.
  const [bothPackagings, setBothPackagings] = useState(true);
  const [addInstead, setAddInstead] = useState(false);
  const [state, setState] = useState<ScanSaveState>(INITIAL_ACTION_STATE);
  const [pending, startTransition] = useTransition();
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const formId = `scan-catalog-${uid}`;
  const chosen = candidates.find((c) => c.catalogItemId === chosenId) ?? null;
  const several = candidates.length > 1;
  const lastPaid = view.defaults.lastPricePaidCents;

  const pack = chosen ? effectivePackFormat(chosen.format, packFormat) : packFormat;
  const owned = chosen?.owned?.[pack] ?? null;
  const ordered = owned && !owned.archived ? owned.orderedSpools : [];
  const receiving = ordered.length > 0 && !addInstead;
  const receiveN = receiveCount(ordered.length, quantity);
  const archived = Boolean(owned?.archived) && !receiving;
  const yours = chosen ? ownedInPackaging(chosen, pack) : false;

  function choose(c: CatalogCandidateView) {
    setChosenId(c.catalogItemId);
    setPackFormat(defaultPackFormat(c));
    setAddInstead(false);
    setState(INITIAL_ACTION_STATE);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !chosen || archived) return;
    const formData = new FormData(event.currentTarget);
    formData.set("raw", view.payload.raw);
    formData.set("format", view.payload.format ?? "");
    formData.set("source", view.payload.source);
    formData.set("catalogItemId", String(chosen.catalogItemId));
    formData.set("packFormat", pack);
    if (receiving) formData.set("receiveSpoolIds", ordered.slice(0, receiveN).map((s) => s.id).join(","));
    if (repoint) {
      formData.set("repointBarcodeId", String(repoint.barcodeId));
      formData.set("bothPackagings", bothPackagings ? "1" : "0");
    }
    const label = `${catalogHeading(chosen)} ${chosen.colorName}`;
    const kind = receiving ? "received" : "added";
    startTransition(async () => {
      let result: ScanSaveState;
      try {
        result = await addCatalogScanAction(INITIAL_ACTION_STATE, formData);
      } catch {
        result = { ok: false, message: "Couldn't reach Spoolroom, so nothing was saved. Check the connection and try again." };
      }
      setState(result);
      if (result.ok && result.codes && result.spoolIds) {
        onSaved({ kind, codes: result.codes, spoolIds: result.spoolIds }, label);
      }
    });
  }

  const provenanceFor = chosen ?? candidates[0];
  const primaryLabel = !chosen ? "Pick the color first" : receiving ? receiveButtonLabel(receiveN) : addButtonLabel(quantity);

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        // Closing while a save is in flight is fine: the save still finishes and its toast shows.
        if (!o) onDismiss();
      }}
      title={several && !chosen ? "Which one is it?" : receiving ? "On order" : "Add to inventory"}
      description={
        <>
          Barcode <span className="mono">{view.display}</span>
          {several ? ` matches ${candidates.length} catalog colors.` : null}
        </>
      }
      footer={
        <div className="flex w-full flex-col gap-2">
          {ordered.length > 0 ? (
            <Button
              variant="ghost"
              size="block"
              disabled={pending}
              onClick={() => {
                setState(INITIAL_ACTION_STATE);
                setAddInstead(receiving);
              }}
            >
              {receiving ? "Add as new spool instead" : "Mark the ordered spool received instead"}
            </Button>
          ) : null}
          <Button
            type="submit"
            form={formId}
            variant="primary"
            size="block"
            disabled={pending || !chosen || archived}
            data-testid="scan-confirm-primary"
          >
            {pending ? (receiving ? "Saving…" : "Adding…") : primaryLabel}
          </Button>
        </div>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="flex flex-col gap-4 pb-1" noValidate data-testid="scan-catalog-sheet">
        {several ? (
          <fieldset className="flex min-w-0 flex-col gap-1.5" data-testid="scan-catalog-candidates">
            <legend className="label mb-1.5">Pick the one on the box</legend>
            <div className="surface divide-y divide-line overflow-hidden">
              {candidates.map((c) => {
                const selected = c.catalogItemId === chosenId;
                return (
                  <label
                    key={c.catalogItemId}
                    data-testid="scan-catalog-candidate"
                    className={cn(
                      "flex min-h-[3.25rem] cursor-pointer items-start gap-3 px-3 py-2.5 transition-colors duration-150 ease-out hover:bg-hover",
                      selected && "bg-hotend-soft",
                    )}
                  >
                    <input
                      type="radio"
                      name={`${uid}-candidate`}
                      className="mt-1 size-5 shrink-0 accent-[var(--hotend)]"
                      checked={selected}
                      disabled={pending}
                      onChange={() => choose(c)}
                    />
                    <CandidateText candidate={c} size="md" />
                  </label>
                );
              })}
            </div>
          </fieldset>
        ) : chosen ? (
          <div className="rounded-[var(--radius-control)] border border-line p-3" data-testid="scan-catalog-candidate">
            <CandidateText candidate={chosen} size="lg" />
          </div>
        ) : null}

        {provenanceFor ? (
          <p className="flex items-start gap-2 text-sm text-fg-2" data-testid="scan-catalog-provenance">
            <BookOpenCheck className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" />
            <span>
              {catalogProvenance(provenanceFor)}
              {yours ? (
                <>
                  {" "}
                  <Pill tone="green">In your catalog</Pill>
                </>
              ) : null}
            </span>
          </p>
        ) : null}

        {repoint ? (
          <div className="flex flex-col gap-2" data-testid="scan-catalog-repoint">
            <p className="text-sm text-fg-2">
              This barcode was saved for <span className="font-medium text-fg">{repoint.fromProductLabel}</span> ({repoint.fromFormat}).
            </p>
            <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-[var(--radius-control)] border border-line p-3">
              <input
                type="checkbox"
                className="mt-0.5 size-5 shrink-0 accent-[var(--hotend)]"
                checked={bothPackagings}
                disabled={pending}
                onChange={(e) => {
                  setBothPackagings(e.target.checked);
                  setState(INITIAL_ACTION_STATE);
                }}
                data-testid="scan-catalog-both-packagings"
              />
              <span className="text-sm text-fg">
                This barcode is on both spool and refill boxes
                <span className="muted block text-xs">
                  {bothPackagings
                    ? "Spoolroom asks Spool or Refill every time you scan it."
                    : "The barcode is saved for the packaging you pick here instead."}
                </span>
              </span>
            </label>
          </div>
        ) : null}

        {uncountedRepeats > 0 ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-sunken p-3 text-sm text-fg" role="status" data-testid="scan-catalog-repeat-ask">
            Scanned again, not counted: this barcode is on spool and refill boxes. Same packaging? Raise How many. The other one? Add
            this box first, then scan that one.
          </p>
        ) : null}

        {chosen && chosen.format === null ? (
          <Field label="Packaging" hint={packagingHint(chosen)}>
            <SegmentedControl
              name="packFormat"
              options={PACK_OPTIONS}
              value={packFormat}
              onChange={(v) => {
                setPackFormat(v);
                setAddInstead(false);
                setState(INITIAL_ACTION_STATE);
              }}
              disabled={pending}
            />
          </Field>
        ) : null}

        {archived && owned ? (
          <p className="notice-error" role="alert">
            <span>
              You archived this product.{" "}
              <Link href={`/catalog/${owned.productId}`} className="link" onClick={onLeave}>
                Unarchive it in the catalog
              </Link>{" "}
              to add spools.
            </span>
          </p>
        ) : null}

        {receiving ? (
          <p className="flex items-start gap-2 text-sm text-fg-2">
            <PackageCheck className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" />
            <span>
              {ordered.length === 1 ? "1 spool" : `${ordered.length} spools`} of this on order:{" "}
              <span className="mono">{ordered.map((s) => s.code).join(", ")}</span>
            </span>
          </p>
        ) : null}

        {chosen ? (
          <>
            <Field label={receiving ? "How many arrived?" : "How many?"} error={fieldError(state, "quantity") ?? fieldError(state, "spoolIds")}>
              <QuantityStepper
                name="quantity"
                value={receiving ? receiveN : quantity}
                onChange={onQuantityChange}
                min={1}
                max={receiving ? ordered.length : 100}
              />
            </Field>

            {receiving ? null : (
              <Field
                label="Price paid"
                hint={lastPaid !== null ? `Per spool. Last paid ${formatMoney(lastPaid, view.defaults.currency)}.` : "Per spool."}
                error={fieldError(state, "pricePaidCents")}
                optional
              >
                <NumberInput
                  name="pricePaidCents"
                  unit={view.defaults.currencyUnit}
                  defaultValue={view.defaults.priceText}
                  placeholder="0.00"
                  enterKeyHint="done"
                />
              </Field>
            )}

            <Field label="Location" error={fieldError(state, "locationId")}>
              <Select name="locationId" defaultValue={view.defaults.locationId === null ? "" : String(view.defaults.locationId)}>
                <option value="">No location</option>
                {view.locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </Select>
            </Field>

            {receiving ? null : (
              <details className="group" open={Boolean(fieldError(state, "batchNumber")) || undefined}>
                <summary className="link inline-flex min-h-11 cursor-pointer items-center text-sm lg:min-h-0">More</summary>
                <div className="mt-3 flex flex-col gap-4">
                  <Field label="Batch number" error={fieldError(state, "batchNumber")} optional>
                    <Input name="batchNumber" autoComplete="off" autoCapitalize="characters" />
                  </Field>
                  <p className="muted text-sm">
                    Unboxing a whole order with shipping and tax?{" "}
                    <Link href="/receive" className="link" onClick={onLeave}>
                      Receive a delivery
                    </Link>
                  </p>
                </div>
              </details>
            )}
          </>
        ) : null}

        {state.message && !state.ok ? (
          <p className="notice-error" role="alert">
            {state.fieldErrors?.catalogItemId ?? state.message}
          </p>
        ) : null}

        <p className="muted text-sm">
          Box doesn&apos;t match?{" "}
          <button
            type="button"
            className="link inline-flex min-h-11 items-center lg:min-h-0"
            disabled={pending}
            onClick={onNotThis}
            data-testid="scan-catalog-not-this"
          >
            Not this? Pick the product
          </button>
        </p>
      </form>
    </Sheet>
  );
}

/**
 * One catalog color, stacked so nothing is cut off on a phone: brand + line on a line that wraps,
 * then the swatch with its full name and hex, then weight, packaging and code.
 */
function CandidateText({ candidate: c, size }: { candidate: CatalogCandidateView; size: "md" | "lg" }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1.5">
      <span className="text-sm font-medium break-words text-fg">{catalogHeading(c)}</span>
      <Swatch name={c.colorName} hex={swatchHex(c)} size={size} wrap />
      <span className="muted text-xs break-words">{catalogDetail(c, c.netWeightG, c.format)}</span>
    </span>
  );
}
