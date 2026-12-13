import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

export { hrefWithParam } from "./data-table-logic";

/**
 * Dense table primitives for desktop lists (inventory, purchases). Numbers
 * use tabular figures. Phones should render a card list instead.
 *
 *   <Table aria-label="Spools">
 *     <THead><TRow><SortHeader label="Remaining" href={hrefWithParam(...)} active direction="asc" /></TRow></THead>
 *     <TBody>{rows.map((r) => <TRow key={r.id} interactive><TCell>…</TCell><TCell numeric>…</TCell></TRow>)}</TBody>
 *   </Table>
 *
 * For a clickable row, put a <RowLink> in the first cell: it stretches over
 * the whole row while staying one keyboard stop.
 */
export function Table({ className, children, ...props }: ComponentProps<"table">) {
  return (
    <div className="surface relative overflow-x-auto">
      <table className={cn("data-table", className)} {...props}>
        {children}
      </table>
    </div>
  );
}

export function THead(props: ComponentProps<"thead">) {
  return <thead {...props} />;
}

export function TBody(props: ComponentProps<"tbody">) {
  return <tbody {...props} />;
}

export function TRow({ interactive, className, ...props }: ComponentProps<"tr"> & { interactive?: boolean }) {
  return <tr className={cn(interactive && "data-row-interactive", className)} {...props} />;
}

type Align = { numeric?: boolean; align?: "left" | "right" | "center" };

function alignClass({ numeric, align }: Align) {
  if (numeric || align === "right") return "text-right tabular";
  if (align === "center") return "text-center";
  return "text-left";
}

export function TH({ numeric, align, className, scope = "col", ...props }: ComponentProps<"th"> & Align) {
  return <th scope={scope} className={cn(alignClass({ numeric, align }), className)} {...props} />;
}

export function TCell({ numeric, align, className, ...props }: ComponentProps<"td"> & Align) {
  return <td className={cn(alignClass({ numeric, align }), className)} {...props} />;
}

/** Link that makes its whole row clickable (stretched-link pattern). */
export function RowLink({ className, ...props }: ComponentProps<typeof Link>) {
  return <Link className={cn("row-link", className)} {...props} />;
}

type SortHeaderProps = Align & {
  label: ReactNode;
  /** Where clicking goes (usually the same page with the next sort param). */
  href: string;
  active?: boolean;
  direction?: "asc" | "desc";
  className?: string;
};

/** Sortable column header: a link with aria-sort on the <th>. */
export function SortHeader({ label, href, active, direction = "asc", numeric, align, className }: SortHeaderProps) {
  const Icon = !active ? ArrowUpDown : direction === "asc" ? ArrowUp : ArrowDown;
  return (
    <th
      scope="col"
      aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : undefined}
      className={cn(alignClass({ numeric, align }), className)}
    >
      <Link href={href} scroll={false} className={cn("sort-link", (numeric || align === "right") && "flex-row-reverse")}>
        <span>{label}</span>
        <Icon className={cn("size-3.5", !active && "opacity-50")} aria-hidden="true" />
      </Link>
    </th>
  );
}
