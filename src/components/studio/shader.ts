/**
 * The 3D studio's shader: spools described as distances and drawn by marching a ray per pixel, so
 * there are no models to load and every edge is smooth at any size. One source, four builds
 * (a spool, a print, an AMS, a carton): what a scene doesn't show isn't compiled in.
 *
 * Units as in scene.ts: a flange has radius 1. Materials are numbers: 1 flange, 2 filament, 3 core,
 * 4 the part, 5 bed, 6 nozzle, 7 heater, 8 metal, 9 case or carton; plus 10 per spool.
 */
import { CORE, DYES, FLANGE, FULL, HALF_WIDTH } from "./scene";
import { SLOT, STRAND_POINTS } from "./rig";

export type Build = "spool" | "print" | "ams" | "box";

export const VERTEX = `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0., 1.); }`;

const float = (n: number) => n.toFixed(4);

const BODY = `precision highp float;
out vec4 outc;
uniform vec2 uRes; uniform vec4 uCam; uniform vec3 uTgt; uniform float uGround;
uniform vec4 uSp[SPOOLS]; /* wound 0..1 (-1: no spool), spin, finish, lift */
uniform vec3 uDye[SPOOLS * DYES]; uniform float uTones[SPOOLS]; /* each spool's colors, and how many (0: not known) */
uniform vec3 uFl; uniform vec3 uPl; uniform vec3 uBa; uniform vec3 uBb; uniform vec3 uPos; uniform float uYaw; uniform float uBare; uniform float uFade;
#if PRINT
uniform vec4 uBlk; uniform vec4 uNoz; uniform float uHeat; uniform vec3 uStr[STRN]; uniform vec4 uSb; uniform float uSr;
#endif
#if AMS
uniform vec4 uLamp;
#endif
#if BOX
uniform float uOpen; uniform float uHasTex; uniform sampler2D uTex;
#endif
/* Always 0. Loops start at it, so a driver can't unroll them: that would take seconds to compile. */
uniform int uZ;
const vec3 KEYL = vec3(-.396, .754, .523);

/* 1 below a, 0 above b. smoothstep itself is undefined with its edges the other way round. */
float below(float a, float b, float x) { return 1. - smoothstep(a, b, x); }
/* How much a surface is seen from the side. */
float rim(vec3 rd, vec3 n) { return pow(clamp(1. + dot(rd, n), 0., 1.), 5.); }

float wind(float f) { return sqrt(mix(RC * RC, RF * RF, clamp(f, 0., 1.))); }
float smax(float a, float b, float k) { float h = max(k - abs(a - b), 0.) / k; return max(a, b) + h * h * k * .25; }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float rr(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
float rbox(vec3 p, vec3 b, float r) { vec3 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r; }

/* Three curved windows in each flange. */
float slot(vec2 q, float s) {
  float r = length(q); float a = atan(q.y, q.x) + s; const float S = 2.0943951; a = mod(a + S * .5, S) - S * .5; const float H = .62;
  vec2 c = vec2(cos(H), sin(H)) * .675; vec2 P = vec2(cos(a), abs(sin(a))) * r; return abs(a) < H ? abs(r - .675) - .15 : length(P - c) - .15;
}
float flange(vec3 p, float s) {
  float r = length(p.yz); vec2 d = vec2(r - 1. + .012, abs(p.x) - T + .012);
  float f = min(max(d.x, d.y), 0.) + length(max(d, 0.)) - .012; f = min(f, length(vec2(r - .968, p.x)) - T * 1.32);
  f = smax(f, -slot(p.yz, s), .03); return smax(f, .27 - r, .03);
}
vec2 spool(vec3 p, vec4 s) {
  float r = length(p.yz); float ax = abs(p.x); float b = max(r - 1.02, ax - W - .02); if (b > .35) return vec2(b, 1.);
  vec2 o = vec2(uBare > .5 ? 1e3 : flange(vec3(ax - (W - T), p.yz), s.y), 1.);
  /* An empty spool shows its bare core. */
  if (s.x > .004) { float dw = max(max(r - wind(s.x), RC - .012 - r), ax - (W - 2. * T)); if (dw < o.x) o = vec2(dw, 2.); }
  float dc = max(max(r - RC + .004, mix(.29, .40, uBare) - r), ax - (W - T)); if (dc < o.x) o = vec2(dc, 3.);
  return o;
}
#if PRINT
/* The part: walls and grid infill up to the current layer. */
float part(vec3 p, float h) {
  float o = rr(p.xz, vec2(.62), .2); float d = max(o, max(-p.y, p.y - h)); if (d > .12) return d;
  vec2 g = rot(.7853982) * p.xz; const float S = .21; vec2 m = abs(fract(g / S) - .5) * S;
  float cav = max(o + .05, .0115 - min(m.x, m.y)); cav = max(cav, .05 - p.y); return max(d, -cav);
}
vec2 hotend(vec3 p) {
  float r = length(p.xz); float cone = max(max(r - mix(.036, .115, clamp(p.y / .15, 0., 1.)), -p.y), p.y - .15) * .86;
  float hexa = max(r - .125, abs(p.y - .19) - .045); vec2 o = vec2(min(cone, hexa), 6.);
  float blk = rbox(p - vec3(.05, .325, 0.), vec3(.22, .095, .15), .025); if (blk < o.x) o = vec2(blk, 7.);
  float brk = max(r - .05, abs(p.y - .47) - .06); float cell = .082; float id = clamp(floor((clamp(p.y, .52, 1.13) - .52) / cell + .5), 0., 7.);
  float fin = max(r - .205, abs(p.y - (.54 + id * cell)) - .017); float core = max(r - .09, abs(p.y - .83) - .31);
  float a = min(brk, min(fin, core)); if (a < o.x) o = vec2(a, 8.); return o;
}
#endif
#if BOX
/* A filament carton: an open-topped shell, two long flaps and two dust flaps. */
const vec3 CB = vec3(.47, 1.10, 1.08);
float flap(vec2 q, float b, float L, float a) { vec2 d = vec2(-cos(a), sin(a)); return max(max(abs(dot(q, d) - .5 * L) - .5 * L, abs(dot(q, vec2(d.y, -d.x))) - .011), b); }
float carton(vec3 q) {
  float o = rbox(q, CB, .018); float d = max(o, -rbox(q - vec3(0., .122, 0.), CB + vec3(-.022, .1, -.022), .004));
  float e = uOpen * uOpen * (3. - 2. * uOpen);
  d = min(d, flap(vec2(abs(q.x) - CB.x + .011, q.y - CB.y + .011), abs(q.z) - CB.z + .012, CB.x - .014, 2.45 * e));
  return min(d, flap(vec2(abs(q.z) - CB.z + .03, q.y - CB.y + .034), abs(q.x) - CB.x + .03, .42, 2.2 * min(1., uOpen * 1.6)));
}
#endif

vec2 map(vec3 p) {
  vec2 o = vec2(1e3, 0.);
#if AMS
  for (int j = uZ; j < 4; j++) {
    vec4 s = uSp[j];
    if (s.x >= 0.) { float i = float(j); vec2 h = spool(p - vec3((i - 1.5) * ROW, s.w, 0.), s); if (h.x < o.x) o = vec2(h.x, h.y + 10. * i); }
  }
  vec3 t = p - vec3(0., -.80, 0.); float ob = rbox(t, vec3(1.78, .38, 1.14), .15);
  float sh = max(ob, -rbox(t - vec3(0., .2, 0.), vec3(1.70, .48, 1.06), .09)); sh = max(sh, -max(abs(t.y - .10) - .007, -ob - .014));
  vec3 rq = vec3(t.x, t.y + .07, abs(t.z) - .42); float ro = max(length(rq.yz) - .075, abs(rq.x) - 1.70);
  if (sh < o.x) o = vec2(sh, 9.); if (ro < o.x) o = vec2(ro, 8.);
#else
  vec3 q = p - uPos; q.xz = rot(uYaw) * q.xz; o = spool(q, uSp[0]);
#endif
#if BOX
  vec3 w = p - vec3(uPos.x, 0., uPos.z); w.xz = rot(uYaw) * w.xz; float cd = carton(w); if (cd < o.x) o = vec2(cd, 9.);
#endif
#if PRINT
  vec3 b = p - vec3(uBlk.x, 0., uBlk.y); b.xz = rot(uBlk.w) * b.xz; float d = part(b, uBlk.z); if (d < o.x) o = vec2(d, 4.);
  float bed = rbox(b - vec3(0., -.032, 0.), vec3(.96, .028, .96), .02); if (bed < o.x) o = vec2(bed, 5.);
  vec3 n = p - uNoz.xyz; float bb = max(length(n.xz) - .32, max(-n.y - .02, n.y - 1.18));
  if (bb > .2) { if (bb < o.x) o = vec2(bb, 8.); } else { vec2 h = hotend(n); if (h.x < o.x) o = h; }
#endif
  return o;
}

vec3 nrm(vec3 p, float e) {
  vec3 n = vec3(0.);
  for (int i = uZ; i < 4; i++) { vec3 k = 2. * vec3(float(((i + 3) >> 1) & 1), float((i >> 1) & 1), float(i & 1)) - 1.; n += k * map(p + k * e).x; }
  return normalize(n);
}
float ao(vec3 p, vec3 n) {
  float o = 0., w = 1.;
  for (int i = 1 + uZ; i <= 4; i++) { float h = .012 + .026 * float(i * i); o += (h - map(p + n * h).x) * w; w *= .6; }
  return clamp(1. - 1.55 * o, 0., 1.);
}
float shad(vec3 p, float k) {
  float r = 1., t = .04;
  for (int i = uZ; i < 20; i++) { float h = map(p + KEYL * t).x; r = min(r, k * h / t); t += clamp(h, .035, .24); if (r < .01 || t > 3.4) break; }
  return clamp(r, 0., 1.);
}

/* The light booth: a wide softbox overhead, a tall strip on the right, a pale floor. */
vec3 env(vec3 d, float ro) {
  float e = mix(.03, .42, ro); vec3 c = mix(vec3(.26), vec3(.60), smoothstep(-.7, .9, d.y));
  vec3 b = normalize(vec3(-.30, .86, .46)); vec3 u = normalize(cross(b, vec3(0., 0., 1.))); vec3 v = cross(u, b); float a = dot(d, b);
  vec2 q = vec2(dot(d, u), dot(d, v)) / max(a, .001); float s = a > 0. ? below(.66 - e, .66 + e, abs(q.x)) * below(.36 - e, .36 + e, abs(q.y)) : 0.;
  c += 1.75 * s * (1. - .5 * ro);
  vec3 r = normalize(vec3(.94, .20, .30)); a = dot(d, r); vec3 w = normalize(cross(r, vec3(0., 1., 0.)));
  s = a > 0. ? below(.12 - e, .12 + e, abs(dot(d, w) / max(a, .001))) * below(.8 - e, .8 + e, abs(d.y / max(a, .001) - .2)) : 0.;
  return c + 1.1 * s * (1. - .5 * ro);
}
vec3 lit(vec3 n, float o, float sh) {
  float d = max(dot(n, KEYL), 0.); float a = mix(.40, .74, n.y * .5 + .5); float r = max(dot(n, vec3(.90, .18, .396)), 0.);
  return vec3(a * o * .80 + .74 * d * sh + .22 * r * o);
}
vec3 tone(vec3 c) { c = min(c, vec3(4.)); c = mix(c, vec3(1.) - exp(-(c - .72) * 1.6) * .28, step(.72, c)); return pow(clamp(c, 0., 1.), vec3(.4545)); }
vec3 plastic(vec3 n, vec3 rd, vec3 col, float ro, float o, float sh) {
  float fr = rim(rd, n); return col * lit(n, o, sh) + env(reflect(rd, n), ro) * (.04 + .30 * fr) * mix(.3, 1., o);
}
vec3 metal(vec3 n, vec3 rd, vec3 col, float ro, float o) {
  float fr = rim(rd, n); return env(reflect(rd, n), ro) * mix(col, vec3(1.), fr * .6) * mix(.25, 1., o);
}
/* Filament. fin: 0 matte, .5 basic, 1 silk; g: darker between two windings. */
vec3 fila(vec3 nn, vec3 rd, vec3 col, float fin, float o, float sh, float g) {
  float fr = rim(rd, nn); float silk = smoothstep(.55, 1., fin);
  vec3 f = mix(vec3(.03), mix(vec3(.06), col, .8) * .75, silk) + .16 * fr; vec3 s = env(reflect(rd, nn), mix(.85, .22, fin)) * f * mix(.55, 1.25, fin);
  return col * lit(nn, o, sh) * mix(1., .55, silk) * g + s * mix(.25, 1., o) * g;
}
/* Filament with its ridges, the windings of a spool or the layers of a print. u: where between two of them,
   ax: which way they tilt, k: how much of them the picture can show. What it can't show is averaged, so a
   silk shine stays as soft from afar as it is up close. */
vec3 ridged(vec3 n, vec3 ax, float u, float k, vec2 g, vec3 rd, vec3 col, float fin, float o, float sh) {
  vec3 c = vec3(0.);
  if (k > .001) c = k * fila(normalize(n + ax * u), rd, col, fin, o, sh, mix(g.x, g.y, sqrt(max(1. - u * u, 0.))));
  if (k < .999) for (int i = uZ; i < 3; i++) {
    float v = float(i - 1) * .7746; c += (1. - k) * (i == 1 ? .4444 : .2778) * fila(normalize(n + ax * v), rd, col, fin, o, sh, mix(g.x, g.y, sqrt(1. - v * v)));
  }
  return c;
}
/* A winding's color: equal bands in the product's order, as on its swatch. Not known: a hatch, as there. */
vec3 bands(int k, vec3 q, float spin, float foot) {
  int a = k * DYES; float n = uTones[k];
  if (n < .5) { float s = fract(q.x * 5. + (atan(q.z, q.y) + spin) / 6.2831853 * 9.); return mix(uDye[a + 1], uDye[a], smoothstep(-.5, .5, (abs(s - .5) - .25) / (5. * foot + .03))); }
  if (n < 1.5) return uDye[a];
  float u = clamp((q.x + W - 2. * T) / (2. * W - 4. * T), 0., 1.) * n; int i = clamp(int(floor(u + .5)), 1, int(n) - 1);
  return mix(uDye[a + i - 1], uDye[a + i], smoothstep(-.12, .12, u - float(i)));
}
/* Up the part: one color after the other. */
vec3 layers(float y) { float n = max(uTones[0], 1.), x = mod(y, n); return mix(uDye[int(x)], uDye[int(mod(floor(x) + 1., n))], smoothstep(.5, 1., fract(x))); }
vec3 wound(vec3 q, vec3 n, vec3 rd, vec3 col, vec4 s, float foot, float o, float sh, mat2 R) {
  float r = length(q.yz); vec3 ln = n; ln.xz = R * ln.xz; float side = step(.7, abs(ln.x));
  const float P = .0235; float ang = (atan(q.z, q.y) + s.y) / 6.2831853; float u = fract((side > .5 ? r : q.x) / P + ang) * 2. - 1.; float k = below(P * .22, P * .55, foot);
  vec3 ax = side > .5 ? vec3(0., q.yz / max(r, .001)) : vec3(1., 0., 0.); ax.xz = ax.xz * R;
  return ridged(n, ax * .8, u, k, vec2(.55, 1.06), rd, col, s.z, o, sh);
}

/* The shadow on the floor: contact, plus the two lamps' soft ones. */
float soft(vec3 p, vec3 l, float k) {
  float r = 1., t = .05;
  for (int i = uZ; i < 16; i++) { float h = map(p + l * t).x; r = min(r, .5 + .5 * k * h / t); if (r < .001) break; t += clamp(h, .06, .26); if (t > 3.) break; }
  r = max(r, 0.); return r * r * (3. - 2. * r);
}
float floorS(vec3 g) {
  float o = 0., w = 1.;
  for (int i = 1 + uZ; i <= 4; i++) { float h = .015 + .03 * float(i * i); o += max(h - map(g + vec3(0., h, 0.)).x, 0.) * w; w *= .7; }
  vec3 q = g + vec3(0., .012, 0.); float d = 1.;
  for (int i = uZ; i < 2; i++) d -= .5 * soft(q, normalize(i == 0 ? vec3(-.30, 1., .34) : vec3(.34, 1., .05)), 2.2);
  return clamp(.95 * o + .46 * d, 0., 1.);
}

/* foot: the width of a pixel at p. Detail finer than that fades out instead of shimmering (uFade: sooner,
   for a picture that is halved afterwards). */
vec3 shade(vec3 p, vec3 n, vec3 rd, float m, float foot) {
  float id = floor(m * .1 + .001); m -= id * 10.; float o = ao(p, n);
#if AMS
  float sh = mix(.42, 1., shad(p + n * .012, 5.));
#else
  float sh = shad(p + n * .012, 9.);
#endif
  vec3 c; float gr = 1. + .20 * dot(p - .5 * (uBa + uBb), vec3(-.42, .72, .30));
  if (m < 1.5) c = plastic(n, rd, uFl, .38, o, sh) * gr;
  else if (m < 2.5) {
    int k = int(id); vec4 s = uSp[k]; vec3 q = p - uPos; mat2 R = mat2(1.);
#if AMS
    q.x -= (id - 1.5) * ROW; q.y -= s.w;
#else
    R = rot(uYaw); q.xz = R * q.xz;
#endif
    c = wound(q, n, rd, bands(k, q, s.y, foot), s, foot, o, sh, R);
  }
  else if (m < 3.5) c = plastic(n, rd, uFl * .8, .6, o, sh) * gr;
#if PRINT
  else if (m < 4.5) {
    const float L = .030; float k = below(L * .22, L * .55, foot) * (1. - step(.7, abs(n.y))); float u = fract(p.y / L) * 2. - 1.;
    c = ridged(n, vec3(0., step(abs(n.y), .7) * .62, 0.), u, k, vec2(.62, 1.05), rd, layers(p.y * 2.5), uSp[0].z, o, sh);
    float h = length((p - uNoz.xyz) * vec3(1., 1.6, 1.)); c += vec3(1., .24, .03) * exp(-h * h * 52.) * 1.5 * uHeat;
  }
  else if (m < 5.5) c = plastic(n, rd, uPl, .55, o, sh);
  else if (m < 6.5) c = metal(n, rd, vec3(.86, .60, .27), .24, o) + vec3(1., .22, .02) * below(-.01, .09, p.y - uNoz.y) * .8 * uHeat;
  else if (m < 7.5) c = metal(n, rd, vec3(.50, .51, .52), .40, o);
#endif
  else if (m < 8.5) c = metal(n, rd, vec3(.78, .79, .80), .30, o);
#if BOX
  else {
    vec3 q = p - vec3(uPos.x, 0., uPos.z); mat2 R = rot(uYaw); q.xz = R * q.xz; vec3 ln = n; ln.xz = R * ln.xz;
    vec3 k = vec3(.47, .335, .205) * (.97 + .03 * sin((q.y + q.z * .02) * 130.) * below(.008, .03, foot));
    vec2 l = vec2(.5 - q.z / 1.62, .5 - (q.y - .06) / 1.04); float ro = .85;
    if (uHasTex > .5 && ln.x > .8 && abs(q.x - CB.x) < .03 && min(l.x, l.y) > 0. && max(l.x, l.y) < 1.) { k = pow(textureLod(uTex, l, log2(max(foot * 640., 1.))).rgb, vec3(2.2)) * .80; ro = .5; }
    c = plastic(n, rd, k, ro, o, sh);
  }
#else
  else {
    c = plastic(n, rd, uPl, .42, o, sh);
#if AMS
    float k = clamp(floor(p.x / ROW + 2.), 0., 3.); float d = length(vec2(p.x - (k - 1.5) * ROW, p.y + .95)) - .034;
    c = mix(c, vec3(.02) + uLamp[int(k)], below(-foot, foot, d) * step(.9, n.z) * step(1., p.z));
#endif
  }
#endif
  return tone(c);
}

vec2 bnd(vec3 o, vec3 d, vec3 a, vec3 b) { vec3 i = 1. / d; vec3 x = (a - o) * i, y = (b - o) * i; vec3 l = min(x, y), h = max(x, y); return vec2(max(max(l.x, l.y), l.z), min(min(h.x, h.y), h.z)); }

void main() {
  vec2 uv = (gl_FragCoord.xy - .5 * uRes) / uRes.y; float cy = cos(uCam.x), sy = sin(uCam.x), cp = cos(uCam.y), sp = sin(uCam.y);
  vec3 f = -vec3(cy * cp, sp, sy * cp); vec3 ro = uTgt - f * uCam.z; vec3 rt = normalize(cross(f, vec3(0., 1., 0.))); vec3 up = cross(rt, f);
  vec3 rd = normalize(f * uCam.w + rt * uv.x + up * uv.y); float px = 1. / (uRes.y * uCam.w); vec4 o = vec4(0.); float zh = 1e5; vec2 bt = bnd(ro, rd, uBa, uBb);
  if (bt.y > max(bt.x, 0.)) {
    float t = max(bt.x, 0.), bd = 1e3, tb = t, mb = 0.; bool hit = false;
    for (int i = uZ; i < 110; i++) { vec2 h = map(ro + rd * t); float r = h.x / (px * t); if (r < bd) { bd = r; tb = t; mb = h.y; } if (r < .4) { hit = true; break; } t += h.x * .92; if (t > bt.y) break; }
    /* A near miss covers part of the pixel: that is the antialiasing. */
    float a = hit ? 1. : clamp(1.35 - bd, 0., 1.);
    if (a > 0.) { vec3 p = ro + rd * tb; vec3 n = nrm(p, .0011 + px * tb * .6); o = vec4(shade(p, n, rd, mb, px * tb * uFade), a); zh = hit ? tb * dot(rd, f) : 1e5; }
  }
  if (o.a < 1. && uGround > 0. && rd.y < 0.) {
    float t = (uBa.y - ro.y) / rd.y; vec3 g = ro + rd * t; vec3 c = .5 * (uBa + uBb); vec3 e = .5 * (uBb - uBa); float fade = 1. - smoothstep(.55, 1.55, length((g.xz - c.xz) / (e.xz + .7)));
    if (fade > 0.) { vec2 m = gl_FragCoord.xy / uRes; float s = floorS(g) * fade * uGround * smoothstep(0., .17, min(m.x, 1. - m.x)) * smoothstep(0., .13, m.y); o = vec4(o.rgb * o.a, o.a + s * (1. - o.a)); o.rgb /= max(o.a, .001); }
  }
#if PRINT
  /* The strand: a tube along a line of points, drawn on the picture and hidden by what stands in front.
     uStr: the points as the picture shows them (x and y in picture heights, then the distance); uSb: the box around them. */
  if (uv.x > uSb.x && uv.y > uSb.y && uv.x < uSb.z && uv.y < uSb.w) {
    float bd = 1e3, bz = 1., bu = 0.; vec2 bn = vec2(0., 1.);
    for (int i = 1 + uZ; i < STRN; i++) {
      vec3 a = uStr[i - 1], b = uStr[i]; vec2 ab = b.xy - a.xy; float h = clamp(dot(uv - a.xy, ab) / max(dot(ab, ab), 1e-9), 0., 1.);
      vec2 q = uv - a.xy - ab * h; float d = length(q);
      if (d < bd) { bd = d; bz = mix(a.z, b.z, h); bn = normalize(vec2(-ab.y, ab.x) + 1e-6); bu = dot(q, bn); }
    }
    float rs = uSr * uCam.w / bz; float w = 1.1 / uRes.y; float ca = below(rs - w, rs + w, bd);
    if (ca > 0. && bz < zh + .02) {
      float u = clamp(bu / rs, -1., 1.); vec3 n = normalize((rt * bn.x + up * bn.y) * u - f * sqrt(max(1. - u * u, .0))); vec3 c = tone(fila(n, rd, uDye[0], max(uSp[0].z, .45), 1., 1., 1.));
      o = vec4(mix(o.rgb * o.a, c, ca), mix(o.a, 1., ca)); o.rgb /= max(o.a, .001);
    }
  }
#endif
  outc = vec4(o.rgb * o.a, o.a);
  /* A little noise, less than one step of grey: wide soft shadows would show bands without it. */
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) - .5;
  if (o.a > 0. && o.a < 1.) outc.a = clamp(outc.a + grain / 255., max(outc.r, max(outc.g, outc.b)), 1.);
}`;

/** The fragment shader for one kind of scene. */
export function fragmentShader(build: Build): string {
  const define = (name: string, value: string | number) => `#define ${name} ${value}\n`;
  return (
    "#version 300 es\n" +
    define("PRINT", build === "print" ? 1 : 0) +
    define("AMS", build === "ams" ? 1 : 0) +
    define("BOX", build === "box" ? 1 : 0) +
    define("SPOOLS", build === "ams" ? 4 : 1) +
    define("DYES", DYES) +
    define("STRN", STRAND_POINTS) +
    define("W", float(HALF_WIDTH)) +
    define("T", float(FLANGE)) +
    define("RC", float(CORE)) +
    define("RF", float(FULL)) +
    define("ROW", float(SLOT)) +
    BODY
  );
}
