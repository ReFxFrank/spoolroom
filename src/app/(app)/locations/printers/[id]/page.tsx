import { Info } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { SubmitButton } from "@/components/forms/submit-button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { AMS_UNIT_KINDS, PRINTER_MODELS } from "@/db/schema/inventory";
import { requireSession } from "@/lib/auth/session";
import { AMS_KIND_LABEL, AMS_TRAY_COUNT, getPrinter } from "@/lib/inventory/locations";
import { listSpools } from "@/lib/inventory/spools";
import {
  archivePrinterAction,
  removeAmsUnitAction,
  unarchivePrinterAction,
  updatePrinterAction,
} from "../../actions";
import { ActionForm } from "../../_components/action-form";
import { AddUnitForm } from "../../_components/add-unit-form";
import { AmsMap } from "../../_components/ams-map";
import { ContentSkeleton } from "../../_components/content-skeleton";
import { PrinterForm } from "../../_components/printer-form";
import { slotPictures, toSlotCandidates, toUnitItems } from "../../_lib/views";

export const metadata: Metadata = { title: "Printer" };

const MODEL_SUGGESTIONS = PRINTER_MODELS.filter((m) => m !== "other");
const UNIT_KINDS = AMS_UNIT_KINDS.map((k) => ({ value: k, label: AMS_KIND_LABEL[k], trays: AMS_TRAY_COUNT[k] }));

export default function PrinterPage({ params }: PageProps<"/locations/printers/[id]">) {
  return (
    <Suspense fallback={<ContentSkeleton />}>
      <PrinterDetail params={params} />
    </Suspense>
  );
}

async function PrinterDetail({ params }: { params: PageProps<"/locations/printers/[id]">["params"] }) {
  await requireSession();
  const { id: rawId } = await params;
  if (!/^\d{1,9}$/.test(rawId)) notFound();
  await connection();
  const db = getDb();
  const printer = getPrinter(db, Number(rawId));
  if (!printer) notFound();

  const units = toUnitItems(printer, slotPictures(db, [printer]));
  const candidates = toSlotCandidates(listSpools(db, { status: ["sealed", "open", "loaded"] }));
  const archived = printer.archivedAt !== null;

  return (
    <>
      <PageHeader
        title={printer.name}
        description={
          <>
            {printer.model}
            {printer.serial ? <span className="mono ml-2">{printer.serial}</span> : null}
            {archived ? (
              <>
                {" "}
                <Pill tone="muted">Archived</Pill>
              </>
            ) : null}
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-start">
        <div className="flex flex-col gap-4">
          <Card aria-labelledby="slots-title">
            <CardHeader>
              <CardTitle id="slots-title">Slots</CardTitle>
            </CardHeader>
            <p className="muted mb-4 flex gap-2 text-sm">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>
                Tap an empty slot to record the spool you put in. It works for any brand, with or without an RFID
                tag. A printer connected in Settings › Printers also fills its slots by itself.
              </span>
            </p>
            <AmsMap units={units} candidates={candidates} allowUnload />
          </Card>

          <Card aria-labelledby="units-title">
            <CardHeader>
              <CardTitle id="units-title">AMS units</CardTitle>
            </CardHeader>
            {printer.units.length > 0 ? (
              <ul className="mb-4 divide-y divide-line">
                {printer.units.map((u) => {
                  const occupied = u.slots.filter((s) => s.spool).length;
                  return (
                    <li key={u.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-fg">{u.displayName}</p>
                        <p className="muted text-xs">
                          {AMS_KIND_LABEL[u.kind]} · {u.trayCount === 1 ? "1 slot" : `${u.trayCount} slots`}
                          {occupied > 0 ? ` · ${occupied} loaded` : ""}
                        </p>
                      </div>
                      {occupied > 0 ? (
                        <p className="muted text-xs">Unload its slots to remove it</p>
                      ) : (
                        <ActionForm action={removeAmsUnitAction} hidden={{ unitId: u.id }}>
                          <ConfirmButton submit size="sm" confirmLabel="Tap again to remove" pendingLabel="Removing…">
                            Remove
                          </ConfirmButton>
                        </ActionForm>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            <AddUnitForm printerId={printer.id} kinds={UNIT_KINDS} />
          </Card>
        </div>

        <div className="flex flex-col gap-4">
          <Card aria-labelledby="details-title">
            <CardHeader>
              <CardTitle id="details-title">Details</CardTitle>
            </CardHeader>
            <PrinterForm action={updatePrinterAction} printer={{ id: printer.id, name: printer.name, model: printer.model, serial: printer.serial, notes: printer.notes }}
              models={MODEL_SUGGESTIONS} submitLabel="Save printer" />
          </Card>

          <Card aria-labelledby="archive-title">
            <CardTitle id="archive-title">{archived ? "Restore printer" : "Archive printer"}</CardTitle>
            <p className="muted mt-1 mb-3 text-sm">
              {archived
                ? "Bring it back and its slots show in pickers again."
                : "For a printer you sold or retired. Its slots leave the pickers; history stays."}
            </p>
            {archived ? (
              <ActionForm action={unarchivePrinterAction} hidden={{ id: printer.id }}>
                <SubmitButton variant="secondary" pendingLabel="Restoring…">
                  Restore printer
                </SubmitButton>
              </ActionForm>
            ) : (
              <ActionForm action={archivePrinterAction} hidden={{ id: printer.id }}>
                <ConfirmButton submit variant="secondary" confirmLabel="Tap again to archive" pendingLabel="Archiving…">
                  Archive printer
                </ConfirmButton>
              </ActionForm>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
