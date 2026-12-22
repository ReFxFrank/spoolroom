/**
 * An item's picture in a fixed box (no layout shift): its cached photo when there is one (one
 * someone took, else the official store picture), else the drawing.
 *
 * Filament is shown as the studio's spool, in 3D where the device can (components/studio). A
 * photo someone took goes first everywhere; a store picture only on the large size, on the pages about
 * that product, because in a list a row of spools says more: the color, and how much is left.
 *
 * Photos load lazily from the signed-in route /api/pictures/<key>/<size> as a plain lazy <img>: the
 * source needs the session cookie, so Next's image optimizer can't fetch it (SPOOLROOM already
 * stores small WebP files), and next/image would only add a client component per row to long lists
 * (Phase 7 performance). Server-safe (no hooks).
 *
 * Filament pictures never replace the swatch: callers keep the Swatch (hex + color name) next to it.
 */
import { cn } from "@/lib/utils";
import { pictureUrl, type PictureRef } from "@/lib/pictures/types";
import { StudioView } from "@/components/studio/studio-view";
import { Drawing, PICTURE_ZOOM, type DrawingSpec } from "./drawn";
import { filamentScene } from "./specs";

/** Box sizes; the frame itself is the .item-picture class in globals.css (short markup for long lists). */
const BOX = {
  xs: { px: 32 },
  sm: { px: 44 },
  md: { px: 72 },
  lg: { px: 176 },
} as const;

export type ItemPictureSize = keyof typeof BOX;

export function ItemPicture({
  picture,
  drawing,
  alt,
  size = "sm",
  className,
  priority,
  decorative,
}: {
  picture: PictureRef | null | undefined;
  drawing: DrawingSpec;
  /** What the picture shows ("Bambu Lab PLA Basic Jade White"). */
  alt: string;
  size?: ItemPictureSize;
  className?: string;
  /** Detail pages: load at once instead of lazily. */
  priority?: boolean;
  /** In list rows whose text already names the item: hidden from screen readers (no repeated label). */
  decorative?: boolean;
}) {
  const box = BOX[size];
  const photo = picture && (picture.source === "own" || size === "lg" || drawing.kind !== "filament") ? picture : null;
  const src = photo ? pictureUrl(photo.key, size === "lg" ? "view" : "thumb") : null;
  const label = decorative ? undefined : `${alt} (drawing)`;
  // Too small to see more than the drawing already shows.
  const spool = !photo && drawing.kind === "filament" && size !== "xs" ? drawing : null;
  return (
    <span
      className={cn("item-picture", className)}
      data-size={size}
      data-picture={photo ? photo.source : "drawn"}
      {...(spool && label ? { role: "img", "aria-label": label } : {})}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- authenticated, pre-sized WebP (see above)
        <img
          src={src}
          alt={decorative ? "" : alt}
          width={box.px}
          height={box.px}
          loading={priority ? "eager" : "lazy"}
          decoding="async"
          className="size-full object-contain"
        />
      ) : spool ? (
        <StudioView scene={filamentScene(spool, { zoom: PICTURE_ZOOM })} className="size-full" />
      ) : (
        <Drawing spec={drawing} label={label} className={cn("size-full", drawing.kind !== "filament" && "p-[6%]")} />
      )}
    </span>
  );
}
