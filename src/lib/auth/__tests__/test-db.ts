// Test helper: an in-memory database with only the auth tables, created from the Drizzle schema
// itself (drizzle-kit/api) so tests never drift from src/db/schema/auth.ts.
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { openDatabase } from "@/db/client";
import * as authSchema from "@/db/schema/auth";

let statements: Promise<string[]> | undefined;

async function authDdl(): Promise<string[]> {
  statements ??= (async () => {
    const empty = await generateSQLiteDrizzleJson({});
    const current = await generateSQLiteDrizzleJson(authSchema as unknown as Record<string, unknown>);
    return generateSQLiteMigration(empty, current);
  })();
  return statements;
}

export async function createTestDb() {
  const handle = openDatabase(":memory:");
  for (const stmt of await authDdl()) handle.sqlite.exec(stmt);
  return handle;
}
