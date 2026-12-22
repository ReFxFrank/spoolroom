/**
 * Draws a scene into a WebGL2 canvas. Runs in the worker (studio.worker.ts) and knows nothing
 * about the page.
 *
 * Shaders are compiled in the background where the browser can: until one is ready its scene answers
 * "wait" and the page keeps showing the drawn picture.
 */
import { AMS, BOX, DYES, PRINT, SPOOL, linearRgb, pack, project, type Camera, type Pack, type Scene, type SceneKind } from "./scene";
import { PART, STRAND, STRAND_POINTS, rig, type PrintRig } from "./rig";
import { VERTEX, fragmentShader } from "./shader";

/** The room's own colors, which go with --canvas in globals.css. Everything else is filament. */
const ROOM = {
  light: { flange: "#cdcfcf", bed: "#a9acac", tray: "#5b5f62", shadow: 0.62 },
  dark: { flange: "#63666a", bed: "#343637", tray: "#3a3d3f", shadow: 0.85 },
} as const;

export type Picture = {
  w: number;
  h: number;
  /** How many of its pixels one pixel of the screen shows (2 on an ordinary monitor, 1 on a phone): detail finer than the screen's has to fade. */
  dense?: number;
  /** Four samples per pixel, for small pictures: their inner edges would look jagged. */
  fine?: boolean;
  dark: boolean;
  clocks: readonly number[];
  label?: ImageBitmap | null;
};

/** "wait": not compiled yet. "lost": the graphics chip was taken away. "never": this kind can't be drawn here. */
export type Outcome = "drawn" | "wait" | "lost" | "never";

type Built = { program: WebGLProgram; fragment: WebGLShader; at: Map<string, WebGLUniformLocation> | null; broken: boolean };

/** One picture of each kind to test the graphics chip with. */
const SAMPLE: Readonly<Record<SceneKind, Scene>> = {
  spool: { kind: "spool", hexes: ["#2040FF"], fill: 1 },
  print: { kind: "print", hexes: ["#2040FF"], fill: 1, pct: 0.8 },
  ams: { kind: "ams", slots: [0, 1, 2, 3].map(() => ({ hexes: ["#2040FF"], fill: 1 })) },
  box: { kind: "box", hexes: ["#2040FF"], open: 1, rise: 1 },
};
const SAMPLE_SIZE = 32;
const TURN = Math.PI * 2;

/** Drawing without a graphics chip works, but takes the whole processor. */
const SOFTWARE = /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render|\bwarp\b/i;

/** The strand as the picture shows it, up to where it has got, and the box around it. */
function strandOn(camera: Camera, points: readonly number[], send: number, edge: number): { points: number[]; box: [number, number, number, number] } {
  const reach = Math.min(1, Math.max(0, send)) * (STRAND_POINTS - 1);
  const out: number[] = [];
  const box: [number, number, number, number] = [1, 1, -1, -1];
  for (let i = 0; i < STRAND_POINTS; i++) {
    const k = Math.min(i, reach);
    const a = Math.floor(k) * 3;
    const b = Math.min(STRAND_POINTS - 1, Math.floor(k) + 1) * 3;
    const f = k % 1;
    const at = [0, 1, 2].map((j) => points[a + j] + (points[b + j] - points[a + j]) * f) as [number, number, number];
    // In picture heights from the middle, y up.
    const q = project(camera, at, 0, 1);
    const [x, y] = [q.x, 0.5 - q.y];
    out.push(x, y, q.depth);
    const r = (STRAND * camera.cam[3]) / q.depth + edge;
    if (reach > 0) {
      box[0] = Math.min(box[0], x - r);
      box[1] = Math.min(box[1], y - r);
      box[2] = Math.max(box[2], x + r);
      box[3] = Math.max(box[3], y + r);
    }
  }
  return { points: out, box };
}

export class Renderer {
  readonly software: boolean;
  private readonly gl: WebGL2RenderingContext;
  private readonly parallel: { COMPLETION_STATUS_KHR: number } | null;
  private readonly built = new Map<SceneKind, Built>();
  private texture: WebGLTexture | null = null;
  private label: ImageBitmap | null = null;
  private fence: WebGLSync | null = null;
  /** Where fine pictures are drawn, at twice their size. */
  private large: { frame: WebGLFramebuffer; store: WebGLRenderbuffer; w: number; h: number } | null = null;

