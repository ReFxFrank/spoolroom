import { PackageSearch, Printer as PrinterIcon, Search } from "lucide-react";
import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { PrintEnglish } from "@/components/print-english";
import { AddToQueueButton } from "@/components/print-queue/add-to-queue-button";
import { FitUnits } from "@/components/prints/fit-ams";
import { fitAnswer } from "@/components/prints/fit-answer";
import { NeedGauge } from "@/components/prints/need-gauge";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { cleanHexes, SwatchDisc } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Row } from "@/components/ui/rows";
import { Section } from "@/components/ui/section";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDate, formatGrams } from "@/lib/format";
import { listPrinters, type PrinterView } from "@/lib/inventory/locations";
import { FIT_MARGIN_MIN_G, FIT_MARGIN_RATE, FIT_PRINTER_VERDICT_LABEL, needVerdictText, suggestionText, typeOf, type FitNeedResult, type FitPrinterResult } from "@/lib/prints/fit";
import { listFitModels, loadFitScreen, type FitScreen } from "@/lib/prints/fit-service";
import { spoolProductTitle } from "@/lib/prints/service";
import { dateTimeText, gramsText } from "../_lib/format";

export const metadata: Metadata = { title: "Will it fit?" };

function first(v: string | string[] | undefined): string | undefined {
  return (Array.isArray(v) ? v[0] : v) ?? undefined;
}

const marginPct = `${Math.round(FIT_MARGIN_RATE * 100)} %`;

function fitHref(key: string, margin: boolean): string {
  const p = new URLSearchParams({ model: key });
  if (!margin) p.set("margin", "off");
  return `/prints/fit?${p}`;
}

