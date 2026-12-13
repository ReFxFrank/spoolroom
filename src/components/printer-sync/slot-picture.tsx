/**
 * The picture on an AMS slot tile (Printers screen, Home printer card): the spool's own photo, else
 * the official store picture, else the drawn spool in the filament color; for a tray SPOOLROOM
 * doesn't know, the drawn spool in the color the AMS reports. Empty and unreported slots get none.
 *
 * Decorative (`alt=""`): the tile's swatch, color name and hex sit right beside it and the tile's
 * text is its accessible name, so screen readers don't hear the color twice. Never replaces the
 * swatch. A plain lazy <img> in a fixed box (ItemPicture), loaded from one batched query per page.
 * Server-safe (no hooks), so client tiles can use it too.
 */
import { ItemPicture, type ItemPictureSize } from "@/components/pictures/item-picture";
import type { DrawingSpec } from "@/components/pictures/drawn";
import type { PictureRef } from "@/lib/pictures/types";

export function SlotPicture({
  picture,
  drawing,
  size,
  className,
}: {
  picture: PictureRef | null;
  drawing: DrawingSpec | null;
  size: ItemPictureSize;
  /** Responsive overrides of the box (e.g. larger on desktop). */
  className?: string;
}) {
  if (!drawing) return null;
  return (
    <ItemPicture
      picture={picture}
      drawing={drawing}
      alt=""
      size={size}
      decorative
      className={className}
    />
  );
}
