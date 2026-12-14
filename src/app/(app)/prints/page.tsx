import { History, Search } from "lucide-react";
import { PrintEnglish } from "@/components/print-english";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { BulkProjectForm, type ProjectChoice } from "@/components/projects/project-forms";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterChips } from "@/components/ui/filter-chips";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { syncClock } from "@/lib/printer-sync/view";
import { formatGrams } from "@/lib/format";
import { formatDuration, PRINT_OUTCOME_LABEL, PRINT_OUTCOMES, type PrintOutcome } from "@/lib/prints/models";
import { listProjectOptions } from "@/lib/projects/service";
import { listPrints, parseOutcome, PRINTS_MAX_SHOWN, PRINTS_PAGE_SIZE, type PrintListItem, type PrintsList } from "@/lib/prints/service";
import { FilamentChips, OutcomePill, PrintsTabs } from "./_components/print-parts";
import { clockText, dayLabel, groupByDay, gramsText, moneyText } from "./_lib/format";

export const metadata: Metadata = { title: "Prints" };

type Params = Record<string, string | string[] | undefined>;

function first(v: string | string[] | undefined): string | undefined {
  return (Array.isArray(v) ? v[0] : v) ?? undefined;
}

interface ListQuery {
  printer: string | null;
  result: PrintOutcome | null;
  q: string | null;
  show: number;
  /** Only the prints of this project. */
  project: number | null;
  /** Select mode: tick prints to add them to a project (`into` preselects one). */
  select: boolean;
  into: number | null;
}

function idParam(v: string | undefined): number | null {
  return v && /^\d{1,9}$/.test(v) && Number(v) > 0 ? Number(v) : null;
}

function readQuery(sp: Params): ListQuery {
  const printer = first(sp.printer)?.trim() || null;
  const q = first(sp.q)?.trim().slice(0, 100) || null;
  const show = Number(first(sp.show));
  return {
    printer: printer && /^[0-9A-Z]{6,32}$/.test(printer) ? printer : null,
    result: parseOutcome(first(sp.result)),
    q,
    show: Number.isInteger(show) && show > 0 ? Math.min(show, PRINTS_MAX_SHOWN) : PRINTS_PAGE_SIZE,
    project: idParam(first(sp.project)),
    select: first(sp.select) === "1",
    into: idParam(first(sp.into)),
  };
}

/** /prints with these params (null drops one). */
function hrefWith(query: ListQuery, patch: Partial<ListQuery>): string {
  const next = { ...query, ...patch };
  const p = new URLSearchParams();
  if (next.printer) p.set("printer", next.printer);
  if (next.result) p.set("result", next.result);
  if (next.q) p.set("q", next.q);
  if (next.show !== PRINTS_PAGE_SIZE) p.set("show", String(next.show));
  if (next.project) p.set("project", String(next.project));
  if (next.select) p.set("select", "1");
  if (next.select && next.into) p.set("into", String(next.into));
  const s = p.toString();
  return s ? `/prints?${s}` : "/prints";
}

