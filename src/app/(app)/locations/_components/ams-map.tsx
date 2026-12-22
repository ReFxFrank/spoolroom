"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useActionState, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { FormMessage } from "@/components/forms/form-message";
import { Input } from "@/components/forms/field";
import { Sheet } from "@/components/ui/sheet";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { RollingNumber } from "@/components/motion/rolling-number";
import { filamentScene } from "@/components/pictures/specs";
import { AmsPicture, SWAP_MS } from "@/components/printer-sync/ams-picture";
import { amsScene, type AmsPictureSlot } from "@/components/printer-sync/ams-scene";
import { sceneText } from "@/components/studio/scene";
import { StudioView } from "@/components/studio/studio-view";
import { cleanHexes, Swatch, SwatchDisc, SwatchHex } from "@/components/swatch";
import { formatGrams } from "@/lib/format";
import { foldText } from "@/lib/inventory/product-search";
import { percentRemaining } from "@/lib/inventory/weights";
import { pictureUrl } from "@/lib/pictures/types";
import { loadSpoolIntoSlotAction, unloadSpoolAction } from "../actions";
import type { AmsSlotItem, AmsUnitItem, SlotCandidate } from "./types";

const MAX_RESULTS = 50;

type AmsMapProps = {
  units: AmsUnitItem[];
  /** Spools that can be loaded (sealed, open, or loaded in another slot). */
  candidates: SlotCandidate[];
  /** Show an "Unload" button under occupied slots (printer page). */
  allowUnload?: boolean;
  /** The heading level of a unit's name. */
  unitAs?: "h3" | "h4";
};

/**
 * One printer's AMS units as rows of trays. A filled slot links to its spool; an empty slot opens a
 * sheet to pick the spool that went in. This is the manual slot assignment that works for any
 * brand (no RFID needed); Bambu sync fills the same slots automatically in a later phase.
 */
