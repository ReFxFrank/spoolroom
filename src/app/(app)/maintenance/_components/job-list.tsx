"use client";

import { ChevronDown } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { GlideList } from "@/components/motion/glide-list";

/**
 * The jobs of one printer, hotend or plate: what wants doing shows, the rest waits behind "All
 * jobs". One list, so a job that is marked done glides to its new place.
 */
export function JobList({ jobs }: { jobs: { id: number; quiet: boolean; row: ReactNode }[] }) {
  const [all, setAll] = useState(false);
  const listId = useId();
  const quiet = jobs.filter((j) => j.quiet).length;
  const shown = all ? jobs : jobs.filter((j) => !j.quiet);
  return (
    <>
      <GlideList id={listId} className="rows">
        {shown.map((j) => j.row)}
      </GlideList>
      {quiet > 0 ? (
        <button type="button" className="more-link" aria-expanded={all} aria-controls={listId} onClick={() => setAll(!all)}>
          {all ? "Fewer jobs" : `All jobs (${jobs.length})`}
          <ChevronDown className="places-turn size-[1.125rem]" aria-hidden="true" />
        </button>
      ) : null}
    </>
  );
}
