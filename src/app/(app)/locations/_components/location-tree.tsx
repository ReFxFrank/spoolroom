import Link from "next/link";
import { SpoolStand, Shelf } from "@/components/spools/stand";
import { formatGrams, formatKg } from "@/lib/format";
import type { LocationNode } from "@/lib/inventory/locations";
import type { SpoolListItem } from "@/lib/inventory/spools";
import type { PictureRef } from "@/lib/pictures/types";
import { LOCATION_TYPE_LABEL } from "./location-types";

const MAX_SPOOLS = 12;

type Props = {
  nodes: LocationNode[];
  /** Non-archived spools directly in each location, keyed by location id. */
  spoolsByLocation: ReadonlyMap<number, SpoolListItem[]>;
  pictures: ReadonlyMap<number, PictureRef>;
  depth?: number;
};

/** Every place as a shelf with its spools standing on it; places inside follow it, set in. */
export function LocationTree({ nodes, spoolsByLocation, pictures, depth = 0 }: Props) {
  return nodes.map((node) => <Place key={node.id} node={node} spoolsByLocation={spoolsByLocation} pictures={pictures} depth={depth} />);
}

function Place({ node, spoolsByLocation, pictures, depth }: Omit<Props, "nodes" | "depth"> & { node: LocationNode; depth: number }) {
  const here = spoolsByLocation.get(node.id) ?? [];
  const inside = node.totalSpoolCount - node.spoolCount;
  const grams = here.reduce((sum, s) => sum + s.remainingG, 0);
  const Heading = depth === 0 ? "h2" : "h3";
  const indent = depth ? { paddingLeft: `${Math.min(depth, 3)}rem` } : undefined;
  return (
    <>
      <section aria-labelledby={`place-${node.id}`} className="min-w-0">
        <div style={indent}>
          <div className="section-head flex-wrap">
            <Heading id={`place-${node.id}`} className="section-title places-place-title min-w-0">
              <Link href={`/inventory?location=${node.id}`} aria-label={`${node.label}: show spools`}>
                {node.name}
              </Link>
            </Heading>
            <Link href={`/locations/${node.id}/edit`} className="more-link" aria-label={`Edit ${node.label}`}>
              Edit
            </Link>
          </div>
          <p className="caption -mt-1.5 mb-2">
            {LOCATION_TYPE_LABEL[node.type]}
            {" · "}
            <span className="whitespace-nowrap">{countLabel(node.spoolCount)}</span>
            {grams > 0 ? <span className="whitespace-nowrap">, {grams >= 1000 ? formatKg(grams) : formatGrams(grams)}</span> : null}
            {inside > 0 ? ` here, ${inside} more inside` : ""}
            {node.archivedAt ? " · Archived" : ""}
          </p>
        </div>
        {here.length > 0 ? (
          <Shelf aria-label={`Spools in ${node.name}`} className="places-shelf">
            {here.slice(0, MAX_SPOOLS).map((s) => (
              <li key={s.id} className="min-w-0">
                <Link href={`/inventory/${s.code}`} className="stand-cell" title={s.productLabel}>
                  <SpoolStand
                    spool={s}
                    picture={pictures.get(s.productId)}
                    turn="row"
                    facts={
                      <span className="stand-grams">
                        {formatGrams(s.remainingG)} <span className="stand-code">{s.code}</span>
                      </span>
                    }
                  />
                </Link>
              </li>
            ))}
          </Shelf>
        ) : inside === 0 ? (
          <p className="places-board -mx-gutter">Nothing here</p>
        ) : null}
        {here.length > MAX_SPOOLS ? (
          <div className="flex justify-end">
            <Link href={`/inventory?location=${node.id}`} className="more-link">
              All {here.length}
            </Link>
          </div>
        ) : null}
      </section>
      <LocationTree nodes={node.children} spoolsByLocation={spoolsByLocation} pictures={pictures} depth={depth + 1} />
    </>
  );
}

function countLabel(n: number): string {
  if (n === 0) return "No spools";
  return n === 1 ? "1 spool" : `${n} spools`;
}