export default function PrintsPage({ searchParams }: PageProps<"/prints">) {
  return (
    <>
      <PageHeader title="Prints" description="What each print used and what its filament cost, from your Bambu printers." />
      <Suspense fallback={<PageSkeleton />}>
        <PrintsContent searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function PrintsContent({ searchParams }: { searchParams: PageProps<"/prints">["searchParams"] }) {
  await requireSession();
  const query = readQuery(await searchParams);
  await connection();
  const db = getDb();
  const projects = listProjectOptions(db);
  const list = listPrints(db, { printer: query.printer, project: query.project, outcome: query.result, q: query.q, limit: query.show });
  const now = syncClock();
  const printerQuery = query.printer ? `?printer=${encodeURIComponent(query.printer)}` : "";
  return (
    <>
      <PrintsTabs current="list" query={printerQuery} />
      {list.printers.length === 0 ? <NoPrints /> : <PrintsList list={list} query={query} now={now} projects={projects} />}
    </>
  );
}

function NoPrints() {
  return (
    <Card>
      <EmptyState
        icon={History}
        title="No prints yet"
        description="Prints from your Bambu printers show up here once printer sync is connected: what each one used, from which spool, and what that filament cost."
        actions={
          <Link href="/printers" className={buttonVariants({ variant: "secondary" })}>
            Go to Printers
          </Link>
        }
      />
    </Card>
  );
}

const BULK_FORM_ID = "prints-bulk-project";

function PrintsList({ list, query, now, projects }: { list: PrintsList; query: ListQuery; now: number; projects: readonly ProjectChoice[] }) {
  const filtered = Boolean(query.printer || query.result || query.q || query.project);
  const projectChips = projects.filter((p) => p.status === "active" || p.id === query.project);
  const days = groupByDay(list.items);
  const allCount = PRINT_OUTCOMES.reduce((s, o) => s + list.counts[o], 0);
  return (
    <>
      <div className="mb-4 flex flex-col gap-3">
        <form action="/prints" method="get" role="search" className="relative">
          <label htmlFor="prints-search" className="sr-only">
            Search prints by name
          </label>
          <Search className="pointer-events-none absolute top-1/2 left-3 size-[1.125rem] -translate-y-1/2 text-fg-muted" aria-hidden="true" />
          <input
            key={query.q ?? ""}
            id="prints-search"
            name="q"
            type="search"
            defaultValue={query.q ?? ""}
            placeholder="Print name"
            autoComplete="off"
            enterKeyHint="search"
            className="input pl-10"
          />
          {query.printer ? <input type="hidden" name="printer" value={query.printer} /> : null}
          {query.result ? <input type="hidden" name="result" value={query.result} /> : null}
          {query.project ? <input type="hidden" name="project" value={query.project} /> : null}
          {query.select ? <input type="hidden" name="select" value="1" /> : null}
          {query.select && query.into ? <input type="hidden" name="into" value={query.into} /> : null}
        </form>
        {list.printers.length > 1 ? (
          <FilterChips
            label="Printer"
            chips={[
              { key: "all", label: "All printers", href: hrefWith(query, { printer: null, show: PRINTS_PAGE_SIZE }), selected: !query.printer },
              ...list.printers.map((p) => ({
                key: p.serial,
                label: p.name,
                href: hrefWith(query, { printer: p.serial, show: PRINTS_PAGE_SIZE }),
                selected: query.printer === p.serial,
              })),
            ]}
          />
        ) : null}
        {projectChips.length ? (
          <FilterChips
            label="Project"
            chips={[
              { key: "all", label: "Any project", href: hrefWith(query, { project: null, show: PRINTS_PAGE_SIZE }), selected: !query.project },
              ...projectChips.map((p) => ({
                key: String(p.id),
                label: p.name,
                href: hrefWith(query, { project: p.id, show: PRINTS_PAGE_SIZE }),
                selected: query.project === p.id,
              })),
            ]}
          />
        ) : null}
        <FilterChips
          label="Result"
          chips={[
            { key: "all", label: "All", count: allCount, href: hrefWith(query, { result: null, show: PRINTS_PAGE_SIZE }), selected: !query.result },
            ...PRINT_OUTCOMES.map((o) => ({
              key: o,
              label: PRINT_OUTCOME_LABEL[o],
              count: list.counts[o],
              href: hrefWith(query, { result: o, show: PRINTS_PAGE_SIZE }),
              selected: query.result === o,
            })),
          ]}
        />
      </div>

      <p className="muted mb-3 text-sm" data-testid="prints-summary">
        {list.total} {list.total === 1 ? "print" : "prints"}
        {list.unpricedPrints > 0 ? ` · ${list.unpricedPrints} ${list.unpricedPrints === 1 ? "print" : "prints"} without a price` : ""}
        {filtered ? (
          <>
            {" · "}
            <Link href={hrefWith(query, { printer: null, result: null, q: null, project: null, show: PRINTS_PAGE_SIZE })} className="link">
              Clear filters
            </Link>
          </>
        ) : null}
        {" · "}
        {query.select ? (
          <Link href={hrefWith(query, { select: false, into: null })} className="link" data-testid="prints-select-done">
            Done selecting
          </Link>
        ) : (
          <Link href={hrefWith(query, { select: true })} className="link" data-testid="prints-select">
            Add to a project
          </Link>
        )}
      </p>

      {query.select ? (
        <Card className="mb-4" aria-label="Add prints to a project">
          <p className="muted mb-3 text-sm">Tick the prints, then pick a project or make a new one.</p>
          <BulkProjectForm formId={BULK_FORM_ID} projects={projects} preselect={query.into} />
        </Card>
      ) : null}

      {list.items.length === 0 ? (
        <Card>
          <EmptyState icon={Search} title="No prints match" description="Try another name, printer or result." />
        </Card>
      ) : (
        <div className="flex flex-col gap-5">
          {days.map((day) => (
            <section key={day.key} aria-labelledby={`prints-day-${day.key}`}>
              <h2 id={`prints-day-${day.key}`} className="mb-2 text-sm font-semibold text-fg-2">
                {dayLabel(day.at, now)}
              </h2>
              <ul className="flex flex-col gap-2">
                {day.items.map((p) => (
                  <PrintRow key={p.id} print={p} now={now} selectForm={query.select ? BULK_FORM_ID : null} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {list.items.length < list.total && query.show < PRINTS_MAX_SHOWN ? (
        <div className="mt-5 flex justify-center">
          <Link href={hrefWith(query, { show: Math.min(query.show + PRINTS_PAGE_SIZE, PRINTS_MAX_SHOWN) })} scroll={false} className={buttonVariants({ variant: "secondary" })}>
            Show older prints
          </Link>
        </div>
      ) : null}
    </>
  );
}

function costText(p: PrintListItem): string {
  if (p.outcome === "printing") return "printing";
  switch (p.costState) {
    case "full":
      return moneyText(p.cost);
    case "partial":
      return `${moneyText(p.cost)} + no price for ${formatGrams(p.unpricedG)}`;
    case "none":
      return "No price";
    default:
      return p.status === "awaiting_task" ? "Waiting for the grams" : "Not booked";
  }
}

function PrintRow({ print: p, now, selectForm }: { print: PrintListItem; now: number; selectForm: string | null }) {
  const running = p.outcome === "printing";
  const body = (
    <>
        <span className="flex items-start justify-between gap-3">
          <span className="min-w-0 text-base font-medium break-words text-fg">
            <span data-testid="print-name">{p.name}</span>
            <PrintEnglish english={p.englishName} className="font-normal" />
          </span>
          <OutcomePill outcome={p.outcome} percent={p.lastPercent} className="shrink-0" />
        </span>
        <span className="muted flex flex-wrap gap-x-2 text-sm">
          <span>{p.printerName}</span>
          <span aria-hidden="true">·</span>
          <span>{clockText(p.startedAt)}</span>
          <span aria-hidden="true">·</span>
          <span>{running ? `${formatDuration(now - p.startedAt)} so far` : formatDuration(p.durationMs)}</span>
        </span>
        <FilamentChips lines={p.lines} />
        <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
          <span className="text-fg tabular" data-testid="print-grams">
            {p.gramsTotal !== null ? gramsText(p.gramsTotal) : running ? "Grams after it ends" : "—"}
          </span>
          <span className={p.costState === "full" ? "text-fg tabular" : "muted tabular"} data-testid="print-cost">
            {costText(p)}
          </span>
        </span>
    </>
  );
  if (selectForm) {
    // Select mode: the whole row is the checkbox's label; the box belongs to the bulk form above.
    return (
      <li data-testid="print-row">
        <label className="surface flex cursor-pointer items-start gap-3 p-4 transition-colors duration-150 ease-out hover:bg-hover has-[:checked]:bg-sunken">
          <input type="checkbox" name="printIds" value={p.id} form={selectForm} className="mt-1 size-5 shrink-0 cursor-pointer accent-[var(--hotend)]" aria-label={`Select ${p.name}`} />
          <span className="flex min-w-0 flex-1 flex-col gap-2">{body}</span>
        </label>
      </li>
    );
  }
  return (
    <li data-testid="print-row">
      <Link
        href={`/prints/${p.id}`}
        className="surface flex flex-col gap-2 p-4 transition-colors duration-150 ease-out hover:bg-hover active:bg-press"
      >
        {body}
      </Link>
    </li>
  );
}
