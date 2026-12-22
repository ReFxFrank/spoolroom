"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** A long list: its first rows, and a button for the rest. One row too many is simply shown. */
export function ShowAll({ rows, first = 5, ordered = false }: { rows: readonly ReactNode[]; first?: number; ordered?: boolean }) {
  const [all, setAll] = useState(false);
  const long = rows.length > first + 1;
  const List = ordered ? "ol" : "ul";
  return (
    <>
      <List className="rows">{long && !all ? rows.slice(0, first) : rows}</List>
      {long ? (
        <Button size="sm" className="mt-2" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </Button>
      ) : null}
    </>
  );
}
