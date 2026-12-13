import type { ReactNode } from "react";
import { InventorySelectionProvider } from "./_components/selection";

/**
 * Holds the spool selection for the Inventory list. A layout survives the URL changes behind
 * filters, search, sort and grouping (and a look at one spool), so the selection does too; it is
 * dropped when the owner leaves Inventory. No data is read here.
 */
export default function InventoryLayout({ children }: { children: ReactNode }) {
  return <InventorySelectionProvider>{children}</InventorySelectionProvider>;
}
