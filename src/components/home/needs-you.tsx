"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Row, Rows } from "@/components/ui/rows";
import { Section } from "@/components/ui/section";
import type { Need } from "@/lib/home/needs";
import { cn } from "@/lib/utils";

const SHOWN = 6;
/** Beside the print on desktop, where the shelf below should still be in sight. */
const SHOWN_BESIDE = 3;

/** Everything that waits for a person. Nothing waits: nothing is shown. */
export function NeedsYou({ needs }: { needs: readonly Need[] }) {
  const [all, setAll] = useState(false);
  const id = useId();
  if (needs.length === 0) return null;
  const shown = all ? needs : needs.slice(0, SHOWN);
  return (
    <Section title="Needs you" count={needs.length} data-testid="home-needs">
      <Rows glide id={id} className="home-needs">
        {shown.map((n, i) => (
          <Row
            key={n.key}
            className={!all && i >= SHOWN_BESIDE ? "home-need-later" : undefined}
            title={n.title}
            sub={n.sub}
            hot={n.hot}
            data-testid={n.testId}
            action={
              <Link href={n.action.href} className={cn(buttonVariants({ size: "sm" }), "min-w-[4.75rem]")} data-testid={n.action.testId} aria-label={`${n.action.label}: ${n.title}`}>
                {n.action.label}
              </Link>
            }
          />
        ))}
      </Rows>
      {needs.length > SHOWN_BESIDE ? (
        <button type="button" className={cn("more-link", needs.length <= SHOWN && "home-needs-beside")} aria-expanded={all} aria-controls={id} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${needs.length}`}
        </button>
      ) : null}
    </Section>
  );
}
