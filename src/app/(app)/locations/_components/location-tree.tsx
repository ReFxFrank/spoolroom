import { Archive, Box, Layers, MapPin, Pencil, Disc3 } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import type { LocationType } from "@/db/schema/inventory";
import { Swatch } from "@/components/swatch";
import { Pill } from "@/components/ui/status-pill";
import type { LocationNode } from "@/lib/inventory/locations";
import type { SlotSpool } from "./types";
import { LOCATION_TYPE_LABEL } from "./location-types";

const MAX_SWATCHES = 8;

const TYPE_ICON: Readonly<Record<LocationType, LucideIcon>> = {
  shelf: Layers,
  dry_box: Box,
  ams_slot: Disc3,
  external_holder: Disc3,
  other: MapPin,
};

type LocationTreeProps = {
  nodes: LocationNode[];
  /** Non-archived spools directly in each location, keyed by location id. */
  spoolsByLocation: ReadonlyMap<number, SlotSpool[]>;
};

/** Shelves, dry boxes and other places as a nested list, with the swatches of what's in each. */
export function LocationTree({ nodes, spoolsByLocation }: LocationTreeProps) {
  return (
    <ul className="divide-y divide-line">
      {nodes.map((node) => (
        <LocationRow key={node.id} node={node} spoolsByLocation={spoolsByLocation} />
      ))}
    </ul>
  );
}

function LocationRow({ node, spoolsByLocation }: { node: LocationNode; spoolsByLocation: ReadonlyMap<number, SlotSpool[]> }) {
  const Icon = node.archivedAt ? Archive : TYPE_ICON[node.type];
  const here = spoolsByLocation.get(node.id) ?? [];
  const shown = here.slice(0, MAX_SWATCHES);
  const hidden = here.length - shown.length;
  const inside = node.totalSpoolCount - node.spoolCount;

  return (
    <li>
      <div className="flex items-start gap-3 py-3">
        <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-[0.5rem] bg-sunken text-fg-2">
          <Icon className="size-[1.0625rem]" aria-hidden="true" strokeWidth={1.9} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <Link
              href={`/inventory?location=${node.id}`}
              className="text-base font-medium text-fg hover:underline lg:text-sm"
              aria-label={`${node.label}: show spools`}
            >
              {node.name}
            </Link>
            <span className="muted text-xs">{LOCATION_TYPE_LABEL[node.type]}</span>
            {node.archivedAt ? <Pill tone="muted">Archived</Pill> : null}
          </div>
          <p className="muted mt-0.5 text-sm">
            {countLabel(node.spoolCount)}
            {inside > 0 ? ` here, ${inside} more inside` : ""}
          </p>
          {shown.length > 0 ? (
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-2" aria-label={`Spools in ${node.name}`}>
              {shown.map((s) => (
                <li key={s.id} className="min-w-0">
                  <Link href={`/inventory/${s.code}`} className="flex min-h-11 items-center rounded-md lg:min-h-0" title={s.productLabel}>
                    <Swatch name={s.colorName} hex={s.swatchHex} size="sm" layout="stacked" className="max-w-44" />
                  </Link>
                </li>
              ))}
              {hidden > 0 ? (
                <li className="flex items-center">
                  <Link href={`/inventory?location=${node.id}`} className="link inline-flex min-h-11 items-center text-sm lg:min-h-0">
                    +{hidden} more
                  </Link>
                </li>
              ) : null}
            </ul>
          ) : null}
        </div>
        <Link
          href={`/locations/${node.id}/edit`}
          className="btn btn-ghost -mr-2 w-11 shrink-0 px-0 lg:w-9"
          aria-label={`Edit ${node.label}`}
        >
          <Pencil className="size-4" aria-hidden="true" />
        </Link>
      </div>
      {node.children.length > 0 ? (
        <div className="mb-2 ml-4 border-l border-line pl-3">
          <LocationTree nodes={node.children} spoolsByLocation={spoolsByLocation} />
        </div>
      ) : null}
    </li>
  );
}

function countLabel(n: number): string {
  if (n === 0) return "No spools";
  return n === 1 ? "1 spool" : `${n} spools`;
}
