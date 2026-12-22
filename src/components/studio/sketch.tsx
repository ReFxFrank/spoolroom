/**
 * The studio's scenes as drawings: what the server sends, and all there is without JavaScript, on
 * devices without 3D, on paper and in tests. Drawn with the 3D's own camera and measurements
 * (outline.ts), so when the 3D picture fades in over one, nothing moves.
 *
 * Server-safe, no hooks. A spool's flanges are on the page once (StudioSprite, in the app shell)
 * and each spool only refers to them, which keeps a list of 500 spools light.
 */
import { cn } from "@/lib/utils";
import { PART, SLOT, STILL_CLOCK, STRAND, printRig } from "./rig";
import { AMS_OUT, CORE, HALF_WIDTH, PRINT_POSE, SPOOL_POSE, AMS_POSE, FRONT, shownColor, spoolCamera, windRadius, type AmsScene, type Finish, type PrintScene, type Scene } from "./scene";
import { BORE, INNER, chords, disc, eyeOf, hull, line, nearEnd, pt, rounded, scaleAt, spot, tube, windows, type Eye, type Place } from "./outline";

const HOME: Place = { yaw: SPOOL_POSE.yaw, pos: [0, 0, 0] };
const HOME_EYE = eyeOf(spoolCamera(SPOOL_POSE));

/* --------------------------------------------------------------- spools */

function Flange({ eye, place, side, spin }: { eye: Eye; place: Place; side: "far" | "near"; spin: number }) {
  const end = nearEnd(eye, place);
  const inner = INNER * end;
  const outer = HALF_WIDTH * end;
  const holes = (x: number) => windows(eye, x, spin, place) + disc(eye, x, BORE, place);
  return side === "far" ? (
    <>
      <path fill="var(--spool-edge)" fillRule="evenodd" d={tube(eye, -outer, -inner, 1, place) + holes(-outer)} />
      <path fill="var(--spool-inner)" fillRule="evenodd" d={disc(eye, -inner, 1, place) + holes(-inner)} />
    </>
  ) : (
    <>
      <path fill="var(--spool-hub)" d={disc(eye, inner, CORE + 0.01, place)} />
      <path fill="var(--spool-inner)" fillRule="evenodd" d={disc(eye, inner, 1, place) + holes(inner)} />
      <path fill="var(--spool-edge)" fillRule="evenodd" d={tube(eye, inner, outer, 1, place) + disc(eye, outer, 1, place)} />
      <path fill="url(#st-face)" fillRule="evenodd" d={disc(eye, outer, 1, place) + holes(outer)} />
    </>
  );
}

/** A winding's outlines: its colors from the far end to the near one, all of it, and its near face. */
function winding(eye: Eye, place: Place, fill: number, colors: number) {
  const end = nearEnd(eye, place);
  const r = windRadius(fill);
  const width = (2 * INNER) / colors;
  const bands = Array.from({ length: colors }, (_, i) => ({ i, d: tube(eye, -INNER + i * width, -INNER + (i + 1) * width, r, place) }));
  if (end < 0) bands.reverse();
  return { bands, all: colors > 1 ? tube(eye, -INNER, INNER, r, place) : bands[0].d, face: disc(eye, INNER * end, r, place) };
}

/** The spool on a shelf is drawn hundreds of times a page, in a hundred sizes at most. */
const known = new Map<number, ReturnType<typeof winding>>();
function shelfWinding(fill: number, colors: number) {
  const percent = Math.round(fill * 100);
  const key = percent * 10 + colors;
  let w = known.get(key);
  if (!w) known.set(key, (w = winding(HOME_EYE, HOME, percent / 100, colors)));
  return w;
}

function Winding({ shape, hexes, finish }: { shape: ReturnType<typeof winding>; hexes: readonly string[]; finish: Finish }) {
  const paint = (i: number, part: "side" | "face") => (hexes.length > 0 ? shownColor(hexes[i], part) : `url(#st-unknown)`);
  return (
    <>
      {shape.bands.map(({ i, d }) => (
        <path key={i} d={d} fill={paint(i, "side")} data-part="filament" data-hex={hexes[i] ?? "unknown"} />
      ))}
      <path d={shape.all} fill={finish === "silk" ? "url(#st-silk)" : "url(#st-light)"} />
      <path d={shape.face} fill={paint(shape.bands[shape.bands.length - 1].i, "face")} data-part="face" />
    </>
  );
}

