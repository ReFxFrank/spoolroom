// Shared pieces of the print history screens (server components, no client JS).
import { SegmentLinks } from "@/components/prints/segment-links";

/** "All prints" / "By model". */
export function PrintsTabs({ current, query = "" }: { current: "list" | "models"; query?: string }) {
  return (
    <SegmentLinks
      aria-label="Print history views"
      options={[
        { key: "list", href: `/prints${query}`, label: "All prints", current: current === "list" },
        { key: "models", href: `/prints/models${query}`, label: "By model", current: current === "models" },
      ]}
    />
  );
}
