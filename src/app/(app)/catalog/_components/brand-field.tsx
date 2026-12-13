"use client";

import { Plus } from "lucide-react";
import { useState, type ChangeEvent } from "react";
import { Field } from "@/components/forms/field";
import { Combobox } from "@/components/ui/combobox";
import { filterByTokens } from "@/components/ui/combobox-logic";

export type BrandOption = {
  id: number;
  name: string;
  defaultEmptySpoolWeightG: number | null;
  archived: boolean;
};

/** What the brand field currently holds: an existing brand, a new name to create, or nothing. */
export type BrandChoice = { kind: "existing"; brand: BrandOption } | { kind: "new"; name: string } | { kind: "none" };

type Item = { key: string; name: string; isNew?: boolean; archived?: boolean };

const NEW_KEY = "__new__";

/** Existing brands matching the query, plus "Add new brand …" unless the name already exists. */
function filterBrands(items: readonly Item[], query: string): Item[] {
  const real = items.filter((i) => !i.isNew);
  const matches = filterByTokens(real, query, (i) => i.name);
  const typed = query.trim();
  if (typed && !real.some((i) => i.name.toLowerCase() === typed.toLowerCase())) {
    matches.push({ key: NEW_KEY, name: typed, isNew: true });
  }
  return matches;
}

type BrandFieldProps = {
  brands: readonly BrandOption[];
  defaultBrandId?: string;
  defaultBrandName?: string;
  error?: string;
  onChoiceChange?: (choice: BrandChoice) => void;
};

/**
 * Brand picker for the product form: pick an existing brand, or type any name and choose
 * "Add new brand" (or just leave the typed name: it is matched case-insensitively or created on
 * save). Submits `brandId` or `brandName`. Any brand works; nothing here is Bambu-specific.
 */
export function BrandField({ brands, defaultBrandId, defaultBrandName, error, onChoiceChange }: BrandFieldProps) {
  const [selectedKey, setSelectedKey] = useState<string | null>(() => {
    if (defaultBrandId && brands.some((b) => String(b.id) === defaultBrandId)) return defaultBrandId;
    return defaultBrandName ? NEW_KEY : null;
  });
  const [newName, setNewName] = useState(defaultBrandName ?? "");
  const [typed, setTyped] = useState("");

  const items: Item[] = brands
    .filter((b) => !b.archived || String(b.id) === selectedKey)
    .map((b) => ({ key: String(b.id), name: b.name, archived: b.archived }));
  if (selectedKey === NEW_KEY && newName) items.push({ key: NEW_KEY, name: newName, isNew: true });

  function report(key: string | null, name: string) {
    if (!onChoiceChange) return;
    if (key === NEW_KEY) onChoiceChange(name ? { kind: "new", name } : { kind: "none" });
    else if (key) {
      const brand = brands.find((b) => String(b.id) === key);
      onChoiceChange(brand ? { kind: "existing", brand } : { kind: "none" });
    } else {
      const t = name.trim();
      const match = t ? brands.find((b) => b.name.toLowerCase() === t.toLowerCase()) : undefined;
      onChoiceChange(match ? { kind: "existing", brand: match } : t ? { kind: "new", name: t } : { kind: "none" });
    }
  }

  function handleChange(key: string | null, item: Item | null) {
    setSelectedKey(key);
    if (key === NEW_KEY && item) {
      setNewName(item.name);
      report(key, item.name);
    } else {
      report(key, typed);
    }
  }

  // Track the raw text so a typed-but-not-picked name still submits as a new brand. Typing always
  // clears the Combobox selection, so after this event nothing is picked.
  function handleTyping(event: ChangeEvent<HTMLDivElement>) {
    const target = event.target as unknown as HTMLInputElement;
    if (target.getAttribute?.("role") !== "combobox") return;
    setTyped(target.value);
    report(null, target.value);
  }

  // A typed name that matches an existing brand counts as that brand.
  const typedMatch =
    selectedKey === null && typed.trim()
      ? brands.find((b) => b.name.toLowerCase() === typed.trim().toLowerCase())
      : undefined;
  const brandId = selectedKey && selectedKey !== NEW_KEY ? selectedKey : typedMatch ? String(typedMatch.id) : "";
  const brandName = brandId ? "" : selectedKey === NEW_KEY ? newName : typed.trim();
  const isNew = !brandId && brandName !== "";

  return (
    <Field
      label="Brand"
      required
      error={error}
      hint={
        isNew && brandName
          ? `"${brandName}" will be added as a new brand when you save.`
          : "Any brand. Type a name that isn't listed to add it."
      }
    >
      <input type="hidden" name="brandId" value={brandId} />
      <input type="hidden" name="brandName" value={brandName} />
      <div onChange={handleTyping}>
        <Combobox<Item>
          items={items}
          value={selectedKey}
          onChange={handleChange}
          getKey={(i) => i.key}
          getLabel={(i) => i.name}
          filter={filterBrands}
          placeholder="Search or type a brand"
          emptyText="Type a brand name to add it."
          renderItem={(i) =>
            i.isNew ? (
              <span className="flex items-center gap-2">
                <Plus className="size-4 shrink-0 text-hotend-text" aria-hidden="true" />
                <span className="truncate">
                  Add new brand <span className="font-semibold">&ldquo;{i.name}&rdquo;</span>
                </span>
              </span>
            ) : (
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate">{i.name}</span>
                {i.archived ? <span className="text-xs text-fg-muted">Archived</span> : null}
              </span>
            )
          }
        />
      </div>
    </Field>
  );
}
