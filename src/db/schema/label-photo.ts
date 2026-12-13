/**
 * Phase 4 label photo parsing: one row per attempted Claude call (and per call refused by the
 * monthly cap), so the month-to-date estimated spend can be summed before every new call.
 *
 * No image, prompt, answer or API key is ever stored here: only the model, token counts, the
 * estimated cost and the outcome. Not part of the JSON backup (BACKUP_TABLES): it is a spend log,
 * not inventory data (see docs/how-it-works.md, Phase 4).
 *
 * Conventions match inventory.ts: integer epoch-ms timestamps, enum CHECKs built from the exported
 * `as const` array. Migrations for this table must stay additive (CREATE TABLE / CREATE INDEX).
 */
import { sql, type SQL } from "drizzle-orm";
import { check, index, integer, real, sqliteTable, text, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";

/** What happened to one label read. */
export const LABEL_PHOTO_OUTCOMES = ["ok", "refusal", "error", "max_tokens", "over_cap"] as const;
export type LabelPhotoOutcome = (typeof LABEL_PHOTO_OUTCOMES)[number];

const nowMs = sql`(cast(unixepoch('subsec') * 1000 as integer))`;

/** Unqualified column reference for CHECKs (see inventory.ts `c`). */
function c(column: AnySQLiteColumn): SQL {
  return sql`${sql.identifier(column.name)}`;
}

function inList(column: AnySQLiteColumn, values: readonly string[]): SQL {
  const literals = values.map((v) => {
    if (!/^[A-Za-z0-9 _-]+$/.test(v)) throw new Error(`Unsafe enum literal: ${v}`);
    return `'${v}'`;
  });
  return sql`${c(column)} in (${sql.raw(literals.join(", "))})`;
}

export const labelPhotoCalls = sqliteTable(
  "label_photo_calls",
  {
    id: integer("id").primaryKey(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    /** The model that answered (response.model), or the requested model when none answered. */
    model: text("model").notNull(),
    /** Input tokens including cache writes and reads. */
    inputTokens: integer("input_tokens").notNull().default(0),
    /** Output tokens (thinking included). */
    outputTokens: integer("output_tokens").notNull().default(0),
    /** Estimated cost in US cents (fractional). 0 for over_cap and for errors without usage. */
    estCostCents: real("est_cost_cents").notNull().default(0),
    outcome: text("outcome", { enum: LABEL_PHOTO_OUTCOMES }).notNull(),
    /** Short machine code for failures ("rate_limit", "authentication", "unreadable", ...). */
    errorCode: text("error_code"),
  },
  (t) => [
    index("label_photo_calls_created_idx").on(t.createdAt),
    check("label_photo_calls_outcome_chk", inList(t.outcome, LABEL_PHOTO_OUTCOMES)),
    check("label_photo_calls_tokens_chk", sql`${c(t.inputTokens)} >= 0 and ${c(t.outputTokens)} >= 0`),
    check("label_photo_calls_cost_chk", sql`${c(t.estCostCents)} >= 0`),
    check("label_photo_calls_model_not_blank", sql`length(trim(${c(t.model)})) > 0`),
  ],
);

export type LabelPhotoCallRow = typeof labelPhotoCalls.$inferSelect;
export type NewLabelPhotoCallRow = typeof labelPhotoCalls.$inferInsert;
