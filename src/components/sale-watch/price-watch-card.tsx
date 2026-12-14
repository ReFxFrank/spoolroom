import Link from "next/link";
import type { ReactNode } from "react";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Pill } from "@/components/ui/status-pill";
import { formatDate, formatMoney } from "@/lib/format";
import { agoText, inText } from "@/lib/sale-watch/logic";
import type { PriceWatchView } from "@/lib/sale-watch/service";
import { CheckPriceNow } from "./check-now";

/**
 * The product page's "Price watch" card: what the store page said at the last daily check (price,
 * in stock, lowest seen), what was paid last, and "Check now". Products that can't be watched say
 * why. Nothing here is a guess: no reading, no price.
 */
export function PriceWatchCard({ productId, view, now }: { productId: number; view: PriceWatchView; now: number }) {
  return (
    <Card aria-labelledby="price-watch-title" data-testid="price-watch">
      <CardHeader>
        <CardTitle id="price-watch-title">Price watch</CardTitle>
        {view.state === "watched" && view.onSale ? <Pill tone="green">On sale</Pill> : null}
      </CardHeader>
      <Body productId={productId} view={view} now={now} />
    </Card>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return (
    <p className="muted mt-1 text-sm leading-relaxed" data-testid="price-watch-note">
      {children}
    </p>
  );
}

function Body({ productId, view, now }: { productId: number; view: PriceWatchView; now: number }) {
  switch (view.state) {
    case "sample":
      return <Quiet>Sample products aren&apos;t watched.</Quiet>;
    case "archived":
      return <Quiet>Archived products aren&apos;t watched.</Quiet>;
    case "not_watched":
      return <Quiet>SPOOLROOM checks the store price of your staples once a day and tells you when it drops or comes back in stock. Mark this product as a staple to watch it.</Quiet>;
    case "no_link":
      return (
        <Quiet>
          {view.reason}{" "}
          <Link href={`/catalog/${productId}/edit`} className="link">
            Edit the product
          </Link>
        </Quiet>
      );
    case "watched":
      return <Watched productId={productId} view={view} now={now} />;
  }
}

function Watched({ productId, view, now }: { productId: number; view: Extract<PriceWatchView, { state: "watched" }>; now: number }) {
  const host = view.host.replace(/^www\./, "");
  const hasPrice = view.priceCents !== null && view.currency !== null;
  const money = (cents: number, currency: string | null = view.currency) => formatMoney(cents, currency ?? "USD");
  const stock = view.available === true ? "In stock" : view.available === false ? "Out of stock" : "Stock not shown";
  return (
    <div className="mt-2 flex flex-col gap-3 text-sm">
      {view.status === "unreadable" ? (
        <div data-testid="price-watch-cant">
          <p className="font-medium text-fg">Can&apos;t watch this store</p>
          <p className="muted mt-0.5 leading-relaxed">{view.lastError ?? "The store page has no price SPOOLROOM can read."}</p>
        </div>
      ) : null}

      {hasPrice && view.status !== "unreadable" ? (
        <div data-testid="price-watch-price">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-xl font-semibold tabular text-fg">{money(view.priceCents!)}</span>
            {view.onSale && view.saleFromCents !== null ? (
              <span className="text-fg-2 tabular">
                was <span className="line-through">{money(view.saleFromCents)}</span>
              </span>
            ) : null}
          </p>
          <p className={view.available === false ? "font-medium text-warning" : "text-fg-2"}>
            {stock} at {host}
          </p>
        </div>
      ) : null}

      {view.status === "pending" ? <Quiet>Not checked yet. SPOOLROOM reads {host} once a day.</Quiet> : null}

      {(view.status === "error" || view.status === "blocked") && view.lastError ? (
        <p className="muted leading-relaxed" data-testid="price-watch-error">
          Last check didn&apos;t work: {view.lastError}
          {view.nextCheckAt !== null ? ` Next try ${inText(view.nextCheckAt, now)}.` : ""}
        </p>
      ) : null}

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {hasPrice && view.lowestCents !== null ? (
          <>
            <dt className="text-fg-muted">Lowest seen</dt>
            <dd className="tabular text-fg" data-testid="price-watch-lowest">
              {money(view.lowestCents)}
              {view.lowestAt !== null ? <span className="text-fg-muted"> · {formatDate(view.lowestAt)}</span> : null}
            </dd>
          </>
        ) : null}
        <dt className="text-fg-muted">You last paid</dt>
        <dd className="tabular text-fg" data-testid="price-watch-paid">
          {view.lastPaid ? (
            <>
              {money(view.lastPaid.cents, view.lastPaid.currency)}
              <span className="text-fg-muted"> · {formatDate(view.lastPaid.at)}</span>
            </>
          ) : (
            <span className="text-fg-muted">No price on your spools yet</span>
          )}
        </dd>
        {view.checkedAt !== null ? (
          <>
            <dt className="text-fg-muted">Checked</dt>
            <dd className="text-fg" data-testid="price-watch-checked">
              {agoText(view.checkedAt, now)}
            </dd>
          </>
        ) : null}
      </dl>

      {view.history.length > 1 ? (
        <details className="group">
          <summary className="link inline-flex min-h-11 cursor-pointer list-none items-center text-sm lg:min-h-0">
            <span className="group-open:hidden">Price history</span>
            <span className="hidden group-open:inline">Hide price history</span>
          </summary>
          <ul className="mt-1 flex flex-col divide-y divide-line border-t border-line" aria-label="Price history">
            {view.history.map((h, i) => (
              <li key={`${h.at}-${i}`} className="flex items-baseline justify-between gap-3 py-1.5">
                <span className="text-fg-2">{formatDate(h.at)}</span>
                <span className="tabular text-fg">
                  {formatMoney(h.priceCents, h.currency)}
                  {h.available === false ? <span className="text-fg-muted"> · out of stock</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <CheckPriceNow productId={productId} waitMinutes={view.manualWait} />
    </div>
  );
}
