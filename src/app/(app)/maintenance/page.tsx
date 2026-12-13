import { Plus, Wrench } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { ActionForm } from "../locations/_components/action-form";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Pill, type PillTone } from "@/components/ui/status-pill";
import { SubmitButton } from "@/components/ui/submit-button";
import { getDb } from "@/db/client";
import { attributionName, attributionNames, type AttributionNames } from "@/lib/auth/household";
import { requireSession } from "@/lib/auth/session";
import { upkeepClock } from "@/lib/accessories/hours";
import { formatHours } from "@/lib/accessories/hours-math";
import { installedOnPrinters } from "@/lib/accessories/service";
import { formatDate } from "@/lib/format";
import { getOwnerDisplayName } from "@/lib/inventory/settings";
import { DUE_LABEL, type DueState } from "@/lib/maintenance/due";
import { listLog, listTasks, missingSuggestions, offeredAccessorySuggestions, RECENT_DONE_MS, type TaskView } from "@/lib/maintenance/service";
import { ACCESSORY_SUGGESTION_DISCLAIMER, type AccessorySuggestion } from "@/lib/maintenance/accessory-suggestions";
import { SUGGESTION_DISCLAIMER } from "@/lib/maintenance/suggestions";
import { addSuggestedTasksAction } from "./actions";
import { AccessorySuggestions, type SuggestionItem } from "./_components/accessory-suggestions";
import { MarkDoneForm } from "./_components/mark-done-form";
import { StartHoursForm } from "./_components/start-hours-form";

export const metadata: Metadata = { title: "Maintenance" };

function suggestionItem(s: AccessorySuggestion): SuggestionItem {
  return { key: s.key, title: s.title, intervalHours: s.intervalHours, notes: s.notes, sourceUrl: s.sourceUrl, sourceLabel: s.sourceLabel };
}

const TONE: Record<DueState, PillTone> = { overdue: "amber", due_soon: "blue", ok: "muted" };

export default function MaintenancePage() {
  return (
    <>
      <PageHeader
        title="Maintenance"
        description="Jobs come due by print hours: due soon at 90 % of the interval, overdue past it."
        actions={
          <Link href="/maintenance/new" className={buttonVariants({ variant: "primary", size: "sm" })}>
            <Plus className="size-4" aria-hidden="true" />
            Add a job
          </Link>
        }
      />
      <Suspense fallback={<PageSkeleton />}>
        <MaintenanceData />
      </Suspense>
    </>
  );
}

