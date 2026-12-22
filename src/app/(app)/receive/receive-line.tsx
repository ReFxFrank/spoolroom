"use client";

import { AlertTriangle, Check, PackageSearch, X } from "lucide-react";
import { LabelPhotoButton } from "@/components/label-photo/label-photo-button";
import type { LabelConfirmed } from "@/components/label-photo/label-photo-logic";
import { catalogDetail, catalogHeading, catalogProvenance, packagingHint } from "@/components/scan-flow/flow-logic";
import { ProductThumb } from "@/components/pictures/product-thumb";
import { cleanHexes, Swatch, SwatchDisc } from "@/components/swatch";
import { Field, Input, NumberInput } from "@/components/forms/field";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented";
import { Pill } from "@/components/ui/status-pill";
import { QuantityStepper } from "@/components/ui/stepper";
import type { CatalogFormat } from "@/lib/catalog/types";
import { pickerSwatchHex } from "@/lib/inventory/product-search";
import { cn } from "@/lib/utils";
import {
  catalogPackFormat,
  chosenCandidate,
  MAX_LINE_QUANTITY,
  orderedSpoolBlocker,
  shortName,
  suggestedOrder,
  type CatalogChoice,
  type LineProduct,
  type ReceiveLine,
} from "./receive-logic";

const PACK_OPTIONS = [
  { value: "spool", label: "Spool" },
  { value: "refill", label: "Refill" },
] as const;

function choiceHex(c: CatalogChoice): string | readonly string[] | null {
  return c.hexes.length > 1 ? c.hexes : (c.hex ?? c.hexes[0] ?? null);
}

type ReceiveLineRowProps = {
  line: ReceiveLine;
  /** 0-based position, shown as "Line N" to match the save's messages. */
  index: number;
  session: { vendor: string; orderNumber: string };
  errors: Record<string, string>;
  moneyUnit: string;
  /** Just added or bumped by a scan: briefly highlighted. */
  fresh: boolean;
  /** A product lookup for this line is in flight. */
  busy: boolean;
  onQuantity: (quantity: number) => void;
  onPrice: (text: string) => void;
  onBatch: (text: string) => void;
  onRemove: () => void;
  onPickProduct: () => void;
  /** Unknown code: the owner read the box label and confirmed a product (or chose to enter it). */
  onLabel: (confirmed: LabelConfirmed) => void;
  /** The whole screen is busy (saving): the label button is disabled too. */
  disabled?: boolean;
  onSuggestion: (product: LineProduct) => void;
  onConfirmBarcode: () => void;
  onToggleOrdered: (spoolId: number) => void;
  onUseOrder: (order: { vendor: string; orderNumber: string }) => void;
  /** Catalog line: the owner picked which of the matching colors it is. */
  onChooseCatalog: (catalogItemId: number) => void;
  /** Catalog line whose GTIN doesn't say: spool or refill. */
  onCatalogFormat: (format: CatalogFormat) => void;
};

/**
 * One line of the delivery: swatch (hex + color name), product, the scanned code and what will
 * happen to it, quantity, price per spool, optional batch number, and ordered spools to receive.
 * An unknown code shows "needs a product" with the brand's suggestions until one is picked. A
 * catalog GTIN match shows its color like a product, with where the match comes from (several
 * matches: pick one; packaging unknown: Spool / Refill); the save turns it into a product.
 */
