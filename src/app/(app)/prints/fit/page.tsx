import { PackageSearch, Printer as PrinterIcon, Search } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { PrintEnglish } from "@/components/print-english";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { Swatch } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { AddToQueueButton } from "@/components/print-queue/add-to-queue-button";
import { Pill, type PillTone } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDate, formatGrams } from "@/lib/format";
import {
  FIT_MARGIN_MIN_G,
  FIT_MARGIN_RATE,
  FIT_PRINTER_VERDICT_LABEL,
  needVerdictText,
  suggestionText,
  typeOf,
  type FitNeedResult,
  type FitNeedVerdict,
  type FitPrinterResult,
  type FitPrinterVerdict,
} from "@/lib/prints/fit";
import { listFitModels, loadFitScreen, type FitScreen } from "@/lib/prints/fit-service";
import { spoolProductTitle } from "@/lib/prints/service";
import { dateTimeText, gramsText } from "../_lib/format";

export const metadata: Metadata = { title: "Will it fit?" };

function first(v: string | string[] | undefined): string | undefined {
  return (Array.isArray(v) ? v[0] : v) ?? undefined;
}

const PRINTER_TONE: Readonly<Record<FitPrinterVerdict, PillTone>> = { fits: "green", no: "amber", unsure: "zinc", no_slots: "muted" };
const NEED_TONE: Readonly<Record<FitNeedVerdict, PillTone>> = {
  fits: "green",
  short: "amber",
  not_loaded: "amber",
  unknown_remaining: "zinc",
  unknown_filament: "zinc",
};

const marginPct = `${Math.round(FIT_MARGIN_RATE * 100)} %`;

function fitHref(key: string, margin: boolean): string {
  const p = new URLSearchParams({ model: key });
  if (!margin) p.set("margin", "off");
  return `/prints/fit?${p}`;
}

