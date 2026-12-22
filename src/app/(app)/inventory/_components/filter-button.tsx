"use client";

import { SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { Field, Select } from "@/components/forms/field";
import { buttonVariants } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { INVENTORY_PATH, clearRefineHref, hrefWith, type FilterKey, type SearchParamsRecord } from "../_lib/filter-links";

export interface FilterField {
  key: FilterKey;
  label: string;
  /** The first option, "": what there is when it isn't used. */
  none: string;
  value: string;
  options: readonly { value: string; label: string }[];
}

/** The button in the search pill and its sheet: everything the chips don't cover, sent as a GET form. */
export function FilterButton({ params, fields, active }: { params: SearchParamsRecord; fields: readonly FilterField[]; active: number }) {
  const router = useRouter();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const patch = Object.fromEntries(fields.map((f) => [f.key, String(form.get(f.key) ?? "")]));
    setOpen(false);
    startTransition(() => router.push(hrefWith(params, patch), { scroll: false }));
  }

  return (
    <>
      <button
        type="button"
        className="inventory-filter-button"
        aria-label={active > 0 ? `Filters, ${active} on` : "Filters"}
        aria-haspopup="dialog"
        data-pending={pending || undefined}
        onClick={() => setOpen(true)}
      >
        <SlidersHorizontal className="size-5" strokeWidth={1.75} aria-hidden="true" />
        {active > 0 ? <span className="inventory-filter-count">{active}</span> : null}
      </button>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title="Filter and order"
        footer={
          <>
            {active > 0 ? (
              <Link href={clearRefineHref(params)} scroll={false} onClick={() => setOpen(false)} className={buttonVariants()}>
                Clear filters
              </Link>
            ) : null}
            <button type="submit" form={formId} className={buttonVariants({ variant: "primary" })}>
              Show spools
            </button>
          </>
        }
      >
        <form id={formId} action={INVENTORY_PATH} method="get" onSubmit={submit} className="inventory-filter-form">
          {fields.map((f) => (
            // The URL can change behind the closed sheet (a chip, the back button): start from it again.
            <div key={`${f.key}:${f.value}`} className={cn("min-w-0", f.key === "location" && "col-span-2")}>
              <Field label={f.label}>
                <Select name={f.key} defaultValue={f.value}>
                  <option value="">{f.none}</option>
                  {f.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          ))}
        </form>
      </Sheet>
    </>
  );
}
