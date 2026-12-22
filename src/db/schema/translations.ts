/**
 * English translations of print / model names in other languages. A cache: each distinct name is
 * asked about once, ever, by Claude Haiku in the background (src/lib/translate). A name that is
 * English already is kept with `english` = `source`. A row with `english` null is a name still waiting or a failed
 * try (`error`, `attempts`, `next_attempt_at` drive the backoff; after MAX attempts it is left).
 *
 * Not in the JSON backup (BACKUP_TABLES is an explicit list): it can always be rebuilt from the
 * print names. Timestamps are integer epoch ms. Migration: CREATE TABLE / CREATE INDEX only.
 */
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const nameTranslations = sqliteTable(
  "name_translations",
  {
    id: integer("id").primaryKey(),
    /** The name, whitespace-collapsed and trimmed (src/lib/translate/detect.ts normalizeName). Unique. */
    source: text("source").notNull().unique(),
    /** The English title, null until translated. */
    english: text("english"),
    /** The model that answered (or was asked, for a failure). */
    model: text("model").notNull(),
    /** Failed tries so far (0 for a translated row). */
    attempts: integer("attempts").notNull().default(0),
    /** Earliest time of the next try (epoch ms); null = none planned. */
    nextAttemptAt: integer("next_attempt_at"),
    /** Short machine code of the last failure ("rate_limit", "refusal", ...), null when fine. */
    error: text("error"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("name_translations_due_idx").on(t.english, t.nextAttemptAt),
    check("name_translations_attempts_chk", sql`${sql.identifier("attempts")} >= 0`),
    check("name_translations_source_not_blank", sql`length(trim(${sql.identifier("source")})) > 0`),
  ],
);

export type NameTranslationRow = typeof nameTranslations.$inferSelect;
