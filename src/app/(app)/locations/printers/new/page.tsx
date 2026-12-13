import type { Metadata } from "next";
import { Suspense } from "react";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { AMS_UNIT_KINDS, PRINTER_MODELS } from "@/db/schema/inventory";
import { requireSession } from "@/lib/auth/session";
import { AMS_KIND_LABEL } from "@/lib/inventory/locations";
import { createPrinterAction } from "../../actions";
import { ContentSkeleton } from "../../_components/content-skeleton";
import { PrinterForm } from "../../_components/printer-form";

export const metadata: Metadata = { title: "Add printer" };

/** Model suggestions; "other" is the stored fallback, not something to suggest. */
const MODEL_SUGGESTIONS = PRINTER_MODELS.filter((m) => m !== "other");
const AMS_CHOICES = AMS_UNIT_KINDS.filter((k) => k !== "external").map((k) => ({ value: k, label: AMS_KIND_LABEL[k] }));

export default function NewPrinterPage() {
  return (
    <div className="max-w-xl">
      <PageHeader
        title="Add printer"
        description="Add the printer and its AMS so you can record which spool is in each slot. A Bambu printer can also sync its slots: connect it in Settings › Printers."
      />
      <Suspense fallback={<ContentSkeleton rows={3} />}>
        <NewPrinter />
      </Suspense>
    </div>
  );
}

async function NewPrinter() {
  await requireSession();
  return (
    <Card>
      <PrinterForm action={createPrinterAction} models={MODEL_SUGGESTIONS} amsKinds={AMS_CHOICES} submitLabel="Add printer" />
    </Card>
  );
}
