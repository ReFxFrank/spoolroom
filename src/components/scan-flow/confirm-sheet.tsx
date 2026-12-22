"use client";

import Link from "next/link";
import { useId, useState, useTransition, type FormEvent } from "react";
import { addScannedSpoolsAction, receiveScannedSpoolsAction } from "@/app/(app)/scan/actions";
import { INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { Sheet } from "@/components/ui/sheet";
import { formatGrams } from "@/lib/format";
import { ConfirmFields, ConfirmFooter, OtherwiseLine } from "./confirm-fields";
import { packagingSwitchLabel, receiveCount, sealedText } from "./flow-logic";
import type { KnownScanView, ScanSaveState } from "./flow-types";
import { OpenedBox } from "./opened-box";

export type ConfirmSaved = { kind: "added" | "received"; codes: string[]; spoolIds: number[] };

type ConfirmSheetProps = {
  open: boolean;
  view: KnownScanView;
  /** Lives in the flow so scanning the same box again can add one. */
  quantity: number;
  onQuantityChange: (quantity: number) => void;
  onDismiss: () => void;
  /** A link in the sheet leads elsewhere: end the scan flow and close the camera first. */
  onLeave: () => void;
  onSaved: (saved: ConfirmSaved) => void;
  /**
   * "Not this? Pick the product": the barcode is saved for the wrong product (for example a
   * catalog code learned as a spool that turns out to be on a refill box). Opens the learn sheet,
   * which re-points the code to the product the owner picks.
   */
  onNotThis?: () => void;
  /**
   * The code is a catalog GTIN learned for this packaging (view.packagingSwitch): "It's a refill,
   * not a spool" reopens the catalog color with the other packaging selected.
   */
  onSwitchPackaging?: () => void;
};

/**
 * The confirm sheet: one screen between a known scan and a saved spool. Everything is prefilled
 * (quantity 1, last price paid, sticky shelf), so the only required tap is the big primary button
 * at the bottom. When the product has spools on order, "Mark received" leads and "Add as new
 * spool instead" is the way out. "Not this? Pick the product" fixes a barcode saved for the
 * wrong product.
 */
export function ConfirmSheet({
  open,
  view,
  quantity,
  onQuantityChange,
  onDismiss,
  onLeave,
  onSaved,
  onNotThis,
  onSwitchPackaging,
}: ConfirmSheetProps) {
  const switchFrom = view.packagingSwitch?.repoint.fromFormat ?? null;
  const ordered = view.orderedSpools;
  const [mode, setMode] = useState<"receive" | "add">(ordered.length > 0 ? "receive" : "add");
  const [state, setState] = useState<ScanSaveState>(INITIAL_ACTION_STATE);
  const [pending, startTransition] = useTransition();
  const formId = `scan-confirm-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const product = view.product;
  const receiving = mode === "receive" && ordered.length > 0;
  const receiveN = receiveCount(ordered.length, quantity);
  const blocked = product.archived && !receiving;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || blocked) return;
    const formData = new FormData(event.currentTarget);
    formData.set("productId", String(product.id));
    if (receiving) {
      formData.set("spoolIds", ordered.slice(0, receiveN).map((s) => s.id).join(","));
    }
    startTransition(async () => {
      let result: ScanSaveState;
      try {
        result = receiving
          ? await receiveScannedSpoolsAction(INITIAL_ACTION_STATE, formData)
          : await addScannedSpoolsAction(INITIAL_ACTION_STATE, formData);
      } catch {
        result = { ok: false, message: "Couldn't reach Spoolroom, so nothing was saved. Check the connection and try again." };
      }
      setState(result);
      if (result.ok && result.codes && result.spoolIds) {
        onSaved({ kind: receiving ? "received" : "added", codes: result.codes, spoolIds: result.spoolIds });
      }
    });
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        // Closing while a save is in flight is fine: the save still finishes and its toast shows.
        if (!o) onDismiss();
      }}
      title={receiving ? "On order" : "Add to inventory"}
      description={
        <>
          Barcode <span className="mono">{view.display}</span>
        </>
      }
      footer={
        <ConfirmFooter
          formId={formId}
          pending={pending}
          disabled={blocked}
          receiving={receiving}
          hasOrder={ordered.length > 0}
          onSwitch={() => {
            setState(INITIAL_ACTION_STATE);
            setMode(receiving ? "add" : "receive");
          }}
          count={receiving ? receiveN : quantity}
          error={state.ok ? null : state.message}
        />
      }
    >
      <form id={formId} onSubmit={handleSubmit} noValidate>
        <OpenedBox
          product={product}
          picture={product.picture}
          title={[product.brandName, product.line ?? product.material].filter(Boolean).join(" ")}
          detail={[product.line ? product.material : null, formatGrams(product.netWeightG), product.format !== "spool" ? product.format : null]
            .filter(Boolean)
            .join(" · ")}
          aside={sealedText(view.sealed)}
          testId="scan-confirm-product"
        />

        {blocked ? (
          <p className="notice-error my-3" role="alert">
            <span>
              This product is archived.{" "}
              <Link href={`/catalog/${product.id}`} className="link" onClick={onLeave}>
                Unarchive it in the catalog
              </Link>{" "}
              to add spools.
            </span>
          </p>
        ) : null}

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

        {onSwitchPackaging && switchFrom ? (
          <OtherwiseLine
            question="Other packaging?"
            action={packagingSwitchLabel(switchFrom)}
            disabled={pending}
            onClick={onSwitchPackaging}
            testId="scan-known-switch-packaging"
          />
        ) : null}
        {onNotThis ? (
          <OtherwiseLine
            question="Box doesn't match?"
            action="Not this? Pick the product"
            disabled={pending}
            onClick={onNotThis}
            testId="scan-known-not-this"
          />
        ) : null}
      </form>
    </Sheet>
  );
}
