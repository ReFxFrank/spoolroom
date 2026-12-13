import { Skeleton } from "@/components/ui/skeleton";

/** Placeholder rows while the spool list streams in. */
export function SpoolListSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading spools" className="flex flex-col gap-3">
      <Skeleton className="h-11 w-full" />
      <div className="flex gap-2">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-11 w-20 rounded-full lg:h-8" />
        ))}
      </div>
      <div className="grid gap-2 md:grid-cols-2 lg:grid-cols-1">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="surface flex items-center gap-3 p-3">
            <Skeleton className="size-7 rounded-full" />
            <div className="flex flex-1 flex-col gap-1.5">
              <Skeleton className="h-3.5 w-2/5" />
              <Skeleton className="h-3 w-3/5" />
              <Skeleton className="h-1.5 w-full" />
            </div>
          </div>
        ))}
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}

/** Placeholder for a spool detail page. */
export function SpoolDetailSkeleton() {
  return (
    <div role="status" aria-label="Loading spool" className="grid gap-4 lg:grid-cols-2">
      <div className="flex flex-col gap-4">
        <div className="surface flex flex-col gap-4 p-4 lg:p-5">
          <div className="flex items-center gap-3">
            <Skeleton className="size-14 rounded-full" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-5 w-2/5" />
              <Skeleton className="h-3.5 w-3/5" />
            </div>
          </div>
          <Skeleton className="h-3 w-full" />
          <div className="grid grid-cols-2 gap-2">
            <Skeleton className="h-11" />
            <Skeleton className="h-11" />
          </div>
        </div>
        <div className="surface flex flex-col gap-3 p-4 lg:p-5">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-4 w-full" />
          ))}
        </div>
      </div>
      <div className="surface flex flex-col gap-3 p-4 lg:p-5">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}

/** Placeholder for a form page. */
export function FormSkeleton({ fields = 6 }: { fields?: number }) {
  return (
    <div role="status" aria-label="Loading form" className="surface flex max-w-2xl flex-col gap-5 p-4 lg:p-5">
      {Array.from({ length: fields }, (_, i) => (
        <div key={i} className="flex flex-col gap-2">
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="h-11 w-full" />
        </div>
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  );
}
