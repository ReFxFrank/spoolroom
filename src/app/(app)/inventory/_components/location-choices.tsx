// The location picker rows shared by the single-spool Move sheet and the bulk "Move to…" sheet:
// "No location", shelves and boxes, then printer slots. Plain radios named `locationId` ("" = no
// location), so they work inside a form; `onPick` reports the choice for a controlled flow.
import Link from "next/link";
import { cn } from "@/lib/utils";

export interface MoveLocation {
  id: number;
  label: string;
  printerId: number | null;
  /** Codes of the other spools already there. */
  occupants: string[];
}

export function LocationChoices({
  locations,
  current,
  currentNote = "here now",
  preselect = true,
  slotsAllowed,
  slotsNote,
  onPick,
}: {
  locations: readonly MoveLocation[];
  /** Value of the spool's location ("" = none), or null when there isn't one to preselect. */
  current: string | null;
  currentNote?: string;
  /** Check the current location's radio to start with (single move); off for a bulk move. */
  preselect?: boolean;
  slotsAllowed: boolean;
  /** Why the printer slots are off, shown when `slotsAllowed` is false. */
  slotsNote: string;
  onPick?: (value: string) => void;
}) {
  const manual = locations.filter((l) => l.printerId === null);
  const slots = locations.filter((l) => l.printerId !== null);
  return (
    <>
      <fieldset className="flex flex-col gap-1" onChange={(e) => {
          const input = e.target as EventTarget;
          if (input instanceof HTMLInputElement) onPick?.(input.value);
        }}>
        <legend className="sr-only">Location</legend>
        <LocationRadio value="" label="No location" current={current} currentNote={currentNote} preselect={preselect} />
        {manual.length > 0 ? <GroupLabel>Shelves and boxes</GroupLabel> : null}
        {manual.map((l) => (
          <LocationRadio
            key={l.id}
            value={String(l.id)}
            label={l.label}
            current={current}
            currentNote={currentNote}
            preselect={preselect}
            occupants={l.occupants}
          />
        ))}
        {slots.length > 0 ? <GroupLabel>Printer slots</GroupLabel> : null}
        {slots.length > 0 && !slotsAllowed ? <p className="px-2 text-xs text-fg-muted">{slotsNote}</p> : null}
        {slots.map((l) => (
          <LocationRadio
            key={l.id}
            value={String(l.id)}
            label={l.label}
            current={current}
            currentNote={currentNote}
            preselect={preselect}
            occupants={l.occupants}
            disabled={String(l.id) !== current && (!slotsAllowed || l.occupants.length > 0)}
            slot
          />
        ))}
      </fieldset>
      {locations.length === 0 ? (
        <p className="muted text-sm">
          No locations yet.{" "}
          <Link href="/locations/new" className="link">
            Add a shelf or dry box
          </Link>
          .
        </p>
      ) : null}
    </>
  );
}

function GroupLabel({ children }: { children: string }) {
  return <p className="mt-3 mb-1 text-xs font-medium text-fg-muted">{children}</p>;
}

function LocationRadio({
  value,
  label,
  current,
  currentNote,
  preselect,
  occupants = [],
  slot,
  disabled,
}: {
  value: string;
  label: string;
  current: string | null;
  currentNote: string;
  preselect: boolean;
  occupants?: string[];
  slot?: boolean;
  disabled?: boolean;
}) {
  return (
    <label
      className={cn(
        "flex min-h-11 items-center gap-3 rounded-lg px-2 py-2 has-[:checked]:bg-sunken",
        disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-hover",
      )}
    >
      <input
        type="radio"
        name="locationId"
        value={value}
        defaultChecked={preselect && value === current}
        disabled={disabled}
        className="size-5 shrink-0 accent-[var(--hotend)]"
      />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-base text-fg lg:text-sm">
          {label}
          {value === current ? <span className="text-fg-muted"> ({currentNote})</span> : null}
        </span>
        {occupants.length > 0 ? (
          <span className="text-xs text-fg-muted">
            {slot ? "In this slot: " : "Here: "}
            <span className="mono">{occupants.slice(0, 4).join(", ")}</span>
            {occupants.length > 4 ? ` and ${occupants.length - 4} more` : ""}
            {slot && value !== current ? ". Unload it first." : ""}
          </span>
        ) : null}
      </span>
    </label>
  );
}
