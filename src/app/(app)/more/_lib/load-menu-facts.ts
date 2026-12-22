import "server-only";
import { eq, sql } from "drizzle-orm";
import { spools } from "@/db/schema/inventory";
import { reorderAlerts } from "@/lib/accessories/service";
import { listRunningSessions, needsDrying } from "@/lib/drying/service";
import type { DbLike } from "@/lib/inventory/db";
import { dueSummary } from "@/lib/maintenance/service";
import { loadUpNext } from "@/lib/print-queue/service";
import { listPrinterCards } from "@/lib/printer-sync/view";
import { listProjectOptions } from "@/lib/projects/service";
import { monthStart } from "@/lib/stats/range";
import { printsStartedIn } from "@/lib/stats/service";
import type { MenuFacts } from "./menu-status";

/** The counts behind the More screen's statuses: a fixed number of queries. */
export function loadMenuFacts(db: DbLike, now: Date = new Date()): MenuFacts {
  const at = now.getTime();
  const due = dueSummary(db, at);
  const ordered = db.select({ n: sql<number>`count(*)` }).from(spools).where(eq(spools.status, "ordered")).get();
  return {
    printing: listPrinterCards(db).filter((p) => p.print?.active).length,
    printsThisMonth: printsStartedIn(db, { start: monthStart(now), end: monthStart(now, 1) }),
    activeProjects: listProjectOptions(db).filter((p) => p.status === "active").length,
    queued: loadUpNext(db, 0)?.open ?? 0,
    accessoriesLow: reorderAlerts(db, at).length,
    overdue: due.overdue,
    dueSoon: due.dueSoon,
    onTheWay: Number(ordered?.n ?? 0),
    drying: listRunningSessions(db).reduce((n, s) => n + s.spools.length, 0),
    toDry: needsDrying(db, at).length,
  };
}
