import { History, Search } from "lucide-react";
import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { Figure } from "@/components/motion/rolling-number";
import { longestOf, PrintRow } from "@/components/prints/print-row";
import { BulkProjectForm, type ProjectChoice } from "@/components/projects/project-forms";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterChips, type FilterChip } from "@/components/ui/filter-chips";
import { PageHeader } from "@/components/ui/page-header";
import { Section } from "@/components/ui/section";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { syncClock } from "@/lib/printer-sync/view";
import { mergeMoney, moneyList, type MoneySum } from "@/lib/prints/cost";
import { PRINT_OUTCOME_LABEL, PRINT_OUTCOMES, type PrintOutcome } from "@/lib/prints/models";
import { listPrints, parseOutcome, PRINTS_MAX_SHOWN, PRINTS_PAGE_SIZE, type PrintsList } from "@/lib/prints/service";
import { listProjectOptions } from "@/lib/projects/service";
import { cn } from "@/lib/utils";
import { PrintsFilterButton, type FilterGroup } from "./_components/filter-button";
import { PrintsTabs } from "./_components/print-parts";
import { clockText, dayLabel, gramsText, groupByDay, moneyText } from "./_lib/format";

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
      <PageHeader title="Prints" className="mb-2 lg:mb-3" />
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
  if (list.printers.length === 0) return <NoPrints />;
  return <PrintsList list={list} query={query} now={syncClock()} projects={projects} />;
}

function NoPrints() {
  return (
    <EmptyState
      icon={History}
      title="No prints yet"
      description="Prints from your Bambu printers show up here once printer sync is connected: what each one used, from which spool, and what that filament cost."
      actions={
        <Link href="/printers" className={buttonVariants({ variant: "primary" })}>
          Go to Printers
        </Link>
      }
    />
  );
}

const BULK_FORM_ID = "prints-bulk-project";

function PrintsList({ list, query, now, projects }: { list: PrintsList; query: ListQuery; now: number; projects: readonly ProjectChoice[] }) {
  const longest = longestOf(list.items);
  const days = groupByDay(list.items);
  const cut = list.items.length < list.total;
  return (
    <>
      <Lead list={list} query={query} whole={!cut} />

      <div className="prints-tools">
        <PrintsTabs current="list" query={query.printer ? `?printer=${encodeURIComponent(query.printer)}` : ""} />
        {query.select ? (
          <Link href={hrefWith(query, { select: false, into: null })} className="more-link" data-testid="prints-select-done">
            Done selecting
          </Link>
        ) : (
          <Link href={hrefWith(query, { select: true })} className="more-link" data-testid="prints-select">
            Add to a project
          </Link>
        )}
        <Filters list={list} query={query} projects={projects} />
      </div>

      {list.items.length === 0 ? (
        <EmptyState
          icon={Search}
          title="No prints match"
          description="Try another name, printer or result."
          actions={
            <Link href={hrefWith(query, NO_FILTERS)} className={buttonVariants()}>
              Show all prints
            </Link>
          }
        />
      ) : (
        <div className="prints-days">
          {days.map((day, i) => {
            const grams = day.items.reduce((sum, p) => sum + (p.gramsTotal ?? 0), 0);
            // The oldest day shown may have more prints than the list does: no total for it.
            const partial = cut && i === days.length - 1;
            return (
              <Section key={day.key} title={dayLabel(day.at, now)} action={grams > 0 && !partial ? <span className="caption">{gramsText(grams)}</span> : null}>
                <ul className="rows prints-list">
                  {day.items.map((p) => (
                    <PrintRow key={p.id} print={p} at={clockText(p.startedAt)} now={now} longestG={longest} selectForm={query.select ? BULK_FORM_ID : null} />
                  ))}
                </ul>
              </Section>
            );
          })}
        </div>
      )}

      {cut && query.show < PRINTS_MAX_SHOWN ? (
        <div className="mt-6 flex justify-center">
          <Link href={hrefWith(query, { show: Math.min(query.show + PRINTS_PAGE_SIZE, PRINTS_MAX_SHOWN) })} scroll={false} className={buttonVariants()}>
            Show older prints
          </Link>
        </div>
      ) : null}

      {query.select ? (
        <div className="bulk-bar prints-bulk" role="region" aria-label="Add prints to a project">
          <BulkProjectForm formId={BULK_FORM_ID} projects={projects} preselect={query.into} />
        </div>
      ) : null}
    </>
  );
}