async function MaintenanceData() {
  await requireSession();
  await connection();
  const db = getDb();
  const now = upkeepClock();
  const printers = installedOnPrinters(db, now);
  const tasks = listTasks(db, { now });
  const log = listLog(db, { limit: 50 });
  const names = attributionNames(db, getOwnerDisplayName(db));
  const installed = printers.flatMap((p) => [p.hotend, p.plate].filter((a) => a !== null).map((a) => ({ a, printer: p.name })));
  const installedIds = new Set(installed.map((i) => i.a.id));
  const accessoryGroups = [
    ...installed.map(({ a, printer }) => ({
      id: a.id,
      name: `${a.title}${a.label ? ` (${a.label})` : ""}`,
      detail: `On ${printer} · ${formatHours(a.hours)} printed`,
      tasks: tasks.filter((t) => t.accessoryId === a.id),
      offered: offeredAccessorySuggestions(db, a.id).map(suggestionItem),
    })),
    ...[...new Set(tasks.flatMap((t) => (t.accessoryId !== null && !installedIds.has(t.accessoryId) ? [t.accessoryId] : [])))].map((id) => {
      const own = tasks.filter((t) => t.accessoryId === id);
      return { id, name: own[0].targetName, detail: own[0].targetDetail ?? "", tasks: own, offered: [] as SuggestionItem[] };
    }),
  ];

  if (printers.length === 0 && tasks.length === 0) {
    return (
      <Card>
        <EmptyState
          className="py-6"
          icon={Wrench}
          title="No printers yet"
          description="Add a printer under Locations or connect your Bambu account; then track its maintenance by print hours here."
          actions={
            <Link href="/locations" className={buttonVariants({ variant: "primary" })}>
              Open Locations
            </Link>
          }
        />
      </Card>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-start lg:gap-5">
      <div className="flex min-w-0 flex-col gap-4">
        {printers.map((p) => {
          const own = tasks.filter((t) => t.printerId === p.printerId);
          const missing = missingSuggestions(db, p.printerId);
          return (
            <Card key={p.printerId} aria-labelledby={`mt-printer-${p.printerId}`} data-testid={`maintenance-printer-${p.printerId}`}>
              <CardHeader className="flex-wrap">
                <div className="min-w-0">
                  <CardTitle id={`mt-printer-${p.printerId}`}>{p.name}</CardTitle>
                  <p className="muted text-xs tabular">
                    {formatHours(p.hours)} of printing{p.serial ? "" : " · hours count once printer sync records its prints"}
                  </p>
                </div>
              </CardHeader>
              {own.length === 0 ? <p className="mb-3 text-sm text-fg-2">No jobs for this printer yet.</p> : <TaskList tasks={own} names={names} now={now} />}
              <div className="mt-3 flex flex-col gap-3 border-t border-line pt-3">
                {missing > 0 ? (
                  <ActionForm action={addSuggestedTasksAction} hidden={{ printerId: p.printerId }}>
                    <SubmitButton variant="secondary" size="sm" className="self-start" pendingLabel="Adding…">
                      Add SPOOLROOM&rsquo;s suggested jobs ({missing})
                    </SubmitButton>
                    <p className="muted text-xs">{SUGGESTION_DISCLAIMER}</p>
                  </ActionForm>
                ) : null}
                <StartHoursForm printerId={p.printerId} printerName={p.name} startHours={p.startHours} />
              </div>
            </Card>
          );
        })}

        {accessoryGroups.length > 0 ? (
          <Card aria-labelledby="mt-accessories" data-testid="maintenance-accessories">
            <CardTitle id="mt-accessories" className="mb-1">
              Hotends and plates
            </CardTitle>
            <p className="muted mb-2 text-xs">Counted in each item&rsquo;s own print hours, wherever it is installed.</p>
            <ul className="flex flex-col divide-y divide-line">
              {accessoryGroups.map((g) => (
                <li key={g.id} className="py-3 first:pt-0" data-testid={`maintenance-accessory-${g.id}`}>
                  <div className="mb-2">
                    <Link href={`/accessories/${g.id}`} className="link text-sm font-medium">
                      {g.name}
                    </Link>
                    <p className="text-xs text-fg-muted tabular">{g.detail}</p>
                  </div>
                  {g.tasks.length > 0 ? <TaskList tasks={g.tasks} names={names} now={now} /> : null}
                  <AccessorySuggestions accessoryId={g.id} itemName={g.name} items={g.offered} disclaimer={ACCESSORY_SUGGESTION_DISCLAIMER} />
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>

      <Card aria-labelledby="mt-history" data-testid="maintenance-history">
        <CardTitle id="mt-history">History</CardTitle>
        {log.length === 0 ? (
          <p className="muted mt-1 text-sm">Nothing done yet. Tap “Mark done” after a job; it shows here.</p>
        ) : (
          <ul className="mt-2 flex flex-col divide-y divide-line">
            {log.map((l) => (
              <li key={l.id} className="flex flex-col gap-0.5 py-2.5 text-sm first:pt-0">
                <span className="text-fg">
                  {l.title} <span className="text-fg-muted">· {l.targetName}</span>
                </span>
                <span className="text-xs text-fg-muted tabular">
                  {formatDate(l.doneAt)}{byName(names, l.createdByMemberId)}
                  {l.hoursSinceLast !== null ? ` · after ${formatHours(l.hoursSinceLast)}` : ""}
                </span>
                {l.note ? <span className="text-xs text-fg-2">{l.note}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function TaskList({ tasks, names, now, showTarget }: { tasks: TaskView[]; names: AttributionNames; now: number; showTarget?: boolean }) {
  return (
    <ul className="flex flex-col divide-y divide-line">
      {tasks.map((t) => (
        <li key={t.id} className="flex flex-col gap-2 py-3 first:pt-0" data-testid={`task-${t.id}`}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-medium text-fg">{t.title}</p>
              {showTarget ? (
                <p className="text-xs text-fg-muted">
                  {t.targetName}
                  {t.targetDetail ? ` · ${t.targetDetail}` : ""}
                </p>
              ) : null}
              <p className="text-xs text-fg-muted tabular">
                {formatHours(t.usedHours)} of every {formatHours(t.intervalHours)}
                {t.state === "ok" ? ` · next in ${formatHours(Math.max(0, t.intervalHours - t.usedHours))} of printing` : ""}
                {t.lastDoneAt !== null ? ` · last done ${formatDate(t.lastDoneAt)}${byName(names, t.lastDoneByMemberId)}` : ""}
                {t.source === "suggested" ? " · SPOOLROOM suggestion" : ""}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Pill tone={TONE[t.state]}>{DUE_LABEL[t.state]}</Pill>
              <Link href={`/maintenance/${t.id}`} className="link inline-flex min-h-11 items-center text-sm lg:min-h-0" aria-label={`Edit ${t.title}`}>
                Edit
              </Link>
            </div>
          </div>
          <MarkDoneForm
            taskId={t.id}
            title={t.title}
            justDone={t.lastDoneAt !== null && now >= t.lastDoneAt && now - t.lastDoneAt < RECENT_DONE_MS}
            notDue={t.state === "ok"}
          />
        </li>
      ))}
    </ul>
  );
}

/** " by <name>" once anybody has joined the household, else nothing. */
function byName(names: AttributionNames, memberId: number | null): string {
  return names.show ? ` by ${attributionName(names, memberId)}` : "";
}
