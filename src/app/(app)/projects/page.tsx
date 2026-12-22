import { ChevronRight, FolderKanban } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { FilamentBand, FilamentColors } from "@/components/prints/filament-band";
import { bandParts } from "@/components/prints/filament-band-logic";
import { NewProjectButton } from "@/components/projects/new-project-button";
import { NewProjectForm } from "@/components/projects/project-forms";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Section } from "@/components/ui/section";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { listProjects, type ProjectSummary } from "@/lib/projects/service";
import { projectColors, ProjectSummaryLine, unpricedText } from "./_components/project-parts";

export const metadata: Metadata = { title: "Projects" };

export default function ProjectsPage({ searchParams }: PageProps<"/projects">) {
  return (
    <div className="max-w-4xl">
      <PageHeader title="Projects" className="mb-4" />
      <Suspense fallback={<PageSkeleton />}>
        <ProjectsContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function ProjectsContent({ searchParams }: { searchParams: PageProps<"/projects">["searchParams"] }) {
  await requireSession();
  const sp = await searchParams;
  await connection();
  const { projects } = listProjects(getDb());
  const active = projects.filter((p) => p.status === "active");
  const done = projects.filter((p) => p.status === "done");
  const longest = projects.reduce((most, p) => Math.max(most, p.totals.gramsTotal), 0);
  return (
    <div className="flex flex-col gap-9">
      {sp.deleted === "1" ? (
        <p role="status" className="prints-notice" data-testid="project-deleted">
          Project deleted. Its prints are still in Prints, with their grams and cost.
        </p>
      ) : null}

      {projects.length === 0 ? (
        <div className="max-w-xl">
          <EmptyState
            icon={FolderKanban}
            title="No projects yet"
            description="Make one, then add prints to it from a print's page or by ticking several on Prints."
          />
          <NewProjectForm />
        </div>
      ) : (
        <div>
          <NewProjectButton />
        </div>
      )}

      {active.length ? <ProjectSection title="Active" items={active} longestG={longest} /> : null}
      {done.length ? <ProjectSection title="Done" items={done} longestG={longest} /> : null}
    </div>
  );
}

function ProjectSection({ title, items, longestG }: { title: string; items: readonly ProjectSummary[]; longestG: number }) {
  return (
    <Section title={title} count={items.length}>
      <ul className="rows rows-closed">
        {items.map((p) => (
          <ProjectRow key={p.id} project={p} longestG={longestG} />
        ))}
      </ul>
    </Section>
  );
}

function ProjectRow({ project: p, longestG }: { project: ProjectSummary; longestG: number }) {
  const unpriced = unpricedText(p.totals);
  const colors = projectColors(p.totals);
  return (
    <li data-testid="project-card">
      <Link href={`/projects/${p.id}`} className="prints-project" data-done={p.status === "done" || undefined}>
        <span className="flex items-start gap-3">
          <span className="min-w-0 flex-1">
            <span className="row-title" data-testid="project-name">
              {p.name}
            </span>
            {p.totals.prints === 0 ? <span className="row-sub">No prints yet</span> : <ProjectSummaryLine totals={p.totals} />}
            {unpriced ? (
              <span className="row-sub" data-testid="project-unpriced">
                {unpriced}
              </span>
            ) : null}
          </span>
          <ChevronRight className="row-chevron" aria-hidden="true" />
        </span>
        <FilamentBand parts={bandParts(colors)} size={14} of={longestG} />
        <FilamentColors colors={colors} label="Filament colors" />
      </Link>
    </li>
  );
}
