"use client";

import { PencilLine } from "lucide-react";
import { useActionState, useState } from "react";
import { fieldError, INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { Field } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { ProductPicker } from "@/components/forms/product-picker";
import { Swatch } from "@/components/swatch";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Sheet } from "@/components/ui/sheet";
import { Pill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import type { ProductPickerItem } from "@/lib/inventory/product-search";
import { changeBarcodeProductAction, deleteBarcodeAction } from "../actions";
import { BARCODE_SOURCE_META, type BarcodeSourceKey } from "../settings-logic";

export interface BarcodeRow {
  id: number;
  /** Human form (12 digits for a UPC-A). */
  display: string;
  source: BarcodeSourceKey;
  productId: number;
  /** "Bambu Lab PLA Basic". */
  productTitle: string;
  colorName: string;
  hex: string | readonly string[] | null;
  productArchived: boolean;
  /** "Last scanned Dec 12, 2026" / "Saved Dec 1, 2026, never scanned". */
  seenLabel: string;
}

/**
 * Saved barcode -> product mappings. Each row can be pointed at another product or deleted
 * (deleting a mapping never touches a spool; the next scan of that code is just unknown again).
 */
export function BarcodeList({ rows, items }: { rows: BarcodeRow[]; items: ProductPickerItem[] }) {
  const [editing, setEditing] = useState<BarcodeRow | null>(null);
  // Bumped per opening, so the sheet never shows the last row's error for another code.
  const [editRun, setEditRun] = useState(0);
  return (
    <>
      <ul className="flex flex-col divide-y divide-line" aria-label="Saved barcodes">
        {rows.map((row) => (
          <BarcodeItem
            key={row.id}
            row={row}
            onEdit={() => {
              setEditRun((n) => n + 1);
              setEditing(row);
            }}
          />
        ))}
      </ul>
      <ChangeProductSheet key={editRun} row={editing} items={items} onClose={() => setEditing(null)} />
    </>
  );
}

function BarcodeItem({ row, onEdit }: { row: BarcodeRow; onEdit: () => void }) {
  const { toast } = useToast();
  const [state, formAction] = useActionState(async (prev: ActionState, formData: FormData) => {
    const result = await deleteBarcodeAction(prev, formData);
    if (result.ok) toast(`Deleted ${row.display}`);
    return result;
  }, INITIAL_ACTION_STATE);
  const meta = BARCODE_SOURCE_META[row.source];

  return (
    <li className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between" data-testid="barcode-row">
      <div className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-2">
          <span className="mono text-sm text-fg">{row.display}</span>
          <Pill tone={meta.tone}>{meta.label}</Pill>
        </p>
        <p className="truncate text-sm text-fg-2">
          {row.productTitle}
          {row.productArchived ? <span className="text-fg-muted"> (archived product)</span> : null}
        </p>
        <Swatch name={row.colorName} hex={row.hex} size="sm" layout="inline" />
        <p className="text-xs text-fg-muted">{row.seenLabel}</p>
      </div>
      <div className="flex shrink-0 flex-col gap-2 sm:items-end">
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <Button size="sm" onClick={onEdit}>
            <PencilLine className="size-4" aria-hidden="true" />
            Change product
            <span className="sr-only"> for {row.display}</span>
          </Button>
          <form action={formAction} className="contents">
            <input type="hidden" name="barcodeId" value={row.id} />
            <ConfirmButton submit size="sm" confirmLabel="Tap again to delete" pendingLabel="Deleting…">
              Delete<span className="sr-only"> {row.display}</span>
            </ConfirmButton>
          </form>
        </div>
        {state.ok ? null : <FormMessage state={state} />}
      </div>
    </li>
  );
}

function ChangeProductSheet({
  row,
  items,
  onClose,
}: {
  row: BarcodeRow | null;
  items: ProductPickerItem[];
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [state, formAction, pending] = useActionState(async (prev: ActionState, formData: FormData) => {
    const result = await changeBarcodeProductAction(prev, formData);
    if (result.ok) {
      toast(result.message ?? "Barcode updated");
      onClose();
    }
    return result;
  }, INITIAL_ACTION_STATE);

  return (
    <Sheet
      open={row !== null}
      onOpenChange={(open) => (open ? null : onClose())}
      title={row ? `Change product for ${row.display}` : "Change product"}
      description="The next scan of this code finds the product you pick here."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <button type="submit" form="barcode-change-product" disabled={pending} className={buttonVariants({ variant: "primary" })}>
            {pending ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      {row ? (
        <form id="barcode-change-product" action={formAction} className="flex flex-col gap-4 pb-2" key={row.id}>
          <input type="hidden" name="barcodeId" value={row.id} />
          <Field label="Product" error={fieldError(state, "productId")}>
            <ProductPicker name="productId" items={items} defaultValue={row.productId} />
          </Field>
          {state.ok ? null : <FormMessage state={state} />}
        </form>
      ) : null}
    </Sheet>
  );
}
