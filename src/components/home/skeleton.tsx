import { Skeleton } from "@/components/ui/skeleton";

/** Home while it loads: the number, the name and the spool under it, what waits, the shelf. */
export function HomeSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="home wide">
      <div className="home-top">
        <div className="home-print">
          <div className="home-hero">
            <div className="home-big">
              <Skeleton className="h-[5.25rem] w-36 rounded-[1.25rem] lg:h-36 lg:w-64" />
            </div>
            <div className="home-name">
              <Skeleton className="h-5 w-48 rounded-full" />
            </div>
            <div className="home-filament">
              <Skeleton className="size-6 rounded-full" />
              <Skeleton className="h-4 flex-1 rounded-full" />
            </div>
          </div>
        </div>
        <div className="home-side">
          <div>
            <Skeleton className="h-4 w-28 rounded-full" />
            <div className="rows mt-4">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex items-center gap-3 py-4">
                  <Skeleton className="h-4 flex-1 rounded-full" />
                  <Skeleton className="h-9 w-20 rounded-full" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      <div className="shelf -mx-gutter h-[13.5rem]" />
      <span className="sr-only">Loading…</span>
    </div>
  );
}
