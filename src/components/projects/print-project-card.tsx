// The Project part of a print's page (/prints/[id]): which project the print is in, and a picker
// to change it. A server component: render it inside the page's <Suspense>, after connection().
import { MoreLink, Section } from "@/components/ui/section";
import { getDb } from "@/db/client";
import { listProjectOptions, projectOfPrint } from "@/lib/projects/service";
import { PrintProjectForm } from "./project-forms";

export function PrintProjectCard({ printId }: { printId: number }) {
  const db = getDb();
  const current = projectOfPrint(db, printId);
  const options = listProjectOptions(db);
  return (
    <Section
      title="Project"
      data-testid="print-project"
      description={current ? undefined : "Put this print in a project to add up what the whole thing took."}
      action={
        current ? (
          <MoreLink href={`/projects/${current.id}`} className="min-w-0 shrink" data-testid="print-project-link">
            <span className="min-w-0 [overflow-wrap:anywhere]">{current.name}</span>
          </MoreLink>
        ) : null
      }
    >
      <PrintProjectForm printId={printId} projects={options} current={current?.id ?? null} />
    </Section>
  );
}
