"use client";

import { useState, type PointerEvent, type ReactNode } from "react";
import { stepAt } from "./use-chart-logic";

interface ScrubStep {
  x: number;
  y: number;
  /** "929 g on Nov 23, 2026" */
  text: string;
}

/** The plot under a finger or the mouse: the line above it says what the spool held there. */
export function UseScrub({
  summary,
  steps,
  axis,
  dates,
  label,
  children,
}: {
  summary: string;
  steps: readonly ScrubStep[];
  axis: ReactNode;
  dates: ReactNode;
  label: string;
  children: ReactNode;
}) {
  const [x, setX] = useState<number | null>(null);
  const step = x === null ? null : stepAt(steps, x);

  function follow(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width > 0) setX(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)));
  }
  const leave = () => setX(null);

  return (
    <div className="spool-use">
      <p className="spool-use-summary">{step ? step.text : summary}</p>
      <div
        className="spool-use-plot"
        role="img"
        aria-label={label}
        onPointerDown={follow}
        onPointerMove={follow}
        onPointerLeave={leave}
        onPointerCancel={leave}
        onPointerUp={(e) => (e.pointerType === "mouse" ? undefined : leave())}
      >
        {children}
        {step && x !== null ? (
          <>
            <span className="spool-use-cursor" style={{ left: `${x * 100}%` }} />
            <span className="spool-use-dot" style={{ left: `${x * 100}%`, top: `${step.y * 100}%` }} />
          </>
        ) : null}
      </div>
      {axis}
      {dates}
    </div>
  );
}
