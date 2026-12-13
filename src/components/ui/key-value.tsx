import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type KeyValueItem = {
  label: ReactNode;
  /** null/undefined/"" render as "—". */
  value: ReactNode;
  /** Geist Mono for IDs and hex codes. */
  mono?: boolean;
  /** Stretch across both columns in the two-column layout. */
  wide?: boolean;
};

/**
 * Detail-page facts as a <dl>: label above value on phones, two columns of
 * label/value pairs on md+ when columns={2}.
 *
 *   <KeyValueList items={[{ label: "Spool", value: "S-0042", mono: true }, { label: "Price", value: formatMoney(c) }]} />
 */
export function KeyValueList({
  items,
  columns = 1,
  className,
}: {
  items: readonly KeyValueItem[];
  columns?: 1 | 2;
  className?: string;
}) {
  return (
    <dl className={cn("kv-list", columns === 2 && "md:grid-cols-2", className)}>
      {items.map((item, i) => {
        const empty = item.value === null || item.value === undefined || item.value === "";
        return (
          <div key={i} className={cn("kv-item", item.wide && "md:col-span-2")}>
            <dt className="kv-label">{item.label}</dt>
            <dd className={cn("kv-value", item.mono && !empty && "mono", empty && "text-fg-muted")}>
              {empty ? "—" : item.value}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
