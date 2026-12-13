/**
 * CSV export of spools and purchases for spreadsheets.
 *
 * RFC 4180: comma separated, CRLF line endings, fields quoted when they contain a comma, quote,
 * CR or LF (quotes doubled). UTF-8 with a BOM so Excel detects the encoding. Text cells that
 * start with = + - @ TAB or CR get a leading apostrophe so a spreadsheet never runs them as a
 * formula (CSV injection). Numbers we generate (grams, money) are written as plain numbers.
 * Money is decimal (24.99) in the row's currency; weights are grams; dates are ISO 8601 (UTC).
 */
import "server-only";
import { asc, eq } from "drizzle-orm";
import { purchases, spools } from "@/db/schema/inventory";
import type { DbLike } from "./db";
import { computeTotalCents } from "./purchases";
import { selectSpoolItems } from "./queries";
import { getSettings } from "./settings";

export const CSV_BOM = "﻿";
const FORMULA_START = /^[=+\-@\t\r]/;

export type CsvValue = string | number | boolean | Date | null | undefined;

/** One CSV field. Strings are formula-guarded and quoted as needed; numbers are written as-is. */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString();
  let s = String(value);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Header + rows -> CSV text with BOM and CRLF (trailing CRLF included). */
export function toCsv(header: readonly string[], rows: readonly (readonly CsvValue[])[]): string {
  const lines = [header, ...rows].map((r) => r.map(csvCell).join(","));
  return `${CSV_BOM}${lines.join("\r\n")}\r\n`;
}

/** Cents -> "24.99" / "24.90" (null stays empty). Amounts are never negative in the schema. */
function money(cents: number | null | undefined): string | null {
  return cents === null || cents === undefined ? null : (Math.round(cents) / 100).toFixed(2);
}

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
  "vendor",
  "order_number",
  "price_paid",
  "currency",
  "ordered_at",
  "received_at",
  "opened_at",
  "emptied_at",
  "archived_at",
  "dried_at",
  "batch_number",
  "notes",
  "created_at",
] as const;

/** Every spool, archived included, by code. */
export function spoolsCsv(db: DbLike): string {
  const items = selectSpoolItems(db).sort((a, b) => a.seq - b.seq);
  const purchaseRows = new Map(db.select().from(purchases).all().map((p) => [p.id, p]));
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
      s.initialNetG,
      s.remainingG,
      s.percentRemaining,
      s.remainingSource,
      s.remainingUpdatedAt,
      s.locationLabel,
      p?.vendor,
      p?.orderNumber,
      money(s.pricePaidCents),
      p?.currency ?? appCurrency,
      s.orderedAt,
      s.receivedAt,
      s.openedAt,
      s.emptiedAt,
      s.archivedAt,
      s.driedAt,
      s.batchNumber,
      s.notes,
      s.createdAt,
    ];
  });
  return toCsv(SPOOLS_CSV_HEADER, rows);
}

export const PURCHASES_CSV_HEADER = [
  "id",
  "vendor",
  "order_number",
  "ordered_at",
  "received_at",
  "currency",
  "subtotal",
  "shipping",
  "tax",
  "discount",
  "total_entered",
  "total",
  "spool_count",
  "spool_codes",
  "notes",
  "created_at",
] as const;

/** Every purchase, oldest first. */
export function purchasesCsv(db: DbLike): string {
  const list = db.select().from(purchases).orderBy(asc(purchases.id)).all();
  const rows = list.map((p) => {
    const linked = db
      .select({ code: spools.code, price: spools.pricePaidCents })
      .from(spools)
      .where(eq(spools.purchaseId, p.id))
      .orderBy(asc(spools.seq))
      .all();
    const priced = linked.filter((s) => s.price !== null);
    const sum = priced.length ? priced.reduce((acc, s) => acc + s.price!, 0) : null;
    return [
      p.id,
      p.vendor,
      p.orderNumber,
      p.orderedAt,
      p.receivedAt,
      p.currency,
      money(p.subtotalCents),
      money(p.shippingCents),
      money(p.taxCents),
      money(p.discountCents),
      money(p.totalCents),
      money(computeTotalCents(p, sum)),
      linked.length,
      linked.map((s) => s.code).join(" "),
      p.notes,
      p.createdAt,
    ];
  });
  return toCsv(PURCHASES_CSV_HEADER, rows);
}
