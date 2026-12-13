import "server-only";
import type { LocationNode } from "@/lib/inventory/locations";

/**
 * Hand-made locations a location may sit inside, in tree order, as {id, label}. With `excludeId`,
 * that location and everything inside it are left out (a place can't sit inside itself).
 */
export function parentOptions(tree: LocationNode[], excludeId?: number): { id: number; label: string }[] {
  const out: { id: number; label: string }[] = [];
  const walk = (nodes: LocationNode[]) => {
    for (const n of nodes) {
      if (n.id === excludeId) continue;
      out.push({ id: n.id, label: n.label });
      walk(n.children);
    }
  };
  walk(tree);
  return out;
}
