import { Skeleton } from "@/components/ui/skeleton";

/** Placeholder for page content under an already-rendered PageHeader. */
export function ContentSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading" className="rows">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="row py-3">
          <Skeleton className="size-11 rounded-full" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-1/4" />
          </div>
        </div>
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  );
}
