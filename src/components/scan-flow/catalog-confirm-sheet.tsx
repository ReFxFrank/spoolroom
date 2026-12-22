"use client";

import Link from "next/link";
import { useId, useState, useTransition, type FormEvent } from "react";
import { addCatalogScanAction } from "@/app/(app)/scan/actions";
import { INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { ProductThumb } from "@/components/pictures/product-thumb";
import { Swatch } from "@/components/swatch";
import { Field } from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented";
import { Sheet } from "@/components/ui/sheet";
import { Pill } from "@/components/ui/status-pill";
import type { CatalogFormat } from "@/lib/catalog/types";
import { ConfirmFields, ConfirmFooter, OtherwiseLine } from "./confirm-fields";
import type { ConfirmSaved } from "./confirm-sheet";
import {
  catalogDetail,
  catalogHeading,
  catalogProvenance,
  defaultPackFormat,
  effectivePackFormat,
  initialCandidateId,
  ownedInPackaging,
  packagingHint,
  receiveCount,
  sealedText,
} from "./flow-logic";
import type { CatalogCandidateView, CatalogScanView, ScanSaveState } from "./flow-types";
import { OpenedBox } from "./opened-box";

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

/** A catalog color as the pictures want it, in the packaging that is chosen. */
function candidateLook(c: CatalogCandidateView, format: CatalogFormat | null) {
  return { colorName: c.colorName, storeHex: c.hex, colorHexes: c.hexes, format: format ?? "spool", line: c.line, material: c.material } as const;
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
        <ConfirmFooter
          formId={formId}
          pending={pending}
          disabled={!chosen || archived}
          receiving={receiving}
          hasOrder={ordered.length > 0}
          onSwitch={() => {
            setState(INITIAL_ACTION_STATE);
            setAddInstead(receiving);
          }}
          count={receiving ? receiveN : quantity}
          label={chosen ? undefined : "Pick the color first"}
          error={state.ok ? null : (state.fieldErrors?.catalogItemId ?? state.message)}
        />
      }
    >
      <form id={formId} onSubmit={handleSubmit} noValidate data-testid="scan-catalog-sheet">
        {several ? (
          <fieldset className="min-w-0" data-testid="scan-catalog-candidates">
            <legend className="label">Pick the one on the box</legend>
            <div className="rows rows-closed">
              {candidates.map((c) => (
                <label key={c.catalogItemId} data-testid="scan-catalog-candidate" className="scan-choice">
                  <ProductThumb product={candidateLook(c, c.format)} picture={null} />
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="text-sm font-semibold break-words text-fg">{catalogHeading(c)}</span>
                    <Swatch name={c.colorName} hex={swatchHex(c)} size="sm" wrap />
                    <span className="muted text-sm break-words">{catalogDetail(c, c.netWeightG, c.format)}</span>
                  </span>
                  <input
                    type="radio"
                    name={`${uid}-candidate`}
                    className="size-5 shrink-0"
                    checked={c.catalogItemId === chosenId}
                    disabled={pending}
                    onChange={() => choose(c)}
                  />
                </label>
              ))}
            </div>
          </fieldset>
        ) : chosen ? (
          <OpenedBox
            product={candidateLook(chosen, pack)}
            picture={owned?.picture}
            title={catalogHeading(chosen)}
            detail={catalogDetail(chosen, chosen.netWeightG, chosen.format)}
            aside={sealedText(owned?.sealed)}
            testId="scan-catalog-candidate"
          />
        ) : null}

        {provenanceFor ? (
          <p className="pt-2 pb-3 text-sm text-fg-2" data-testid="scan-catalog-provenance">
            {catalogProvenance(provenanceFor)}
            {yours ? (
              <>
                {" "}
                <Pill>In your catalog</Pill>
              </>
            ) : null}
          </p>
        ) : null}

        {repoint ? (
          <div className="flex flex-col gap-1 pb-3" data-testid="scan-catalog-repoint">
            <p className="text-sm text-fg-2">
              This barcode was saved for <span className="font-medium text-fg">{repoint.fromProductLabel}</span> ({repoint.fromFormat}).
            </p>
            <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
              <input
                type="checkbox"
                className="mt-0.5 size-5 shrink-0"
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
          <p className="mb-3 text-sm text-fg" role="status" data-testid="scan-catalog-repeat-ask">
            Scanned again, not counted: this barcode is on spool and refill boxes. Same packaging? Raise How many. The other one? Add
            this box first, then scan that one.
          </p>
        ) : null}

        {chosen && chosen.format === null ? (
          <Field label="Packaging" hint={packagingHint(chosen)} className="pb-3">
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
          <p className="notice-error mb-3" role="alert">
            <span>
              You archived this product.{" "}
              <Link href={`/catalog/${owned.productId}`} className="link" onClick={onLeave}>
                Unarchive it in the catalog
              </Link>{" "}
              to add spools.
            </span>
          </p>
        ) : null}

        {chosen ? (
          <ConfirmFields
            state={state}
            defaults={view.defaults}
            locations={view.locations}
            ordered={ordered}
            receiving={receiving}
            receiveN={receiveN}
            quantity={quantity}
            onQuantityChange={onQuantityChange}
            onLeave={onLeave}
          />
        ) : null}

        <OtherwiseLine
          question="Box doesn't match?"
          action="Not this? Pick the product"
          disabled={pending}
          onClick={onNotThis}
          testId="scan-catalog-not-this"
        />
      </form>
    </Sheet>
  );
}
