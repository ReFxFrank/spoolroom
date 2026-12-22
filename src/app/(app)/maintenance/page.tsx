import { Plus, Wrench } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { ActionForm } from "../locations/_components/action-form";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Figure } from "@/components/motion/rolling-number";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Row, Rows } from "@/components/ui/rows";
import { Section } from "@/components/ui/section";
import { SubmitButton } from "@/components/ui/submit-button";
import { getDb } from "@/db/client";
import { attributionName, attributionNames, type AttributionNames } from "@/lib/auth/household";
import { requireSession } from "@/lib/auth/session";
import { upkeepClock } from "@/lib/accessories/hours";
import { formatHours } from "@/lib/accessories/hours-math";
import { installedOnPrinters } from "@/lib/accessories/service";
import { formatDate } from "@/lib/format";
import { getOwnerDisplayName } from "@/lib/inventory/settings";
import { DUE_LABEL } from "@/lib/maintenance/due";
import { listLog, listTasks, missingSuggestions, offeredAccessorySuggestions, RECENT_DONE_MS, type TaskView } from "@/lib/maintenance/service";
import { ACCESSORY_SUGGESTION_DISCLAIMER, type AccessorySuggestion } from "@/lib/maintenance/accessory-suggestions";
import { SUGGESTION_DISCLAIMER } from "@/lib/maintenance/suggestions";
import { addSuggestedTasksAction } from "./actions";
import { AccessorySuggestions, type SuggestionItem } from "./_components/accessory-suggestions";
import { JobList } from "./_components/job-list";
import { MarkDoneForm } from "./_components/mark-done-form";
import { StartHoursForm } from "./_components/start-hours-form";

export const metadata: Metadata = { title: "Maintenance" };

function suggestionItem(s: AccessorySuggestion): SuggestionItem {
  return { key: s.key, title: s.title, intervalHours: s.intervalHours, notes: s.notes, sourceUrl: s.sourceUrl, sourceLabel: s.sourceLabel };
}

