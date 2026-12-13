/**
 * Spreadsheet exports (server-only): spools, purchases, prints and usage events as CSV text.
 *
 * Money is decimal ("24.99") with its currency in the next column, grams are plain numbers rounded
 * to one decimal, dates are the server's local time (ISO 8601 with a space between date and time,
 * which Excel reads). Everything is read in a fixed number of queries. Sample-data rows count like
 * any other row while they are loaded (docs/how-it-works.md "CSV export").
 */
import "server-only";
import { asc, desc, eq, isNotNull } from "drizzle-orm";
import { householdMembers } from "@/db/schema/auth";
import { printers, purchases, spools, usageEvents } from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";
import { computeTotalCents } from "@/lib/inventory/purchases";
import { selectSpoolItems, type SpoolListItem } from "@/lib/inventory/queries";
import { getSettings } from "@/lib/inventory/settings";
import { moneyList } from "@/lib/prints/cost";
import { listPrints } from "@/lib/prints/service";
import { csvDate, csvDateTime, csvGrams, csvMoney, toCsv } from "./csv";

export const EXPORT_KINDS = ["spools", "purchases", "prints", "usage"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

export function parseExportKind(value: string): ExportKind | null {
  const v = value.replace(/\.csv$/i, "").toLowerCase();
  return (EXPORT_KINDS as readonly string[]).includes(v) ? (v as ExportKind) : null;
}

const yesNo = (b: boolean) => (b ? "yes" : "no");

// ---------------------------------------------------------------------------
// Spools
// ---------------------------------------------------------------------------

export const SPOOLS_CSV_HEADER = [
  "code",
  "status",
  "brand",
  "line",
  "material",
  "modifiers",
  "color_name",
  "hex",
  "bambu_color_code",
  "format",
  "initial_net_g",
  "remaining_g",
  "percent_remaining",
  "remaining_source",
  "remaining_updated_at",
  "location",
  "printer",
  "vendor",
  "order_number",
  "price_paid",
  "currency",
  "ordered_on",
  "received_on",
  "opened_on",
  "emptied_on",
  "dried_on",
  "added_on",
  "batch_number",
  "notes",
  "archived",
  "archived_on",
] as const;

/** Every spool, archived included, by code. */
export function spoolsCsv(db: DbLike): string {
  const items = selectSpoolItems(db).sort((a, b) => a.seq - b.seq);
  const purchaseRows = new Map(db.select().from(purchases).all().map((p) => [p.id, p]));
  const printerNames = new Map(db.select({ id: printers.id, name: printers.name }).from(printers).all().map((p) => [p.id, p.name]));
  const appCurrency = getSettings(db).currency;
  const rows = items.map((s) => {
    const p = s.purchaseId !== null ? purchaseRows.get(s.purchaseId) : undefined;
    return [
      s.code,
      s.status,
      s.brandName,
      s.line,
      s.material,
      s.modifiers.join("; "),
      s.colorName,
      s.storeHex,
      s.bambuColorCode,
      s.format,
      csvGrams(s.initialNetG),
      csvGrams(s.remainingG),
      Math.round(s.percentRemaining),
      s.remainingSource,
      csvDateTime(s.remainingUpdatedAt),
      s.locationLabel,
      s.printerId !== null ? (printerNames.get(s.printerId) ?? null) : null,
      p?.vendor,
      p?.orderNumber,
      csvMoney(s.pricePaidCents),
      p?.currency ?? appCurrency,
      csvDate(s.orderedAt),
      csvDate(s.receivedAt),
      csvDate(s.openedAt),
      csvDate(s.emptiedAt),
      csvDate(s.driedAt),
      csvDate(s.createdAt),
      s.batchNumber,
      s.notes,
      yesNo(s.archivedAt !== null),
      csvDate(s.archivedAt),
    ];
  });
  return toCsv(SPOOLS_CSV_HEADER, rows);
}

// ---------------------------------------------------------------------------
// Purchases
// ---------------------------------------------------------------------------

export const PURCHASES_CSV_HEADER = [
  "id",
  "ordered_on",
  "received_on",
  "status",
  "vendor",
  "order_number",
  "items",
  "spool_count",
  "spool_codes",
  "currency",
  "subtotal",
  "shipping",
  "tax",
  "discount",
  "total",
  "notes",
  "added_on",
] as const;

/** "2 x Bambu Lab PLA Basic Jade White; 1 x ..." from a purchase's spools. */
function itemsText(list: readonly SpoolListItem[]): string {
  const counts = new Map<string, number>();
  for (const s of list) counts.set(s.productLabel, (counts.get(s.productLabel) ?? 0) + 1);
  return [...counts.entries()].map(([label, n]) => `${n} x ${label}`).join("; ");
}

/** Every purchase, oldest first: one row per order with its items and total (entered, or from the spool prices). */
export function purchasesCsv(db: DbLike): string {
  const list = db.select().from(purchases).orderBy(asc(purchases.id)).all();
  const byPurchase = new Map<number, SpoolListItem[]>();
  for (const s of selectSpoolItems(db, isNotNull(spools.purchaseId)).sort((a, b) => a.seq - b.seq)) {
    if (s.purchaseId === null) continue;
    const arr = byPurchase.get(s.purchaseId) ?? [];
    arr.push(s);
    byPurchase.set(s.purchaseId, arr);
  }
  const rows = list.map((p) => {
    const linked = byPurchase.get(p.id) ?? [];
    const priced = linked.filter((s) => s.pricePaidCents !== null);
    const sum = priced.length ? priced.reduce((acc, s) => acc + s.pricePaidCents!, 0) : null;
    return [
      p.id,
      csvDate(p.orderedAt),
      csvDate(p.receivedAt),
      p.receivedAt ? "received" : "ordered",
      p.vendor,
      p.orderNumber,
      itemsText(linked),
      linked.length,
      linked.map((s) => s.code).join(" "),
      p.currency,
      csvMoney(p.subtotalCents),
      csvMoney(p.shippingCents),
      csvMoney(p.taxCents),
      csvMoney(p.discountCents),
      csvMoney(computeTotalCents(p, sum)),
      p.notes,
      csvDate(p.createdAt),
    ];
  });
  return toCsv(PURCHASES_CSV_HEADER, rows);
}

// ---------------------------------------------------------------------------
// Prints
// ---------------------------------------------------------------------------

export const PRINTS_CSV_HEADER = [
  "started_at",
  "ended_at",
  "printer",
  "name",
  "english_title",
  "result",
  "duration_min",
  "grams_total",
  "filament_cost",
  "cost_currency",
  "spools_used",
] as const;

/** Every synced print, newest first. Several currencies in one print: cost and currency list one per currency, in the same order. */
export function printsCsv(db: DbLike): string {
  const list = listPrints(db, { all: true });
  const rows = list.items.map((p) => {
    const cost = moneyList(p.costSum, list.currency);
    const spoolsUsed = p.lines
      .filter((l) => l.spool && l.grams !== null && l.grams > 0)
      .map((l) => `${l.spool!.code} ${csvGrams(l.grams)} g`)
      .join("; ");
    return [
      csvDateTime(p.startedAt),
      csvDateTime(p.endedAt),
      p.printerName,
      p.name,
      p.englishName,
      p.outcome,
      p.durationMs !== null ? Math.round(p.durationMs / 60_000) : null,
      csvGrams(p.gramsTotal),
      cost.length === 1 ? csvMoney(cost[0].cents) : cost.map((m) => csvMoney(m.cents)).join("; ") || null,
      cost.map((m) => m.currency).join("; ") || null,
      spoolsUsed,
    ];
  });
  return toCsv(PRINTS_CSV_HEADER, rows);
}

// ---------------------------------------------------------------------------
// Usage events
// ---------------------------------------------------------------------------

export const USAGE_CSV_HEADER = ["time", "spool", "kind", "grams_change", "remaining_g", "gross_g", "ams_percent", "by", "note"] as const;

/** Every usage event, newest first. */
export function usageCsv(db: DbLike): string {
  const members = new Map(db.select({ id: householdMembers.id, name: householdMembers.displayName }).from(householdMembers).all().map((m) => [m.id, m.name]));
  const events = db
    .select({ e: usageEvents, code: spools.code })
    .from(usageEvents)
    .innerJoin(spools, eq(usageEvents.spoolId, spools.id))
    .orderBy(desc(usageEvents.occurredAt), desc(usageEvents.id))
    .all();
  const rows = events.map(({ e, code }) => [
    csvDateTime(e.occurredAt),
    code,
    e.kind,
    csvGrams(e.gramsDelta),
    csvGrams(e.remainingG),
    csvGrams(e.grossG),
    e.amsPercent,
    e.byPrinter ? "printer" : e.createdByMemberId !== null ? (members.get(e.createdByMemberId) ?? "removed member") : "owner",
    e.note,
  ]);
  return toCsv(USAGE_CSV_HEADER, rows);
}

export function buildExport(db: DbLike, kind: ExportKind): string {
  switch (kind) {
    case "spools":
      return spoolsCsv(db);
    case "purchases":
      return purchasesCsv(db);
    case "prints":
      return printsCsv(db);
    case "usage":
      return usageCsv(db);
  }
}
