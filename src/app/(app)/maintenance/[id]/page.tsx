import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { ActionForm } from "../../locations/_components/action-form";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { Card, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { PageHeader } from "@/components/ui/page-header";
import { SubmitButton } from "@/components/ui/submit-button";
import { getDb } from "@/db/client";
import { attributionName, attributionNames, type AttributionNames } from "@/lib/auth/household";
import { requireSession } from "@/lib/auth/session";
import { formatHours } from "@/lib/accessories/hours-math";
import { formatDate } from "@/lib/format";
import { getOwnerDisplayName } from "@/lib/inventory/settings";
import { getTask, listLog } from "@/lib/maintenance/service";
import { archiveTaskAction, unarchiveTaskAction, updateTaskAction } from "../actions";
import { TaskForm } from "../_components/task-form";

export const metadata: Metadata = { title: "Maintenance job" };

export default function TaskPage({ params }: PageProps<"/maintenance/[id]">) {
  return (
    <div className="max-w-xl">
      <Suspense fallback={<PageSkeleton />}>
        <Task params={params} />
      </Suspense>
    </div>
  );
}

async function Task({ params }: { params: PageProps<"/maintenance/[id]">["params"] }) {
  await requireSession();
  const { id: raw } = await params;
  await connection();
  const id = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  const db = getDb();
  const task = Number.isFinite(id) ? getTask(db, id) : null;
  if (!task) notFound();
  const log = listLog(db, { taskId: task.id, limit: 50 });
  const names = attributionNames(db, getOwnerDisplayName(db));
  return (
    <>
      <PageHeader title={task.title} description={`${task.targetName} · ${formatHours(task.usedHours)} of every ${formatHours(task.intervalHours)}`} />
      <div className="flex flex-col gap-4">
        <Card>
          <TaskForm
            action={updateTaskAction}
            task={{ id: task.id, title: task.title, intervalHours: task.intervalHours, usedHours: task.usedHours, notes: task.notes, targetName: task.targetName, suggested: task.source === "suggested" }}
            submitLabel="Save"
          />
        </Card>
        <Card aria-labelledby="task-history">
          <CardTitle id="task-history">Done before</CardTitle>
          {log.length === 0 ? (
            <p className="muted mt-1 text-sm">Not done yet.</p>
          ) : (
            <ul className="mt-2 flex flex-col divide-y divide-line">
              {log.map((l) => (
                <li key={l.id} className="flex flex-col gap-0.5 py-2 text-sm">
                  <span className="tabular">
                    {formatDate(l.doneAt)}{byName(names, l.createdByMemberId)}
                    {l.hoursSinceLast !== null ? <span className="text-fg-muted"> · after {formatHours(l.hoursSinceLast)}</span> : null}
                  </span>
                  {l.note ? <span className="text-xs text-fg-2">{l.note}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          {task.archivedAt ? (
            <ActionForm action={unarchiveTaskAction} hidden={{ id: task.id }}>
              <SubmitButton variant="secondary" className="self-start">
                Put it back on the list
              </SubmitButton>
            </ActionForm>
          ) : (
            <ActionForm action={archiveTaskAction} hidden={{ id: task.id }}>
              <p className="muted text-sm">Don&rsquo;t need this job any more? Archive it; its history stays.</p>
              <ConfirmButton submit variant="secondary" confirmLabel="Tap again to archive" className="self-start">
                Archive job
              </ConfirmButton>
            </ActionForm>
          )}
        </Card>
      </div>
    </>
  );
}

/** " by <name>" once anybody has joined the household, else nothing. */
function byName(names: AttributionNames, memberId: number | null): string {
  return names.show ? ` by ${attributionName(names, memberId)}` : "";
}