export default function MaintenancePage() {
  return (
    <>
      <PageHeader
        title="Maintenance"
        description={"Jobs come due by print hours: due soon at 90\u00a0% of the interval, overdue past it."}
        actions={
          <Link href="/maintenance/new" className={buttonVariants({ variant: "primary" })}>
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
      <EmptyState
        icon={Wrench}
        title="No printers yet"
        description="Add a printer under Locations or connect your Bambu account; then track its maintenance by print hours here."
        actions={
          <Link href="/locations" className={buttonVariants({ variant: "primary" })}>
            Open Locations
          </Link>
        }
      />
    );
  }

  const due = tasks.filter((t) => t.state !== "ok").length;
  const next = tasks.length ? Math.max(0, Math.min(...tasks.map((t) => t.intervalHours - t.usedHours))) : null;

  return (
    <div className="flex flex-col gap-9">
      {due > 0 ? (
        <p className="places-figure">
          <Figure value={String(due)} />
          <span className="places-figure-words">{due === 1 ? "job due" : "jobs due"}</span>
        </p>
      ) : (
        <div>
          <p className="headline">Nothing to do</p>
          <p className="caption mt-1">{next === null ? "No jobs yet." : `Next one in ${formatHours(next)} of printing.`}</p>
        </div>
      )}

      <div className="grid gap-9 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-start">
        <div className="flex min-w-0 flex-col gap-9">
          {printers.map((p) => {
            const own = tasks.filter((t) => t.printerId === p.printerId);
            const missing = missingSuggestions(db, p.printerId);
            return (
              <Section
                key={p.printerId}
                title={p.name}
                data-testid={`maintenance-printer-${p.printerId}`}
                description={`${formatHours(p.hours)} of printing${p.serial ? "" : " · hours count once printer sync records its prints"}`}
                className="[overflow-wrap:anywhere]"
              >
                {own.length === 0 ? <p className="mb-3 text-sm text-fg-2">No jobs for this printer yet.</p> : <TaskList tasks={own} names={names} now={now} />}
                <div className="mt-3 flex flex-col gap-3">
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
              </Section>
            );
          })}

          {accessoryGroups.length > 0 ? (
            <Section title="Hotends and plates" data-testid="maintenance-accessories" description="Counted in each item’s own print hours, wherever it is installed.">
              <ul className="flex flex-col gap-6">
                {accessoryGroups.map((g) => (
                  <li key={g.id} data-testid={`maintenance-accessory-${g.id}`} className="min-w-0">
                    <h3 className="row-title">
                      <Link href={`/accessories/${g.id}`} className="link">
                        {g.name}
                      </Link>
                    </h3>
                    <p className="caption mb-1">{g.detail}</p>
                    {g.tasks.length > 0 ? <TaskList tasks={g.tasks} names={names} now={now} /> : null}
                    <AccessorySuggestions accessoryId={g.id} itemName={g.name} items={g.offered} disclaimer={ACCESSORY_SUGGESTION_DISCLAIMER} />
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
        </div>

        <Section title="History" data-testid="maintenance-history">
          {log.length === 0 ? (
            <p className="muted text-sm">Nothing done yet. Tap “Done” after a job; it shows here.</p>
          ) : (
            <Rows closed>
              {log.map((l) => (
                <Row
                  key={l.id}
                  title={l.title}
                  sub={
                    <>
                      {l.targetName}
                      {byName(names, l.createdByMemberId)}
                      {l.hoursSinceLast !== null ? ` · after ${formatHours(l.hoursSinceLast)}` : ""}
                      {l.note ? <span className="block">{l.note}</span> : null}
                    </>
                  }
                  value={formatDate(l.doneAt).replace(/ /g, "\u00a0")}
                />
              ))}
            </Rows>
          )}
        </Section>
      </div>
    </div>
  );
}

function TaskList({ tasks, names, now }: { tasks: TaskView[]; names: AttributionNames; now: number }) {
  return (
    <JobList
      jobs={tasks.map((t) => {
        const justDone = t.lastDoneAt !== null && now >= t.lastDoneAt && now - t.lastDoneAt < RECENT_DONE_MS;
        const over = t.usedHours - t.intervalHours;
        const state = t.state === "overdue" ? `${DUE_LABEL.overdue}${over >= 0.05 ? `, ${formatHours(over)} over` : ""}` : t.state === "due_soon" ? DUE_LABEL.due_soon : null;
        const about = [
          t.state === "ok" ? `next in ${formatHours(Math.max(0, t.intervalHours - t.usedHours))} of printing` : null,
          t.lastDoneAt !== null ? `last done ${formatDate(t.lastDoneAt)}${byName(names, t.lastDoneByMemberId)}` : null,
          t.source === "suggested" ? "SPOOLROOM suggestion" : null,
        ].filter(Boolean);
        const fraction = t.intervalHours > 0 ? Math.min(1, Math.max(0, t.usedHours / t.intervalHours)) : 0;
        return {
          id: t.id,
          quiet: t.state === "ok" && !justDone,
          row: (
            <li key={t.id} data-testid={`task-${t.id}`}>
              <MarkDoneForm
                taskId={t.id}
                title={t.title}
                justDone={justDone}
                notDue={t.state === "ok"}
                links={
                  <Link href={`/maintenance/${t.id}`} className="link places-job-link text-sm" aria-label={`Edit ${t.title}`}>
                    Edit
                  </Link>
                }
              >
                <p className="row-title">{t.title}</p>
                <p className="row-sub">
                  <span className="whitespace-nowrap">
                    {formatHours(t.usedHours)} of {formatHours(t.intervalHours)}
                  </span>
                  {state ? (
                    <span className={t.state === "overdue" ? "font-semibold text-hot" : "font-semibold text-fg"}> · {state}</span>
                  ) : null}
                </p>
                <div className="places-bar" aria-hidden="true">
                  <span data-hot={t.state === "overdue" || undefined} style={{ transform: `scaleX(${fraction})` }} />
                </div>
                {about.length ? <p className="row-sub">{about.join(" · ")}</p> : null}
              </MarkDoneForm>
            </li>
          ),
        };
      })}
    />
  );
}

/** " by <name>" once anybody has joined the household, else nothing. */
function byName(names: AttributionNames, memberId: number | null): string {
  return names.show ? ` by ${attributionName(names, memberId)}` : "";
}