export default function WillItFitPage({ searchParams }: PageProps<"/prints/fit">) {
  return (
    <div className="max-w-3xl">
      <PageHeader title="Will it fit?" description="Pick a model you printed before: SPOOLROOM checks the spools loaded in your printers against the grams it used last time." />
      <Suspense fallback={<PageSkeleton />}>
        <FitContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function FitContent({ searchParams }: { searchParams: PageProps<"/prints/fit">["searchParams"] }) {
  await requireSession();
  const sp = await searchParams;
  const model = first(sp.model)?.slice(0, 300).trim() || null;
  const margin = first(sp.margin) !== "off";
  const q = first(sp.q)?.trim().slice(0, 100) || null;
  await connection();
  const db = getDb();
  if (!model) return <ModelPicker models={listFitModels(db, q)} q={q} />;
  return <FitResult screen={loadFitScreen(db, model, { margin })} />;
}

// ---------------------------------------------------------------------------
// Picking a model
// ---------------------------------------------------------------------------

function ModelPicker({ models, q }: { models: ReturnType<typeof listFitModels>; q: string | null }) {
  return (
    <div className="flex flex-col gap-4">
      <form action="/prints/fit" method="get" role="search" className="relative">
        <label htmlFor="fit-search" className="sr-only">
          Search models by name
        </label>
        <Search className="pointer-events-none absolute top-1/2 left-3 size-[1.125rem] -translate-y-1/2 text-fg-muted" aria-hidden="true" />
        <input
          key={q ?? ""}
          id="fit-search"
          name="q"
          type="search"
          defaultValue={q ?? ""}
          placeholder="Model name"
          autoComplete="off"
          enterKeyHint="search"
          className="input pl-10"
        />
      </form>
      {models.length === 0 ? (
        <Card>
          <EmptyState
            icon={PackageSearch}
            title={q ? "No model by that name" : "No prints yet"}
            description={q ? "Try fewer words, or part of the name." : "Models you print on a synced printer show up here."}
            actions={
              q ? (
                <Link href="/prints/fit" className={buttonVariants({ variant: "secondary" })}>
                  Show every model
                </Link>
              ) : null
            }
          />
        </Card>
      ) : (
        <Card className="p-0 lg:p-0">
          <h2 className="sr-only">Models</h2>
          <ul className="flex flex-col divide-y divide-line" data-testid="fit-models">
            {models.map((m) => (
              <li key={m.key}>
                <Link
                  href={fitHref(m.key, true)}
                  className="flex min-h-14 flex-col justify-center gap-0.5 px-4 py-3 transition-colors duration-150 hover:bg-sunken"
                  data-testid="fit-model"
                >
                  <span className="font-medium break-words text-fg">
                    {m.name}
                    <PrintEnglish english={m.englishName} className="font-normal" />
                  </span>
                  <span className="muted text-sm">
                    {m.prints} {m.prints === 1 ? "print" : "prints"} · last {formatDate(m.lastPrintedAt)}
                    {m.finished === 0 ? " · not printed to the end yet" : ""}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One model
// ---------------------------------------------------------------------------

function FitResult({ screen }: { screen: FitScreen }) {
  if (screen.kind === "no_prints") {
    return (
      <Card>
        <EmptyState
          icon={PackageSearch}
          title="No prints of that model"
          description="SPOOLROOM has no print with that name. Pick one from the list."
          actions={
            <Link href="/prints/fit" className={buttonVariants({ variant: "secondary" })}>
              Pick a model
            </Link>
          }
        />
      </Card>
    );
  }
  const header = (
    <div className="mb-4 flex flex-col gap-1">
      <h2 className="text-lg font-semibold break-words text-fg" data-testid="fit-model-name">
        {screen.name}
        <PrintEnglish english={screen.englishName} className="font-normal" />
      </h2>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Link href="/prints/fit" className="link inline-flex min-h-11 items-center text-sm lg:min-h-0">
          Pick another model
        </Link>
        <AddToQueueButton modelKey={screen.key} name={screen.name} />
      </div>
    </div>
  );
  if (screen.kind === "not_finished" || screen.kind === "waiting") {
    return (
      <>
        {header}
        <div role="status" className="surface p-4 text-sm leading-relaxed text-fg" data-testid="fit-unknown">
          {screen.kind === "not_finished" ? (
            <p>Not printed to the end yet, so the grams aren&rsquo;t known. Failed or cancelled prints only count what they used before they stopped.</p>
          ) : (
            <p>
              The last finished print of this model is still waiting for its grams from Bambu Cloud.{" "}
              {screen.reference ? (
                <Link href={`/prints/${screen.reference.jobId}`} className="link">
                  See that print
                </Link>
              ) : null}
            </p>
          )}
        </div>
      </>
    );
  }
  const ref = screen.reference!;
  return (
    <>
      {header}
      <div className="flex flex-col gap-4">
        <div className="surface flex flex-col gap-2 p-4 text-sm" data-testid="fit-reference">
          <p className="text-fg">
            Based on the print of{" "}
            <Link href={`/prints/${ref.jobId}`} className="link" data-testid="fit-reference-link">
              {dateTimeText(ref.startedAt)}
            </Link>{" "}
            on {ref.printerName}: <span className="tabular">{gramsText(ref.gramsTotal)}</span>.
          </p>
          <p className="muted">
            {screen.margin ? (
              <>
                <span data-testid="fit-margin">
                  +{marginPct} margin (at least {FIT_MARGIN_MIN_G} g) on each filament.
                </span>{" "}
                <Link href={fitHref(screen.key, false)} className="link inline-flex min-h-11 items-center lg:min-h-0">
                  Check without the margin
                </Link>
              </>
            ) : (
              <>
                No margin: the exact grams of that print.{" "}
                <Link href={fitHref(screen.key, true)} className="link inline-flex min-h-11 items-center lg:min-h-0">
                  Add the {marginPct} margin
                </Link>
              </>
            )}
          </p>
          <p className="muted">Grams left are SPOOLROOM&rsquo;s estimate (weigh-ins, the AMS and booked prints).</p>
        </div>

        {screen.printers.length === 0 ? (
          <Card>
            <EmptyState
              icon={PrinterIcon}
              title="No printers yet"
              description="Add your printer and its AMS on Printers, or connect printer sync, then load spools into its slots."
              actions={
                <Link href="/printers" className={buttonVariants({ variant: "secondary" })}>
                  Go to Printers
                </Link>
              }
            />
          </Card>
        ) : (
          screen.printers.map((p) => <PrinterFit key={p.printer.id} result={p} />)
        )}
      </div>
    </>
  );
}

function PrinterFit({ result }: { result: FitPrinterResult }) {
  const titleId = `fit-printer-${result.printer.id}`;
  return (
    <Card aria-labelledby={titleId} data-testid="fit-printer">
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id={titleId} className="section-title">
          {result.printer.name}
        </h2>
        <Pill tone={PRINTER_TONE[result.verdict]}>
          <span className="pill-dot" aria-hidden="true" />
          <span data-testid="fit-printer-verdict">{FIT_PRINTER_VERDICT_LABEL[result.verdict]}</span>
        </Pill>
      </header>
      {result.verdict === "no_slots" ? (
        <p className="muted text-sm">
          SPOOLROOM doesn&rsquo;t know this printer&rsquo;s slots yet.{" "}
          <Link href="/printers" className="link">
            Set them up on Printers
          </Link>
          .
        </p>
      ) : null}
      <ul className="flex flex-col divide-y divide-line">
        {result.needs.map((n) => (
          <NeedRow key={n.need.key} r={n} />
        ))}
      </ul>
    </Card>
  );
}

function NeedRow({ r }: { r: FitNeedResult }) {
  const f = r.need.filament;
  const title = f ? `${spoolProductTitle(f)}${typeOf(f) && !spoolProductTitle(f).includes(typeOf(f)) ? ` · ${typeOf(f)}` : ""}` : null;
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0" data-testid="fit-need">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <Swatch name={r.need.swatchName} hex={r.need.swatchHex} size="md" wrap />
        <Pill tone={NEED_TONE[r.verdict]}>
          <span data-testid="fit-need-verdict">{needVerdictText(r)}</span>
        </Pill>
      </div>
      {title ? <p className="text-sm text-fg-2">{title}</p> : null}
      <p className="text-sm text-fg tabular" data-testid="fit-need-grams">
        Needs {formatGrams(r.need.neededG)}
        {r.need.neededG !== r.need.grams ? <span className="muted"> ({formatGrams(r.need.grams)} + margin)</span> : null}
      </p>
      {r.spool ? (
        <p className="text-sm text-fg" data-testid="fit-need-spool">
          <Link href={`/inventory/${r.spool.code}`} className="link mono">
            {r.spool.code}
          </Link>{" "}
          <span className="tabular">{r.spool.remainingG === null ? "grams left not known" : `${formatGrams(r.spool.remainingG)} left`}</span>
          {r.spool.locationLabel ? <span className="muted"> · {r.spool.locationLabel}</span> : null}
          {r.match === "type_color" ? (
            <span className="muted">
              {" "}
              · same type and color, {r.spool.brandName}
            </span>
          ) : null}
        </p>
      ) : null}
      {r.verdict === "unknown_filament" ? (
        <p className="muted text-xs leading-relaxed">
          This filament wasn&rsquo;t tied to a spool in that print ({r.need.slotLabels.join(", ")}), so its color isn&rsquo;t known. Check it by hand.
        </p>
      ) : null}
      {r.alsoLoaded.length ? (
        <p className="muted text-xs" data-testid="fit-also-loaded">
          Also loaded: {r.alsoLoaded.map((s) => `${s.code} (${s.remainingG === null ? "grams not known" : formatGrams(s.remainingG)})`).join(", ")}. Not added up: only one spool feeds a print unless the AMS switches over.
        </p>
      ) : null}
      {r.suggestions.length ? (
        <ul className="flex flex-col gap-1" aria-label="Spools you could load" data-testid="fit-suggestions">
          {r.suggestions.map((s) => (
            <li key={s.spool.id} className="text-sm">
              <Link href={`/inventory/${s.spool.code}`} className="link inline-flex min-h-11 items-center lg:min-h-0" data-testid="fit-suggestion">
                {suggestionText(s)}
              </Link>
              {s.match === "type_color" ? <span className="muted"> · same type and color, {s.spool.brandName}</span> : null}
              {s.enough === false ? <span className="muted"> · not enough on its own</span> : null}
            </li>
          ))}
        </ul>
      ) : r.verdict === "short" || r.verdict === "not_loaded" ? (
        <p className="muted text-xs">No spool of it on the shelf.</p>
      ) : null}
    </li>
  );
}
