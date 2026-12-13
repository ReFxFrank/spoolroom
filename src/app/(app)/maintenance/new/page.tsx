import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { upkeepClock } from "@/lib/accessories/hours";
import { installedOnPrinters, listAccessories } from "@/lib/accessories/service";
import { createTaskAction } from "../actions";
import { TaskForm } from "../_components/task-form";

export const metadata: Metadata = { title: "Add a maintenance job" };

export default function NewTaskPage({ searchParams }: PageProps<"/maintenance/new">) {
  return (
    <div className="max-w-xl">
      <PageHeader title="Add a maintenance job" description="Anything you want to do every so many print hours." />
      <Suspense fallback={<PageSkeleton />}>
        <NewTask searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function NewTask({ searchParams }: { searchParams: PageProps<"/maintenance/new">["searchParams"] }) {
  await requireSession();
  const sp = await searchParams;
  await connection();
  const db = getDb();
  const now = upkeepClock();
  const targets = [
    ...installedOnPrinters(db, now).map((p) => ({ value: `p:${p.printerId}`, label: p.name, group: "Printers" as const })),
    ...listAccessories(db, { now }).map((a) => ({
      value: `a:${a.id}`,
      label: `${a.title}${a.label ? ` (${a.label})` : ""}${a.installedPrinterName ? `, on ${a.installedPrinterName}` : ""}`,
      group: "Hotends and plates" as const,
    })),
  ];
  const wanted = typeof sp.accessory === "string" ? `a:${sp.accessory}` : typeof sp.printer === "string" ? `p:${sp.printer}` : undefined;
  const defaultTarget = targets.some((t) => t.value === wanted) ? wanted : undefined;
  return (
    <Card>
      {targets.length === 0 ? (
        <p className="text-sm text-fg-2">Add a printer or a hotend first; a job belongs to one of them.</p>
      ) : (
        <TaskForm action={createTaskAction} targets={targets} defaultTarget={defaultTarget} submitLabel="Add job" />
      )}
    </Card>
  );
}
