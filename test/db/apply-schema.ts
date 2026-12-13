/**
 * Test helper: builds the CREATE statements for a set of Drizzle tables with
 * drizzle-kit's programmatic API (the same differ `drizzle-kit generate` uses) and
 * applies them to a fresh in-memory SQLite database.
 *
 * This lets schema tests run without touching ./drizzle (the checked-in migration
 * folder is owned by the lead) and without a temp dir. A separate test runs the
 * real ./drizzle migrations against an empty database.
 */
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";

export async function schemaToSql(schema: Record<string, unknown>): Promise<string[]> {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  return generateSQLiteMigration(empty, current);
}

export async function openSchemaDb<TSchema extends Record<string, unknown>>(
  schema: TSchema,
): Promise<{ sqlite: Database.Database; db: BetterSQLite3Database<TSchema>; statements: string[] }> {
  const statements = await schemaToSql(schema);
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  sqlite.exec(statements.join("\n"));
  return { sqlite, db: drizzle(sqlite, { schema }), statements };
}
