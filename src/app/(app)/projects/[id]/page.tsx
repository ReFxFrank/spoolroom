import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { PrintEnglish } from "@/components/print-english";
import { EditProjectForm, ProjectStatusControls } from "@/components/projects/project-forms";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { Swatch } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { KeyValueList, type KeyValueItem } from "@/components/ui/key-value";
import { Pill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDate, formatGrams } from "@/lib/format";
import { syncClock } from "@/lib/printer-sync/view";
import { formatDuration } from "@/lib/prints/models";
import { listPrints, type PrintListItem } from "@/lib/prints/service";
import { getProject, type ProjectSummary } from "@/lib/projects/service";
import { successRateText } from "@/lib/projects/totals";
import { FilamentChips, OutcomePill } from "../../prints/_components/print-parts";
import { dateTimeText, gramsText, moneyText } from "../../prints/_lib/format";
import { projectCostText, unpricedText } from "../_components/project-parts";

export const metadata: Metadata = { title: "Project" };

export default function ProjectPage({ params, searchParams }: PageProps<"/projects/[id]">) {
  return (
    <div className="max-w-3xl">
      <Suspense fallback={<PageSkeleton />}>
        <Project params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Project({ params, searchParams }: { params: PageProps<"/projects/[id]">["params"]; searchParams: PageProps<"/projects/[id]">["searchParams"] }) {
  await requireSession();
  const [{ id: raw }, sp] = await Promise.all([params, searchParams]);
  await connection();
  const id = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  const db = getDb();
  const project = Number.isFinite(id) ? getProject(db, id) : null;
  if (!project) notFound();
  const prints = project.totals.prints > 0 ? listPrints(db, { project: project.id, all: true }).items : [];
  const now = syncClock();
  const added = typeof sp.added === "string" && /^\d{1,4}$/.test(sp.added) ? Number(sp.added) : 0;

  return (
    <>
      <header className="mb-5 lg:mb-6">
        {project.status === "done" ? (
          <p className="mb-1.5">
            <Pill tone="zinc">Done{project.doneAt !== null ? ` ${formatDate(project.doneAt)}` : ""}</Pill>
          </p>
        ) : null}
        <h1 className="page-title break-words">{project.name}</h1>
        {project.note ? <p className="mt-1 text-[0.9375rem] whitespace-pre-line text-fg-2 lg:text-sm">{project.note}</p> : null}
        <p className="muted mt-1 text-sm">Made {formatDate(project.createdAt)}</p>
      </header>

      <div className="flex flex-col gap-4">
        {added > 0 ? (
          <p role="status" className="surface-raised p-3 text-sm text-fg" data-testid="project-added">
            Added {added} {added === 1 ? "print" : "prints"} to this project.
          </p>
        ) : null}

        <TotalsCard project={project} />
        <ColorsCard project={project} />

        <Card aria-labelledby="project-prints-title" data-testid="project-prints">
          <CardHeader>
            <CardTitle id="project-prints-title">Prints</CardTitle>
            <Link href={`/prints?select=1&into=${project.id}`} className={buttonVariants({ variant: "secondary", size: "sm" })} data-testid="project-add-prints">
              Add prints
            </Link>
          </CardHeader>
          {prints.length === 0 ? (
            <p className="text-sm text-fg-2">
              No prints yet. Add them here from Prints (tick several at once), or from a print&rsquo;s own page.
            </p>
          ) : (
            <>
              <ul className="flex flex-col divide-y divide-line">
                {prints.map((p) => (
                  <ProjectPrintRow key={p.id} print={p} now={now} />
                ))}
              </ul>
              <p className="mt-3 text-sm">
                <Link href={`/prints?project=${project.id}`} className="link">
                  Open these in Prints
                </Link>
              </p>
            </>
          )}
        </Card>

        <Card aria-labelledby="project-manage-title">
          <CardHeader>
            <CardTitle id="project-manage-title">Project</CardTitle>
          </CardHeader>
          <div className="flex flex-col gap-4">
            <EditProjectForm projectId={project.id} name={project.name} note={project.note} />
            <div className="border-t border-line pt-4">
              <ProjectStatusControls projectId={project.id} status={project.status} />
              <p className="muted mt-2 text-xs">Deleting a project only ungroups its prints. Prints, spools and their grams stay as they are.</p>
            </div>
          </div>
        </Card>
      </div>
    </>
  );
}

function TotalsCard({ project }: { project: ProjectSummary }) {
  const t = project.totals;
  const outcomeParts = [
    t.finished ? `${t.finished} finished` : null,
    t.failed ? `${t.failed} failed or cancelled` : null,
    t.printing ? `${t.printing} printing` : null,
    t.unknown ? `${t.unknown} end not seen` : null,
  ].filter(Boolean);
  const unpriced = unpricedText(t);
  const items: KeyValueItem[] = [
    { label: "Prints", value: <span data-testid="project-total-prints">{t.prints}</span> },
    { label: "Success rate", value: <span data-testid="project-total-success">{successRateText(t.successRate)}</span> },
    { label: "Filament", value: <span data-testid="project-total-grams">{t.printsWithGrams > 0 ? gramsText(t.gramsTotal) : "—"}</span> },
    {
      label: "Filament cost",
      value: (
        <span className="flex flex-col">
          <span data-testid="project-total-cost">{projectCostText(t)}</span>
          {unpriced ? (
            <span className="text-sm font-normal text-fg-muted" data-testid="project-total-unpriced">
              {unpriced}
            </span>
          ) : null}
        </span>
      ),
    },
    { label: "Time printed", value: <span data-testid="project-total-time">{t.timeMs > 0 ? formatDuration(t.timeMs) : "—"}</span> },
    ...(t.lastPrintAt !== null ? [{ label: "Last print", value: dateTimeText(t.lastPrintAt) }] : []),
  ];
  return (
    <Card aria-labelledby="project-totals-title" data-testid="project-totals">
      <CardHeader>
        <CardTitle id="project-totals-title">Totals</CardTitle>
      </CardHeader>
      {outcomeParts.length ? <p className="muted -mt-1 mb-3 text-sm">{outcomeParts.join(" · ")}</p> : null}
      <KeyValueList items={items} columns={2} />
      {t.successRate !== null ? <p className="muted mt-3 text-xs">Success rate: finished out of the prints that ended (failed and cancelled count; running ones don&rsquo;t).</p> : null}
    </Card>
  );
}

function ColorsCard({ project }: { project: ProjectSummary }) {
  const t = project.totals;
  if (t.colors.length === 0 && t.unassignedG <= 0) return null;
  const total = t.colors.reduce((s, c) => s + c.grams, 0) + t.unassignedG;
  const share = (g: number) => (total > 0 ? `${Math.round((g / total) * 100)}%` : "");
  return (
    <Card aria-labelledby="project-colors-title" data-testid="project-colors">
      <CardHeader>
        <CardTitle id="project-colors-title">Filament by color</CardTitle>
      </CardHeader>
      <ul className="flex flex-col divide-y divide-line">
        {t.colors.map((c) => (
          <li key={c.productId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5 first:pt-0 last:pb-0" data-testid="project-color">
            <Swatch name={c.colorName} hex={c.hex} size="md" wrap />
            <span className="text-sm text-fg tabular">
              {formatGrams(c.grams)} <span className="text-fg-muted">· {share(c.grams)}</span>
            </span>
          </li>
        ))}
        {t.unassignedG > 0 ? (
          <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5 first:pt-0 last:pb-0" data-testid="project-color-unassigned">
            <span className="text-sm text-fg-2">Not tied to a spool</span>
            <span className="text-sm text-fg tabular">
              {formatGrams(t.unassignedG)} <span className="text-fg-muted">· {share(t.unassignedG)}</span>
            </span>
          </li>
        ) : null}
      </ul>
    </Card>
  );
}

function printCostText(p: PrintListItem): string {
  if (p.outcome === "printing") return "printing";
  switch (p.costState) {
    case "full":
      return moneyText(p.cost);
    case "partial":
      return `${moneyText(p.cost)} + no price for ${formatGrams(p.unpricedG)}`;
    case "none":
      return "No price";
    default:
      return "No grams yet";
  }
}

function ProjectPrintRow({ print: p, now }: { print: PrintListItem; now: number }) {
  const running = p.outcome === "printing";
  return (
    <li data-testid="project-print">
      <Link href={`/prints/${p.id}`} className="-mx-2 flex flex-col gap-2 rounded-md px-2 py-3 transition-colors duration-150 ease-out hover:bg-hover active:bg-press">
        <span className="flex items-start justify-between gap-3">
          <span className="min-w-0 text-sm font-medium break-words text-fg">
            <span data-testid="project-print-name">{p.name}</span>
            <PrintEnglish english={p.englishName} className="font-normal" />
          </span>
          <OutcomePill outcome={p.outcome} percent={p.lastPercent} className="shrink-0" />
        </span>
        <span className="muted flex flex-wrap gap-x-2 text-sm">
          <span>{p.printerName}</span>
          <span aria-hidden="true">·</span>
          <span>{dateTimeText(p.startedAt)}</span>
          <span aria-hidden="true">·</span>
          <span>{running ? `${formatDuration(now - p.startedAt)} so far` : formatDuration(p.durationMs)}</span>
        </span>
        <FilamentChips lines={p.lines} />
        <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
          <span className="text-fg tabular" data-testid="project-print-grams">
            {p.gramsTotal !== null ? gramsText(p.gramsTotal) : running ? "Grams after it ends" : "—"}
          </span>
          <span className={p.costState === "full" ? "text-fg tabular" : "muted tabular"} data-testid="project-print-cost">
            {printCostText(p)}
          </span>
        </span>
      </Link>
    </li>
  );
}
