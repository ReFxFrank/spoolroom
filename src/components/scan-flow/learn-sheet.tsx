"use client";

import { ChevronRight } from "lucide-react";
import { useEffect, useId, useState, useTransition, type FormEvent } from "react";
import { learnScanAction, loadLearnPickerAction } from "@/app/(app)/scan/actions";
import { CatalogPicker } from "@/components/catalog-picker/catalog-picker";
import { fieldError, fieldValue, INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { ColorInput } from "@/components/forms/color-input";
import { LabelPhotoButton } from "@/components/label-photo/label-photo-button";
import { labelBambuCode, type LabelConfirmed } from "@/components/label-photo/label-photo-logic";
import { ProductThumb } from "@/components/pictures/product-thumb";
import { codeGroups } from "@/components/scanner/lock";
import { Swatch } from "@/components/swatch";
import { Button } from "@/components/ui/button";
import { Field, Input, NumberInput } from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented";
import { Sheet } from "@/components/ui/sheet";
import type { CatalogPick, CatalogSelection } from "@/lib/catalog/types";
import { pickerSwatchHex, type ProductPickerItem } from "@/lib/inventory/product-search";
import { offerPrefix } from "./flow-logic";
import type { KnownScanView, LearnPickerData, ScannedPayload, ScanResolveState } from "./flow-types";

/** What the learn sheet works on: an unknown code, or a seeded mapping the owner said is wrong. */
export interface LearnTarget {
  payload: ScannedPayload;
  code: string;
  display: string;
  invalidCheckDigit: boolean;
  /** Preselects the brand in the picker (from the owner's prefixes, else Bambu Lab's GTIN blocks). */
  brandGuess: { id: number | null; name: string } | null;
  /** First 7 digits the sheet may offer to remember for the chosen brand. */
  prefixCandidate: string | null;
  suggestions: ProductPickerItem[];
  /** Brands and materials for the manual form. Null: load it when the sheet opens. */
  picker: LearnPickerData | null;
  /** The owner said "No" to this seeded product, or "Not this?" on the known sheet: the new choice replaces it. */
  wrongProductLabel?: string | null;
}

type LearnSheetProps = {
  open: boolean;
  target: LearnTarget;
  onDismiss: () => void;
  /** The code is saved; continue to the confirm sheet for its product. */
  onLearned: (view: KnownScanView) => void;
};

type Pending = { productId: number | null; label: string } | null;
type Picked = { selection: CatalogSelection; pick: CatalogPick };
type ManualPrefill = {
  brandName: string | null;
  line: string | null;
  material: string | null;
  /** From a label photo ("Read the label instead"): what was read, as the owner left it. */
  colorName?: string | null;
  storeHex?: string | null;
  netWeightG?: number | null;
  format?: "spool" | "refill" | null;
  diameterMm?: number | null;
  /** A Bambu 5-digit color code (only for a Bambu Lab label). */
  bambuColorCode?: string | null;
};

const PACK_OPTIONS = [
  { value: "spool", label: "Spool" },
  { value: "refill", label: "Refill" },
] as const;

function pickLabel(pick: CatalogPick): string {
  return [pick.brandName, pick.line?.trim() || pick.material, pick.colorName].filter(Boolean).join(" ");
}

/**
 * Learn an unknown barcode once: one tap on a product of the guessed brand, or the cascade catalog
 * picker (search, or brand -> line -> color, the guessed brand preselected; the owner's products and
 * the catalog together), or "Not listed? Enter it yourself" for a quick new product (any brand
 * works). The code is saved against the choice and the flow continues to the confirm sheet, so
 * the next box with this code is instant.
 *
 * When the chosen brand has no barcode prefix covering this code (and isn't Bambu Lab), the sheet
 * offers "Codes starting with 1234567 are <Brand>" (checked) so the next unknown code of that
 * brand opens on it. Only then does a picker choice take an extra "Save barcode" tap.
 */
export function LearnSheet({ open, target, onDismiss, onLearned }: LearnSheetProps) {
  const [mode, setMode] = useState<"pick" | "review" | "new">("pick");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [prefill, setPrefill] = useState<ManualPrefill | null>(null);
  const [picker, setPicker] = useState<LearnPickerData | null>(target.picker);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [state, setState] = useState<ScanResolveState>(INITIAL_ACTION_STATE);
  /** A conflict waiting for "Replace": the product to save the code for. */
  const [conflictFor, setConflictFor] = useState<Pending>(null);
  const [colorName, setColorName] = useState("");
  const [manualBrand, setManualBrand] = useState("");
  const [rememberPrefix, setRememberPrefix] = useState(true);
  const [pending, startTransition] = useTransition();
  const formId = `scan-learn-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const listId = useId().replace(/[^a-zA-Z0-9_-]/g, "");

  // Opened from "No, it's something else": brands and materials aren't loaded yet.
  useEffect(() => {
    if (picker || !open) return;
    let cancelled = false;
    loadLearnPickerAction(INITIAL_ACTION_STATE, new FormData())
      .then((result) => {
        if (cancelled) return;
        if (result.ok && result.picker) setPicker(result.picker);
        else setPickerError(result.message ?? "Couldn't load your brands.");
      })
      .catch(() => {
        if (!cancelled) setPickerError("Couldn't reach Spoolroom. Check the connection and try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [picker, open]);

  // A rejected seeded mapping is replaced without asking again: the owner already said it's wrong.
  const replaceByDefault = Boolean(target.wrongProductLabel);
  const guessedBrand = target.brandGuess?.name ?? null;
  const prefix = target.prefixCandidate;

  function basePayload(learnPrefix: boolean): FormData {
    const fd = new FormData();
    fd.set("raw", target.payload.raw);
    fd.set("format", target.payload.format ?? "");
    fd.set("source", target.payload.source);
    if (learnPrefix) fd.set("learnPrefix", "1");
    return fd;
  }

  function reset() {
    setConflictFor(null);
    setState(INITIAL_ACTION_STATE);
  }

  function run(fd: FormData, label: string) {
    startTransition(async () => {
      let result: ScanResolveState;
      try {
        result = await learnScanAction(INITIAL_ACTION_STATE, fd);
      } catch {
        result = { ok: false, message: "Couldn't reach Spoolroom, so the barcode wasn't saved. Check the connection and try again." };
      }
      setState(result);
      if (result.conflict) {
        setConflictFor({ productId: result.createdProductId ?? (Number(fd.get("productId")) || null), label });
        return;
      }
      setConflictFor(null);
      if (result.ok && result.view?.kind === "known") onLearned(result.view);
      else if (result.ok) setState({ ok: false, message: "That code can't be saved as a product barcode." });
    });
  }

  function learnProduct(productId: number, label: string, learnPrefix = false, replace = replaceByDefault) {
    const fd = basePayload(learnPrefix);
    fd.set("productId", String(productId));
    if (replace) fd.set("replace", "1");
    run(fd, label);
  }

  function learnPicked({ selection, pick }: Picked, learnPrefix: boolean) {
    if (selection.kind === "product") {
      learnProduct(selection.productId, pickLabel(pick), learnPrefix);
      return;
    }
    const fd = basePayload(learnPrefix);
    fd.set("mode", "catalog");
    fd.set("catalogItemId", String(selection.catalogItemId));
    fd.set("packFormat", selection.format);
    fd.set("netWeightG", selection.netWeightG === null ? "" : String(selection.netWeightG));
    if (replaceByDefault) fd.set("replace", "1");
    run(fd, pickLabel(pick));
  }

  function handlePick(selection: CatalogSelection, pick: CatalogPick) {
    if (pending) return;
    reset();
    const next = { selection, pick };
    if (offerPrefix(prefix, pick.brandName, guessedBrand)) {
      // One more look before saving, so the prefix offer (named after the brand) can be unticked.
      setPicked(next);
      setRememberPrefix(true);
      setMode("review");
      return;
    }
    learnPicked(next, false);
  }

  function replaceConflict() {
    if (!conflictFor?.productId) return;
    learnProduct(conflictFor.productId, conflictFor.label, false, true);
  }

  function openManual(p: ManualPrefill | null) {
    const brand = p?.brandName ?? guessedBrand ?? "";
    setPrefill(p);
    setManualBrand(brand);
    setColorName(p?.colorName ?? "");
    setRememberPrefix(true);
    reset();
    setMode("new");
  }

  /** A label photo was confirmed: a match learns the code like a picker tap; "Enter it yourself" opens the form prefilled. */
  function handleLabel(confirmed: LabelConfirmed) {
    if (confirmed.kind === "pick") {
      handlePick(confirmed.selection, confirmed.pick);
      return;
    }
    const p = confirmed.prefill;
    openManual({
      brandName: p.brandName,
      line: p.line,
      material: p.material,
      colorName: p.colorName,
      storeHex: p.storeHex,
      netWeightG: p.netWeightG,
      format: p.format,
      diameterMm: p.diameterMm,
      bambuColorCode: labelBambuCode(p),
    });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (mode === "review") {
      if (picked) learnPicked(picked, rememberPrefix && offerPrefix(prefix, picked.pick.brandName, guessedBrand));
      return;
    }
    if (mode !== "new") return;
    const form = new FormData(event.currentTarget);
    const brandName = String(form.get("brandName") ?? "");
    const fd = basePayload(rememberPrefix && offerPrefix(prefix, brandName, guessedBrand));
    fd.set("mode", "new");
    for (const key of ["brandName", "line", "material", "colorName", "storeHex", "netWeightG", "packFormat", "diameterMm", "bambuColorCode"]) {
      const v = form.get(key);
      fd.set(key, typeof v === "string" ? v : "");
    }
    if (replaceByDefault) fd.set("replace", "1");
    run(fd, `${brandName} ${String(form.get("colorName") ?? "")}`.trim());
  }

  const suggestions = target.suggestions;
  const reviewBrand = mode === "review" ? (picked?.pick.brandName ?? null) : mode === "new" ? manualBrand : null;
  const showPrefixOffer = mode !== "pick" && offerPrefix(prefix, reviewBrand, guessedBrand);
  const failure = state.ok ? null : state.message;
  const primaryLabel = pending ? "Saving…" : mode === "new" ? "Add product and save barcode" : "Save barcode";

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) onDismiss();
      }}
      title={target.wrongProductLabel ? "Which product is it?" : "New barcode"}
      description={
        target.wrongProductLabel
          ? `This barcode was saved for ${target.wrongProductLabel}. Pick the right product and it's fixed for next time.`
          : "This barcode isn't saved yet. Pick its product once and the next scan is instant."
      }
      footer={
        failure || conflictFor || mode !== "pick" ? (
          <div className="flex w-full flex-col gap-2">
            {/* Here and not in the form, where it can be out of sight. */}
            {failure ? (
              <p className="notice-error" role="alert">
                {failure}
              </p>
            ) : null}
            {conflictFor ? (
              <Button variant="danger" size="block" disabled={pending || !conflictFor.productId} onClick={replaceConflict}>
                Replace
              </Button>
            ) : null}
            {mode !== "pick" ? (
              <Button
                type="submit"
                form={formId}
                variant="primary"
                size="block"
                // After a conflict on a just-created product, "Replace" is the way on (no duplicate product).
                disabled={pending || (mode === "new" && state.createdProductId !== undefined)}
                data-testid="scan-learn-primary"
              >
                {primaryLabel}
              </Button>
            ) : null}
          </div>
        ) : undefined
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="flex flex-col gap-5 pb-1" noValidate>
        <div>
          {/* Set apart by margins, so it is still one number to read or copy. */}
          <p className="scan-code">
            {(codeGroups({ text: target.display }) ?? [target.display]).map((group, i) => (
              <span key={i}>{group}</span>
            ))}
          </p>
          {target.invalidCheckDigit ? (
            <p className="mt-1 text-sm text-fg-2" role="note">
              The check digit doesn&apos;t match, so this was probably misread. Scan it again, or save it if the number matches the box.
            </p>
          ) : null}
        </div>

        {mode === "pick" ? (
          <>
            <section aria-label="Read the label" className="flex flex-col gap-1.5">
              <LabelPhotoButton
                label="Read the label instead"
                materialize={false}
                scannedCode={target.code}
                disabled={pending}
                reviewDescription="Pick the product and this barcode is saved for it. Nothing is saved until you choose."
                onConfirm={handleLabel}
              />
            </section>

            {suggestions.length > 0 ? (
              <section aria-labelledby={`${listId}-guess`}>
                <h3 id={`${listId}-guess`} className="label">
                  {target.brandGuess ? `Looks like ${target.brandGuess.name}` : "Suggestions"}
                </h3>
                <ul className="rows rows-closed">
                  {suggestions.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => learnProduct(item.id, item.label)}
                        data-testid="scan-learn-suggestion"
                        className="scan-choice w-full text-left"
                      >
                        <ProductThumb product={item} picture={null} />
                        <span className="flex min-w-0 flex-1 flex-col gap-1">
                          <span className="text-sm break-words text-fg-2">
                            {[item.brandName, item.line ?? item.material].filter(Boolean).join(" ")}
                          </span>
                          <Swatch name={item.colorName} hex={pickerSwatchHex(item)} size="sm" wrap />
                        </span>
                        <ChevronRight className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : target.brandGuess ? (
              <p className="text-sm text-fg-2">Looks like a {target.brandGuess.name} code.</p>
            ) : null}

            <section aria-label="Find the product" data-testid="scan-learn-picker">
              {suggestions.length > 0 ? <h3 className="label mb-1.5">Or find it</h3> : null}
              <CatalogPicker
                initialBrandName={guessedBrand}
                onSelect={handlePick}
                onManual={(p) => openManual(p)}
                busy={pending}
              />
            </section>

            <Button variant="secondary" size="block" disabled={pending} onClick={() => openManual(null)}>
              New product
            </Button>
          </>
        ) : mode === "review" && picked ? (
          <>
            <div>
              <Swatch name={picked.pick.colorName} hex={picked.pick.hex} size="lg" wrap nameClassName="text-2xl leading-7 font-bold tracking-tight" />
              <div className="mt-3">
                <p className="font-semibold break-words text-fg">
                  {[picked.pick.brandName, picked.pick.line?.trim() || picked.pick.material].filter(Boolean).join(" ")}
                </p>
                <p className="text-sm text-fg-2">
                  {picked.selection.kind === "catalog"
                    ? [picked.selection.format === "refill" ? "Refill" : "Spool", picked.selection.netWeightG ? `${picked.selection.netWeightG} g` : null]
                        .filter(Boolean)
                        .join(" · ")
                    : "In your catalog"}
                </p>
              </div>
            </div>
            {showPrefixOffer ? (
              <PrefixOffer prefix={prefix!} brand={picked.pick.brandName} checked={rememberPrefix} onChange={setRememberPrefix} />
            ) : null}
            <button
              type="button"
              className="link inline-flex min-h-11 items-center self-start text-sm lg:min-h-6"
              disabled={pending}
              onClick={() => {
                setPicked(null);
                reset();
                setMode("pick");
              }}
            >
              Pick something else
            </button>
          </>
        ) : (
          <>
            <Field label="Brand" required error={fieldError(state, "brandName")}>
              <Input
                name="brandName"
                list={`${listId}-brands`}
                value={manualBrand}
                onChange={(e) => setManualBrand(e.target.value)}
                autoComplete="off"
                autoCapitalize="words"
                enterKeyHint="next"
                placeholder="e.g. Polymaker"
              />
            </Field>
            <datalist id={`${listId}-brands`}>
              {(picker?.brands ?? []).map((b) => (
                <option key={b.id} value={b.name} />
              ))}
            </datalist>

            <Field label="Line" optional error={fieldError(state, "line")}>
              <Input
                name="line"
                defaultValue={fieldValue(state, "line") ?? prefill?.line ?? ""}
                autoComplete="off"
                autoCapitalize="words"
                enterKeyHint="next"
                placeholder="e.g. PolyTerra PLA"
              />
            </Field>

            <div className="grid grid-cols-2 gap-3">
              <Field label="Material" required error={fieldError(state, "material")}>
                <Input
                  name="material"
                  list={`${listId}-materials`}
                  defaultValue={fieldValue(state, "material") ?? prefill?.material ?? "PLA"}
                  autoComplete="off"
                  autoCapitalize="characters"
                  enterKeyHint="next"
                />
              </Field>
              <Field label="Net weight" required error={fieldError(state, "netWeightG")}>
                <NumberInput
                  name="netWeightG"
                  unit="g"
                  defaultValue={fieldValue(state, "netWeightG") ?? (prefill?.netWeightG ? String(prefill.netWeightG) : "1000")}
                  enterKeyHint="next"
                />
              </Field>
            </div>
            <datalist id={`${listId}-materials`}>
              {(picker?.materials ?? []).map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            {pickerError ? <p className="muted text-sm">{pickerError}</p> : null}

            <Field label="Color name" required hint="As printed on the label." error={fieldError(state, "colorName")}>
              <Input
                name="colorName"
                defaultValue={fieldValue(state, "colorName") ?? prefill?.colorName ?? ""}
                onChange={(e) => setColorName(e.target.value)}
                autoComplete="off"
                autoCapitalize="words"
                enterKeyHint="next"
                placeholder="e.g. Teal"
              />
            </Field>

            <ColorInput
              name="storeHex"
              label="Hex"
              optional
              hint="Leave blank if you don't know it."
              defaultValue={fieldValue(state, "storeHex") ?? prefill?.storeHex ?? ""}
              swatchName={colorName.trim() || "New color"}
              error={fieldError(state, "storeHex")}
            />

            <Field label="Spool or refill" error={fieldError(state, "format")}>
              <SegmentedControl
                name="packFormat"
                options={PACK_OPTIONS}
                defaultValue={(fieldValue(state, "packFormat") ?? prefill?.format) === "refill" ? "refill" : "spool"}
              />
            </Field>
            {/* Read from a label photo and checked there; not worth a field of their own here. */}
            {prefill?.diameterMm === 1.75 || prefill?.diameterMm === 2.85 ? (
              <input type="hidden" name="diameterMm" value={String(prefill.diameterMm)} />
            ) : null}
            {prefill?.bambuColorCode ? <input type="hidden" name="bambuColorCode" value={prefill.bambuColorCode} /> : null}

            {showPrefixOffer ? (
              <PrefixOffer prefix={prefix!} brand={manualBrand.trim()} checked={rememberPrefix} onChange={setRememberPrefix} />
            ) : null}

            <button
              type="button"
              className="link inline-flex min-h-11 items-center self-start text-sm lg:min-h-6"
              disabled={pending}
              onClick={() => {
                reset();
                setMode("pick");
              }}
            >
              Pick from the catalog instead
            </button>
          </>
        )}
      </form>
    </Sheet>
  );
}

/** "Codes starting with 6912345 are Testbrand" (checked by default): a hint for next time, always editable. */
function PrefixOffer({
  prefix,
  brand,
  checked,
  onChange,
}: {
  prefix: string;
  brand: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1">
      <input
        type="checkbox"
        className="mt-0.5 size-5 shrink-0"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        data-testid="scan-learn-prefix"
      />
      <span className="text-sm text-fg">
        Codes starting with <span className="mono">{prefix}</span> are {brand}
        <span className="muted block">Opens {brand} first the next time a new code like this is scanned.</span>
      </span>
    </label>
  );
}
