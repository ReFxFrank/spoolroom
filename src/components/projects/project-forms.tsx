"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { fieldError, fieldValue, INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { Field, Input, Select, Textarea } from "@/components/forms/field";
import { SubmitButton } from "@/components/forms/submit-button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import {
  addPrintsToProjectAction,
  createProjectAction,
  deleteProjectAction,
  setPrintProjectAction,
  setProjectStatusAction,
  updateProjectAction,
} from "@/app/(app)/projects/actions";

export interface ProjectChoice {
  id: number;
  name: string;
  status: "active" | "done";
}

function useToastOnChange(state: ActionState) {
  const { toast } = useToast();
  const shown = useRef<ActionState>(INITIAL_ACTION_STATE);
  useEffect(() => {
    if (state === shown.current) return;
    shown.current = state;
    if (state.message) toast(state.message, { tone: state.ok ? "success" : "error" });
  }, [state, toast]);
}

function FormError({ state }: { state: ActionState }) {
  if (state.ok || !state.message || state.fieldErrors) return null;
  return (
    <p role="alert" className="field-error">
      {state.message}
    </p>
  );
}

/** /projects: name and an optional note; lands on the new project's page. */
export function NewProjectForm() {
  const [state, action] = useActionState(createProjectAction, INITIAL_ACTION_STATE);
  return (
    <form action={action} className="flex flex-col gap-3" data-testid="project-new-form">
      <Field label="Name" error={fieldError(state, "name")} required>
        <Input name="name" maxLength={80} autoComplete="off" placeholder="Garage shelves" defaultValue={fieldValue(state, "name")} required />
      </Field>
      <Field label="Note" error={fieldError(state, "note")} optional>
        <Textarea name="note" maxLength={1000} rows={2} defaultValue={fieldValue(state, "note")} />
      </Field>
      <div>
        <SubmitButton pendingLabel="Making…">Make project</SubmitButton>
      </div>
      <FormError state={state} />
    </form>
  );
}

/** A project's page: rename and edit the note. */
export function EditProjectForm({ projectId, name, note }: { projectId: number; name: string; note: string | null }) {
  const [state, action] = useActionState(updateProjectAction, INITIAL_ACTION_STATE);
  useToastOnChange(state);
  return (
    <form action={action} className="flex flex-col gap-3" data-testid="project-edit-form">
      <input type="hidden" name="projectId" value={projectId} />
      <Field label="Name" error={fieldError(state, "name")} required>
        <Input name="name" maxLength={80} autoComplete="off" defaultValue={fieldValue(state, "name") ?? name} required />
      </Field>
      <Field label="Note" error={fieldError(state, "note")} optional>
        <Textarea name="note" maxLength={1000} rows={3} defaultValue={fieldValue(state, "note") ?? note ?? ""} />
      </Field>
      <div>
        <SubmitButton variant="secondary" size="sm">
          Save
        </SubmitButton>
      </div>
      <FormError state={state} />
    </form>
  );
}

/** Mark done / Reopen, and Delete (two taps). */
export function ProjectStatusControls({ projectId, status }: { projectId: number; status: "active" | "done" }) {
  const [statusState, statusAction] = useActionState(setProjectStatusAction, INITIAL_ACTION_STATE);
  const [deleteState, deleteAction] = useActionState(deleteProjectAction, INITIAL_ACTION_STATE);
  useToastOnChange(statusState);
  useToastOnChange(deleteState);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <form action={statusAction}>
        <input type="hidden" name="projectId" value={projectId} />
        <input type="hidden" name="status" value={status === "done" ? "active" : "done"} />
        <SubmitButton variant="secondary" size="sm" pendingLabel="Saving…">
          {status === "done" ? "Reopen" : "Mark done"}
        </SubmitButton>
      </form>
      <form action={deleteAction}>
        <input type="hidden" name="projectId" value={projectId} />
        <ConfirmButton submit variant="ghost" size="sm" confirmLabel="Tap again to delete" pendingLabel="Deleting…">
          Delete project
        </ConfirmButton>
      </form>
    </div>
  );
}

/**
 * Picks a project: an existing one, "New project…" (shows a name field) and, when `allowNone`,
 * "No project". Done projects are listed only when one is the current choice.
 */
function ProjectPicker({
  projects,
  current,
  allowNone,
  state,
  label,
  fieldClassName,
  pickClassName,
}: {
  projects: readonly ProjectChoice[];
  current: number | null;
  allowNone: boolean;
  state: ActionState;
  label: string;
  fieldClassName?: string;
  pickClassName?: string;
}) {
  const initial =
    fieldValue(state, "project") ?? (current !== null ? String(current) : allowNone ? "none" : projects.some((p) => p.status === "active") ? "" : "new");
  const [choice, setChoice] = useState(initial);
  const shown = projects.filter((p) => p.status === "active" || p.id === current);
  return (
    <>
      <Field label={label} error={fieldError(state, "project")} className={cn(fieldClassName, pickClassName)}>
        <Select name="project" value={choice} onChange={(e) => setChoice(e.target.value)} required>
          {!allowNone ? (
            <option value="" disabled>
              Pick a project…
            </option>
          ) : null}
          {allowNone ? <option value="none">No project</option> : null}
          {shown.map((p) => (
            <option key={p.id} value={String(p.id)}>
              {p.status === "done" ? `${p.name} (done)` : p.name}
            </option>
          ))}
          <option value="new">New project…</option>
        </Select>
      </Field>
      {choice === "new" ? (
        <Field label="New project name" error={fieldError(state, "newName")} required className={fieldClassName}>
          <Input name="newName" maxLength={80} autoComplete="off" placeholder="Garage shelves" defaultValue={fieldValue(state, "newName")} required autoFocus />
        </Field>
      ) : null}
    </>
  );
}

/** A print's page: which project it belongs to. */
export function PrintProjectForm({ printId, projects, current }: { printId: number; projects: readonly ProjectChoice[]; current: number | null }) {
  const [state, action] = useActionState(setPrintProjectAction, INITIAL_ACTION_STATE);
  useToastOnChange(state);
  return (
    <form action={action} className="prints-bulk-form" data-testid="print-project-form">
      <input type="hidden" name="printId" value={printId} />
      <ProjectPicker key={current ?? "none"} projects={projects} current={current} allowNone state={state} label="Project" fieldClassName="prints-bulk-field" pickClassName="prints-label-hidden" />
      <SubmitButton variant="secondary">Save</SubmitButton>
      <FormError state={state} />
    </form>
  );
}

/**
 * The Prints list in select mode: the ticked rows' checkboxes belong to this form (form="…"), which
 * puts them in a project and opens it.
 */
export function BulkProjectForm({ formId, projects, preselect }: { formId: string; projects: readonly ProjectChoice[]; preselect: number | null }) {
  const [state, action] = useActionState(addPrintsToProjectAction, INITIAL_ACTION_STATE);
  useToastOnChange(state);
  return (
    <form id={formId} action={action} className="prints-bulk-form" data-testid="prints-bulk-form">
      <ProjectPicker projects={projects} current={preselect} allowNone={false} state={state} label="Add the ticked prints to" fieldClassName="prints-bulk-field" />
      <SubmitButton pendingLabel="Adding…">Add to project</SubmitButton>
      <FormError state={state} />
    </form>
  );
}
