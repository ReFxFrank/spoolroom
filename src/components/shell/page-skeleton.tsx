import { Skeleton } from "@/components/ui/skeleton";

/**
 * Generic page placeholder while a session check or page data streams in: a title, one big number
 * and a few hairline rows, the shape most screens have.
 */
export function PageSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="flex flex-col">
      <Skeleton className="h-8 w-44 rounded-full" />
      <Skeleton className="mt-8 h-[4.75rem] w-40 rounded-[1.25rem]" />
      <Skeleton className="mt-10 h-4 w-28 rounded-full" />
      <div className="rows mt-3">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="flex items-center gap-3.5 py-3.5">
            <Skeleton className="size-9 rounded-full" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-3.5 w-2/5 rounded-full" />
              <Skeleton className="h-3 w-1/4 rounded-full" />
            </div>
            <Skeleton className="h-3.5 w-12 rounded-full" />
          </div>
        ))}
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
