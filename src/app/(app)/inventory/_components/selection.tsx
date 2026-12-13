"use client";

// Multi-select on /inventory and the bulk "Move to…" bar.
//
// The selection lives in InventorySelectionProvider, mounted by the /inventory layout, so it
// survives the URL changes behind filters, search, sort and grouping (and a look at one spool).
// The list page wraps its content in <SelectionScope>, which says what the view shows; ids that
// drop out of the view are deselected (see selection-logic.ts). Rows render on the server and
// embed the small checkbox components below.

import { Droplets, MapPin, X } from "lucide-react";
import Link from "next/link";
import {
  createContext,
  startTransition,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useTransition,
  type Dispatch,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import type { SpoolStatus } from "@/db/schema/inventory";
import type { BulkMoveUndoEntry } from "@/lib/inventory/spools";
import { cn } from "@/lib/utils";
import { useOfflineWrite } from "@/components/offline/offline-provider";
import { StartDryingSheet } from "@/components/drying/start-drying-sheet";
import { isDryable } from "@/lib/drying/logic";
import { undoBulkMoveAction } from "../actions";
import {
  EMPTY_SELECTION,
  bulkMovePreview,
  checkState,
  selectionReducer,
  spoolCount,
  type SelectionAction,
  type SelectionState,
} from "../_lib/selection-logic";
import { LocationChoices, type MoveLocation } from "./location-choices";

// ---------------------------------------------------------------------------
// Store (layout) and view (page)
// ---------------------------------------------------------------------------

interface SelectionStore {
  state: SelectionState;
  /** state.selected as a set, for the per-row checks. */
  selectedSet: ReadonlySet<number>;
  dispatch: Dispatch<SelectionAction>;
  /** Phone selection mode: checkboxes on cards, a tap selects instead of opening the spool. */
  selecting: boolean;
  setSelecting: (on: boolean) => void;
}

const StoreContext = createContext<SelectionStore | null>(null);

/** Holds the inventory selection for every /inventory screen (mounted by the layout). */
export function InventorySelectionProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(selectionReducer, EMPTY_SELECTION);
  const [selecting, setSelecting] = useState(false);
  const value = useMemo(
    () => ({ state, selectedSet: new Set(state.selected), dispatch, selecting, setSelecting }),
    [state, selecting],
  );
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export interface SelectableSpool {
  id: number;
  code: string;
  colorName: string;
  status: SpoolStatus;
  locationId: number | null;
  /** Swatch hex(es) for the drying sheet's list. */
  hex: string | readonly string[] | null;
}

interface SelectionView {
  /** Every spool in view, in display order (the whole filtered result: the list isn't paginated). */
  orderedIds: readonly number[];
  byId: ReadonlyMap<number, SelectableSpool>;
  /** True when a search, status or refine filter narrows the list. */
  filtered: boolean;
  locations: readonly MoveLocation[];
  /** Dryers used before (start drying suggestions). */
  dryingMethods: readonly string[];
}

const ViewContext = createContext<SelectionView | null>(null);

const NOOP_STORE: SelectionStore = {
  state: EMPTY_SELECTION,
  selectedSet: new Set(),
  dispatch: () => {},
  selecting: false,
  setSelecting: () => {},
};
const EMPTY_VIEW: SelectionView = { orderedIds: [], byId: new Map(), filtered: false, locations: [], dryingMethods: [] };

function useStore(): SelectionStore {
  return useContext(StoreContext) ?? NOOP_STORE;
}

function useView(): SelectionView {
  return useContext(ViewContext) ?? EMPTY_VIEW;
}

/**
 * The list page's view: which spools are shown (in order) and where they can move. Renders its
 * children, then the bulk action bar.
 */
export function SelectionScope({
  spools,
  orderedIds,
  filtered,
  locations,
  dryingMethods = [],
  children,
}: {
  spools: readonly SelectableSpool[];
  orderedIds: readonly number[];
  filtered: boolean;
  locations: readonly MoveLocation[];
  dryingMethods?: readonly string[];
  children: ReactNode;
}) {
  const { dispatch } = useStore();
  const idsKey = orderedIds.join(",");
  const view = useMemo<SelectionView>(
    () => ({ orderedIds, byId: new Map(spools.map((s) => [s.id, s])), filtered, locations, dryingMethods }),
    [orderedIds, spools, filtered, locations, dryingMethods],
  );
  useEffect(() => {
    dispatch({ type: "view", visibleIds: idsKey ? idsKey.split(",").map(Number) : [] });
  }, [dispatch, idsKey]);
  return (
    <ViewContext.Provider value={view}>
      {children}
      <BulkBar />
    </ViewContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Checkboxes
// ---------------------------------------------------------------------------

function useChecked(id: number): boolean {
  return useStore().selectedSet.has(id);
}

const CHECKBOX = "size-5 shrink-0 cursor-pointer accent-[var(--hotend)] lg:size-4";

/** Row checkbox for the desktop table. Shift-click selects the range from the last row clicked. */
export function RowCheckbox({ id, label }: { id: number; label: string }) {
  const { dispatch } = useStore();
  const { orderedIds } = useView();
  const checked = useChecked(id);
  return (
    // Above the row's stretched link, so a click here selects instead of opening the spool.
    <label className="relative z-[1] -my-1.5 -ml-1.5 flex size-8 cursor-pointer items-center justify-center rounded-md hover:bg-hover">
      <input
        type="checkbox"
        className={CHECKBOX}
        checked={checked}
        aria-label={label}
        onChange={(e) =>
          dispatch({
            type: "toggle",
            id,
            checked: e.target.checked,
            range: (e.nativeEvent as { shiftKey?: boolean }).shiftKey === true,
            orderedIds,
          })
        }
      />
    </label>
  );
}

function useIndeterminate(state: "none" | "some" | "all") {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === "some";
  }, [state]);
  return ref;
}

/** Table header checkbox: every spool shown (indeterminate when some are selected). */
export function HeaderCheckbox() {
  const { state, dispatch } = useStore();
  const { orderedIds } = useView();
  const status = checkState(state.selected, orderedIds);
  const ref = useIndeterminate(status);
  return (
    <label className="-my-1.5 -ml-1.5 flex size-8 cursor-pointer items-center justify-center rounded-md hover:bg-hover">
      <input
        ref={ref}
        type="checkbox"
        className={CHECKBOX}
        checked={status === "all"}
        aria-label={`Select all ${spoolCount(orderedIds.length)} shown`}
        onChange={() => dispatch({ type: "set", ids: orderedIds, checked: status !== "all" })}
      />
    </label>
  );
}

/** Group by product: one checkbox per product group. Always on from lg up; on phones in selection mode. */
export function GroupCheckbox({ ids, label }: { ids: readonly number[]; label: string }) {
  const { state, dispatch, selecting } = useStore();
  const status = checkState(state.selected, ids);
  const ref = useIndeterminate(status);
  return (
    <label
      className={cn(
        "absolute top-0 left-0 z-[1] size-11 cursor-pointer items-center justify-center rounded-[inherit] lg:top-1.5 lg:left-1",
        selecting ? "flex" : "hidden lg:flex",
      )}
    >
      <input
        ref={ref}
        type="checkbox"
        className={CHECKBOX}
        checked={status === "all"}
        aria-label={label}
        onChange={() => dispatch({ type: "set", ids, checked: status !== "all" })}
      />
    </label>
  );
}

/** Left padding for content next to a GroupCheckbox (reserves its space when it's shown). */
export function GroupCheckboxSpace({ children, className }: { children: ReactNode; className?: string }) {
  const { selecting } = useStore();
  return <div className={cn(selecting ? "pl-9" : "lg:pl-10", className)}>{children}</div>;
}

/**
 * A spool card or grouped row that opens the spool, with a 44 px checkbox beside it. On phones
 * the checkbox shows in selection mode, where a tap anywhere on the card selects it instead;
 * `alwaysOnDesktop` keeps the checkbox from lg up (grouped rows).
 */
export function SelectableItem({
  id,
  href,
  label,
  className,
  linkClassName,
  alwaysOnDesktop = false,
  children,
}: {
  id: number;
  href: string;
  label: string;
  className?: string;
  linkClassName?: string;
  alwaysOnDesktop?: boolean;
  children: ReactNode;
}) {
  const { dispatch, selecting } = useStore();
  const { orderedIds } = useView();
  const checked = useChecked(id);
  const showBox = selecting || alwaysOnDesktop;
  const toggle = (next: boolean) => dispatch({ type: "toggle", id, checked: next, orderedIds });
  return (
    <div className={cn("flex items-stretch", className)} data-selected={(showBox && checked) || undefined}>
      <label
        className={cn(
          "w-11 shrink-0 cursor-pointer items-center justify-center",
          selecting ? "flex" : alwaysOnDesktop ? "hidden lg:flex" : "hidden",
        )}
      >
        <input
          type="checkbox"
          className={CHECKBOX}
          checked={checked}
          aria-label={label}
          onChange={(e) => toggle(e.target.checked)}
        />
      </label>
      <Link
        href={href}
        // In selection mode the card is a big tap target for its checkbox; keyboard users tab to
        // the checkbox itself.
        tabIndex={selecting ? -1 : undefined}
        aria-hidden={selecting || undefined}
        onClick={
          selecting
            ? (e: MouseEvent) => {
                e.preventDefault();
                toggle(!checked);
              }
            : undefined
        }
        className={cn("min-w-0 flex-1", linkClassName)}
      >
        {children}
      </Link>
    </div>
  );
}

/** Phone-only "Select" / "Cancel" toggle for selection mode (cancel clears the selection). */
export function SelectToggle() {
  const { selecting, setSelecting, dispatch } = useStore();
  return (
    <Button
      size="sm"
      variant="ghost"
      className="lg:hidden"
      aria-pressed={selecting}
      onClick={() => {
        if (selecting) dispatch({ type: "clear" });
        setSelecting(!selecting);
      }}
    >
      {selecting ? "Cancel" : "Select"}
    </Button>
  );
}

// ---------------------------------------------------------------------------
// Bulk action bar and the Move sheet
// ---------------------------------------------------------------------------

function BulkBar() {
  const { state, dispatch, selecting, setSelecting } = useStore();
  const { orderedIds, filtered, byId, dryingMethods } = useView();
  const [moveOpen, setMoveOpen] = useState(false);
  const [dryOpen, setDryOpen] = useState(false);
  const count = state.selected.length;
  // Only sealed, open and loaded spools can go in a dryer.
  const dryable = state.selected.flatMap((id) => {
    const s = byId.get(id);
    return s && isDryable(s.status) ? [{ id: s.id, code: s.code, colorName: s.colorName, hex: s.hex }] : [];
  });
  if (count === 0 && !selecting) return null;
  const allSelected = count > 0 && checkState(state.selected, orderedIds) === "all";

  return (
    <div className="bulk-bar mt-3" role="region" aria-label="Selected spools">
      <div className="surface flex flex-wrap items-center gap-x-3 gap-y-1 p-2 pl-4 shadow-[var(--shadow-float)]">
        <div className="flex min-w-0 flex-1 flex-col py-1">
          <p className="text-sm font-medium text-fg" aria-live="polite">
            {count === 0 ? "Tap spools to select them" : `${count} selected`}
          </p>
          {state.hiddenCleared > 0 ? (
            <p className="text-xs text-fg-muted">
              {state.hiddenCleared} no longer shown {state.hiddenCleared === 1 ? "was" : "were"} deselected
            </p>
          ) : !allSelected && orderedIds.length > 1 ? (
            <Button
              size="sm"
              variant="ghost"
              className="-ml-3 self-start text-hotend-text lg:-my-1"
              onClick={() => dispatch({ type: "set", ids: orderedIds, checked: true })}
            >
              {filtered ? `Select all ${orderedIds.length} matching` : `Select all ${orderedIds.length}`}
            </Button>
          ) : allSelected && filtered ? (
            <p className="text-xs text-fg-muted">All {orderedIds.length} matching selected</p>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          {count > 0 ? (
            <Button size="sm" variant="ghost" onClick={() => dispatch({ type: "clear" })}>
              <X className="size-4" aria-hidden="true" />
              Clear
            </Button>
          ) : null}
          <Button size="sm" disabled={dryable.length === 0} onClick={() => setDryOpen(true)}>
            <Droplets className="size-4" aria-hidden="true" />
            Dry…
          </Button>
          <Button size="sm" variant="primary" disabled={count === 0} onClick={() => setMoveOpen(true)}>
            <MapPin className="size-4" aria-hidden="true" />
            Move to…
          </Button>
        </div>
      </div>
      <StartDryingSheet
        open={dryOpen}
        onClose={() => setDryOpen(false)}
        spools={dryable}
        methods={dryingMethods}
        onStarted={() => {
          dispatch({ type: "clear" });
          setSelecting(false);
        }}
      />
      <BulkMoveSheet
        open={moveOpen}
        onClose={() => setMoveOpen(false)}
        onMoved={() => {
          dispatch({ type: "clear" });
          setSelecting(false);
        }}
      />
    </div>
  );
}

function BulkMoveSheet({ open, onClose, onMoved }: { open: boolean; onClose: () => void; onMoved: () => void }) {
  const { state } = useStore();
  const { byId, locations } = useView();
  const { toast } = useToast();
  const [target, setTarget] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startMove] = useTransition();

  // A fresh choice each time the sheet opens (the key remounts the radios).
  const [openedFor, setOpenedFor] = useState(open);
  const [session, setSession] = useState(0);
  if (open !== openedFor) {
    setOpenedFor(open);
    if (open) {
      setTarget(null);
      setConfirming(false);
      setError(null);
      setSession((n) => n + 1);
    }
  }

  const selected = state.selected.flatMap((id) => {
    const s = byId.get(id);
    return s ? [s] : [];
  });
  const selectedCodes = new Set(selected.map((s) => s.code));
  const shared = selected.length > 0 && selected.every((s) => s.locationId === selected[0].locationId) ? selected[0].locationId : undefined;
  const current = shared === undefined ? null : shared === null ? "" : String(shared);
  const single = selected.length === 1 ? selected[0] : null;
  // Same rules as moveSpool: a slot holds one spool, and only sealed, open or loaded spools go in.
  const slotsAllowed = single !== null && (single.status === "sealed" || single.status === "open" || single.status === "loaded");
  const choices = locations.map((l) => ({ ...l, occupants: l.occupants.filter((c) => !selectedCodes.has(c)) }));

  const targetId = target === null ? undefined : target === "" ? null : Number(target);
  const targetName =
    targetId === undefined ? "" : targetId === null ? "no location" : (locations.find((l) => l.id === targetId)?.label ?? "there");
  const preview = targetId === undefined ? null : bulkMovePreview(selected, targetId);
  const saveWrite = useOfflineWrite();

  function run() {
    if (targetId === undefined) return;
    setError(null);
    startMove(async () => {
      // Through the offline write queue: online the answer comes back as before (with Undo);
      // offline the move is kept on the phone and synced later (no Undo until then).
      const result = await saveWrite(
        "spools.move",
        { spoolIds: selected.map((s) => s.id), locationId: targetId },
        `Move ${spoolCount(selected.length)} to ${targetName}`,
      );
      if (!result.ok) {
        setError(result.message);
        return;
      }
      onMoved();
      onClose();
      if (result.queued) {
        toast(result.message, { tone: "info" });
        return;
      }
      const moves = (result.data?.moved as BulkMoveUndoEntry[] | undefined) ?? [];
      toast(result.message, {
        tone: moves.length > 0 ? "success" : "info",
        action: moves.length > 0 ? { label: "Undo", onClick: () => undoMoves(moves, toast) } : undefined,
      });
    });
  }

  function submit() {
    if (!preview) return;
    if (preview.needsConfirm && !confirming) setConfirming(true);
    else run();
  }

  const title = confirming && preview ? `Move ${spoolCount(preview.toMove)}?` : `Move ${spoolCount(selected.length)}`;

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => (o ? null : onClose())}
      title={title}
      description={
        confirming
          ? `To ${targetName}.`
          : "Pick where they go. Taking a spool out of a printer slot marks it open."
      }
      footer={
        <>
          {confirming ? (
            <Button onClick={() => setConfirming(false)} disabled={pending}>
              Back
            </Button>
          ) : (
            <Button onClick={onClose}>Cancel</Button>
          )}
          <Button variant="primary" onClick={submit} disabled={pending || !preview}>
            {pending
              ? "Moving…"
              : confirming && preview
                ? `Move ${spoolCount(preview.toMove)}`
                : "Move here"}
          </Button>
        </>
      }
    >
      {confirming && preview ? (
        <ul className="flex flex-col gap-2 pb-2 text-sm text-fg-2">
          <li>
            {spoolCount(preview.toMove)} will move to <span className="font-medium text-fg">{targetName}</span>.
          </li>
          {preview.loaded > 0 ? (
            <li>
              {preview.loaded === 1 ? "1 loaded spool comes" : `${preview.loaded} loaded spools come`} out of{" "}
              {preview.loaded === 1 ? "its" : "their"} printer slot and {preview.loaded === 1 ? "is" : "are"} marked open.
            </li>
          ) : null}
          {preview.archived > 0 ? (
            <li>
              {preview.archived === 1 ? "1 archived spool stays" : `${preview.archived} archived spools stay`} archived; only the
              location changes.
            </li>
          ) : null}
          {preview.alreadyThere > 0 ? (
            <li>
              {preview.alreadyThere} {preview.alreadyThere === 1 ? "is" : "are"} already there and stay
              {preview.alreadyThere === 1 ? "s" : ""} put.
            </li>
          ) : null}
          <li className="text-fg-muted">You can undo this from the message that follows.</li>
        </ul>
      ) : null}
      {/* Stays mounted behind the confirm step, so Back keeps the choice. */}
      <form
        key={session}
        className={cn("flex flex-col gap-4", confirming && "hidden")}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
          <LocationChoices
            locations={choices}
            current={current}
            preselect={false}
            currentNote={selected.length > 1 ? "all here now" : "here now"}
            slotsAllowed={slotsAllowed}
            slotsNote={
              selected.length > 1
                ? "A printer slot holds one spool. Select a single spool to load it."
                : "Only sealed, open or loaded spools can go in a printer slot."
            }
            onPick={setTarget}
          />
      </form>
      {error ? (
        <p role="alert" className="notice-error mt-3">
          {error}
        </p>
      ) : null}
    </Sheet>
  );
}

type ToastFn = ReturnType<typeof useToast>["toast"];

function undoMoves(moves: BulkMoveUndoEntry[], toast: ToastFn): void {
  startTransition(async () => {
    const result = await undoBulkMoveAction({ moves });
    const detail = result.skipped.length > 0 ? ` ${result.skipped[0].message}` : "";
    toast(`${result.message}${result.ok && detail ? detail : ""}`, { tone: result.ok ? "success" : "error" });
  });
}
