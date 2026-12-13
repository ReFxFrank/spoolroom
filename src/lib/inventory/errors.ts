/**
 * User-facing failures from the inventory services. Server Actions catch these and show
 * `message` (and put it under `field` when set); anything else is a bug and should surface as a
 * generic error.
 */
export type InventoryErrorCode = "not_found" | "conflict" | "invalid" | "restricted";

export class InventoryError extends Error {
  readonly code: InventoryErrorCode;
  readonly field?: string;
  /** Every field message when a schema rejected several fields at once (validation errors only). */
  readonly fieldErrors?: Record<string, string>;

  constructor(code: InventoryErrorCode, message: string, field?: string, fieldErrors?: Record<string, string>) {
    super(message);
    this.name = "InventoryError";
    this.code = code;
    if (field !== undefined) this.field = field;
    if (fieldErrors !== undefined) this.fieldErrors = fieldErrors;
    else if (field !== undefined) this.fieldErrors = { [field]: message };
  }
}

export function isInventoryError(e: unknown): e is InventoryError {
  return e instanceof InventoryError;
}

/** True for a SQLite UNIQUE / PRIMARY KEY violation (also when Drizzle wraps it in `cause`). */
export function isUniqueViolation(e: unknown): boolean {
  for (let cur: unknown = e, depth = 0; cur && depth < 4; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT_PRIMARYKEY") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * One log line for an unexpected (non-InventoryError) failure. Drizzle's query errors put the SQL
 * parameters in their message ("Failed query: ...\nparams: ..."), and those are values the owner typed
 * (notes, names, vendors), so they are cut off. The SQLite cause (code and message, e.g.
 * "SQLITE_CONSTRAINT_CHECK: CHECK constraint failed: ...") never contains values and is kept.
 */
export function describeUnexpectedError(e: unknown): string {
  if (!(e instanceof Error)) return `non-Error thrown (${typeof e})`;
  const message = e.message.split(/\r?\nparams:/)[0].slice(0, 500);
  let line = `${e.name}: ${message}`;
  const cause = e.cause;
  if (cause instanceof Error) {
    const code = (cause as { code?: unknown }).code;
    line += ` (cause: ${typeof code === "string" ? `${code}: ` : ""}${cause.message.split(/\r?\nparams:/)[0].slice(0, 300)})`;
  }
  return line;
}

/** Logs an unexpected failure without form values or SQL parameters. */
export function logUnexpectedError(scope: string, e: unknown): void {
  console.error(`[${scope}] unexpected error: ${describeUnexpectedError(e)}`);
}
