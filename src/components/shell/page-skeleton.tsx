import { Skeleton } from "@/components/ui/skeleton";

/** Generic page placeholder while a session check or page data streams in. */
export function PageSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="flex flex-col gap-4">
      <Skeleton className="mb-1 h-8 w-44 lg:h-7" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="surface flex flex-col gap-2.5 p-4">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-6 w-12" />
          </div>
        ))}
      </div>
      <div className="grid gap-3 lg:grid-cols-3 lg:gap-4">
        <div className="surface flex flex-col gap-4 p-4 lg:col-span-2 lg:p-5">
          <Skeleton className="h-3.5 w-28" />
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="flex items-center gap-3">
              <Skeleton className="size-7 rounded-full" />
              <div className="flex flex-1 flex-col gap-1.5">
                <Skeleton className="h-3.5 w-2/5" />
                <Skeleton className="h-3 w-1/4" />
              </div>
            </div>
          ))}
        </div>
        <div className="surface flex flex-col gap-3 p-4 lg:p-5">
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="h-16" />
        </div>
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