export default function WillItFitPage({ searchParams }: PageProps<"/prints/fit">) {
  return (
    <>
      <PageHeader title="Will it fit?" />
      <Suspense fallback={<PageSkeleton />}>
        <FitContent searchParams={searchParams} />
      </Suspense>
    </>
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
  const screen = loadFitScreen(db, model, { margin });
  return <FitResult screen={screen} printers={screen.kind === "ok" ? listPrinters(db) : []} />;
}

// ---------------------------------------------------------------------------
// Picking a model
// ---------------------------------------------------------------------------

function ModelPicker({ models, q }: { models: ReturnType<typeof listFitModels>; q: string | null }) {
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <p className="-mt-3 text-[0.9375rem] leading-[1.375rem] text-fg-2">Pick a model you printed before. The spools loaded in your printers are checked against the grams it used last time.</p>
      <div className="prints-search">
        <Form action="/prints/fit" role="search">
          <label htmlFor="fit-search" className="sr-only">
            Search models by name
          </label>
          <Search className="prints-search-icon" strokeWidth={1.75} aria-hidden="true" />
          <input
            key={q ?? ""}
            id="fit-search"
            name="q"
            type="search"
            defaultValue={q ?? ""}
            placeholder="Model name"
            autoComplete="off"
            enterKeyHint="search"
            className="input input-search"
          />
        </Form>
      </div>
      {models.length === 0 ? (
        <EmptyState
          icon={PackageSearch}
          title={q ? "No model by that name" : "No prints yet"}
          description={q ? "Try fewer words, or part of the name." : "Models you print on a synced printer show up here."}
          actions={
            q ? (
              <Link href="/prints/fit" className={buttonVariants()}>
                Show every model
              </Link>
            ) : null
          }
        />
      ) : (
        <section aria-label="Models">
          <ul className="rows rows-closed" data-testid="fit-models">
            {models.map((m) => (
              <Row
                key={m.key}
                data-testid="fit-model"
                href={fitHref(m.key, true)}
                title={
                  <>
                    {m.name}
                    <PrintEnglish english={m.englishName} />
                  </>
                }
                sub={
                  <>
                    {m.prints} {m.prints === 1 ? "print" : "prints"} · last {formatDate(m.lastPrintedAt)}
                    {m.finished === 0 ? " · not printed to the end yet" : ""}
                  </>
                }
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One model
// ---------------------------------------------------------------------------

function FitResult({ screen, printers }: { screen: FitScreen; printers: readonly PrinterView[] }) {
  if (screen.kind === "no_prints") {
    return (
      <EmptyState
        icon={PackageSearch}
        title="No prints of that model"
        description="SPOOLROOM has no print with that name. Pick one from the list."
        actions={
          <Link href="/prints/fit" className={buttonVariants({ variant: "primary" })}>
            Pick a model
          </Link>
        }
      />
    );
  }
  const answer = screen.kind === "ok" ? fitAnswer(screen.printers) : null;
  const head = (
    <div className="flex flex-col gap-4">
      <h2 className="headline -mt-3 [overflow-wrap:anywhere]" data-testid="fit-model-name">
        {screen.name}
        <PrintEnglish english={screen.englishName} />
      </h2>
      {answer ? (
        <div className="mt-3 max-w-3xl">
          <p className="prints-answer">{answer.title}</p>
          <p className="mt-3 text-[1.0625rem] leading-6 text-fg-2">{answer.reason}</p>
        </div>
      ) : null}
      {screen.kind === "not_finished" ? (
        <p role="status" className="prints-notice max-w-3xl" data-testid="fit-unknown">
          Not printed to the end yet, so the grams aren&rsquo;t known. Failed or cancelled prints only count what they used before they stopped.
        </p>
      ) : screen.kind === "waiting" ? (
        <div role="status" className="prints-notice max-w-3xl" data-testid="fit-unknown">
          <p>The last finished print of this model is still waiting for its grams from Bambu Cloud.</p>
          {screen.reference ? (
            <Link href={`/prints/${screen.reference.jobId}`} className="link">
              See that print
            </Link>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <AddToQueueButton modelKey={screen.key} name={screen.name} />
        <Link href="/prints/fit" className="link prints-quiet-link">
          Pick another model
        </Link>
      </div>
    </div>
  );
  if (screen.kind !== "ok") return head;
  const ref = screen.reference!;
  const units = new Map(printers.map((p) => [p.id, p.units]));
  const spools = new Map(printers.flatMap((p) => p.units.flatMap((u) => u.slots.flatMap((s) => s.spools))).map((s) => [s.id, s.initialNetG]));
  return (
    <div className="flex flex-col gap-11">
      {head}
      {screen.printers.length === 0 ? (
        <EmptyState
          icon={PrinterIcon}
          title="No printers yet"
          description="Add your printer and its AMS on Printers, or connect printer sync, then load spools into its slots."
          actions={
            <Link href="/printers" className={buttonVariants({ variant: "primary" })}>
              Go to Printers
            </Link>
          }
        />
      ) : (
        <div className="prints-printers">
          {screen.printers.map((p, i) => (
            <PrinterFit key={p.printer.id} result={p} units={units.get(p.printer.id) ?? []} netG={spools} rise={i === 0} />
          ))}
        </div>
      )}
      <div className="caption flex max-w-2xl flex-col gap-1.5 border-t border-line pt-4" data-testid="fit-reference">
        <p>
          Based on the print of{" "}
          <Link href={`/prints/${ref.jobId}`} className="link" data-testid="fit-reference-link">
            {dateTimeText(ref.startedAt)}
          </Link>{" "}
          on {ref.printerName}: {gramsText(ref.gramsTotal)}.
        </p>
        <p>
          {screen.margin ? (
            <span data-testid="fit-margin">
              +{marginPct} margin (at least {FIT_MARGIN_MIN_G} g) on each filament.
            </span>
          ) : (
            "No margin: the exact grams of that print."
          )}{" "}
          <Link href={fitHref(screen.key, !screen.margin)} scroll={false} className="link inline-flex min-h-11 items-center lg:min-h-6">
            {screen.margin ? "Check without the margin" : `Add the ${marginPct} margin`}
          </Link>
        </p>
        <p>Grams left are SPOOLROOM&rsquo;s estimate (weigh-ins, the AMS and booked prints).</p>
      </div>
    </div>
  );
}

function PrinterFit({ result, units, netG, rise }: { result: FitPrinterResult; units: PrinterView["units"]; netG: ReadonlyMap<number, number>; rise: boolean }) {
  const used = new Set(result.needs.flatMap((n) => (n.spool ? [n.spool.id] : [])));
  return (
    <Section
      title={result.printer.name}
      data-testid="fit-printer"
      action={
        <span className="prints-verdict" data-hot={result.verdict === "no" || undefined} data-testid="fit-printer-verdict">
          {FIT_PRINTER_VERDICT_LABEL[result.verdict]}
        </span>
      }
    >
      {result.verdict === "no_slots" ? (
        <p className="caption mb-3">
          SPOOLROOM doesn&rsquo;t know this printer&rsquo;s slots yet.{" "}
          <Link href="/printers" className="link">
            Set them up on Printers
          </Link>
          .
        </p>
      ) : (
        <div className="prints-units">
          <FitUnits units={units} used={used} rise={rise} />
        </div>
      )}
      <ul className="rows">
        {result.needs.map((n) => (
          <NeedRow key={n.need.key} r={n} netG={n.spool ? (netG.get(n.spool.id) ?? null) : null} />
        ))}
      </ul>
    </Section>
  );
}

function NeedRow({ r, netG }: { r: FitNeedResult; netG: number | null }) {
  const f = r.need.filament;
  const title = f ? `${spoolProductTitle(f)}${typeOf(f) && !spoolProductTitle(f).includes(typeOf(f)) ? ` · ${typeOf(f)}` : ""}` : null;
  const missing = r.verdict === "short" || r.verdict === "not_loaded";
  const hexes = cleanHexes(r.need.swatchHex);
  return (
    <li className="prints-need" data-testid="fit-need">
      <SwatchDisc name={r.need.swatchName} hex={hexes} className="mt-0.5" />
      <div className="min-w-0">
        <div className="prints-need-head">
          <p className="row-title">{r.need.swatchName}</p>
          <p className="prints-verdict" data-hot={missing || undefined} data-testid="fit-need-verdict">
            {needVerdictText(r)}
          </p>
        </div>
        <p className="prints-need-text">
          {hexes.length > 0 ? hexes.join(" / ") : "No hex"}
          {title ? ` · ${title}` : ""}
        </p>
        {r.spool && r.spool.remainingG !== null ? <NeedGauge haveG={r.spool.remainingG} needG={r.need.neededG} fullG={netG} hex={r.spool.hex} /> : null}
        <p className="prints-need-text prints-strongly" data-testid="fit-need-grams">
          Needs {formatGrams(r.need.neededG)}
          {r.need.neededG !== r.need.grams ? <span className="font-normal text-fg-2"> ({formatGrams(r.need.grams)} + margin)</span> : null}
        </p>
        {r.spool ? (
          <p className="prints-need-text" data-testid="fit-need-spool">
            <Link href={`/inventory/${r.spool.code}`} className="link">
              {r.spool.code}
            </Link>{" "}
            {r.spool.remainingG === null ? "grams left not known" : `${formatGrams(r.spool.remainingG)} left`}
            {r.spool.locationLabel ? ` · ${r.spool.locationLabel}` : null}
            {r.match === "type_color" ? ` · same type and color, ${r.spool.brandName}` : null}
          </p>
        ) : null}
        {r.verdict === "unknown_filament" ? (
          <p className="prints-need-text">
            This filament wasn&rsquo;t tied to a spool in that print ({r.need.slotLabels.join(", ")}), so its color isn&rsquo;t known. Check it by hand.
          </p>
        ) : null}
        {r.alsoLoaded.length ? (
          <p className="prints-need-text" data-testid="fit-also-loaded">
            Also loaded: {r.alsoLoaded.map((s) => `${s.code} (${s.remainingG === null ? "grams not known" : formatGrams(s.remainingG)})`).join(", ")}. Not added up: only one spool feeds a print unless the AMS switches over.
          </p>
        ) : null}
        {r.suggestions.length ? (
          <ul className="mt-1 flex flex-col gap-1" aria-label="Spools you could load" data-testid="fit-suggestions">
            {r.suggestions.map((s) => (
              <li key={s.spool.id} className="prints-need-text">
                <Link href={`/inventory/${s.spool.code}`} className="link inline-flex min-h-11 items-center lg:min-h-6" data-testid="fit-suggestion">
                  {suggestionText(s)}
                </Link>
                {s.match === "type_color" ? ` · same type and color, ${s.spool.brandName}` : null}
                {s.enough === false ? " · not enough on its own" : null}
              </li>
            ))}
          </ul>
        ) : missing ? (
          <p className="prints-need-text">No spool of it on the shelf.</p>
        ) : null}
      </div>
    </li>
  );
}
