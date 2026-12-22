"use client";

import { Check } from "lucide-react";
import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import { INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { Input } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { useToast } from "@/components/ui/toast";
import { useOfflineWrite } from "@/components/offline/offline-provider";
import { formIdOf, outcomeState, type QueuedActionState } from "@/lib/offline/form-payloads";
import { undoTaskDoneAction } from "../actions";

/**
 * "Mark done" with an optional note. Logs who did it and when.
 * - justDone: marked done in the last few minutes → "Done just now" with Undo instead of the button.
 * - notDue: the job is OK → a quieter "Done early" button (the job is recurring; it never goes away).
 */
export function MarkDoneForm({
  taskId,
  title,
  justDone,
  notDue,
  links,
  children,
}: {
  taskId: number;
  title: string;
  justDone?: boolean;
  notDue?: boolean;
  /** Under the row, beside "Add a note". */
  links: ReactNode;
  /** The job itself: the left side of the row. */
  children: ReactNode;
}) {
  const save = useOfflineWrite();
  // Through the offline write queue (Phase 7): done in the garage with no signal still counts, at
  // the time it was tapped. Undo needs a connection (it stays a Server Action).
  const [state, formAction] = useActionState<QueuedActionState, FormData>(async (_prev, formData) => {
    const note = formData.get("note");
    const payload = { taskId: formIdOf(formData, "taskId"), note: typeof note === "string" ? note.trim().slice(0, 500) : "" };
    return outcomeState(await save("maintenance.done", payload, `Done: ${title}`), formData);
  }, INITIAL_ACTION_STATE);
  const [undoState, undoAction] = useActionState<ActionState, FormData>(undoTaskDoneAction, INITIAL_ACTION_STATE);
  // The note field belongs to one form state: a finished submit (new state) closes it again.
  const [noteFor, setNoteFor] = useState<ActionState | null>(null);
  const withNote = noteFor === state;
  const { toast } = useToast();
  const shown = useRef<ActionState>(INITIAL_ACTION_STATE);
  useEffect(() => {
    if (state === shown.current) return;
    shown.current = state;
    if (state.ok && state.message) toast(state.message, { tone: state.queued ? "info" : "success" });
  }, [state, toast]);
  const undoShown = useRef<ActionState>(INITIAL_ACTION_STATE);
  useEffect(() => {
    if (undoState === undoShown.current) return;
    undoShown.current = undoState;
    if (undoState.ok && undoState.message) toast(undoState.message, { tone: "success" });
  }, [undoState, toast]);

  // One form in both states, so the row's bar stays the same element and can run back to zero.
  const error = justDone ? undoState : state;
  return (
    <form action={justDone ? undoAction : formAction} className="places-job" data-testid={justDone ? `done-${taskId}` : undefined}>
      <input type="hidden" name="taskId" value={taskId} />
      <div className="min-w-0">{children}</div>
      <div>
        {justDone ? (
          <SubmitButton key="undo" size="sm" variant="ghost" pendingLabel="Undoing…" aria-label={`Undo mark done: ${title}`}>
            Undo
          </SubmitButton>
        ) : (
          <SubmitButton key="done" size="sm" variant={notDue ? "secondary" : "primary"} pendingLabel="Saving…" aria-label={`${notDue ? "Done early" : "Mark done"}: ${title}`}>
            Done
          </SubmitButton>
        )}
      </div>
      <div className="places-job-more">
        {justDone ? (
          <span className="inline-flex items-center gap-1.5 text-sm text-fg-2">
            <Check className="size-4" aria-hidden="true" />
            Done just now
          </span>
        ) : withNote ? (
          <Input name="note" maxLength={500} placeholder="Note (optional)" aria-label={`Note for ${title}`} autoFocus className="my-1" />
        ) : (
          <button type="button" className="link places-job-link text-sm" onClick={() => setNoteFor(state)}>
            Add a note
          </button>
        )}
        {links}
        {!error.ok ? <FormMessage state={error} /> : null}
      </div>
    </form>
  );
}
