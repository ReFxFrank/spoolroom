import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { ActionForm } from "../../locations/_components/action-form";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { printers } from "@/db/schema/inventory";
import { requireSession } from "@/lib/auth/session";
import { upkeepClock } from "@/lib/accessories/hours";
import { formatHours } from "@/lib/accessories/hours-math";
import { installCandidates, installedOnPrinters, stockLocationOptions } from "@/lib/accessories/service";
import { removeAccessoryAction } from "../actions";
import { InstallForm } from "../_components/install-form";

export const metadata: Metadata = { title: "Change what's installed" };

export default function InstallPage({ searchParams }: PageProps<"/accessories/install">) {
  return (
    <div className="max-w-xl">
      <Suspense fallback={<PageSkeleton />}>
        <Install searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Install({ searchParams }: { searchParams: PageProps<"/accessories/install">["searchParams"] }) {
  await requireSession();
  const sp = await searchParams;
  await connection();
  const db = getDb();
  const printerId = Number(typeof sp.printer === "string" ? sp.printer : NaN);
  const kind = sp.kind === "build_plate" ? "build_plate" : "hotend";
  const returnTo = sp.returnTo === "/printers" ? "/printers" : "/accessories";
  const printer = Number.isSafeInteger(printerId) && printerId > 0 ? db.select().from(printers).where(eq(printers.id, printerId)).get() : undefined;
  if (!printer || printer.archivedAt) notFound();
  const now = upkeepClock();
  const view = installedOnPrinters(db, now).find((p) => p.printerId === printer.id);
  const current = kind === "hotend" ? (view?.hotend ?? null) : (view?.plate ?? null);
  const candidates = installCandidates(db, printer.id, kind, now);
  const kindWord = kind === "hotend" ? "hotend" : "build plate";
  const addHref = `/accessories/new?kind=${kind}&install=${printer.id}&returnTo=${encodeURIComponent(returnTo)}`;

  return (
    <>
      <PageHeader title={`${kind === "hotend" ? "Hotend" : "Build plate"} on ${printer.name}`} description={current ? `Now: ${current.title}${current.label ? ` (${current.label})` : ""}, ${formatHours(current.hours)} of printing.` : "Nothing set yet."} />
      <div className="flex flex-col gap-4">
        <Card>
          {candidates.length === 0 ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-fg-2">
                No {kindWord} in stock that fits a {printer.model}. Add the one that&rsquo;s on the printer and it goes on right away.
              </p>
              <Link href={addHref} className={buttonVariants({ variant: "primary" })}>
                Add a {kindWord}
              </Link>
            </div>
          ) : (
            <>
              <InstallForm
                printerId={printer.id}
                printerName={printer.name}
                kindWord={kindWord}
                current={current ? { title: current.title } : null}
                locations={stockLocationOptions(db)}
                returnTo={returnTo}
                choices={candidates.map((c) => ({
                  id: c.id,
                  title: c.title,
                  label: c.label,
                  where: c.installedPrinterName ? `On ${c.installedPrinterName} (moves over)` : (c.locationName ?? "No place set"),
                  hours: formatHours(c.hours),
                }))}
              />
              <p className="muted mt-4 text-sm">
                Not listed?{" "}
                <Link href={addHref} className="link">
                  Add a new {kindWord}
                </Link>
                .
              </p>
            </>
          )}
        </Card>
        {current ? (
          <Card>
            <CardTitle>Take it off</CardTitle>
            <p className="muted mt-1 mb-3 text-sm">Nothing on the printer for now; the {current.title} goes back to stock with its hours.</p>
            <ActionForm action={removeAccessoryAction} hidden={{ accessoryId: current.id }}>
              <ConfirmButton submit variant="secondary" confirmLabel="Tap again to take it off">
                Take it off {printer.name}
              </ConfirmButton>
            </ActionForm>
          </Card>
        ) : null}
      </div>
    </>
  );
}
