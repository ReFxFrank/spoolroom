"use client";

import { useMemo, useRef, type CSSProperties, type KeyboardEvent } from "react";
import { sheetGrid, type LabelTemplate } from "@/lib/labels/templates";
import { cellState, type CellState } from "../labels-logic";

const pct = (n: number) => `${(n * 100).toFixed(3)}%`;

const STATE_WORD: Record<CellState, string> = {
  used: "already used",
  start: "first label of this print",
  print: "this print",
  free: "free",
};

/**
 * The label sheet drawn to scale. Tap the first free label on a partly used sheet: cells before
 * it show as used, the cells this print fills are printed in ink with their number. Arrow keys move the start too (one tab
 * stop for the whole sheet). Tiny cells (80-up sheets) are hard to hit on a phone, so the screen
 * also has a "label #N" stepper.
 */
export function SheetPicker({
  template,
  start,
  count,
  onPick,
}: {
  template: LabelTemplate;
  /** 0-based start cell. */
  start: number;
  /** Labels this print puts on the first sheet and beyond. */
  count: number;
  onPick: (index: number) => void;
}) {
  const grid = useMemo(() => sheetGrid(template), [template]);
  const ref = useRef<HTMLDivElement>(null);
  const showNumbers = grid.perSheet <= 48;

  const radius: CSSProperties["borderRadius"] =
    grid.shape === "round" ? "50%" : `${pct(grid.cornerFraction)} / ${pct(grid.cornerFraction * grid.labelAspect)}`;

  function move(next: number) {
    const clamped = Math.min(grid.perSheet - 1, Math.max(0, next));
    if (clamped === start) return;
    onPick(clamped);
    requestAnimationFrame(() => ref.current?.querySelector<HTMLButtonElement>(`[data-index="${clamped}"]`)?.focus());
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -grid.cols, ArrowDown: grid.cols };
    if (event.key in steps) {
      event.preventDefault();
      move(start + steps[event.key]);
    } else if (event.key === "Home") {
      event.preventDefault();
      move(0);
    } else if (event.key === "End") {
      event.preventDefault();
      move(grid.perSheet - 1);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div
        ref={ref}
        role="group"
        aria-label={`${template.sku} sheet: pick the first free label`}
        onKeyDown={handleKeyDown}
        className="orders-paper"
        style={{ aspectRatio: String(grid.pageAspect) }}
        data-testid="label-sheet-picker"
      >
        {grid.cells.map((c) => {
          const state = cellState(c.index, start, count);
          return (
            <button
              key={c.index}
              type="button"
              data-index={c.index}
              data-state={state}
              tabIndex={c.index === start ? 0 : -1}
              aria-pressed={c.index === start}
              aria-label={`Label #${c.index + 1}, row ${c.row + 1}, column ${c.col + 1}: ${STATE_WORD[state]}`}
              onClick={() => onPick(c.index)}
              className="orders-cell absolute focus-visible:z-10"
              style={{ left: pct(c.left), top: pct(c.top), width: pct(c.width), height: pct(c.height), borderRadius: radius }}
            >
              {showNumbers ? <span aria-hidden="true">{c.index + 1}</span> : null}
            </button>
          );
        })}
      </div>
      <ul className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-fg-muted" aria-hidden="true">
        <li className="flex items-center gap-1.5">
          <span className="orders-cell orders-key" data-state="used" />
          Used
        </li>
        <li className="flex items-center gap-1.5">
          <span className="orders-cell orders-key" data-state="print" />
          This print
        </li>
        <li className="flex items-center gap-1.5">
          <span className="orders-cell orders-key" data-state="free" />
          Free
        </li>
      </ul>
    </div>
  );
}
