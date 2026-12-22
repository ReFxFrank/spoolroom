import { Skeleton } from "@/components/ui/skeleton";

/** The shape of a spool's page: the spool, its name, its place, the figure, the tiles. */
export function SpoolPageSkeleton() {
  return (
    <div role="status" aria-label="Loading spool" className="spool-page">
      <div className="spool-main">
        <div className="spool-stage grid place-items-center">
          <Skeleton className="aspect-square h-[78%] rounded-full" />
        </div>
        <div className="flex flex-col gap-2.5">
          <Skeleton className="h-8 w-3/5" />
          <Skeleton className="h-4 w-4/5" />
        </div>
        <Skeleton className="h-11 w-full" />
        <div className="flex flex-col gap-4">
          <Skeleton className="h-[5.25rem] w-3/5 rounded-2xl" />
          <Skeleton className="h-2 w-full" />
          <div className="tiles">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-[4.625rem] rounded-[1.25rem]" />
            ))}
          </div>
        </div>
      </div>
      <div className="spool-more-info">
        <Skeleton className="h-40 w-full" />
        <div className="flex flex-col gap-3">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
