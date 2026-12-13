/**
 * Shared result type for Server Actions used with `useActionState`.
 *
 *   // actions.ts ("use server")
 *   export async function saveBrand(prev: ActionState, formData: FormData): Promise<ActionState> {
 *     await requireSession();
 *     const parsed = brandSchema.safeParse(Object.fromEntries(formData));
 *     if (!parsed.success) return actionFail("Check the highlighted fields.", issuesToFieldErrors(parsed.error), formValues(formData));
 *     ...
 *     return actionOk("Brand saved");
 *   }
 *
 *   // form.tsx ("use client")
 *   const [state, formAction] = useActionState(saveBrand, INITIAL_ACTION_STATE);
 *   <Field label="Name" error={fieldError(state, "name")}>
 *     <Input name="name" defaultValue={fieldValue(state, "name") ?? brand.name} />
 *   </Field>
 *   <FormMessage state={state} />
 *
 * Plain module (no "use client" / "use server") so both sides can import it.
 */

export type ActionState = {
  ok: boolean;
  message?: string;
  /** First error message per form field name. */
  fieldErrors?: Record<string, string>;
  /** Submitted values echoed back so a failed form keeps what was typed. */
  values?: Record<string, string>;
};

export const INITIAL_ACTION_STATE: ActionState = { ok: false };

/** Error message for one field, or undefined. */
export function fieldError(state: ActionState | null | undefined, name: string): string | undefined {
  return state?.fieldErrors?.[name] || undefined;
}

/** Echoed value for one field after a failed submit, or undefined. */
export function fieldValue(state: ActionState | null | undefined, name: string): string | undefined {
  return state?.values?.[name];
}

export function actionOk(message?: string): ActionState {
  return message ? { ok: true, message } : { ok: true };
}

export function actionFail(
  message: string,
  fieldErrors?: Record<string, string>,
  values?: Record<string, string>,
): ActionState {
  const state: ActionState = { ok: false, message };
  if (fieldErrors && Object.keys(fieldErrors).length > 0) state.fieldErrors = fieldErrors;
  if (values) state.values = values;
  return state;
}

/**
 * String values of a FormData, for echoing back on failure. Files are skipped;
 * repeated keys are joined with ",". Keys starting with "$ACTION" (React's
 * internal action fields) are dropped.
 */
export function formValues(formData: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value !== "string" || key.startsWith("$ACTION")) continue;
    out[key] = key in out ? `${out[key]},${value}` : value;
  }
  return out;
}

type IssueLike = { path: readonly PropertyKey[]; message: string };

/**
 * First message per top-level field from zod issues (`error.issues`).
 * Nested paths use the first segment ("spools.0.price" -> "spools").
 * Issues without a path go under "_form".
 */
export function issuesToFieldErrors(error: { issues: readonly IssueLike[] }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const head = issue.path[0];
    const key = head === undefined ? "_form" : String(head);
    if (!(key in out)) out[key] = issue.message;
  }
  return out;
}
