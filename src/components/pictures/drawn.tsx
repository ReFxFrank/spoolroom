/**
 * Drawn fallback pictures, generated in code (no image files): shown when an item has neither
 * The owner's own photo nor an official one (the owner, 2026-12-12).
 *
 * - Filament: the studio's spool (components/studio/sketch.tsx), in the product's colors (several
 *   hexes: equal bands; no hex: a neutral hatch, as on the swatch) and as full as it is. A refill
 *   that isn't in use has no flanges.
 * - Build plate: the plate with its surface (textured: dots, smooth: a plain sheen, SuperTack /
 *   cool: pale, CryoGrip: blue, engineering: dark matte, PEX, carbon fiber weave; other: "?").
 * - Hotend: heat sink, heater block and nozzle; hardened steel is drawn darker than stainless; the
 *   diameter is printed under it; high flow gets a longer nozzle and "HF".
 *
 * Neutral parts use the theme's CSS variables, so drawings work in light and dark mode. Plain
 * server-safe components (no hooks), so a list of 500 rows can render them cheaply.
 * Decorative by default: the caller passes a label (role="img") where the picture stands alone.
 */
import type { NozzleMaterial } from "@/db/schema/accessories";
import type { PlateSurface } from "@/db/schema/pictures";
import type { Finish } from "@/components/studio/scene";
import { Sketch } from "@/components/studio/sketch";
import { filamentScene } from "./specs";

export type FilamentSpec = {
  kind: "filament";
  hexes: readonly string[];
  format: "spool" | "refill" | "bulk";
  /** How much is on it, 0 to 1; a full one without it. */
  fill?: number;
  finish?: Finish;
  /** A refill in use: it sits on a spool. */
  onSpool?: boolean;
};

export type DrawingSpec =
  | FilamentSpec
  | { kind: "plate"; surface: PlateSurface }
  | { kind: "hotend"; diameterMm: number | null; material: NozzleMaterial | null; highFlow?: boolean };

const LINE = "var(--line-strong)";
const RAISED = "var(--raised)";
const SUNKEN = "var(--sunken)";
const FG = "var(--fg)";
const MUTED = "var(--fg-muted)";

const SURFACE_FILL: Record<PlateSurface, string> = {
  textured_pei: "#B8893F",
  dual_texture_pei: "#B8893F",
  textured_smooth_pei: "#B8893F",
  smooth_pei: "#C9A057",
  cool_plate: "#C7CDD3",
  supertack: "#D7DCE0",
  cryogrip: "#2F5C9E",
  engineering: "#4A4E55",
  pex: "#B06B2A",
  carbon_fiber: "#2C2D31",
  other: "#A1A1AA",
};

function dots(x0: number, y0: number, w: number, h: number, step: number, r: number, fill: string) {
  const out = [];
  for (let y = y0 + step / 2; y < y0 + h; y += step) {
    for (let x = x0 + step / 2; x < x0 + w; x += step) out.push(<circle key={`${x}-${y}`} cx={Math.round(x * 10) / 10} cy={Math.round(y * 10) / 10} r={r} fill={fill} />);
  }
  return out;
}

function sheen(x: number, y: number, w: number, h: number) {
  return <polygon points={`${x + w * 0.18},${y} ${x + w * 0.42},${y} ${x + w * 0.22},${y + h} ${x - w * 0.02},${y + h}`} fill="rgba(255,255,255,0.28)" />;
}

