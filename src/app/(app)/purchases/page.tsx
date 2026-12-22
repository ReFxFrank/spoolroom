import { FileInput, Plus, Receipt, ShoppingCart } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { Figure } from "@/components/motion/rolling-number";
import { spoolSwatchHex } from "@/components/pictures/specs";
import { SwatchDisc } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { RowLink, Table, TBody, TCell, TH, THead, TRow } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Row, Rows } from "@/components/ui/rows";
import { MoreLink, Section } from "@/components/ui/section";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { isPhoneUserAgent } from "@/lib/device";
import { formatDate, formatMoney } from "@/lib/format";
import { listPurchases, listPurchaseSpools, type PurchaseListItem } from "@/lib/inventory/purchases";
import type { SpoolListItem } from "@/lib/inventory/queries";
import { ContentSkeleton } from "../locations/_components/content-skeleton";

export const metadata: Metadata = { title: "Purchases" };

export default function PurchasesPage() {
  return (
    <div className="flex flex-col gap-9">
      <PageHeader
        title="Purchases"
        className="mb-0 lg:mb-0"
        actions={
          <>
            <Link href="/purchases/import" className={buttonVariants({ variant: "secondary", size: "sm" })} data-testid="import-order-link">
              <FileInput className="size-4" aria-hidden="true" />
              Import an order
            </Link>
            <Link href="/purchases/new" className={buttonVariants({ variant: "primary", size: "sm" })}>
              <Plus className="size-4" aria-hidden="true" />
              Add purchase
            </Link>
          </>
        }
      />
      <Suspense fallback={<ContentSkeleton />}>
        <PurchaseList />
      </Suspense>
    </div>
  );
}

const MAX_DISCS = 8;

type Order = PurchaseListItem & { spools: readonly SpoolListItem[]; ordered: number };

const spoolCountLabel = (n: number) => (n === 1 ? "1 spool" : `${n} spools`);
const orderDate = (p: PurchaseListItem) => formatDate(p.orderedAt ?? p.receivedAt ?? p.createdAt);
const reorderName = (p: PurchaseListItem) => `Reorder ${p.vendor}${p.orderNumber ? ` ${p.orderNumber}` : ""}`;

/** The colors that were in an order, each once. */
function Discs({ spools }: { spools: readonly SpoolListItem[] }) {
  const colors = new Map<string, SpoolListItem>();
  for (const s of spools) colors.set(`${s.colorName}|${String(spoolSwatchHex(s))}`, s);
  if (colors.size === 0) return null;
  const list = [...colors.values()];
  return (
    <span className="orders-discs">
      {list.slice(0, MAX_DISCS).map((s) => (
        <SwatchDisc key={s.id} name={s.colorName} hex={spoolSwatchHex(s)} size="xs" />
      ))}
      {list.length > MAX_DISCS ? <span className="muted text-xs">+ {list.length - MAX_DISCS}</span> : null}
    </span>
  );
}

async function PurchaseList() {
  await requireSession();
  await connection();
  const db = getDb();
  const purchases = listPurchases(db);

  if (purchases.length === 0) {
    return (
      <EmptyState
        icon={Receipt}
        title="No purchases yet"
        description="Record an order to track what it cost and receive its spools in one tap when the box arrives."
        actions={
          <Link href="/purchases/new" className={buttonVariants({ variant: "primary" })}>
            Add a purchase
          </Link>
        }
      />
    );
  }

  const spools = listPurchaseSpools(db);
  const orders: Order[] = purchases.map((p) => {
    const list = spools.get(p.id) ?? [];
    return { ...p, spools: list, ordered: list.filter((s) => s.status === "ordered").length };
  });
  const coming = orders.filter((o) => o.ordered > 0);
  const rest = orders.filter((o) => o.ordered === 0);
  const onTheWay = coming.reduce((n, o) => n + o.ordered, 0);
  const phone = isPhoneUserAgent((await headers()).get("user-agent"));
  const list = (items: Order[], label: string) =>
    phone ? <OrderRows orders={items} label={label} /> : <OrderTable orders={items} label={label} />;

  return (
    <>
      {onTheWay > 0 ? (
        <p className="orders-figure">
          <Figure value={String(onTheWay)} />
          <span className="text-fg-2">{onTheWay === 1 ? "spool on the way" : "spools on the way"}</span>
        </p>
      ) : null}
      {coming.length > 0 ? (
        <Section title="On the way" action={<MoreLink href="/receive">Receive</MoreLink>}>
          {list(coming, "On the way")}
        </Section>
      ) : null}
      {rest.length === 0 ? null : coming.length > 0 ? (
        <Section title="Earlier">{list(rest, "Purchases")}</Section>
      ) : (
        list(rest, "Purchases")
      )}
    </>
  );
}

function OrderRows({ orders, label }: { orders: Order[]; label: string }) {
  return (
    <Rows aria-label={label} className="orders-rows">
      {orders.map((p) => (
        <Row
          key={p.id}
          href={`/purchases/${p.id}`}
          title={p.vendor}
          sub={
            <>
              {p.orderNumber ? `${p.orderNumber} · ` : ""}
              {orderDate(p)} · {spoolCountLabel(p.spoolCount)}
              <Discs spools={p.spools} />
            </>
          }
          value={formatMoney(p.computedTotalCents, p.currency)}
          action={
            p.spoolCount > 0 ? (
              <Link
                href={`/reorder?purchase=${p.id}`}
                className={buttonVariants({ variant: "secondary", size: "icon" })}
                aria-label={reorderName(p)}
                data-testid="reorder-row"
              >
                <ShoppingCart className="size-4" aria-hidden="true" />
              </Link>
            ) : undefined
          }
        />
      ))}
    </Rows>
  );
}

function OrderTable({ orders, label }: { orders: Order[]; label: string }) {
  return (
    <Table aria-label={label}>
      <THead>
        <TRow>
          <TH>Vendor</TH>
          <TH>Order number</TH>
          <TH>Colors</TH>
          <TH>Ordered</TH>
          <TH>Received</TH>
          <TH numeric>Spools</TH>
          <TH numeric>Total</TH>
          <TH>
            <span className="sr-only">Reorder</span>
          </TH>
        </TRow>
      </THead>
      <TBody>
        {orders.map((p) => (
          <TRow key={p.id} interactive>
            <TCell>
              <RowLink href={`/purchases/${p.id}`} className="font-semibold text-fg">
                {p.vendor}
              </RowLink>
            </TCell>
            <TCell className="[overflow-wrap:anywhere]">{p.orderNumber ?? <span className="muted">—</span>}</TCell>
            <TCell>
              <Discs spools={p.spools} />
            </TCell>
            <TCell className="whitespace-nowrap">{formatDate(p.orderedAt)}</TCell>
            <TCell className="whitespace-nowrap">{formatDate(p.receivedAt)}</TCell>
            <TCell numeric>{p.spoolCount}</TCell>
            <TCell numeric className="font-semibold">
              {formatMoney(p.computedTotalCents, p.currency)}
            </TCell>
            <TCell>
              {p.spoolCount > 0 ? (
                <Link href={`/reorder?purchase=${p.id}`} className="link relative z-10" aria-label={reorderName(p)} data-testid="reorder-row">
                  Reorder
                </Link>
              ) : null}
            </TCell>
          </TRow>
        ))}
      </TBody>
    </Table>
  );
}
