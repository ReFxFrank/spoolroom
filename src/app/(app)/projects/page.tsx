import { FolderKanban, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { NewProjectForm } from "@/components/projects/project-forms";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { listProjects, type ProjectSummary } from "@/lib/projects/service";
import { ProjectColorChips, ProjectSummaryLine, unpricedText } from "./_components/project-parts";

export const metadata: Metadata = { title: "Projects" };

export default function ProjectsPage({ searchParams }: PageProps<"/projects">) {
  return (
    <div className="max-w-3xl">
      <PageHeader title="Projects" description="Group prints into a project to see what the whole thing took: prints, filament, cost and time." />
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
  return (
    <div className="flex flex-col gap-5">
      {sp.deleted === "1" ? (
        <p role="status" className="surface-raised p-3 text-sm text-fg" data-testid="project-deleted">
          Project deleted. Its prints are still in Prints, with their grams and cost.
        </p>
      ) : null}

      {projects.length === 0 ? (
        <Card aria-labelledby="projects-new-title">
          <EmptyState
            icon={FolderKanban}
            titleId="projects-new-title"
            title="No projects yet"
            description="Make one, then add prints to it from a print's page or by ticking several on Prints."
          />
          <NewProjectForm />
        </Card>
      ) : (
        <details className="surface group">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-[inherit] px-4 text-sm font-medium text-fg [&::-webkit-details-marker]:hidden">
            <Plus className="size-4 text-fg-muted" aria-hidden="true" />
            New project
          </summary>
          <div className="border-t border-line p-4">
            <NewProjectForm />
          </div>
        </details>
      )}

      {active.length ? <ProjectSection id="projects-active" title="Active" items={active} /> : null}
      {done.length ? <ProjectSection id="projects-done" title="Done" items={done} /> : null}
    </div>
  );
}

function ProjectSection({ id, title, items }: { id: string; title: string; items: readonly ProjectSummary[] }) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="mb-2 text-sm font-semibold text-fg-2">
        {title}
      </h2>
      <ul className="flex flex-col gap-2">
        {items.map((p) => (
          <ProjectRow key={p.id} project={p} />
        ))}
      </ul>
    </section>
  );
}

function ProjectRow({ project: p }: { project: ProjectSummary }) {
  const unpriced = unpricedText(p.totals);
  return (
    <li data-testid="project-card">
      <Link href={`/projects/${p.id}`} className="surface flex flex-col gap-2 p-4 transition-colors duration-150 ease-out hover:bg-hover active:bg-press">
        <span className="flex items-start justify-between gap-3">
          <span className="min-w-0 text-base font-medium break-words text-fg" data-testid="project-name">
            {p.name}
          </span>
          {p.status === "done" ? (
            <Pill tone="zinc" className="shrink-0">
              Done
            </Pill>
          ) : null}
        </span>
        {p.totals.prints === 0 ? <span className="muted text-sm">No prints yet</span> : <ProjectSummaryLine totals={p.totals} />}
        <ProjectColorChips totals={p.totals} />
        {unpriced ? (
          <span className="muted text-sm" data-testid="project-unpriced">
            {unpriced}
          </span>
        ) : null}
      </Link>
    </li>
  );
}
