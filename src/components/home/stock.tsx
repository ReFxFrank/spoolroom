import Link from "next/link";
import type { ReactNode } from "react";
import { Figure } from "@/components/motion/rolling-number";
import { Row, Rows } from "@/components/ui/rows";
import { MoreLink, Section } from "@/components/ui/section";
import type { SpoolStatus } from "@/db/schema/inventory";
import { formatGrams, formatKg, formatMoney } from "@/lib/format";
import type { HomeSummary } from "@/lib/inventory/summary";

const COUNTS: readonly { status: SpoolStatus; label: string }[] = [
  { status: "sealed", label: "In stock" },
  { status: "open", label: "Open" },
  { status: "loaded", label: "Loaded" },
];

const count = (n: number) => `${n} ${n === 1 ? "spool" : "spools"}`;

/** Without a printer to show, the stock is what Home is about. `children`: the column beside it. */
export function StockHero({ summary, shelf, children }: { summary: HomeSummary; shelf: ReactNode; children?: ReactNode }) {
  const grams = summary.gramsByMaterial.reduce((sum, r) => sum + r.grams, 0);
  const { sealed, open, loaded } = summary.counts;
  const [kilos, unit] = formatKg(grams).split(" ");
  return (
    <div className="home-top" data-printers={0}>
      <section aria-label="On hand" className="home-onhand">
        <Figure value={kilos} unit={unit} label={`${kilos} kilograms on hand`} />
        <h2 className="home-name headline">{`${count(sealed + open + loaded)}, ${loaded} loaded`}</h2>
        {shelf}
        <MoreLink href="/settings/printers">
          Connect your printers to see what prints
        </MoreLink>
      </section>
      <div className="home-side">{children}</div>
    </div>
  );
}

/** What there is, in figures and by material. */
export function InStock({ summary, currency }: { summary: HomeSummary; currency: string }) {
  const rows = summary.gramsByMaterial;
  const most = rows.reduce((m, r) => Math.max(m, r.grams), 0);
  const total = rows.reduce((sum, r) => sum + r.grams, 0);
  return (
    <Section title="On hand" action={rows.length > 0 ? <span className="home-total">{formatKg(total)} total</span> : null}>
      <ul aria-label="Spool counts" className="home-counts">
        {COUNTS.map((c) => (
          <li key={c.status}>
            <Link href={`/inventory?status=${c.status}`} className="home-count press">
              <b>{summary.counts[c.status]}</b> <span>{c.label}</span>
            </Link>
          </li>
        ))}
        <li>
          <Link href="/purchases" className="home-count press">
            <b>{formatMoney(summary.spendThisMonthCents, currency)}</b> <span>Spend this month</span>
          </Link>
        </li>
      </ul>
      {rows.length === 0 ? (
        <p className="caption">No sealed, open or loaded spools right now.</p>
      ) : (
        <Rows aria-label="On hand by material">
          {rows.map((r) => (
            <Row
              key={r.material}
              className="home-material"
              href={`/inventory?material=${encodeURIComponent(r.material)}`}
              title={
                <>
                  {r.material} <span className="home-aside-count">{count(r.spools)}</span>
                </>
              }
              value={r.grams >= 10_000 ? formatKg(r.grams) : formatGrams(r.grams)}
            >
              {/* A neutral bar: a material isn't a color. */}
              <span className="gauge gauge-sm" aria-hidden="true">
                <span className="gauge-fill" style={{ width: `${most > 0 ? Math.max(2, Math.round((r.grams / most) * 100)) : 0}%` }} />
              </span>
            </Row>
          ))}
        </Rows>
      )}
      <MoreLink href="/stats" data-testid="home-stats-link">
        Use and spend over time
      </MoreLink>
    </Section>
  );
}
