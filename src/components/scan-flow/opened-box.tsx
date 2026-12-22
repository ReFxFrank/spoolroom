import type { ReactNode } from "react";
import { ItemPicture } from "@/components/pictures/item-picture";
import { filamentDrawing, spoolSwatchHex, type FilamentLike } from "@/components/pictures/specs";
import { StudioView } from "@/components/studio/studio-view";
import type { BoxScene } from "@/components/studio/scene";
import { Swatch } from "@/components/swatch";
import type { PictureRef } from "@/lib/pictures/types";

/**
 * The box that was scanned: it opens and its spool comes up (a photo of one's own stands in for it),
 * then the color with its name and hex, then what it is.
 */
export function OpenedBox({
  product,
  picture,
  title,
  detail,
  aside,
  testId,
}: {
  product: FilamentLike & { colorName: string };
  picture: PictureRef | null | undefined;
  /** "Bambu Lab PLA Matte" */
  title: string;
  /** "PLA · 1,000 g" */
  detail: string;
  /** "You have 2 sealed" */
  aside?: ReactNode;
  testId: string;
}) {
  const own = picture?.source === "own" ? picture : null;
  const drawing = filamentDrawing(product);
  const open: BoxScene = {
    kind: "box",
    hexes: drawing.hexes,
    finish: drawing.finish,
    bare: drawing.format === "refill",
    open: 1,
    rise: 0.62,
    zoom: 3,
    ty: 0.45,
  };
  return (
    <div data-testid={testId}>
      {own ? (
        <ItemPicture picture={own} drawing={drawing} alt="" size="lg" decorative priority className="scan-box-photo" />
      ) : (
        <span className="block" data-picture="drawn">
          <StudioView scene={open} opening={{ ...open, open: 0, rise: 0 }} openingMs={1100} className="h-44" />
        </span>
      )}
      <Swatch name={product.colorName} hex={spoolSwatchHex(product)} size="lg" wrap nameClassName="text-2xl leading-7 font-bold tracking-tight" />
      <p className="scan-box-facts">
        <span className="min-w-0">
          <span className="block font-semibold text-fg">{title}</span>
          <span className="block text-sm text-fg-2">{detail}</span>
        </span>
        {aside ? <span className="scan-box-aside">{aside}</span> : null}
      </p>
    </div>
  );
}