  /** Throws when the browser has no WebGL2 here. `lost`: the graphics chip was taken away, now. */
  constructor(
    private readonly canvas: OffscreenCanvas,
    force: boolean,
    lost: () => void,
  ) {
    canvas.addEventListener("webglcontextlost", lost);
    const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: !force });
    if (!gl) throw new Error("no WebGL2");
    this.gl = gl;
    this.parallel = gl.getExtension("KHR_parallel_shader_compile") as { COMPLETION_STATUS_KHR: number } | null;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    this.software = SOFTWARE.test(String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
    // One triangle that covers the picture.
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  /** Starts compiling, so the first picture comes sooner. */
  prepare(kind: SceneKind): Built {
    const known = this.built.get(kind);
    if (known) return known;
    const gl = this.gl;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return shader;
    };
    const program = gl.createProgram()!;
    const fragment = compile(gl.FRAGMENT_SHADER, fragmentShader(kind));
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, fragment);
    gl.bindAttribLocation(program, 0, "a");
    gl.linkProgram(program);
    const entry: Built = { program, fragment, at: null, broken: false };
    this.built.set(kind, entry);
    return entry;
  }

  /** The program for a scene once it is compiled. */
  private program(kind: SceneKind): { program: WebGLProgram; at: Map<string, WebGLUniformLocation> } | Exclude<Outcome, "drawn"> {
    const gl = this.gl;
    const entry = this.prepare(kind);
    if (entry.broken) return "never";
    if (!entry.at) {
      if (this.parallel && !gl.getProgramParameter(entry.program, this.parallel.COMPLETION_STATUS_KHR)) return "wait";
      if (!gl.getProgramParameter(entry.program, gl.LINK_STATUS)) {
        if (gl.isContextLost()) return "lost";
        console.warn(`3D: ${kind} can't be drawn here.`, gl.getShaderInfoLog(entry.fragment) || gl.getProgramInfoLog(entry.program));
        entry.broken = true;
        return "never";
      }
      entry.at = new Map();
      const count = gl.getProgramParameter(entry.program, gl.ACTIVE_UNIFORMS) as number;
      for (let i = 0; i < count; i++) {
        const name = gl.getActiveUniform(entry.program, i)!.name;
        const at = gl.getUniformLocation(entry.program, name);
        if (at) entry.at.set(name.replace("[0]", ""), at);
      }
      if (!this.alive(kind)) return "lost";
    }
    return { program: entry.program, at: entry.at };
  }

  draw(p: Pack, picture: Picture): Outcome {
    const gl = this.gl;
    if (gl.isContextLost()) return "lost";
    const ready = this.program(p.kind);
    if (typeof ready === "string") return ready;
    const at = (name: string) => ready.at.get(name) ?? null;
    if (this.canvas.width !== picture.w) this.canvas.width = picture.w;
    if (this.canvas.height !== picture.h) this.canvas.height = picture.h;
    const fine = picture.fine === true && this.enlarge(picture.w * 2, picture.h * 2);
    const w = fine ? picture.w * 2 : picture.w;
    const h = fine ? picture.h * 2 : picture.h;

    const n = p.n;
    const room = picture.dark ? ROOM.dark : ROOM.light;
    const r = rig(p, picture.clocks);
    gl.viewport(0, 0, w, h);
    gl.useProgram(ready.program);
    gl.uniform2f(at("uRes"), w, h);
    gl.uniform1f(at("uFade"), (fine ? 1.3 : 1) * (picture.dense ?? 1));
    gl.uniform4fv(at("uCam"), r.camera.cam);
    gl.uniform3fv(at("uTgt"), r.camera.tgt);
    gl.uniform3fv(at("uBa"), r.box[0]);
    gl.uniform3fv(at("uBb"), r.box[1]);
    gl.uniform3fv(at("uPos"), r.pos);
    gl.uniform1f(at("uYaw"), r.yaw);
    gl.uniform3fv(at("uFl"), linearRgb(room.flange));
    const dyes = (from: number) => n.slice(from, from + DYES * 3);

    switch (p.kind) {
      case "spool":
        gl.uniform4f(at("uSp"), n[SPOOL.fill], r.spin[0] % TURN, n[SPOOL.finish], 0);
        gl.uniform3fv(at("uDye"), dyes(SPOOL.dyes));
        gl.uniform1f(at("uTones"), n[SPOOL.tones]);
        gl.uniform1f(at("uBare"), n[SPOOL.bare]);
        gl.uniform1f(at("uGround"), room.shadow * n[SPOOL.ground]);
        break;
      case "print": {
        const print = r as PrintRig;
        gl.uniform4f(at("uSp"), n[PRINT.fill], r.spin[0] % TURN, n[PRINT.finish], 0);
        gl.uniform3fv(at("uDye"), dyes(PRINT.dyes));
        gl.uniform1f(at("uTones"), n[PRINT.tones]);
        gl.uniform1f(at("uGround"), room.shadow);
        gl.uniform3fv(at("uPl"), linearRgb(room.bed));
        gl.uniform4f(at("uBlk"), PART.x, PART.z, print.height, PART.turn);
        gl.uniform4f(at("uNoz"), ...print.nozzle, 1);
        gl.uniform1f(at("uHeat"), n[PRINT.run]);
        const strand = strandOn(r.camera, print.strand, n[PRINT.send], 1.5 / h);
        gl.uniform3fv(at("uStr"), strand.points);
        gl.uniform4f(at("uSb"), ...strand.box);
        gl.uniform1f(at("uSr"), STRAND);
        break;
      }
      case "ams": {
        const slots = [0, 1, 2, 3].map((i) => AMS.slots + i * AMS.size);
        gl.uniform4fv(
          at("uSp"),
          slots.flatMap((s, i) => [n[s + AMS.on] > 0 ? n[s + AMS.fill] : -1, r.spin[i] % TURN, n[s + AMS.finish], n[s + AMS.lift]]),
        );
        gl.uniform3fv(
          at("uDye"),
          slots.flatMap((s) => dyes(s + AMS.dyes)),
        );
        gl.uniform1fv(
          at("uTones"),
          slots.map((s) => n[s + AMS.tones]),
        );
        // A lamp per slot: lit while it feeds, barely on while it only holds a spool.
        gl.uniform4fv(
          at("uLamp"),
          slots.map((s) => (n[s + AMS.on] > 0 ? 0.16 + 0.79 * n[s + AMS.active] : 0)),
        );
        gl.uniform1f(at("uGround"), room.shadow * 0.8);
        gl.uniform3fv(at("uPl"), linearRgb(room.tray));
        break;
      }
      case "box":
        gl.uniform4f(at("uSp"), n[BOX.fill], r.spin[0] % TURN, n[BOX.finish], 0);
        gl.uniform3fv(at("uDye"), dyes(BOX.dyes));
        gl.uniform1f(at("uTones"), n[BOX.tones]);
        gl.uniform1f(at("uBare"), n[BOX.bare]);
        gl.uniform1f(at("uGround"), room.shadow * n[BOX.ground]);
        gl.uniform1f(at("uOpen"), n[BOX.open]);
        gl.uniform1f(at("uHasTex"), this.stick(picture.label ?? null) ? 1 : 0);
        break;
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (fine) {
      // Halved by averaging each four.
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, picture.w, picture.h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    return gl.isContextLost() ? "lost" : "drawn";
  }

  /** Draws into the large picture from here on. It only ever grows: its size changes with every view. */
  private enlarge(w: number, h: number): boolean {
    const gl = this.gl;
    this.large ??= { frame: gl.createFramebuffer(), store: gl.createRenderbuffer(), w: 0, h: 0 };
    const l = this.large;
    gl.bindFramebuffer(gl.FRAMEBUFFER, l.frame);
    if (w > l.w || h > l.h) {
      l.w = Math.max(w, l.w);
      l.h = Math.max(h, l.h);
      gl.bindRenderbuffer(gl.RENDERBUFFER, l.store);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, l.w, l.h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, l.store);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        this.large = null;
        return false;
      }
    }
    return true;
  }

  /**
   * Draws a small known picture and looks at it. Some phones drop graphics work without saying so
   * (WebKit bug 328185): then the pictures are empty, and this is the only way to tell.
   */
  alive(kind?: SceneKind): boolean {
    kind ??= [...this.built].find(([, b]) => b.at)?.[0];
    if (!kind) return true; // nothing drawn yet
    const gl = this.gl;
    if (this.draw(pack(SAMPLE[kind]), { w: SAMPLE_SIZE, h: SAMPLE_SIZE, dark: false, clocks: [0, 0, 0, 0] }) !== "drawn") return false;
    const px = new Uint8Array(SAMPLE_SIZE * SAMPLE_SIZE * 4);
    gl.readPixels(0, 0, SAMPLE_SIZE, SAMPLE_SIZE, gl.RGBA, gl.UNSIGNED_BYTE, px);
    let blue = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 200 && px[i + 2] > px[i] + 50) blue += 1;
    return blue > 12;
  }

  /** Puts a printed label on the carton. */
  private stick(label: ImageBitmap | null): boolean {
    if (!label) return false;
    const gl = this.gl;
    if (label === this.label) return true;
    this.texture ??= gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, label);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.label = label;
    return true;
  }

  /** The picture just drawn, handed over without copying it. */
  take(): ImageBitmap {
    return this.canvas.transferToImageBitmap();
  }

  /** Remembers this point in the work given to the graphics chip. */
  mark(): void {
    const gl = this.gl;
    if (this.fence) gl.deleteSync(this.fence);
    this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  }

  /** The chip is still at work on what came before the mark. */
  busy(): boolean {
    const gl = this.gl;
    if (!this.fence) return false;
    if (!gl.isContextLost() && gl.getSyncParameter(this.fence, gl.SYNC_STATUS) !== gl.SIGNALED) return true;
    gl.deleteSync(this.fence);
    this.fence = null;
    return false;
  }
}
