import { Skeleton } from "@/components/ui/skeleton";

/** Placeholder for the spool list: search, chips, two boards. */
export function SpoolListSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading spools" className="flex flex-col gap-4">
      <Skeleton className="h-12 w-full rounded-full lg:hidden" />
      <div className="flex gap-2 overflow-hidden">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-9 w-20 shrink-0 rounded-full" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="inventory-skeleton-board">
          {Array.from({ length: 12 }, (_, i) => (
            <div key={i} className="flex min-w-0 flex-col gap-2">
              <Skeleton className="aspect-square h-auto w-full rounded-full" />
              <Skeleton className="mt-3 h-3.5 w-4/5" />
              <Skeleton className="h-3 w-3/5" />
            </div>
          ))}
        </div>
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  );
}

/** Placeholder for the product at the top of counting and adding. */
export function ProductSpoolSkeleton() {
  return (
    <div className="inventory-product">
      <Skeleton className="aspect-square h-auto w-full rounded-full" />
      <div className="flex flex-col gap-2">
        <Skeleton className="h-6 w-3/4" />
        <Skeleton className="h-3.5 w-1/2" />
      </div>
    </div>
  );
}

/** Placeholder for a form page. */
export function FormSkeleton({ fields = 6 }: { fields?: number }) {
  return (
    <div role="status" aria-label="Loading form" className="flex max-w-2xl flex-col gap-5">
      {Array.from({ length: fields }, (_, i) => (
        <div key={i} className="flex flex-col gap-2">
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="h-12 w-full lg:h-10" />
        </div>
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  );
}
