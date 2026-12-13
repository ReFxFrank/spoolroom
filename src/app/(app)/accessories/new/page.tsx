import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { PRINTER_MODELS } from "@/db/schema/inventory";
import { requireSession } from "@/lib/auth/session";
import { fitsModelOptions, stockLocationOptions } from "@/lib/accessories/service";
import { isNozzleMaterial, isPlateType, knownDiameter } from "@/lib/accessories/spec";
import { printers } from "@/db/schema/inventory";
import { eq } from "drizzle-orm";
import { listAccessoryCatalog } from "@/lib/accessories/catalog";
import { createAccessoryAction } from "../actions";
import { AccessoryForm } from "../_components/accessory-form";

export const metadata: Metadata = { title: "Add hotend or plate" };

export default function NewAccessoryPage({ searchParams }: PageProps<"/accessories/new">) {
  return (
    <div className="max-w-xl">
      <PageHeader title="Add hotend or plate" description="Add each one you own, spares included." />
      <Suspense fallback={<PageSkeleton />}>
        <NewAccessory searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

function one(v: string | string[] | undefined): string | undefined {
  return typeof v === "string" ? v : undefined;
}

async function NewAccessory({ searchParams }: { searchParams: PageProps<"/accessories/new">["searchParams"] }) {
  await requireSession();
  const sp = await searchParams;
  await connection();
  const db = getDb();
  const kind = one(sp.kind) === "build_plate" ? "build_plate" : "hotend";
  const diameter = knownDiameter(Number(one(sp.diameter)));
  const material = one(sp.material);
  const plate = one(sp.plate);
  const installId = Number(one(sp.install));
  const printer = Number.isSafeInteger(installId) && installId > 0 ? db.select().from(printers).where(eq(printers.id, installId)).get() : undefined;
  const installOn = printer && !printer.archivedAt ? { printerId: printer.id, printerName: printer.name } : null;
  const returnTo = one(sp.returnTo);
  const back = returnTo === "/printers" ? "/printers" : "/accessories";
  return (
    <Card>
      <AccessoryForm
        action={createAccessoryAction}
        initial={{
          kind,
          nozzleDiameterMm: diameter,
          nozzleMaterial: isNozzleMaterial(material) ? material : null,
          plateType: isPlateType(plate) ? plate : null,
          fitsModels: installOn && printer && printer.model.toLowerCase() !== "other" ? [printer.model] : [],
        }}
        fitsOptions={fitsModelOptions(db, PRINTER_MODELS)}
        locations={stockLocationOptions(db)}
        installOn={installOn}
        returnTo={back}
        cancelHref={back}
        catalog={listAccessoryCatalog(db)}
        submitLabel={installOn ? `Add and install on ${installOn.printerName}` : "Add"}
      />
    </Card>
  );
}
