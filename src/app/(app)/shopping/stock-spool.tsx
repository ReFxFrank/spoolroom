import { spoolScene } from "@/components/pictures/specs";
import { StudioView } from "@/components/studio/studio-view";
import { pictureUrl, type PictureRef } from "@/lib/pictures/types";
import type { StockSpool } from "@/lib/shopping/logic";
import { cn } from "@/lib/utils";

/**
 * A product as one spool, as full as what there is of it; `full` winds it up. A photo someone took
 * of it goes first, as everywhere. The size comes from `className`.
 */
export function StockSpoolView({ spool, picture, full = false, className }: { spool: StockSpool; picture?: PictureRef | null; full?: boolean; className?: string }) {
  const own = picture?.source === "own" ? picture : null;
  return (
    <span className={cn("block", className)} data-picture={own ? "own" : "drawn"}>
      {own ? (
        // eslint-disable-next-line @next/next/no-img-element -- as in ItemPicture: signed-in route, already small
        <img src={pictureUrl(own.key, "thumb")} alt="" width={88} height={88} loading="lazy" decoding="async" className="shopping-photo" />
      ) : (
        <StudioView scene={spoolScene(full ? { ...spool, remainingG: spool.initialNetG } : spool, { zoom: 3.3 })} className="size-full" />
      )}
    </span>
  );
}
