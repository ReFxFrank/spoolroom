import { Skeleton } from "@/components/ui/skeleton";

/** Two printers' worth of what comes: a name and a percent, the bar, the tray with its four columns. */
export function PrintersSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="printers-list">
      {[0, 1].map((i) => (
        <div key={i} className="printers-one">
          <div className="printers-head">
            <div className="printers-head-text flex flex-col gap-2.5">
              <Skeleton className="h-5 w-36 rounded-full" />
              <Skeleton className="h-3.5 w-28 rounded-full" />
              <Skeleton className="h-3 w-40 rounded-full" />
            </div>
            <Skeleton className="h-[3.75rem] w-32 rounded-[1.125rem]" />
          </div>
          <Skeleton className="mt-[0.9375rem] h-1.5 rounded-full" />
          <div className="printers-skeleton-ams">
            <Skeleton className="h-2/5 rounded-[1.25rem]" />
          </div>
          <div className="printers-skeleton-bays">
            {[0, 1, 2, 3].map((b) => (
              <div key={b} className="flex flex-col items-center gap-2">
                <Skeleton className="h-3.5 w-12 rounded-full" />
                <Skeleton className="h-3 w-16 rounded-full" />
              </div>
            ))}
          </div>
        </div>
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  );
}