const NO_FILTERS = { printer: null, result: null, q: null, project: null, show: PRINTS_PAGE_SIZE } satisfies Partial<ListQuery>;

/** How many prints there are and, once all of them are on the page, what they took. */
function Lead({ list, query, whole }: { list: PrintsList; query: ListQuery; whole: boolean }) {
  const filtered = Boolean(query.printer || query.result || query.q || query.project);
  const grams = list.items.reduce((sum, p) => sum + (p.gramsTotal ?? 0), 0);
  const cost: MoneySum = new Map();
  if (whole) for (const p of list.items) mergeMoney(cost, p.costSum);
  const money = moneyList(cost, list.currency);
  const noun = list.total === 1 ? "print" : "prints";
  return (
    <div className="prints-lead" data-testid="prints-summary">
      <p>
        <Figure value={list.total.toLocaleString("en-US")} unit={noun} />
      </p>
      <div className="prints-lead-side">
        {whole && grams > 0 ? <p className="prints-lead-first">{gramsText(grams)}</p> : null}
        {whole && money.length > 0 ? <p>{moneyText(money)} of filament</p> : null}
        {list.unpricedPrints > 0 ? (
          <p>
            {list.unpricedPrints} {list.unpricedPrints === 1 ? "print" : "prints"} without a price
          </p>
        ) : null}
        {filtered ? (
          <Link href={hrefWith(query, NO_FILTERS)} className="link prints-lead-link">
            Clear filters
          </Link>
        ) : null}
      </div>
    </div>
  );
}

function Filters({ list, query, projects }: { list: PrintsList; query: ListQuery; projects: readonly ProjectChoice[] }) {
  const chip = (key: string, label: string, patch: Partial<ListQuery>, selected: boolean) => ({ key, label, href: hrefWith(query, { ...patch, show: PRINTS_PAGE_SIZE }), selected });
  const projectChoices = projects.filter((p) => p.status === "active" || p.id === query.project);
  const groups: FilterGroup[] = [];
  if (list.printers.length > 1) {
    groups.push({
      label: "Printer",
      chips: [chip("all", "All printers", { printer: null }, !query.printer), ...list.printers.map((p) => chip(p.serial, p.name, { printer: p.serial }, query.printer === p.serial))],
    });
  }
  if (projectChoices.length > 0) {
    groups.push({
      label: "Project",
      chips: [chip("all", "Any project", { project: null }, !query.project), ...projectChoices.map((p) => chip(String(p.id), p.name, { project: p.id }, query.project === p.id))],
    });
  }
  const all = PRINT_OUTCOMES.reduce((sum, o) => sum + list.counts[o], 0);
  const results: FilterChip[] = [
    { ...chip("all", "All", { result: null }, !query.result), count: all },
    // A result nobody had is no choice.
    ...PRINT_OUTCOMES.filter((o) => list.counts[o] > 0 || query.result === o).map((o) => ({ ...chip(o, PRINT_OUTCOME_LABEL[o], { result: o }, query.result === o), count: list.counts[o] })),
  ];
  return (
    <>
      <div className="prints-search">
        <Form action="/prints" scroll={false} role="search">
          <label htmlFor="prints-search" className="sr-only">
            Search prints by name
          </label>
          <Search className="prints-search-icon" strokeWidth={1.75} aria-hidden="true" />
          <input
            key={query.q ?? ""}
            id="prints-search"
            name="q"
            type="search"
            defaultValue={query.q ?? ""}
            placeholder="Print name"
            autoComplete="off"
            enterKeyHint="search"
            className={cn("input input-search", groups.length > 0 && "prints-search-shared")}
          />
          {query.printer ? <input type="hidden" name="printer" value={query.printer} /> : null}
          {query.result ? <input type="hidden" name="result" value={query.result} /> : null}
          {query.project ? <input type="hidden" name="project" value={query.project} /> : null}
          {query.select ? <input type="hidden" name="select" value="1" /> : null}
          {query.select && query.into ? <input type="hidden" name="into" value={query.into} /> : null}
        </Form>
        <PrintsFilterButton groups={groups} />
      </div>
      <FilterChips label="Result" chips={results} className="prints-chips" />
      {groups.length > 0 ? (
        <div className="prints-more-filters">
          {groups.map((g) => (
            <FilterChips key={g.label} label={g.label} chips={g.chips} />
          ))}
        </div>
      ) : null}
    </>
  );
}
