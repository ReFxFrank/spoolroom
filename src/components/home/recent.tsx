import { Plus } from "lucide-react";
import Link from "next/link";
import { DryingFlag, type DryingFlagContext } from "@/components/drying/drying-flag";
import { Shelf, SpoolStand } from "@/components/spools/stand";
import { MoreLink, Section } from "@/components/ui/section";
import { STATUS_LABEL } from "@/components/ui/status-pill";
import { attributionName, type AttributionNames } from "@/lib/auth/household";
import type { SpoolListItem } from "@/lib/inventory/queries";
import type { PictureRef } from "@/lib/pictures/types";

/** The newest spools on one board, and at its end a free place for the next. */
export function RecentSpools({
  spools,
  names,
  pictures,
  drying,
}: {
  spools: readonly SpoolListItem[];
  names: AttributionNames;
  pictures: ReadonlyMap<number, PictureRef>;
  drying: DryingFlagContext;
}) {
  return (
    <Section title="Recently added" action={<MoreLink href="/inventory">All spools</MoreLink>}>
      <Shelf>
        {spools.map((s) => (
          <li key={s.id}>
            <Link href={`/inventory/${s.code}`} className="stand-cell">
              <SpoolStand spool={{ ...s, placeLabel: [STATUS_LABEL[s.status], s.placeLabel].filter(Boolean).join(", ") }} picture={pictures.get(s.productId)} turn="row">
                {names.show ? <span data-testid="recent-added-by">Added by {attributionName(names, s.createdByMemberId)}</span> : null}
                <DryingFlag spool={s} ctx={drying} className="home-flag" />
              </SpoolStand>
            </Link>
          </li>
        ))}
        <li key="add">
          <Link href="/inventory/new" className="stand-cell">
            <span className="stand">
              <span className="home-place">
                <Plus className="size-6" strokeWidth={2} aria-hidden="true" />
              </span>
            </span>
            <span className="stand-text">
              <span className="stand-name">Add spools</span>
            </span>
          </Link>
        </li>
      </Shelf>
    </Section>
  );
}
