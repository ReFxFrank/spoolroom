/**
 * An item's picture in a fixed box (no layout shift): its cached photo when there is one (the owner's
 * own, else the official store picture), else the drawing. Photos load lazily from the signed-in
 * route /api/pictures/<key>/<size> as a plain lazy <img>: the source needs the session cookie, so
 * Next's image optimizer can't fetch it (SPOOLROOM already stores small WebP files), and next/image
 * would only add a client component per row to long lists (Phase 7 performance). Server-safe (no hooks).
 *
 * Filament pictures never replace the swatch: callers keep the Swatch (hex + color name) next to it.
 */
import { cn } from "@/lib/utils";
import { pictureUrl, type PictureRef } from "@/lib/pictures/types";
import { Drawing, type DrawingSpec } from "./drawn";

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
  const src = picture ? pictureUrl(picture.key, size === "lg" ? "view" : "thumb") : null;
  return (
    <span
      className={cn("item-picture", className)}
      data-size={size}
      data-picture={picture ? picture.source : "drawn"}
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
      ) : (
        <Drawing
          spec={drawing}
          label={decorative ? undefined : `${alt} (drawing)`}
          compact={size === "xs" || size === "sm"}
          className="size-full p-[6%]"
        />
      )}
    </span>
  );
}