function PlateDrawing({ surface }: { surface: PlateSurface }) {
  const x = 6;
  const y = 14;
  const w = 52;
  const h = 40;
  const fill = SURFACE_FILL[surface];
  const half = w / 2;
  const texture = (() => {
    switch (surface) {
      case "textured_pei":
        return dots(x, y, w, h, 4.4, 0.75, "rgba(0,0,0,0.22)");
      case "dual_texture_pei":
        return [...dots(x, y, half, h, 4.4, 0.75, "rgba(0,0,0,0.22)"), ...dots(x + half, y, half, h, 2.8, 0.45, "rgba(0,0,0,0.2)")];
      case "textured_smooth_pei":
        return [...dots(x, y, half, h, 4.4, 0.75, "rgba(0,0,0,0.22)"), sheen(x + half + 4, y, half - 4, h)];
      case "cryogrip":
        return dots(x, y, w, h, 3, 0.5, "rgba(255,255,255,0.28)");
      case "carbon_fiber": {
        const lines = [];
        for (let i = -h; i < w; i += 4) {
          lines.push(<line key={`a${i}`} x1={x + i} y1={y + h} x2={x + i + h} y2={y} stroke="rgba(255,255,255,0.1)" strokeWidth={1} />);
          lines.push(<line key={`b${i}`} x1={x + i} y1={y} x2={x + i + h} y2={y + h} stroke="rgba(255,255,255,0.07)" strokeWidth={1} />);
        }
        return lines;
      }
      case "engineering":
        return null;
      case "other":
        return null;
      default:
        return sheen(x, y, w, h);
    }
  })();
  return (
    <>
      {/* Front tab, as on magnetic spring-steel plates. */}
      <rect x={26} y={9} width={12} height={7} rx={2} fill={RAISED} stroke={LINE} strokeWidth={1} />
      <rect x={x - 1.5} y={y - 1.5} width={w + 3} height={h + 3} rx={4} fill={RAISED} stroke={LINE} strokeWidth={1.2} />
      <svg x={x} y={y} width={w} height={h} viewBox={`${x} ${y} ${w} ${h}`} overflow="hidden">
        <rect x={x} y={y} width={w} height={h} rx={2.5} fill={fill} data-part="surface" data-surface={surface} />
        {texture}
      </svg>
      {surface === "dual_texture_pei" || surface === "textured_smooth_pei" ? (
        <line x1={x + half} y1={y} x2={x + half} y2={y + h} stroke="rgba(0,0,0,0.25)" strokeWidth={0.6} strokeDasharray="1.5 1.5" />
      ) : null}
      {surface === "other" ? (
        <text x={32} y={39} textAnchor="middle" fontSize={13} fontWeight={700} fill="#ffffff" fontFamily="system-ui, sans-serif">
          ?
        </text>
      ) : null}
    </>
  );
}

const NOZZLE_FILL: Record<NozzleMaterial | "unknown", string> = {
  stainless_steel: "#C3C7CE",
  hardened_steel: "#3B3D43",
  other: "#8A8F98",
  unknown: "#A1A1AA",
};

function HotendDrawing({ diameterMm, material, highFlow }: { diameterMm: number | null; material: NozzleMaterial | null; highFlow?: boolean }) {
  const nozzle = NOZZLE_FILL[material ?? "unknown"];
  const label = diameterMm !== null ? `${Math.round(diameterMm * 10) / 10}` : "?";
  const tip = highFlow ? 49 : 45;
  return (
    <>
      {/* Heat sink fins. */}
      <rect x={20} y={4} width={24} height={16} rx={2} fill={RAISED} stroke={LINE} strokeWidth={1} />
      {[8, 12, 16].map((fy) => (
        <line key={fy} x1={22} y1={fy} x2={42} y2={fy} stroke={LINE} strokeWidth={0.8} />
      ))}
      {/* Heat break and heater block. */}
      <rect x={29} y={20} width={6} height={5} fill={SUNKEN} stroke={LINE} strokeWidth={0.8} />
      <rect x={21} y={25} width={22} height={11} rx={2} fill={SUNKEN} stroke={LINE} strokeWidth={1} />
      {/* Nozzle. */}
      <path d={`M26 36 L38 36 L38 ${highFlow ? 41 : 39} L34 ${tip} L30 ${tip} L26 ${highFlow ? 41 : 39} Z`} fill={nozzle} stroke={LINE} strokeWidth={0.8} data-part="nozzle" data-material={material ?? "unknown"} />
      <text x={32} y={60} textAnchor="middle" fontSize={10} fontWeight={700} fill={FG} fontFamily="system-ui, sans-serif" data-part="diameter">
        {label}
        {diameterMm !== null ? <tspan fontSize={7} fontWeight={500}> mm</tspan> : null}
      </text>
      {highFlow ? (
        <text x={46} y={33} fontSize={6.5} fontWeight={700} fill={MUTED} fontFamily="system-ui, sans-serif">
          HF
        </text>
      ) : null}
    </>
  );
}

/** How large a spool stands in a picture box: nearly as high as the box. */
export const PICTURE_ZOOM = 3.95;

/** The drawing as an inline SVG, scaled to its box. */
export function Drawing({ spec, label, className }: { spec: DrawingSpec; label?: string; className?: string }) {
  if (spec.kind === "filament") return <Sketch scene={filamentScene(spec, { zoom: PICTURE_ZOOM })} label={label} className={className} />;
  return (
    <svg
      viewBox="0 0 64 64"
      className={className}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-drawing={spec.kind}
      xmlns="http://www.w3.org/2000/svg"
    >
      {spec.kind === "plate" ? (
        <PlateDrawing surface={spec.surface} />
      ) : (
        <HotendDrawing diameterMm={spec.diameterMm} material={spec.material} highFlow={spec.highFlow} />
      )}
    </svg>
  );
}