export function AmsMap({ units, candidates, allowUnload, unitAs: UnitHeading = "h3" }: AmsMapProps) {
  const [slot, setSlot] = useState<AmsSlotItem | null>(null);
  const [query, setQuery] = useState("");
  const { toast } = useToast();
  const [loadState, loadAction, loadPending] = useActionState(async (prev: ActionState, formData: FormData) => {
    const result = await loadSpoolIntoSlotAction(prev, formData);
    if (result.ok) {
      setSlot(null);
      if (result.message) toast(result.message, { tone: "success" });
    }
    return result;
  }, INITIAL_ACTION_STATE);

  const results = useMemo(() => {
    if (!slot) return [];
    const tokens = foldText(query).split(/\s+/).filter(Boolean);
    return candidates.filter((c) => c.locationId !== slot.locationId && tokens.every((t) => c.searchText.includes(t)));
  }, [candidates, query, slot]);

  function openSlot(s: AmsSlotItem) {
    setQuery("");
    setSlot(s);
  }

  if (units.length === 0) {
    return <p className="muted text-sm">No AMS units or spool holders yet.</p>;
  }

  return (
    <>
      <div className="flex flex-col gap-5">
        {units.map((unit) => (
          <section key={unit.id} aria-label={unit.displayName} className="min-w-0">
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3">
              <UnitHeading className="row-title">{unit.displayName}</UnitHeading>
              <span className="caption">{unit.kindLabel}</span>
            </div>
            {unit.trayCount > 1 ? (
              <Tray unit={unit} allowUnload={allowUnload} onOpen={openSlot} />
            ) : (
              unit.slots.map((s) => <Holder key={s.locationId} slot={s} allowUnload={allowUnload} onOpen={() => openSlot(s)} />)
            )}
          </section>
        ))}
      </div>

      <Sheet
        open={slot !== null}
        onOpenChange={(open) => {
          if (!open) setSlot(null);
        }}
        title={slot ? `Load ${slot.name}` : "Load slot"}
        description="Pick the spool you put in this slot. Sealed and open spools are marked loaded."
      >
        {slot ? (
          <div className="flex flex-col gap-3">
            <Input
              type="search"
              aria-label="Search spools"
              placeholder="Search color, code or brand"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoComplete="off"
              enterKeyHint="search"
            />
            {loadState.ok ? null : <FormMessage state={loadState} />}
            {candidates.length === 0 ? (
              <p className="muted py-4 text-sm">
                No sealed or open spools to load.{" "}
                <Link href="/inventory/new" className="link">
                  Add spools
                </Link>
              </p>
            ) : results.length === 0 ? (
              <p className="muted py-4 text-sm">No spools match &ldquo;{query}&rdquo;.</p>
            ) : (
              <form action={loadAction}>
                <input type="hidden" name="locationId" value={slot.locationId} />
                <ul className="flex flex-col divide-y divide-line">
                  {results.slice(0, MAX_RESULTS).map((c) => (
                    <li key={c.id}>
                      <button
                        type="submit"
                        name="spoolId"
                        value={c.id}
                        disabled={loadPending}
                        className="flex min-h-14 w-full items-center gap-3 rounded-md px-1 py-2.5 text-left transition-colors duration-150 ease-out hover:bg-hover active:bg-press disabled:opacity-60"
                      >
                        <Swatch name={c.colorName} hex={c.swatchHex} size="md" className="w-36 shrink-0 sm:w-44" />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="truncate text-sm text-fg">{c.productLabel}</span>
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
                            <span className="mono">{c.code}</span>
                            <span className="tabular">
                              {formatGrams(c.remainingG)} · {percentRemaining(c.remainingG, c.initialNetG)}%
                            </span>
                            {c.inSlot && c.locationLabel ? <span className="truncate">In {c.locationLabel}</span> : null}
                          </span>
                        </span>
                        <StatusPill status={c.status} className="shrink-0" />
                      </button>
                    </li>
                  ))}
                </ul>
                {results.length > MAX_RESULTS ? (
                  <p className="muted pt-2 text-xs">
                    Showing {MAX_RESULTS} of {results.length}. Keep typing to narrow it down.
                  </p>
                ) : null}
              </form>
            )}
          </div>
        ) : null}
      </Sheet>
    </>
  );
}

type UnitProps = { unit: AmsUnitItem; allowUnload?: boolean; onOpen: (slot: AmsSlotItem) => void };

function Tray({ unit, allowUnload, onOpen }: UnitProps) {
  const next = unit.slots.map((s): AmsPictureSlot => ({ drawing: s.drawing }));
  const bays = useOnceSeen(next, sceneText(amsScene(next)));
  return (
    <AmsPicture slots={bays}>
      {unit.slots.map((s) => (
        <li key={s.locationId}>
          <Slot slot={s} className="printers-bay" onOpen={() => onOpen(s)}>
            <span className="printers-lamp" aria-hidden="true">
              {s.trayIndex + 1}
            </span>
            <SlotText slot={s} />
          </Slot>
          {allowUnload && s.spool ? <UnloadButton spoolId={s.spool.id} code={s.spool.code} /> : null}
        </li>
      ))}
    </AmsPicture>
  );
}

/** A place for one spool: the spool on its holder with its text beside it. */
function Holder({ slot, allowUnload, onOpen }: { slot: AmsSlotItem; allowUnload?: boolean; onOpen: () => void }) {
  const scene = slot.drawing?.kind === "filament" ? filamentScene(slot.drawing) : null;
  const shown = useOnceSeen(scene, scene ? sceneText(scene) : "");
  return (
    <>
      <Slot slot={slot} className="printers-holder" onOpen={onOpen}>
        {shown ? <StudioView scene={shown} ms={SWAP_MS} className="printers-holder-scene" /> : null}
        <span className="printers-holder-text">
          <SlotText slot={slot} />
        </span>
      </Slot>
      {allowUnload && slot.spool ? <UnloadButton spoolId={slot.spool.id} code={slot.spool.code} /> : null}
    </>
  );
}

