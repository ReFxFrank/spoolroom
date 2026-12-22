import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type KeyValueItem = {
  label: ReactNode;
  /** null/undefined/"" render as "—". */
  value: ReactNode;
  /** Spool codes and hex codes. */
  mono?: boolean;
  /** Something to read rather than a fact (notes): goes under its label, over both columns. */
  wide?: boolean;
};

/**
 * Detail-page facts as a <dl>: label left, value right, a hairline between rows; two columns of
 * them on md+ when columns={2}.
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
          <div key={i} className={cn("kv-item", item.wide && "md:col-span-2")} data-wide={item.wide || undefined}>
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