const clean = (hexes: readonly string[]) => hexes.filter((h) => /^#[0-9a-f]{6}/i.test(h)).map((h) => h.slice(0, 7).toUpperCase());

function SpoolSketch({ hexes, fill, finish = "basic", bare }: { hexes: readonly string[]; fill: number; finish?: Finish; bare?: boolean }) {
  const colors = clean(hexes);
  const shape = shelfWinding(fill, Math.max(1, colors.length));
  return (
    <>
      <use href={bare ? "#st-floor" : "#st-far"} />
      {fill > 0.004 ? <Winding shape={shape} hexes={colors} finish={finish} /> : <path d={shape.all} fill="var(--spool-hub)" data-part="core" />}
      {bare ? <path d={disc(HOME_EYE, INNER * nearEnd(HOME_EYE, HOME), CORE, HOME)} fill="var(--spool-hub)" data-part="core" /> : <use href="#st-near" data-part="flange" />}
    </>
  );
}

/* --------------------------------------------------------------- prints */

function PrintSketch({ scene }: { scene: PrintScene }) {
  const pose = { ...PRINT_POSE, ...Object.fromEntries(Object.entries({ zoom: scene.zoom, ty: scene.ty, shift: scene.shift }).filter(([, v]) => v !== undefined)) };
  const rig = printRig({ fill: scene.fill, pct: scene.pct, run: scene.run ?? 1, ...pose }, STILL_CLOCK);
  const eye = eyeOf(rig.camera);
  const place: Place = { yaw: rig.yaw, pos: rig.pos };
  const colors = clean(scene.hexes);
  const color = colors.length > 0 ? shownColor(colors[0], "print") : "var(--spool-unknown)";
  const at = (x: number, y: number, z: number) => spot(eye, [x, y, z]);

  // The bed and the part share a turn; corners of the bed in its own axes.
  const c = Math.cos(PART.turn);
  const s = Math.sin(PART.turn);
  const own = (x: number, y: number, z: number) => at(PART.x + c * x - s * z, y, PART.z + s * x + c * z);
  const bed = 0.96;
  const plate = [own(-bed, -0.004, -bed), own(bed, -0.004, -bed), own(bed, -0.004, bed), own(-bed, -0.004, bed)];
  const under = [own(-bed, -0.06, bed), own(bed, -0.06, bed), own(bed, -0.06, -bed)];
  const shape = rounded(PART.half, PART.half, PART.corner);
  const ring = (y: number) => shape.map(([x, z]) => own(x, y, z));
  const low = ring(0);
  const top = ring(rig.height);
  // The side that is turned away from the light, and its layers: a few lines around the front.
  const right = hull([...shape.keys()].filter((i) => i < 6 || i > 17).flatMap((i) => [low[i], top[i]]));
  const across = low.map((p) => p[0]);
  const [a, b] = [across.indexOf(Math.min(...across)), across.indexOf(Math.max(...across))];
  const way = (from: number, to: number) => Array.from({ length: ((to - from + low.length) % low.length) + 1 }, (_, i) => (from + i) % low.length);
  const front = [way(a, b), way(b, a)].sort((p, q) => low[q[q.length >> 1]][1] - low[p[p.length >> 1]][1])[0];
  const layers = Math.floor(rig.height / 0.11);
  const seams = Array.from({ length: layers }, (_, k) => {
    const at = ring((rig.height * (k + 1)) / (layers + 1));
    return `M${front.map((i) => pt(at[i])).join("L")}`;
  });
  const infill = [Math.PI / 4, -Math.PI / 4].flatMap((angle) => chords(shape, angle, 0.21).map((ends) => `M${ends.map(([x, z]) => pt(own(x, rig.height, z))).join("L")}`));

  const [nx, ny, nz] = rig.nozzle;
  const tip = at(nx, ny, nz);
  const u = scaleAt(eye, rig.nozzle);
  const block = (x: number, y: number, w: number, h: number, fill: string, r = 0.02) => (
    <rect x={(tip[0] + (x - w / 2) * u).toFixed(1)} y={(tip[1] - (y + h / 2) * u).toFixed(1)} width={(w * u).toFixed(1)} height={(h * u).toFixed(1)} rx={(r * u).toFixed(1)} fill={fill} />
  );
  const bend = rig.bend.map((p) => spot(eye, p));
  const shadow = (x: number, z: number, w: number, d: number) => {
    const [cx, cy] = at(x, -0.06, z);
    const k = scaleAt(eye, [x, -0.06, z]);
    return <ellipse cx={cx.toFixed(1)} cy={cy.toFixed(1)} rx={(w * k).toFixed(1)} ry={(d * k).toFixed(1)} fill="url(#st-shadow)" />;
  };
  return (
    <>
      {shadow(PART.x + 0.1, PART.z - 0.1, 1.75, 0.42)}
      {shadow(rig.pos[0], rig.pos[2], 1.3, 0.3)}
      <path d={line(hull([...plate, ...under]))} fill="var(--spool-bed-edge)" />
      <path d={line(plate)} fill="var(--spool-bed)" />
      <Flange eye={eye} place={place} side="far" spin={rig.spin[0]} />
      {scene.fill > 0.004 ? (
        <Winding shape={winding(eye, place, scene.fill, Math.max(1, colors.length))} hexes={colors} finish={scene.finish ?? "basic"} />
      ) : (
        <path d={winding(eye, place, 0, 1).all} fill="var(--spool-hub)" />
      )}
      <Flange eye={eye} place={place} side="near" spin={rig.spin[0]} />
      <g data-part="part">
        <path d={line(hull([...low, ...top]))} fill={color} />
        <path d={line(right)} fill="#000" opacity={0.16} />
        <path d={seams.join("")} fill="none" stroke="#000" strokeOpacity={0.16} strokeWidth={0.35} />
        <path d={line(top)} fill={color} />
        <path d={line(top)} fill="#000" opacity={0.42} />
        <path d={line(top) + infill.join("")} fill="none" stroke={color} strokeWidth={(0.032 * u).toFixed(1)} strokeLinejoin="round" />
      </g>
      {(scene.run ?? 1) > 0 ? <ellipse cx={tip[0].toFixed(1)} cy={tip[1].toFixed(1)} rx={(0.3 * u).toFixed(1)} ry={(0.12 * u).toFixed(1)} fill="url(#st-heat)" /> : null}
      <path d={line([tip, [tip[0] + 0.115 * u, tip[1] - 0.15 * u], [tip[0] + 0.115 * u, tip[1] - 0.24 * u], [tip[0] - 0.115 * u, tip[1] - 0.24 * u], [tip[0] - 0.115 * u, tip[1] - 0.15 * u]])} fill="#A2834E" />
      {block(0, 0.83, 0.18, 0.62, "var(--spool-metal-dark)")}
      {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
        <g key={i}>{block(0, 0.54 + i * 0.082, 0.41, 0.046, "var(--spool-metal)")}</g>
      ))}
      {block(0.05, 0.325, 0.44, 0.19, "var(--spool-metal-dark)")}
      <path d={`M${pt(bend[0])}C${bend.slice(1).map(pt).join(" ")}`} fill="none" stroke={color} strokeWidth={(2 * STRAND * u).toFixed(1)} strokeLinecap="round" />
    </>
  );
}

