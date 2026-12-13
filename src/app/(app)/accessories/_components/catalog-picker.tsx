"use client";

/**
 * Pick a hotend or build plate from the seeded catalog: brand, then product, then the size /
 * printer variant, instead of typing. Picking fills the form below (type, size, material, fits)
 * and links the item to the catalog row, so it shows the maker's picture. "Not listed" keeps the
 * form free to fill in by hand (third-party and custom items stay first-class).
 */
import Image from "next/image";
import { useId, useMemo, useState } from "react";
import { Field, Select } from "@/components/forms/field";
import { Drawing } from "@/components/pictures/drawn";
import { accessoryDrawing } from "@/components/pictures/specs";
import { Button } from "@/components/ui/button";
import type { AccessoryKind } from "@/db/schema/accessories";
import { catalogTitle, type AccessoryCatalogPick } from "@/lib/accessories/catalog-shared";
import { pictureUrl } from "@/lib/pictures/types";
import { safeExternalHref } from "@/lib/safe-url";

function unique<T>(list: readonly T[]): T[] {
  return [...new Set(list)];
}

export function AccessoryCatalogPicker({
  items,
  kind,
  picked,
  onPick,
}: {
  items: readonly AccessoryCatalogPick[];
  kind: AccessoryKind;
  picked: AccessoryCatalogPick | null;
  onPick: (item: AccessoryCatalogPick | null) => void;
}) {
  const id = useId();
  const ofKind = useMemo(() => items.filter((i) => i.kind === kind), [items, kind]);
  const [brand, setBrand] = useState(picked?.brand ?? "");
  const [line, setLine] = useState(picked?.line ?? "");
  const brands = unique(ofKind.map((i) => i.brand));
  const lines = unique(ofKind.filter((i) => i.brand === brand).map((i) => i.line));
  const variants = ofKind.filter((i) => i.brand === brand && i.line === line);
  const noun = kind === "hotend" ? "hotend" : "build plate";

  if (ofKind.length === 0) return null;

  if (picked && picked.kind === kind) {
    const href = safeExternalHref(picked.sourceUrl);
    return (
      <div className="surface-raised flex items-center gap-3 p-3" data-testid="catalog-picked">
        <span className="inline-flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-[0.5rem] border border-line bg-sunken">
          {picked.pictureKey ? (
            <Image src={pictureUrl(picked.pictureKey, "thumb")} alt={catalogTitle(picked)} width={64} height={64} unoptimized className="size-full object-contain" />
          ) : (
            <Drawing spec={accessoryDrawing({ kind: picked.kind, plateType: picked.plateType, nozzleDiameterMm: picked.nozzleDiameterMm, nozzleMaterial: picked.nozzleMaterial }, picked)} label={`${catalogTitle(picked)} (drawing)`} className="size-full p-1.5" />
          )}
        </span>
        <span className="min-w-0 flex-1 text-sm">
          <span className="block font-medium text-fg">{catalogTitle(picked)}</span>
          <span className="block text-xs text-fg-muted">
            {picked.fitsModels.length ? `Fits ${picked.fitsModels.join(", ")}` : "Fits: not listed"}
            {picked.sizeLabel ? ` · ${picked.sizeLabel}` : ""}
          </span>
          {href ? (
            <a href={href} className="link text-xs" target="_blank" rel="noopener noreferrer">
              Maker&apos;s page
            </a>
          ) : null}
        </span>
        <Button size="sm" variant="ghost" onClick={() => onPick(null)}>
          Change
        </Button>
      </div>
    );
  }

  return (
    <fieldset className="flex min-w-0 flex-col gap-3" aria-describedby={`${id}-hint`}>
      <legend className="label">From the catalog</legend>
      <p id={`${id}-hint`} className="field-hint mt-0">
        Pick the {noun} you have, or skip this and fill in the details below if it isn&apos;t listed.
      </p>
      <Field label="Brand">
        <Select
          value={brand}
          onChange={(e) => {
            setBrand(e.currentTarget.value);
            setLine("");
          }}
          aria-label="Catalog brand"
        >
          <option value="">Choose a brand…</option>
          {brands.map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </Select>
      </Field>
      {brand ? (
        <Field label={kind === "hotend" ? "Hotend" : "Plate"}>
          <Select value={line} onChange={(e) => setLine(e.currentTarget.value)} aria-label="Catalog product">
            <option value="">Choose…</option>
            {lines.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {brand && line ? (
        <Field label={kind === "hotend" ? "Size / printer" : "Color, size / printer"}>
          <Select
            value=""
            onChange={(e) => {
              const item = variants.find((v) => v.ref === e.currentTarget.value);
              if (item) onPick(item);
            }}
            aria-label="Catalog variant"
          >
            <option value="">Choose…</option>
            {variants.map((v) => (
              <option key={v.ref} value={v.ref}>
                {v.variant ?? v.line}
                {v.fitsModels.length ? ` (fits ${v.fitsModels.join(", ")})` : ""}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
    </fieldset>
  );
}
