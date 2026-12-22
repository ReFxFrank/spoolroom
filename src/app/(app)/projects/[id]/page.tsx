import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { Figure } from "@/components/motion/rolling-number";
import { FilamentBand } from "@/components/prints/filament-band";
import { bandParts } from "@/components/prints/filament-band-logic";
import { splitUnit } from "@/components/prints/print-look";
import { longestOf, PrintRow } from "@/components/prints/print-row";
import { EditProjectForm, ProjectStatusControls } from "@/components/projects/project-forms";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { cleanHexes, SwatchDisc } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDate, formatGrams } from "@/lib/format";
import { syncClock } from "@/lib/printer-sync/view";
import { formatDuration } from "@/lib/prints/models";
import { listPrints } from "@/lib/prints/service";
import { getProject, type ProjectSummary } from "@/lib/projects/service";
import { successRateText } from "@/lib/projects/totals";
import { dateTimeText, gramsText } from "../../prints/_lib/format";
import { projectColors, projectCostText, unpricedText } from "../_components/project-parts";

export const metadata: Metadata = { title: "Project" };

export default function ProjectPage({ params, searchParams }: PageProps<"/projects/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Project params={params} searchParams={searchParams} />
    </Suspense>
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
  const longest = longestOf(prints);
  const added = typeof sp.added === "string" && /^\d{1,4}$/.test(sp.added) ? Number(sp.added) : 0;

  return (
    <div className="flex flex-col gap-9">
      <header>
        <h1 className="page-title [overflow-wrap:anywhere]">{project.name}</h1>
        {project.note ? <p className="mt-1.5 max-w-2xl text-[0.9375rem] leading-[1.375rem] whitespace-pre-line text-fg-2">{project.note}</p> : null}
        <p className="caption mt-1.5">
          Made {formatDate(project.createdAt)}
          {project.status === "done" ? ` · Done${project.doneAt !== null ? ` ${formatDate(project.doneAt)}` : ""}` : ""}
        </p>
      </header>

      {added > 0 ? (
        <p role="status" className="prints-notice" data-testid="project-added">
          Added {added} {added === 1 ? "print" : "prints"} to this project.
        </p>
      ) : null}

      <Totals project={project} />
      <Colors project={project} />

      <Section
        title="Prints"
        count={prints.length || undefined}
        data-testid="project-prints"
        action={
          <Link href={`/prints?select=1&into=${project.id}`} className={buttonVariants({ size: "sm" })} data-testid="project-add-prints">
            Add prints
          </Link>
        }
      >
        {prints.length === 0 ? (
          <p className="text-[0.9375rem] leading-[1.375rem] text-fg-2">
            No prints yet. Add them here from Prints (tick several at once), or from a print&rsquo;s own page.
          </p>
        ) : (
          <>
            <ul className="rows rows-closed prints-list">
              {prints.map((p) => (
                <PrintRow key={p.id} print={p} at={dateTimeText(p.startedAt)} now={now} longestG={longest} ids="project-print" />
              ))}
            </ul>
            <Link href={`/prints?project=${project.id}`} className="link prints-quiet-link mt-2">
              Open these in Prints
            </Link>
          </>
        )}
      </Section>

      <Section title="Project" className="max-w-xl">
        <EditProjectForm projectId={project.id} name={project.name} note={project.note} />
        <div className="mt-6 border-t border-line pt-5">
          <ProjectStatusControls projectId={project.id} status={project.status} />
          <p className="caption mt-3">Deleting a project only ungroups its prints. Prints, spools and their grams stay as they are.</p>
        </div>
      </Section>
    </div>
  );
}

function Totals({ project }: { project: ProjectSummary }) {
  const t = project.totals;
  const outcomes = [
    t.finished ? `${t.finished} finished` : null,
    t.failed ? `${t.failed} failed or cancelled` : null,
    t.printing ? `${t.printing} printing` : null,
    t.unknown ? `${t.unknown} end not seen` : null,
  ].filter(Boolean);
  const unpriced = unpricedText(t);
  return (
    <section aria-label="Totals" data-testid="project-totals" className="flex flex-wrap items-end gap-x-12 gap-y-6">
      <p className="prints-lead">
        <span data-testid="project-total-grams">{t.printsWithGrams > 0 ? <Figure {...splitUnit(gramsText(t.gramsTotal))} /> : <span className="figure">—</span>}</span>
      </p>
      <div className="min-w-[min(20rem,100%)] flex-1">
        <dl className="prints-facts">
          <Fact label="Prints" testId="project-total-prints" value={String(t.prints)} />
          <Fact label="Filament cost" testId="project-total-cost" value={projectCostText(t)} />
          <Fact label="Time printed" testId="project-total-time" value={t.timeMs > 0 ? formatDuration(t.timeMs) : "—"} />
          <Fact label="Success rate" testId="project-total-success" value={successRateText(t.successRate)} />
        </dl>
        {t.prints > 0 ? (
          <p className="caption mt-3">
            {outcomes.join(", ")}
            {t.lastPrintAt !== null ? `. Last print ${dateTimeText(t.lastPrintAt)}` : ""}.
            {unpriced ? (
              <>
                {" "}
                <span data-testid="project-total-unpriced">{unpriced}</span>.
              </>
            ) : null}
            {t.printing > 0 && t.successRate !== null ? " Running prints don’t count in the success rate." : null}
          </p>
        ) : null}
      </div>
    </section>
  );
}

function Fact({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="min-w-0">
      <dt>{label}</dt>
      <dd className="prints-lead-first" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

function Colors({ project }: { project: ProjectSummary }) {
  const colors = projectColors(project.totals);
  if (colors.length === 0) return null;
  const total = colors.reduce((sum, c) => sum + (c.grams ?? 0), 0);
  return (
    <Section title="Filament by color" data-testid="project-colors">
      <FilamentBand parts={bandParts(colors)} size={14} className="mt-1 mb-4" />
      <ul className="rows">
        {colors.map((c) => {
          const known = c.key !== "unassigned";
          return (
            <li key={c.key} className="row" data-testid={known ? "project-color" : "project-color-unassigned"}>
              <div className="row-main">
                <SwatchDisc name={c.name} hex={c.hex} />
                <span className="row-text">
                  <span className="row-title">{c.name}</span>
                  {known ? <span className="row-sub">{cleanHexes(c.hex).join(" / ") || "No hex"}</span> : null}
                </span>
                <span className="row-value">
                  {formatGrams(c.grams)}
                  <span className="row-sub">{total > 0 ? `${Math.round(((c.grams ?? 0) / total) * 100)}%` : ""}</span>
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