/* ------------------------------------------------------------------ AMS */

const TRAY = { y: -0.8, w: 1.78, h: 0.38, d: 1.14, r: 0.15, wall: 0.08 } as const;

function AmsSketch({ scene }: { scene: AmsScene }) {
  const eye = eyeOf({ cam: [FRONT, scene.pitch ?? AMS_POSE.pitch, AMS_POSE.dist, scene.zoom ?? AMS_POSE.zoom], tgt: [0, scene.ty ?? AMS_POSE.ty, 0] });
  const lid = TRAY.y + TRAY.h;
  const flat = (w: number, d: number, r: number, y: number) => rounded(w, d, r).map(([x, z]) => spot(eye, [x, y, z]));
  const front = rounded(TRAY.w, TRAY.h, TRAY.r).map(([x, y]) => spot(eye, [x, TRAY.y + y, TRAY.d]));
  const rim = flat(TRAY.w, TRAY.d, TRAY.r, lid);
  const [sx, sy] = spot(eye, [0, TRAY.y - TRAY.h, 0]);
  const k = scaleAt(eye, [0, TRAY.y, 0]);
  const strip = [spot(eye, [-TRAY.w + 0.1, lid, TRAY.d - TRAY.wall]), spot(eye, [TRAY.w - 0.1, lid, TRAY.d - TRAY.wall]), spot(eye, [TRAY.w - 0.06, lid, TRAY.d]), spot(eye, [-TRAY.w + 0.06, lid, TRAY.d])];
  return (
    <>
      <ellipse cx={sx.toFixed(1)} cy={(sy + 0.18 * k).toFixed(1)} rx={(2.05 * k).toFixed(1)} ry={(0.46 * k).toFixed(1)} fill="url(#st-shadow)" />
      <path d={line(hull([...front, ...rim]))} fill="var(--spool-tray-top)" />
      <path d={line(flat(TRAY.w - TRAY.wall, TRAY.d - TRAY.wall, 0.09, lid))} fill="var(--spool-tray-dark)" />
      {[0, 1, 2, 3].map((i) => {
        const slot = scene.slots[i];
        if (!slot) return null;
        const place: Place = { yaw: 0, pos: [(i - 1.5) * SLOT, Math.min(slot.lift ?? 0, AMS_OUT), 0] };
        const colors = clean(slot.hexes);
        return (
          <g key={i}>
            <Flange eye={eye} place={place} side="far" spin={i * 0.7} />
            {slot.fill > 0.004 ? (
              <Winding shape={winding(eye, place, slot.fill, Math.max(1, colors.length))} hexes={colors} finish={slot.finish ?? "basic"} />
            ) : (
              <path d={winding(eye, place, 0, 1).all} fill="var(--spool-hub)" />
            )}
            <Flange eye={eye} place={place} side="near" spin={i * 0.7} />
          </g>
        );
      })}
      <path d={line(strip)} fill="var(--spool-tray-top)" />
      <path d={line(front)} fill="var(--spool-tray)" />
      {[0, 1, 2, 3].map((i) => {
        const slot = scene.slots[i];
        const [x, y] = spot(eye, [(i - 1.5) * SLOT, -0.95, TRAY.d]);
        return <circle key={i} cx={x.toFixed(1)} cy={y.toFixed(1)} r={(0.034 * k).toFixed(2)} fill={slot?.active ? "#fff" : "var(--spool-lamp)"} opacity={slot ? 1 : 0.4} />;
      })}
    </>
  );
}

