/**
 * Spools standing on a board: a rack that fills the page (three a row on a phone) and a shelf that
 * scrolls sideways. Server-safe, no hooks: a cell is plain markup and the 3D finds it by itself.
 *
 * A spool shows its color and how much is left; the text under it says both again in words, a hex
 * and grams. A photo someone took of a spool stands on the board instead of the 3D one.
 *
 *   <Rack aria-label="Spools">
 *     {spools.map((s) => (
 *       <li key={s.id}>
 *         <Link href={spoolHref(s.code)} className="stand-cell">
 *           <SpoolStand spool={s} picture={pictures.get(s.productId)} turn="rack" />
 *         </Link>
 *       </li>
 *     ))}
 *   </Rack>
 */
import type { ComponentProps, ReactNode } from "react";
import { GlideList } from "@/components/motion/glide-list";
import { spoolScene, spoolSwatchHex, type FilamentLike } from "@/components/pictures/specs";
import { StudioView } from "@/components/studio/studio-view";
import { SwatchHex } from "@/components/swatch";
import { formatGrams } from "@/lib/format";
import { pictureUrl, type PictureRef } from "@/lib/pictures/types";
import { cn } from "@/lib/utils";

/** Fills the board: its feet stand on the front edge. */
const RACK_ZOOM = 3.41;

export type StandSpool = FilamentLike & {
  code: string;
  colorName: string;
  placeLabel?: string | null;
};

/**
 * Rows of spools on boards, as many a row as fit. Children are `li`s, each with one `stand-cell`.
 * Another filter or order, and the spools glide to their new places.
 */
export function Rack({ className, ...props }: ComponentProps<"ul">) {
  return (
    <div className="rack-box -mx-gutter px-gutter">
      <GlideList lift className={cn("rack", className)} {...props} />
    </div>
  );
}

/** One board from edge to edge, its spools scrolling along it. Children as in Rack. */
export function Shelf({ className, ...props }: ComponentProps<"ul">) {
  return (
    <div className="shelf -mx-gutter">
      <GlideList lift className={cn("shelf-spools", className)} {...props} />
    </div>
  );
}

/** One spool on its piece of the board, and what there is to know about it. */
export function SpoolStand({
  spool,
  picture,
  turn,
  facts,
  children,
}: {
  spool: StandSpool;
  picture?: PictureRef | null;
  /** As its list scrolls: "rack" in a Rack, "row" on a Shelf. */
  turn: "rack" | "row";
  /** Instead of "412 g S-0064" and the place. */
  facts?: ReactNode;
  /** More lines under them (drying, open too long). */
  children?: ReactNode;
}) {
  const own = picture?.source === "own" ? picture : null;
  return (
    <>
      <span className="stand" data-picture={own ? "own" : "drawn"}>
        {own ? (
          // eslint-disable-next-line @next/next/no-img-element -- as in ItemPicture: signed-in route, already small
          <img src={pictureUrl(own.key, "thumb")} alt="" width={88} height={88} loading="lazy" decoding="async" className="stand-photo" data-glide="move" />
        ) : (
          <span className="stand-spool" data-glide="move">
            <StudioView scene={spoolScene(spool, { zoom: RACK_ZOOM })} turn={turn} className="h-full" />
          </span>
        )}
      </span>
      <span className="stand-text" data-glide="fade">
        <span className="stand-name" style={{ fontStretch: nameWidth(spool.colorName) }}>
          {spool.colorName}
        </span>
        <SwatchHex name={spool.colorName} hex={spoolSwatchHex(spool)} />
        {facts ?? (
          <>
            <span className="stand-grams">
              {formatGrams(spool.remainingG)} <span className="stand-code">{spool.code}</span>
            </span>
            {spool.placeLabel ? <span>{spool.placeLabel}</span> : null}
          </>
        )}
        {children}
      </span>
    </>
  );
}

/** Long names are set in narrower letters before they wrap: "Mandarin Orange" still fits a third of a phone. */
function nameWidth(name: string): string | undefined {
  return name.length > 17 ? "80%" : name.length > 13 ? "88%" : undefined;
}
