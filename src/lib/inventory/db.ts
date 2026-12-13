// Internal helpers shared by the inventory services.
import "server-only";
import type { z } from "zod";
import type { Db } from "@/db/client";
import { InventoryError } from "./errors";
import { zodFieldErrors } from "./schemas";

export type { Db } from "@/db/client";
/** A Drizzle transaction handle (same query API as Db). */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbLike = Db | Tx;

/** Parses with a schema; a failure becomes InventoryError("invalid") carrying every field message. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const fieldErrors = zodFieldErrors(result.error);
  const first = result.error.issues[0];
  const field = first && first.path.length ? String(first.path[0]) : undefined;
  throw new InventoryError("invalid", first?.message ?? "Check the highlighted fields.", field, fieldErrors);
}

/** Removes keys whose value is undefined (so Drizzle `.set()` leaves those columns alone). */
export function definedOnly<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

export function assertId(id: unknown, what = "Item"): number {
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) {
    throw new InventoryError("not_found", `${what} not found.`);
  }
  return id;
}