/* ------------------------------------------------------------- pictures */

/** The shared parts, once per page. Not display: none, or nothing could refer to them. */
export function StudioSprite() {
  const [x, y] = spot(HOME_EYE, [0, -1.02, 0]);
  return (
    <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="st-face" x1="0" y1="0" x2="0.58" y2="1.2">
          <stop offset="0" stopColor="var(--spool-face-lit)" />
          <stop offset="1" stopColor="var(--spool-face)" />
        </linearGradient>
        <linearGradient id="st-light" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0.28" stopOpacity="0" />
          <stop offset="0.5" stopOpacity="0.1" />
          <stop offset="0.75" stopOpacity="0.22" />
          <stop offset="0.92" stopOpacity="0.31" />
          <stop offset="1" stopOpacity="0.29" />
        </linearGradient>
        <linearGradient id="st-silk" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0.12" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.27" stopColor="#fff" stopOpacity="0.26" />
          <stop offset="0.4" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.4" stopOpacity="0.05" />
          <stop offset="0.75" stopOpacity="0.25" />
          <stop offset="0.9" stopOpacity="0.28" />
          <stop offset="1" stopOpacity="0.21" />
        </linearGradient>
        <radialGradient id="st-shadow">
          <stop offset="0" stopColor="#000" stopOpacity="var(--spool-shadow)" />
          <stop offset="0.45" stopColor="#000" stopOpacity="calc(var(--spool-shadow) * 0.65)" />
          <stop offset="0.75" stopColor="#000" stopOpacity="calc(var(--spool-shadow) * 0.2)" />
          <stop offset="1" stopColor="#000" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="st-heat">
          <stop offset="0" stopColor="#FFB36B" stopOpacity="0.95" />
          <stop offset="0.5" stopColor="#FF7A2E" stopOpacity="0.5" />
          <stop offset="1" stopColor="#FF7A2E" stopOpacity="0" />
        </radialGradient>
        <pattern id="st-unknown" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
          <rect width="7" height="7" fill="#B4B7B7" />
          <rect width="3.5" height="7" fill="#7D8181" />
        </pattern>
        <ellipse id="st-floor" cx={(x - 2).toFixed(1)} cy={(y - 1.5).toFixed(1)} rx="42" ry="12.5" fill="url(#st-shadow)" />
        <g id="st-far">
          <use href="#st-floor" />
          <Flange eye={HOME_EYE} place={HOME} side="far" spin={0} />
        </g>
        <g id="st-near">
          <Flange eye={HOME_EYE} place={HOME} side="near" spin={0} />
        </g>
      </defs>
    </svg>
  );
}

/**
 * A scene as a drawing that fills its box. Like the 3D, its size follows the box's height: the view
 * box is narrow on purpose, and what is wider than it shows, too.
 */
export function Sketch({ scene, label, className }: { scene: Scene; label?: string; className?: string }) {
  // Prints and AMS units are drawn at their own zoom, spools at one zoom for all.
  const high = scene.kind === "spool" || scene.kind === "box" ? (100 * SPOOL_POSE.zoom) / ((scene.kind === "spool" && scene.zoom) || SPOOL_POSE.zoom) : 100;
  const short = Math.round(high * 10) / 10;
  return (
    <svg
      viewBox={`${-short / 20} ${-short / 2} ${short / 10} ${short}`}
      className={cn("block size-full overflow-visible", className)}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-drawing={scene.kind === "ams" || scene.kind === "print" ? scene.kind : "filament"}
    >
      {scene.kind === "ams" ? (
        <AmsSketch scene={scene} />
      ) : scene.kind === "print" ? (
        <PrintSketch scene={scene} />
      ) : (
        <SpoolSketch hexes={scene.hexes} fill={scene.fill ?? 1} finish={scene.finish} bare={scene.bare} />
      )}
    </svg>
  );
}
