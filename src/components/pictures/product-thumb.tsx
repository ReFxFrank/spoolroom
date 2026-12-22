/**
 * A small picture of a filament product for list rows and sheets (receive lines, scan sheets,
 * purchase lines, shopping items ...): a photo someone took of it, else the spool in the product's real
 * color (ItemPicture). Decorative: the row already names the product
 * and shows the swatch with the hex and color name, which the picture never replaces.
 * Server-safe (no hooks), also fine inside client components.
 */
import { ItemPicture, type ItemPictureSize } from "@/components/pictures/item-picture";
import { filamentDrawing, type FilamentLike } from "@/components/pictures/specs";
import type { PictureRef } from "@/lib/pictures/types";

export type ThumbProduct = Omit<FilamentLike, "format"> & { format?: FilamentLike["format"] | null };

export function ProductThumb({
  product,
  picture,
  size = "sm",
  className,
}: {
  product: ThumbProduct;
  picture: PictureRef | null | undefined;
  size?: Exclude<ItemPictureSize, "lg">;
  className?: string;
}) {
  return (
    <ItemPicture
      picture={picture}
      drawing={filamentDrawing({ ...product, format: product.format ?? "spool" })}
      alt=""
      size={size}
      className={className}
      decorative
    />
  );
}
