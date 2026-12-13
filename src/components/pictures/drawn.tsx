/**
 * Drawn fallback pictures, generated in code (no image files): shown when an item has neither
 * The owner's own photo nor an official one (the owner, 2026-12-12).
 *
 * - Filament: a spool seen from the front-left, the filament in the product's real hex with soft
 *   light and shadow (several hexes: equal bands; no hex: neutral with a "?"). A refill has no
 *   flanges and shows its coil face.
 * - Build plate: the plate with its surface (textured: dots, smooth: a plain sheen, SuperTack /
 *   cool: pale, CryoGrip: blue, engineering: dark matte, PEX, carbon fiber weave; other: "?").
 * - Hotend: heat sink, heater block and nozzle; hardened steel is drawn darker than stainless; the
 *   diameter is printed under it; high flow gets a longer nozzle and "HF".
 *
 * Neutral parts use the theme's CSS variables, so drawings work in light and dark mode. Plain
 * server-safe components (no hooks, no ids), so a list of 500 rows can render them cheaply.
 * Decorative by default: the caller passes a label (role="img") where the picture stands alone.
 */
import type { NozzleMaterial } from "@/db/schema/accessories";
import type { PlateSurface } from "@/db/schema/pictures";
import { normalizeHex } from "@/components/swatch";

export type DrawingSpec =
  | { kind: "filament"; hexes: readonly string[]; format: "spool" | "refill" | "bulk" }
  | { kind: "plate"; surface: PlateSurface }
  | { kind: "hotend"; diameterMm: number | null; material: NozzleMaterial | null; highFlow?: boolean };

const LINE = "var(--line-strong)";
const RAISED = "var(--raised)";
const SUNKEN = "var(--sunken)";
const FG = "var(--fg)";
const MUTED = "var(--fg-muted)";

const r1 = (n: number) => Math.round(n * 100) / 100;

/**
 * The filament: a spool seen from the front-left, its flanges as upright ellipses and the wound
 * filament as a cylinder between them, in the product's real hex. Light from above: a soft
 * highlight band on top and a shadow band underneath (white / black at low opacity over the real
 * color, so the hex itself stays visible in the middle). Several hexes: equal bands along the
 * spool. A refill (no flanges) shows its coil face with the core hole instead.
 */
function FilamentDrawing({ hexes, format, compact }: { hexes: readonly string[]; format: "spool" | "refill" | "bulk"; compact?: boolean }) {
  const colors = hexes.map(normalizeHex).filter((h): h is string => h !== null);
  const refill = format === "refill";
  const known = colors.length > 0;
  const paint = known ? colors : ["var(--swatch-unknown-b)"];
  // Cylinder between x0 (front) and x1 (back), radius 19 around y 32; its back end is an
  // elliptical arc (the end facing away), the front end sits behind the front flange / coil face.
  const x0 = refill ? 17 : 18;
  const x1 = refill ? 45 : 46;
  const top = 13;
  const bottom = 51;
  const capRx = refill ? 7 : 6.5;
  const bodyPath = `M${x0} ${top}H${x1}A${capRx} ${(bottom - top) / 2} 0 0 1 ${x1} ${bottom}H${x0}Z`;
  const step = (x1 - x0) / paint.length;
  return (
    <>
      {refill ? null : (
        // Back flange: behind the filament, only its rim shows.
        <ellipse cx={x1} cy={32} rx={8} ry={27} fill={SUNKEN} stroke={LINE} strokeWidth={1} data-part="flange-back" />
      )}
      {paint.map((c, i) => {
        const a = r1(x0 + i * step);
        const last = i === paint.length - 1;
        const d = last ? `M${a} ${top}H${x1}A${capRx} ${(bottom - top) / 2} 0 0 1 ${x1} ${bottom}H${a}Z` : `M${a} ${top}H${r1(a + step)}V${bottom}H${a}Z`;
        return <path key={i} d={d} fill={c} data-part="filament" data-hex={known ? c : "unknown"} />;
      })}
      {/* Light from above: highlight band, shadow band (neutral over the real color). */}
      <rect x={x0} y={top + 2.5} width={x1 - x0} height={5} fill="rgba(255,255,255,0.3)" />
      <rect x={x0} y={bottom - 8} width={x1 - x0} height={8} fill="rgba(0,0,0,0.2)" />
      {compact
        ? null
        : [20.5, 26, 31.5, 37, 42.5].map((y) => <line key={y} x1={x0} y1={y} x2={x1 + 4} y2={y} stroke="rgba(0,0,0,0.12)" strokeWidth={0.6} />)}
      <path d={bodyPath} fill="none" stroke={LINE} strokeWidth={0.8} />
      {refill ? (
        <>
          {/* The coil's front face: filament rings around the empty core. */}
          <ellipse cx={x0} cy={32} rx={capRx} ry={19} fill={paint[0]} stroke={LINE} strokeWidth={0.8} data-part="face" />
          <ellipse cx={x0} cy={32} rx={capRx} ry={19} fill="rgba(255,255,255,0.14)" />
          {compact ? null : <ellipse cx={x0} cy={32} rx={capRx * 0.72} ry={13.7} fill="none" stroke="rgba(0,0,0,0.16)" strokeWidth={0.6} />}
          <ellipse cx={x0} cy={32} rx={capRx * 0.45} ry={8.5} fill={SUNKEN} stroke={LINE} strokeWidth={0.8} strokeDasharray="2 1.4" />
        </>
      ) : (
        <>
          {/* Front flange with its rim and hub. */}
          <ellipse cx={x0} cy={32} rx={8} ry={27} fill={RAISED} stroke={LINE} strokeWidth={1.2} data-part="flange" />
          {compact ? null : <ellipse cx={x0} cy={32} rx={6.4} ry={22.5} fill="none" stroke={LINE} strokeWidth={0.5} opacity={0.6} />}
          <ellipse cx={x0} cy={32} rx={3.2} ry={9} fill={SUNKEN} stroke={LINE} strokeWidth={0.8} />
          <ellipse cx={x0 - 0.4} cy={32} rx={1.2} ry={3.6} fill={LINE} />
        </>
      )}
      {known ? null : (
        <text x={r1((x0 + x1) / 2 + 3)} y={36.5} textAnchor="middle" fontSize={12} fontWeight={700} fill={FG} fontFamily="system-ui, sans-serif">
          ?
        </text>
      )}
    </>
  );
}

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

/** The drawing as an inline SVG (64 x 64 view box, scaled to its box). */
export function Drawing({
  spec,
  label,
  className,
  compact,
}: {
  spec: DrawingSpec;
  label?: string;
  className?: string;
  /** Thumbnail sizes: drop hairline detail that can't be seen (lighter markup in long lists). */
  compact?: boolean;
}) {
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
      {spec.kind === "filament" ? (
        <FilamentDrawing hexes={spec.hexes} format={spec.format} compact={compact} />
      ) : spec.kind === "plate" ? (
        <PlateDrawing surface={spec.surface} />
      ) : (
        <HotendDrawing diameterMm={spec.diameterMm} material={spec.material} highFlow={spec.highFlow} />
      )}
    </svg>
  );
}
