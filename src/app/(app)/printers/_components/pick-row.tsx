import type { ReactNode } from "react";
import type { DrawingSpec } from "@/components/pictures/drawn";
import { ItemPicture } from "@/components/pictures/item-picture";
import { SwatchHex } from "@/components/swatch";
import type { PictureRef } from "@/lib/pictures/types";

/** A spool (or a color of the catalog) to choose: the whole row is the button. */
export function PickRow({
  name,
  code,
  hex,
  drawing,
  picture,
  product,
  note,
  value,
  valueSub,
  short,
  label,
  disabled,
  onPick,
}: {
  name: string;
  code?: string | null;
  hex: string | readonly string[] | null;
  drawing: DrawingSpec;
  picture?: PictureRef | null;
  /** Brand and line, without the color. */
  product: string;
  /** Where it is, why it is offered. */
  note?: string | null;
  value?: ReactNode;
  valueSub?: ReactNode;
  /** Not enough for the print: said in the value's lines, and loud. */
  short?: boolean;
  /** The button's name for screen readers, when the row's own text wouldn't do. */
  label?: string;
  disabled: boolean;
  onPick: () => void;
}) {
  return (
    <li>
      <button type="button" disabled={disabled} onClick={onPick} className="row-main w-full disabled:opacity-60" aria-label={label}>
        <ItemPicture picture={picture} drawing={drawing} alt="" size="sm" decorative />
        <span className="row-text">
          <span className="row-title">
            {name} {code ? <span className="printers-aside">{code}</span> : null}
          </span>
          <span className="row-sub printers-hexline">
            <SwatchHex name={name} hex={hex} /> <span>{product}</span>
          </span>
          {note ? <span className="row-sub">{note}</span> : null}
        </span>
        {value ? (
          <span className="row-value printers-pick-value" data-hot={short || undefined}>
            {value}
            {valueSub ? (
              <span className="row-sub" data-hot={short || undefined}>
                {valueSub}
              </span>
            ) : null}
          </span>
        ) : null}
      </button>
    </li>
  );
}
