// The Project card on a print's page (/prints/[id]): which project the print is in, and a picker
// to change it. A server component: render it inside the page's <Suspense>, after connection().
import Link from "next/link";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { getDb } from "@/db/client";
import { listProjectOptions, projectOfPrint } from "@/lib/projects/service";
import { PrintProjectForm } from "./project-forms";

export function PrintProjectCard({ printId }: { printId: number }) {
  const db = getDb();
  const current = projectOfPrint(db, printId);
  const options = listProjectOptions(db);
  return (
    <Card aria-labelledby="print-project-title" data-testid="print-project">
      <CardHeader>
        <CardTitle id="print-project-title">Project</CardTitle>
        {current ? (
          <Link href={`/projects/${current.id}`} className="link text-sm" data-testid="print-project-link">
            {current.name}
          </Link>
        ) : null}
      </CardHeader>
      {!current ? <p className="muted -mt-1 mb-3 text-sm">Put this print in a project to add up what the whole thing took.</p> : null}
      <PrintProjectForm printId={printId} projects={options} current={current?.id ?? null} />
    </Card>
  );
}