/** A filled slot leads to its spool; an empty one opens the sheet that fills it. */
function Slot({ slot, className, onOpen, children }: { slot: AmsSlotItem; className: string; onOpen: () => void; children: ReactNode }) {
  const s = slot.spool;
  if (s) {
    return (
      <Link href={`/inventory/${s.code}`} className={className} aria-label={`${slot.shortName}: ${s.colorName}, ${s.code}. Open spool`}>
        {children}
      </Link>
    );
  }
  return (
    <button type="button" onClick={onOpen} className={className} aria-label={`${slot.name}: empty. Load a spool`}>
      {children}
    </button>
  );
}

function SlotText({ slot }: { slot: AmsSlotItem }) {
  const s = slot.spool;
  if (!s) {
    return (
      <>
        <span className="printers-color" data-quiet>
          Empty
        </span>
        <span className="printers-color inline-flex flex-wrap items-center justify-center gap-0.5">
          <Plus className="size-3.5" aria-hidden="true" />
          Load a spool
        </span>
      </>
    );
  }
  const hexes = cleanHexes(s.swatchHex);
  return (
    <>
      <span className="printers-grams">
        <RollingNumber value={formatGrams(s.remainingG)} />
      </span>
      <span className="printers-color">{s.colorName}</span>
      {hexes.length < 2 ? (
        <SwatchHex name={s.colorName} hex={s.swatchHex} />
      ) : (
        <span className="swatch-hex">
          <SwatchDisc name={s.colorName} hex={hexes} size="dot" />
          <span className="printers-hexes">
            {hexes.map((h, i) => (
              <span key={i}>{h} </span>
            ))}
          </span>
        </span>
      )}
      <span className="printers-code">{s.code}</span>
      {slot.extraCount > 0 ? <span className="places-bay-more">+{slot.extraCount} more</span> : null}
      {slot.picture?.source === "own" ? (
        // eslint-disable-next-line @next/next/no-img-element -- authenticated, pre-sized WebP
        <img src={pictureUrl(slot.picture.key, "thumb")} alt="" width={32} height={32} loading="lazy" className="places-own" />
      ) : null}
    </>
  );
}

/** A sheet is off the screen this long after it closes (components/ui/sheet.tsx). */
const SHEET_GONE_MS = 260;

/** The newest picture, but not while a sheet is over it, so a spool goes into its bay in view. */
function useOnceSeen<T>(next: T, key: string): T {
  const [seen, setSeen] = useState({ key, value: next });
  useEffect(() => {
    if (key === seen.key) return;
    let timer: ReturnType<typeof setTimeout>;
    const look = (wasFree: boolean) => {
      const free = document.querySelector("dialog[open]") === null;
      if (free && wasFree) setSeen({ key, value: next });
      else timer = setTimeout(look, free ? SHEET_GONE_MS : 100, free);
    };
    look(false);
    return () => clearTimeout(timer);
  }, [key, next, seen.key]);
  return seen.value;
}

function UnloadButton({ spoolId, code }: { spoolId: number; code: string }) {
  const [state, action, pending] = useActionState(unloadSpoolAction, INITIAL_ACTION_STATE);
  const { toast } = useToast();
  const seen = useRef<ActionState>(INITIAL_ACTION_STATE);
  useEffect(() => {
    if (state === seen.current) return;
    seen.current = state;
    if (state.ok && state.message) toast(state.message, { tone: "success" });
  }, [state, toast]);
  return (
    <form action={action}>
      <input type="hidden" name="spoolId" value={spoolId} />
      <button
        type="submit"
        disabled={pending}
        className="btn btn-ghost min-h-11 px-2 text-[0.8125rem] lg:min-h-8"
        aria-label={`Unload ${code}`}
      >
        {pending ? "Unloading…" : "Unload"}
      </button>
      {!state.ok && state.message ? <FormMessage state={state} /> : null}
    </form>
  );
}