export function ReceiveLineRow({
  line,
  index,
  session,
  errors,
  moneyUnit,
  fresh,
  busy,
  onQuantity,
  onPrice,
  onBatch,
  onRemove,
  onPickProduct,
  onLabel,
  disabled = false,
  onSuggestion,
  onConfirmBarcode,
  onToggleOrdered,
  onUseOrder,
  onChooseCatalog,
  onCatalogFormat,
}: ReceiveLineRowProps) {
  const { product, barcode } = line;
  const catalog = !product && line.catalog ? line.catalog : null;
  const chosen = catalog ? chosenCandidate(line) : null;
  const shown = product ?? chosen;
  const name = shown ? `${shown.brandName} ${shortName(shown)}` : `Code ${barcode?.display ?? ""}`;
  const ticked = line.markOrderedSpoolIds.length;
  const order = suggestedOrder(line, session);
  const titleId = `receive-line-${line.key}`;
  const lineError = errors._line ?? errors.productId;

  return (
    <li
      aria-labelledby={titleId}
      data-line-key={line.key}
      className={cn("receive-line", fresh && "receive-line-fresh")}
      data-testid={catalog ? "receive-catalog-line" : undefined}
    >
      <div className="receive-item">
        {product ? (
          <ProductThumb product={product} picture={product.picture} size="md" />
        ) : chosen ? (
          <ProductThumb product={{ storeHex: null, colorHexes: chosen.hexes.length ? chosen.hexes : chosen.hex ? [chosen.hex] : [], format: chosen.format ?? catalog?.packFormat, line: chosen.line, material: chosen.material }} picture={null} size="md" />
        ) : null}
        <div className="receive-item-text flex min-w-0 flex-col gap-1.5">
          <p id={titleId} className="flex min-w-0 items-baseline gap-2">
            <span className="shrink-0 text-sm text-fg-muted tabular">{index + 1}.</span>
            <span className={cn("min-w-0 font-semibold break-words text-fg", !shown && "text-lg")}>
              {shown ? name : catalog ? "Which color is it?" : "Needs a product"}
            </span>
            {!shown && line.quantity > 1 ? (
              <span className="shrink-0 text-sm text-fg-muted tabular">× {line.quantity}</span>
            ) : null}
          </p>
          {product ? (
            <ColorOf name={product.colorName} hex={pickerSwatchHex(product)} />
          ) : chosen ? (
            <>
              <ColorOf name={chosen.colorName} hex={choiceHex(chosen)} />
              <p className="muted text-sm">{catalogDetail(chosen, chosen.netWeightG, catalogPackFormat(line))}</p>
            </>
          ) : null}
          {barcode ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-muted">
              <span className="mono break-all">{barcode.display}</span>
              <BarcodeNote line={line} />
            </div>
          ) : null}
        </div>
        <Button variant="ghost" size="icon" className="-mt-1.5 -mr-2 shrink-0" onClick={onRemove} aria-label={`Remove ${name}`}>
          <X className="size-5" aria-hidden="true" />
        </Button>
      </div>

      {barcode?.invalidCheckDigit ? (
        <p className="flex items-start gap-2 text-sm text-fg">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
          This code&apos;s check digit is wrong, so it was probably misread. Remove the line and scan the box again.
        </p>
      ) : null}

      {line.barcodeStatus === "unverified" && product ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="w-full text-sm text-fg-2">Catalog match, not confirmed yet. Is this the right product?</p>
          <Button size="sm" onClick={onConfirmBarcode}>
            <Check className="size-4" aria-hidden="true" />
            Yes, that&apos;s it
          </Button>
          <Button size="sm" variant="ghost" onClick={onPickProduct}>
            Change product
          </Button>
        </div>
      ) : null}

      {catalog ? (
        <div className="flex flex-col gap-3">
          {catalog.candidates.length > 1 ? (
            <fieldset className="flex min-w-0 flex-col gap-1">
              <legend className="label">Pick the one on the box</legend>
              {catalog.candidates.map((c) => (
                <label
                  key={c.catalogItemId}
                  className="flex min-h-11 cursor-pointer items-center gap-3 lg:min-h-9"
                  data-testid="receive-catalog-candidate"
                >
                  <input
                    type="radio"
                    name={`catalog-${line.key}`}
                    className="size-5 shrink-0"
                    checked={catalog.chosenId === c.catalogItemId}
                    onChange={() => onChooseCatalog(c.catalogItemId)}
                  />
                  <Swatch name={c.colorName} hex={choiceHex(c)} size="xs" layout="inline" />
                  <span className="muted min-w-0 text-sm break-words">{catalogHeading(c)}</span>
                </label>
              ))}
            </fieldset>
          ) : null}
          <p className="text-sm text-fg-2" data-testid="receive-catalog-provenance">
            {catalogProvenance(chosen ?? catalog.candidates[0])} Saved as a product when you save.
          </p>
          {chosen && chosen.format === null ? (
            <Field label="Packaging" hint={packagingHint(chosen, "receive")}>
              <SegmentedControl
                name={`pack-${line.key}`}
                size="sm"
                options={PACK_OPTIONS}
                value={catalog.packFormat}
                onChange={(v) => onCatalogFormat(v)}
              />
            </Field>
          ) : null}
          <Button size="sm" variant="ghost" className="-ml-3 self-start" onClick={onPickProduct} disabled={busy}>
            <PackageSearch className="size-4" aria-hidden="true" />
            Not this? Pick the product
          </Button>
        </div>
      ) : null}

      {!shown && !catalog ? (
        <div className="flex flex-col gap-2">
          {line.suggestions.length > 0 ? (
            <div className="min-w-0">
              <p className="label" id={`${titleId}-suggest`}>
                {line.brandGuess ? `${line.brandGuess} products` : "Suggestions"}
              </p>
              <div role="group" aria-labelledby={`${titleId}-suggest`} className="flex flex-wrap gap-2">
                {line.suggestions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className="chip max-w-full flex-wrap gap-x-2 gap-y-1 rounded-[1.375rem] py-2 text-left whitespace-normal"
                    onClick={() => onSuggestion(s)}
                    disabled={busy}
                  >
                    <span className="shrink-0">{s.line?.trim() || s.material}</span>
                    <Swatch name={s.colorName} hex={pickerSwatchHex(s)} size="xs" layout="inline" wrap />
                  </button>
                ))}
              </div>
            </div>
          ) : line.brandGuess ? (
            <p className="text-sm text-fg-2">Looks like a {line.brandGuess} code.</p>
          ) : null}
          <Button className="self-start" onClick={onPickProduct} disabled={busy}>
            <PackageSearch className="size-4" aria-hidden="true" />
            {busy ? "Looking up…" : "Pick the product"}
          </Button>
          {/* Third-party boxes often have no catalog GTIN: the label names the product. */}
          <LabelPhotoButton
            label="Read the label"
            showLibrary={false}
            scannedCode={barcode?.code ?? null}
            disabled={busy || disabled}
            reviewDescription="Pick the product for this code. It's added to this delivery, and the code is remembered when you save."
            onConfirm={onLabel}
          />
          <p className="field-hint mt-0">The code is saved with the product, so the next box scans instantly.</p>
        </div>
      ) : !shown ? null : (
        <div className="flex flex-col gap-1">
          <div className="receive-figures">
            <QuantityStepper
              name={`quantity-${line.key}`}
              aria-label={`Spools of ${name}`}
              value={line.quantity}
              onChange={onQuantity}
              min={1}
              max={MAX_LINE_QUANTITY}
            />
            <Field label="Price per spool" optional error={errors.pricePaidCents} className="receive-price">
              <NumberInput
                name={`price-${line.key}`}
                unit={moneyUnit}
                value={line.priceText}
                onChange={(e) => onPrice(e.target.value)}
                placeholder="0.00"
                enterKeyHint="done"
              />
            </Field>
          </div>
          {errors.quantity ? <p className="field-error mt-0">{errors.quantity}</p> : null}
          {ticked > 0 ? <p className="field-hint mt-0">{`${ticked} from the order, ${line.quantity - ticked} new`}</p> : null}
          <details open={line.batchNumber !== "" || Boolean(errors.batchNumber) || undefined}>
            <summary className="scan-more">Batch number</summary>
            <Field label="Batch number" optional error={errors.batchNumber} className="pb-2">
              <Input
                name={`batch-${line.key}`}
                value={line.batchNumber}
                onChange={(e) => onBatch(e.target.value)}
                maxLength={120}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                enterKeyHint="done"
              />
            </Field>
          </details>
        </div>
      )}

      {(product || chosen) && line.orderedSpools.length > 0 ? (
        <fieldset className="flex min-w-0 flex-col gap-1">
          <legend className="label">On order</legend>
          <p className="field-hint mt-0 mb-1">Ticked spools are marked received instead of adding new ones.</p>
          {line.orderedSpools.map((s) => {
            const checked = line.markOrderedSpoolIds.includes(s.id);
            const blocked = checked ? orderedSpoolBlocker(s, session) : null;
            return (
              <label key={s.id} className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 lg:min-h-9">
                <input
                  type="checkbox"
                  className="size-5 shrink-0"
                  checked={checked}
                  onChange={() => onToggleOrdered(s.id)}
                />
                <span className="mono shrink-0 text-xs text-fg-2">{s.code}</span>
                <span className="min-w-0 text-sm break-words text-fg-muted">
                  {s.orderNumber ? `Order ${s.orderNumber}` : s.purchaseId ? "On a purchase" : "No order"}
                  {s.vendor ? ` · ${s.vendor}` : ""}
                </span>
                {blocked ? <AlertTriangle className="size-4 shrink-0 text-warning" aria-label="Can't receive with this order" /> : null}
              </label>
            );
          })}
          {order ? (
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <p className="text-sm text-fg-2">
                Ticked spools are on order {order.orderNumber}. Receive this delivery against it?
              </p>
              <Button size="sm" onClick={() => onUseOrder(order)}>
                Use order {order.orderNumber}
              </Button>
            </div>
          ) : null}
          {errors.markOrderedSpoolIds ? <p className="field-error">{errors.markOrderedSpoolIds}</p> : null}
        </fieldset>
      ) : null}

      {lineError ? (
        <p className="field-error mt-0" role="alert">
          {lineError}
        </p>
      ) : null}
    </li>
  );
}

/** Disc and hex; the line's title just above ends with the color's name. */
function ColorOf({ name, hex }: { name: string; hex: string | readonly string[] | null }) {
  return (
    <span className="flex items-center gap-2 text-sm text-fg-2">
      <SwatchDisc name={name} hex={hex} size="sm" />
      <span className="mono min-w-0 [overflow-wrap:anywhere]">{cleanHexes(hex).join(" / ") || "No hex"}</span>
    </span>
  );
}

function BarcodeNote({ line }: { line: ReceiveLine }) {
  switch (line.barcodeStatus) {
    case "learn":
      return <Pill>{line.product ? "New code, saved with this product" : "New code"}</Pill>;
    case "unverified":
      return <Pill tone="outline">Catalog match</Pill>;
    case "confirmed":
      return <Pill>Confirmed</Pill>;
    case "catalog":
      return <Pill>Catalog match, saved with this color</Pill>;
    case "known":
      return line.product && line.barcodeProductId !== line.product.id ? (
        <Pill tone="hot">Saved for another product</Pill>
      ) : null;
    default:
      return null;
  }
}
