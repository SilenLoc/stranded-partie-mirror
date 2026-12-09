// WebGL2 renderer for Arcana 3D. The arena is the same 2D world as Arcana,
// stood up in 3D: game (x, y) is world (x, 0, z = y), with Y pointing up.
//
// Passes, in order: floor (procedural tiles, runes, baked obstacle shadows),
// lit flat-shaded meshes, ground decals (blob shadows, rings, telegraphs),
// additive glow sprites (spells, particles). Up to MAX_LIGHTS point lights from
// spells, staffs and braziers light both the floor and the meshes. Names,
// damage numbers and the HUD are drawn on a 2D canvas on top.

import { OBSTACLES, PLAYER_R, SPELLS, SpellId, WORLD_H, WORLD_W } from "../arcana/data";
import type { ArcanaView, Game, Projectile } from "../arcana/game";
import { Overlay } from "../arcana/overlay";
import { Flag } from "../arcana/wire";
import {
  apply, box, clone, frustum, identity, invert, lookAt, mul, octahedron, perspective, program, rgb, rotateY,
  rotateZ, scale, sphere, translate, type Mat4, type Mesh, type Program, type Vec3,
} from "./gl";

const TAU = Math.PI * 2;
const MAX_LIGHTS = 24;
const MAX_SPRITES = 4096;
const MAX_PARTICLES = 2200;
/** Narrow, so pillars at the screen edges don't splay outward. */
const FOV = (26 * Math.PI) / 180;
const PITCH = (57 * Math.PI) / 180;
/** Height spells fly at; the mouse is projected onto this plane so bolts pass under the cursor. */
const AIM_H = 30;
const BG: Vec3 = [0.027, 0.024, 0.047];
/** Direction toward the sun (from the upper left, as the 2D shadows suggest). */
const SUN: Vec3 = norm([-0.42, 0.78, -0.48]);
const WALL_T = 40;
const WALL_H = 46;

const STONE = rgb("#4d4762");
const STONE_DARK = rgb("#363049");
const STONE_TRIM = rgb("#5d5578");

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  max: number;
  size: number;
  color: Vec3;
}

interface Ring {
  x: number;
  z: number;
  r: number;
  color: Vec3;
  t: number;
}

interface Floater {
  x: number;
  z: number;
  text: string;
  color: string;
  t: number;
}

interface Light {
  x: number;
  y: number;
  z: number;
  radius: number;
  color: Vec3;
  /** Lights that matter more (the altar, your own spells) win when there are too many. */
  bias: number;
}

interface Flash {
  x: number;
  z: number;
  color: Vec3;
  radius: number;
  t: number;
  life: number;
}

interface Walker {
  x: number;
  z: number;
  move: number;
  phase: number;
}

// ---- shaders -------------------------------------------------------------------

const LIGHTING = /* glsl */ `
#define MAX_LIGHTS ${MAX_LIGHTS}
uniform int uLightCount;
uniform vec4 uLightPos[MAX_LIGHTS];
uniform vec4 uLightCol[MAX_LIGHTS];
uniform vec3 uEye;
uniform vec2 uFog;
const vec3 BG = vec3(${BG.join(",")});
const vec3 SUN = vec3(${SUN.join(",")});
vec3 pointLights(vec3 p, vec3 n) {
  vec3 acc = vec3(0.0);
  for (int i = 0; i < MAX_LIGHTS; i++) {
    if (i >= uLightCount) break;
    vec3 d = uLightPos[i].xyz - p;
    float dist = length(d);
    float a = max(0.0, 1.0 - dist / uLightPos[i].w);
    acc += uLightCol[i].rgb * a * a * (0.25 + 0.75 * max(0.0, dot(n, d / max(dist, 0.001))));
  }
  return acc;
}
vec3 fog(vec3 col, vec3 p) {
  return mix(col, BG, smoothstep(uFog.x, uFog.y, distance(p, uEye)));
}
`;

const MESH_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
uniform mat4 uModel;
uniform mat4 uViewProj;
out vec3 vPos;
out vec3 vNormal;
void main() {
  vec4 w = uModel * vec4(aPos, 1.0);
  vPos = w.xyz;
  vNormal = mat3(transpose(inverse(uModel))) * aNormal;
  gl_Position = uViewProj * w;
}`;

const MESH_FS = /* glsl */ `#version 300 es
precision highp float;
${LIGHTING}
in vec3 vPos;
in vec3 vNormal;
uniform vec3 uColor;
uniform float uEmissive;
uniform vec4 uTint;
out vec4 outColor;
void main() {
  vec3 n = normalize(vNormal);
  vec3 base = mix(uColor, uTint.rgb, uTint.a);
  float hemi = 0.5 + 0.5 * n.y;
  vec3 ambient = mix(vec3(0.07, 0.06, 0.12), vec3(0.30, 0.27, 0.42), hemi);
  vec3 sun = vec3(0.78, 0.72, 0.88) * max(dot(n, SUN), 0.0);
  vec3 v = normalize(uEye - vPos);
  float rim = pow(1.0 - max(dot(n, v), 0.0), 3.0);
  vec3 col = base * (ambient + sun + pointLights(vPos, n)) + rim * vec3(0.25, 0.2, 0.45);
  col = mix(col, base * 1.4 + 0.1, uEmissive);
  outColor = vec4(fog(col, vPos), 1.0);
}`;

const FLOOR_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec2 aPos;
uniform mat4 uViewProj;
out vec3 vPos;
void main() {
  vPos = vec3(aPos.x, 0.0, aPos.y);
  gl_Position = uViewProj * vec4(vPos, 1.0);
}`;

const FLOOR_FS = /* glsl */ `#version 300 es
precision highp float;
${LIGHTING}
in vec3 vPos;
uniform vec2 uWorld;
uniform float uTime;
uniform sampler2D uShade;
uniform vec4 uShadeRect;
out vec4 outColor;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float seg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0));
}
void main() {
  vec2 p = vPos.xz;
  vec2 out2 = max(-p, p - uWorld);
  float outside = max(out2.x, out2.y);
  if (outside > 0.0) {
    // The abyss around the arena.
    vec3 col = BG * (1.0 + 0.6 * (1.0 - smoothstep(0.0, 300.0, outside)));
    outColor = vec4(fog(col, vPos), 1.0);
    return;
  }
  vec2 cell = floor(p / 80.0);
  vec2 f = fract(p / 80.0) * 80.0;
  float edge = min(min(f.x, 80.0 - f.x), min(f.y, 80.0 - f.y));
  float h = hash(cell);
  vec3 tile = vec3(0.102, 0.095, 0.125) * (0.82 + h * 0.42) * (0.94 + 0.06 * f.y / 80.0);
  float crackX = 10.0 + hash(cell + 7.1) * 60.0;
  float crack = 1.0 - smoothstep(0.4, 1.2, abs(f.x - crackX - (f.y - 40.0) * (hash(cell + 3.3) - 0.5) * 0.6));
  tile *= 1.0 - crack * 0.25 * step(0.55, hash(cell + 1.7));
  vec3 col = mix(vec3(0.04, 0.036, 0.055), tile, smoothstep(1.5, 3.5, edge));

  // Rune circles and a slowly turning hexagram around the altar.
  vec2 c = p - uWorld * 0.5;
  float r = length(c);
  float rune = 0.0;
  rune += 1.0 - smoothstep(1.0, 3.0, abs(r - 180.0));
  rune += 1.0 - smoothstep(1.0, 3.0, abs(r - 330.0));
  rune += 1.0 - smoothstep(1.0, 3.0, abs(r - 520.0));
  float a = uTime * 0.05;
  for (int i = 0; i < 6; i++) {
    float a0 = float(i) / 6.0 * 6.2831853 + a;
    float a1 = float(i + 2) / 6.0 * 6.2831853 + a;
    rune += 1.0 - smoothstep(1.0, 3.0, seg(c, 330.0 * vec2(cos(a0), sin(a0)), 330.0 * vec2(cos(a1), sin(a1))));
  }
  float pulse = 0.13 + 0.04 * sin(uTime * 1.7 - r * 0.01);

  vec2 uv = (p - uShadeRect.xy) / uShadeRect.zw;
  float shade = texture(uShade, uv).r;
  vec3 n = vec3(0.0, 1.0, 0.0);
  vec3 light = vec3(0.30, 0.27, 0.42) + vec3(0.78, 0.72, 0.88) * SUN.y * (1.0 - shade * 0.8);
  col = col * (light * (1.0 - shade * 0.35) + pointLights(vPos, n)) + vec3(0.59, 0.43, 1.0) * min(rune, 1.0) * pulse;
  outColor = vec4(fog(col, vPos), 1.0);
}`;

const DECAL_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec2 aPos;
uniform mat4 uViewProj;
uniform vec4 uAt; // x, y, z, radius
out vec2 vUv;
void main() {
  vUv = aPos;
  gl_Position = uViewProj * vec4(uAt.x + aPos.x * uAt.w, uAt.y, uAt.z + aPos.y * uAt.w, 1.0);
}`;

const DECAL_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec4 uColor;
uniform int uMode;   // 0 blob, 1 ring, 2 disc
uniform float uWidth;
out vec4 outColor;
void main() {
  float d = length(vUv);
  float a;
  if (uMode == 0) a = 1.0 - smoothstep(0.2, 1.0, d);
  else if (uMode == 1) a = 1.0 - smoothstep(uWidth * 0.5, uWidth * 0.5 + fwidth(d) * 1.5, abs(d - 1.0 + uWidth * 0.5));
  else a = 1.0 - smoothstep(1.0 - fwidth(d) * 1.5, 1.0, d);
  a *= uColor.a;
  outColor = vec4(uColor.rgb * a, a);
}`;

const SPRITE_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aPosSize;
layout(location = 2) in vec4 aColor;
uniform mat4 uViewProj;
uniform vec3 uRight;
uniform vec3 uUp;
out vec2 vUv;
out vec4 vColor;
void main() {
  vUv = aCorner;
  vColor = aColor;
  vec3 p = aPosSize.xyz + (uRight * aCorner.x + uUp * aCorner.y) * aPosSize.w;
  gl_Position = uViewProj * vec4(p, 1.0);
}`;

const SPRITE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
in vec4 vColor;
out vec4 outColor;
void main() {
  float d = length(vUv);
  if (d >= 1.0) discard;
  // Same profile as Arcana's 2D glow: white core, coloured halo, soft edge.
  vec3 c = mix(vec3(1.0), vColor.rgb, smoothstep(0.0, 0.2, d));
  float a = d < 0.18 ? 1.0 : d < 0.45 ? mix(1.0, 0.33, (d - 0.18) / 0.27) : mix(0.33, 0.0, (d - 0.45) / 0.55);
  a *= vColor.a;
  outColor = vec4(c * a, a);
}`;

// ---- view ----------------------------------------------------------------------

export class View3D implements ArcanaView {
  readonly canvas: HTMLCanvasElement;
  private overlayCanvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private gl: WebGL2RenderingContext;
  private overlay: Overlay;
  private ro: ResizeObserver;
  private w = 1;
  private h = 1;
  private dpr = 1;
  private time = 0;
  private dist = 1000;
  private cam = { x: WORLD_W / 2, z: WORLD_H / 2 };
  private eye: Vec3 = [0, 0, 0];
  private viewProj: Mat4 = identity();
  private invViewProj: Mat4 = identity();
  private right: Vec3 = [1, 0, 0];
  private up: Vec3 = [0, 1, 0];

  private meshProg: Program;
  private floorProg: Program;
  private decalProg: Program;
  private spriteProg: Program;
  private floorVao: WebGLVertexArrayObject;
  private quadVao: WebGLVertexArrayObject;
  private spriteVao: WebGLVertexArrayObject;
  private spriteBuf: WebGLBuffer;
  private spriteData = new Float32Array(MAX_SPRITES * 8);
  private spriteCount = 0;
  private shadeTex: WebGLTexture;
  private shadeRect: [number, number, number, number] = [-120, -120, WORLD_W + 240, WORLD_H + 240];
  private mesh: { box: Mesh; cyl: Mesh; cone: Mesh; robe: Mesh; ball: Mesh; gem: Mesh; pillar: Mesh };

  private particles: Particle[] = [];
  private rings: Ring[] = [];
  private floaters: Floater[] = [];
  private flashes: Flash[] = [];
  private walkers = new Map<number | "me", Walker>();
  private braziers: [number, number][] = [];
  private lights: Light[] = [];
  private lightPos = new Float32Array(MAX_LIGHTS * 4);
  private lightCol = new Float32Array(MAX_LIGHTS * 4);
  private lightCount = 0;
  private lost = false;

  constructor(
    private game: Game,
    root: HTMLElement,
  ) {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "arcana-canvas";
    this.overlayCanvas = document.createElement("canvas");
    this.overlayCanvas.className = "arcana-canvas arcana-overlay";
    root.append(this.canvas, this.overlayCanvas);
    const gl = this.canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.g = this.overlayCanvas.getContext("2d")!;
    this.overlay = new Overlay(game);
    this.canvas.addEventListener("webglcontextlost", this.onLost);

    this.meshProg = program(gl, MESH_VS, MESH_FS);
    this.floorProg = program(gl, FLOOR_VS, FLOOR_FS);
    this.decalProg = program(gl, DECAL_VS, DECAL_FS);
    this.spriteProg = program(gl, SPRITE_VS, SPRITE_FS);
    this.mesh = {
      box: box(gl),
      cyl: frustum(gl, 20, 1),
      pillar: frustum(gl, 14, 0.92),
      cone: frustum(gl, 10, 0),
      robe: frustum(gl, 10, 0.4),
      ball: sphere(gl, 6, 10),
      gem: octahedron(gl),
    };

    // Floor: one big quad reaching past the walls into the abyss.
    const m = 1600;
    this.floorVao = quad(gl, [-m, -m, WORLD_W + m, -m, -m, WORLD_H + m, WORLD_W + m, WORLD_H + m]);
    this.quadVao = quad(gl, [-1, -1, 1, -1, -1, 1, 1, 1]);

    // Sprites: a shared corner quad plus one instance per sprite.
    this.spriteVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.spriteVao);
    const corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.spriteBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.spriteData.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, 16);
    gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(null);

    this.shadeTex = this.bakeShade();
    for (const [fx, fz] of [[0, 0], [0.5, 0], [1, 0], [0, 0.5], [1, 0.5], [0, 1], [0.5, 1], [1, 1]]) {
      this.braziers.push([fx * WORLD_W + (fx - 0.5) * 2 * (WALL_T / 2), fz * WORLD_H + (fz - 0.5) * 2 * (WALL_T / 2)]);
    }

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(root);
    this.resize();
    this.cam.x = game.me.x;
    this.cam.z = game.me.y;
    this.updateCamera(0, 0);
  }

  destroy(): void {
    this.ro.disconnect();
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    this.canvas.remove();
    this.overlayCanvas.remove();
  }

  private onLost = (e: Event) => {
    e.preventDefault();
    this.lost = true;
  };

  private resize(): void {
    const r = this.canvas.parentElement!.getBoundingClientRect();
    this.w = Math.max(1, r.width);
    this.h = Math.max(1, r.height);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    // The 3D scene is fill-rate heavy; cap its resolution a little lower than the HUD's.
    const glDpr = Math.min(1.5, this.dpr);
    this.canvas.width = Math.round(this.w * glDpr);
    this.canvas.height = Math.round(this.h * glDpr);
    this.overlayCanvas.width = Math.round(this.w * this.dpr);
    this.overlayCanvas.height = Math.round(this.h * this.dpr);
    // Frame about as much ground as the 2D game shows (1350 × 850 at zoom 1).
    const zoom = Math.max(0.55, Math.min(1.2, Math.min(this.w / 1350, this.h / 850)));
    this.dist = ((this.h / zoom) * Math.sin(PITCH)) / (2 * Math.tan(FOV / 2));
  }

  private updateCamera(sx: number, sz: number): void {
    const tx = this.cam.x + sx;
    const tz = this.cam.z + sz;
    this.eye = [tx, this.dist * Math.sin(PITCH), tz + this.dist * Math.cos(PITCH)];
    const view = lookAt(this.eye, [tx, 0, tz], [0, 1, 0]);
    const proj = perspective(FOV, this.w / this.h, 10, this.dist * 5);
    this.viewProj = mul(proj, view);
    this.invViewProj = invert(this.viewProj) ?? identity();
    this.right = [view[0], view[4], view[8]];
    this.up = [view[1], view[5], view[9]];
  }

  /** Screen point → arena point, on the plane spells fly in. */
  toWorld(sx: number, sy: number): { x: number; y: number } {
    const nx = (sx / this.w) * 2 - 1;
    const ny = 1 - (sy / this.h) * 2;
    const a = apply(this.invViewProj, nx, ny, -1);
    const b = apply(this.invViewProj, nx, ny, 1);
    const ax = a[0] / a[3], ay = a[1] / a[3], az = a[2] / a[3];
    const bx = b[0] / b[3], by = b[1] / b[3], bz = b[2] / b[3];
    const t = by === ay ? 0 : (AIM_H - ay) / (by - ay);
    return { x: ax + (bx - ax) * t, y: az + (bz - az) * t };
  }

  /** World point → CSS pixels, or null when behind the camera. */
  private toScreen(x: number, y: number, z: number): { x: number; y: number } | null {
    const c = apply(this.viewProj, x, y, z);
    if (c[3] <= 0) return null;
    return { x: ((c[0] / c[3] + 1) / 2) * this.w, y: ((1 - c[1] / c[3]) / 2) * this.h };
  }

  // ---- effects ----------------------------------------------------------------

  burst(x: number, y: number, color: string, n: number, speed: number): void {
    const c = rgb(color);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU;
      const s = speed * (0.25 + Math.random() * 0.75);
      const up = (0.15 + Math.random() * 0.6) * speed * 0.7;
      this.spawn(x, 22 + Math.random() * 12, y, Math.cos(a) * s, up, Math.sin(a) * s, 0.35 + Math.random() * 0.45, 2 + Math.random() * 3, c);
    }
    if (n >= 14) this.flashes.push({ x, z: y, color: c, radius: 80 + speed * 0.9, t: this.time, life: 0.25 + n / 200 });
  }

  ring(x: number, y: number, color: string, r: number): void {
    this.rings.push({ x, z: y, r, color: rgb(color), t: this.time });
  }

  floater(x: number, y: number, text: string, color: string): void {
    this.floaters.push({ x: x + (Math.random() - 0.5) * 16, z: y + 26, text, color, t: this.time });
  }

  announce(text: string): void {
    this.overlay.announce(text);
  }

  trail(p: Projectile): void {
    const def = SPELLS[p.spell];
    this.spawn(
      p.x, AIM_H + (Math.random() - 0.5) * 4, p.y,
      -p.dx * 40 + (Math.random() - 0.5) * 30, (Math.random() - 0.3) * 20, -p.dy * 40 + (Math.random() - 0.5) * 30,
      0.25 + Math.random() * 0.2, p.r * 0.6, rgb(def.glow),
    );
  }

  private spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, color: Vec3): void {
    if (this.particles.length >= MAX_PARTICLES) return;
    this.particles.push({ x, y, z, vx, vy, vz, life, max: life, size, color });
  }

  private sprite(x: number, y: number, z: number, size: number, c: Vec3, a: number): void {
    if (this.spriteCount >= MAX_SPRITES) return;
    this.spriteData.set([x, y, z, size / 2, c[0], c[1], c[2], a], this.spriteCount * 8);
    this.spriteCount++;
  }

  private light(x: number, y: number, z: number, radius: number, color: Vec3, intensity: number, bias = 0): void {
    this.lights.push({ x, y, z, radius, color: [color[0] * intensity, color[1] * intensity, color[2] * intensity], bias });
  }

  // ---- shadows baked once --------------------------------------------------------

  /** Cast shadows and contact darkening of the static scenery, as a floor texture. */
  private bakeShade(): WebGLTexture {
    const [x0, z0, rw, rh] = this.shadeRect;
    const k = 0.25; // texels per world unit
    const W = Math.ceil(rw * k);
    const H = Math.ceil(rh * k);
    const canvas = (fill: (g: CanvasRenderingContext2D) => void) => {
      const c = document.createElement("canvas");
      c.width = W;
      c.height = H;
      const g = c.getContext("2d")!;
      g.setTransform(k, 0, 0, k, -x0 * k, -z0 * k);
      g.fillStyle = "#fff";
      g.strokeStyle = "#fff";
      fill(g);
      return c;
    };
    // Shadows fall away from the sun.
    const sl = Math.hypot(SUN[0], SUN[2]);
    const dx = -SUN[0] / sl;
    const dz = -SUN[2] / sl;
    const reach = SUN[1] / sl; // height → shadow length ratio
    const shapes = (g: CanvasRenderingContext2D, grow: number, shadow: boolean) => {
      for (const o of OBSTACLES) {
        const len = shadow ? obstacleHeight(o) / reach : 0;
        if (o.kind === "circle") {
          g.lineCap = "round";
          g.lineWidth = (o.r + grow) * 2;
          g.beginPath();
          g.moveTo(o.x, o.y);
          g.lineTo(o.x + dx * len + 0.01, o.y + dz * len);
          g.stroke();
        } else {
          for (let t = 0; t <= len; t += 4) g.fillRect(o.x - grow + dx * t, o.y - grow + dz * t, o.w + grow * 2, o.h + grow * 2);
        }
      }
      // The arena walls (only the north and west ones cast shadows inward).
      const wl = shadow ? WALL_H / reach : 0;
      g.fillRect(-WALL_T, -WALL_T, WORLD_W + WALL_T * 2, WALL_T + grow + (shadow ? dz * wl : 0));
      g.fillRect(-WALL_T, -WALL_T, WALL_T + grow + (shadow ? dx * wl : 0), WORLD_H + WALL_T * 2);
      g.fillRect(-WALL_T, WORLD_H - grow, WORLD_W + WALL_T * 2, WALL_T + grow);
      g.fillRect(WORLD_W - grow, -WALL_T, WALL_T + grow, WORLD_H + WALL_T * 2);
    };
    const shadow = canvas((g) => shapes(g, 0, true));
    const ao = canvas((g) => shapes(g, 10, false));
    const out = document.createElement("canvas");
    out.width = W;
    out.height = H;
    const g = out.getContext("2d")!;
    g.fillStyle = "#000";
    g.fillRect(0, 0, W, H);
    g.filter = "blur(2px)";
    g.globalAlpha = 0.6;
    g.drawImage(shadow, 0, 0);
    g.filter = "blur(5px)";
    g.globalAlpha = 0.45;
    g.drawImage(ao, 0, 0);

    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  // ---- frame ------------------------------------------------------------------

  draw(now: number, dt: number): void {
    this.time += dt;
    const game = this.game;
    const me = game.me;

    // Camera eases toward the player, nudged toward the cursor.
    const mw = game.mouseWorld();
    const tx = me.x + (mw.x - me.x) * 0.12;
    const tz = me.y + (mw.y - me.y) * 0.12;
    const k = 1 - Math.pow(0.0005, dt);
    this.cam.x += (tx - this.cam.x) * k;
    this.cam.z += (tz - this.cam.z) * k;
    this.updateCamera((Math.random() - 0.5) * game.shake, (Math.random() - 0.5) * game.shake);

    this.spriteCount = 0;
    this.lights.length = 0;
    this.collectScene(now, dt);
    if (!this.lost) this.render(now);
    this.drawOverlay(now, dt, mw);
  }

  /** Simulate particles and gather lights and sprites for this frame. */
  private collectScene(now: number, dt: number): void {
    const game = this.game;
    const t = this.time;

    // Altar crystal and braziers.
    const purple = rgb("#b77bff");
    this.light(WORLD_W / 2, 110, WORLD_H / 2, 520, purple, 1.1 + 0.15 * Math.sin(t * 2), 1e4);
    this.sprite(WORLD_W / 2, 96 + Math.sin(t * 1.3) * 6, WORLD_H / 2, 120, purple, 0.55);
    const fire = rgb("#ff8a3d");
    for (const [i, [bx, bz]] of this.braziers.entries()) {
      const flicker = 0.85 + 0.15 * Math.sin(t * 11 + i * 1.7) * Math.sin(t * 7.3 + i);
      this.light(bx, WALL_H + 40, bz, 360, fire, 1.1 * flicker, 500);
      this.sprite(bx, WALL_H + 26, bz, 60 * flicker, fire, 0.9);
      this.sprite(bx, WALL_H + 34, bz, 26, rgb("#ffe0a0"), 0.9);
      if (Math.random() < dt * 14) {
        this.spawn(bx + (Math.random() - 0.5) * 10, WALL_H + 24, bz + (Math.random() - 0.5) * 10, (Math.random() - 0.5) * 20, 50 + Math.random() * 50, (Math.random() - 0.5) * 20, 0.6 + Math.random() * 0.5, 2 + Math.random() * 2, fire);
      }
    }

    // Projectiles.
    for (const p of game.projectiles) {
      const def = SPELLS[p.spell];
      const glow = rgb(def.glow);
      this.sprite(p.x, AIM_H, p.y, p.r * 6, glow, 1);
      if (p.spell === SpellId.Frost) {
        for (let i = 1; i <= 4; i++) this.sprite(p.x - p.dx * i * 5, AIM_H, p.y - p.dy * i * 5, p.r * (5 - i * 0.7), rgb(def.color), 0.8);
      }
      this.light(p.x, AIM_H + 6, p.y, p.spell === SpellId.Nova ? 110 : 190, glow, p.spell === SpellId.Nova ? 0.9 : 1.6, p.owner === game.net.id ? 50 : 0);
    }

    // Falling meteors.
    for (const m of game.meteors) {
      if (m.done) continue;
      const p = Math.min(1, Math.max(0, (now - m.t0) / (m.impact - m.t0)));
      const [x, y, z] = meteorAt(m.x, m.y, p);
      this.sprite(x, y, z, 110, rgb("#ff5a1a"), 1);
      this.light(x, y, z, 240 + p * 120, rgb("#ff7a2a"), 1.4 + p, 200);
      this.spawn(x, y, z, (Math.random() - 0.5) * 60, 40 + Math.random() * 60, (Math.random() - 0.5) * 60, 0.5, 4 + Math.random() * 3, rgb("#ff7a1a"));
    }

    // Staff orbs.
    const orb = (x: number, z: number, aim: number, color: string, lift: number) => {
      const c = rgb(color);
      const ox = x + Math.cos(aim) * 17.5 - Math.sin(aim) * 13;
      const oz = z + Math.sin(aim) * 17.5 + Math.cos(aim) * 13;
      this.sprite(ox, 59 + lift, oz, 30, c, 0.9);
      this.light(ox, 62 + lift, oz, 110, c, 0.55);
    };
    for (const r of game.remotes.values()) if (r.flags & Flag.Alive) orb(r.x, r.y, r.aim, r.color, this.bob(r.id, r.x, r.y, dt));
    if (game.me.alive) orb(game.me.x, game.me.y, game.me.aim, game.color, this.bob("me", game.me.x, game.me.y, dt));
    for (const key of this.walkers.keys()) if (key !== "me" && !game.remotes.has(key)) this.walkers.delete(key);

    // Shields shimmer around wizards.
    const gold = rgb("#ffe9a0");
    const shielded = (x: number, z: number) => this.sprite(x, 30, z, 100, gold, 0.18 + 0.08 * Math.sin(t * 12));
    for (const r of game.remotes.values()) if (r.flags & Flag.Alive && r.flags & Flag.Shielded) shielded(r.x, r.y);
    if (game.me.alive && now < game.me.shieldUntil) shielded(game.me.x, game.me.y);

    // Impact flashes.
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      const a = 1 - (t - f.t) / f.life;
      if (a <= 0) {
        this.flashes.splice(i, 1);
        continue;
      }
      this.light(f.x, 40, f.z, f.radius, f.color, 2.2 * a, 100);
    }

    // Particles: drift, slow down, float up a little.
    const parts = this.particles;
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.life -= dt;
      if (p.life <= 0) {
        parts[i] = parts[parts.length - 1];
        parts.pop();
        continue;
      }
      p.x += p.vx * dt;
      p.y = Math.max(2, p.y + p.vy * dt);
      p.z += p.vz * dt;
      const drag = 1 - 3 * dt;
      p.vx *= drag;
      p.vz *= drag;
      p.vy = p.vy * drag + 18 * dt;
      const a = p.life / p.max;
      this.sprite(p.x, p.y, p.z, p.size * (1 + (1 - a) * 1.5) * 3, p.color, a);
    }

    // Keep the lights that matter most: closest to the view centre, with a bias.
    const cx = this.cam.x;
    const cz = this.cam.z;
    const reach = this.dist * 1.6;
    const ls = this.lights
      .map((l) => ({ l, d: Math.hypot(l.x - cx, l.z - cz) - l.radius - l.bias }))
      .filter((e) => e.d < reach)
      .sort((a, b) => a.d - b.d)
      .slice(0, MAX_LIGHTS);
    this.lightCount = ls.length;
    ls.forEach(({ l }, i) => {
      this.lightPos.set([l.x, l.y, l.z, l.radius], i * 4);
      this.lightCol.set([l.color[0], l.color[1], l.color[2], 0], i * 4);
    });
  }

  /** Track a wizard's movement for a walking bob; returns its height offset. */
  private bob(key: number | "me", x: number, z: number, dt: number): number {
    let w = this.walkers.get(key);
    if (!w) {
      w = { x, z, move: 0, phase: Math.random() * TAU };
      this.walkers.set(key, w);
    }
    const speed = dt > 0 ? Math.hypot(x - w.x, z - w.z) / dt : 0;
    w.x = x;
    w.z = z;
    w.move += ((speed > 30 && speed < 1200 ? 1 : 0) - w.move) * Math.min(1, dt * 10);
    w.phase += dt * 13;
    return Math.abs(Math.sin(w.phase)) * 3 * w.move;
  }

  private render(now: number): void {
    const gl = this.gl;
    const game = this.game;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(BG[0], BG[1], BG[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);

    const fog: [number, number] = [this.dist * 1.25, this.dist * 2.6];
    const lit = (p: Program) => {
      gl.useProgram(p.prog);
      gl.uniformMatrix4fv(p.u("uViewProj"), false, this.viewProj);
      gl.uniform3fv(p.u("uEye"), this.eye);
      gl.uniform2fv(p.u("uFog"), fog);
      gl.uniform1i(p.u("uLightCount"), this.lightCount);
      gl.uniform4fv(p.u("uLightPos"), this.lightPos);
      gl.uniform4fv(p.u("uLightCol"), this.lightCol);
    };

    // Floor.
    const fp = this.floorProg;
    lit(fp);
    gl.uniform2f(fp.u("uWorld"), WORLD_W, WORLD_H);
    gl.uniform1f(fp.u("uTime"), this.time);
    gl.uniform4fv(fp.u("uShadeRect"), this.shadeRect);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.shadeTex);
    gl.uniform1i(fp.u("uShade"), 0);
    gl.bindVertexArray(this.floorVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Solid meshes.
    const mp = this.meshProg;
    lit(mp);
    const draw = (mesh: Mesh, model: Mat4, color: Vec3, emissive = 0, tint: [number, number, number, number] = [0, 0, 0, 0]) => {
      gl.uniformMatrix4fv(mp.u("uModel"), false, model);
      gl.uniform3fv(mp.u("uColor"), color);
      gl.uniform1f(mp.u("uEmissive"), emissive);
      gl.uniform4fv(mp.u("uTint"), tint);
      gl.bindVertexArray(mesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    };
    this.drawArena(draw);
    for (const m of game.meteors) {
      if (m.done) continue;
      const p = Math.min(1, Math.max(0, (now - m.t0) / (m.impact - m.t0)));
      const model = translate(identity(), ...meteorAt(m.x, m.y, p));
      rotateY(model, this.time * 3);
      rotateZ(model, this.time * 2);
      draw(this.mesh.ball, scale(model, 16, 16, 16), rgb("#ff8a3d"), 0.75);
    }
    const me = game.me;
    const wizards = (d: typeof draw) => {
      for (const r of game.remotes.values()) {
        if (!(r.flags & Flag.Alive)) continue;
        this.drawWizard(d, r.id, r.x, r.y, r.aim, r.color, r.flash, !!(r.flags & Flag.Slowed));
      }
      if (me.alive) this.drawWizard(d, "me", me.x, me.y, me.aim, game.color, game.hurtFlash, now < me.slowUntil);
    };
    // Silhouettes first: only the parts hidden behind scenery pass the GREATER test.
    gl.enable(gl.BLEND);
    gl.blendColor(0, 0, 0, 0.35);
    gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
    gl.depthFunc(gl.GREATER);
    gl.depthMask(false);
    wizards((mesh, model, color) => draw(mesh, model, color, 1));
    gl.disable(gl.BLEND);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    wizards(draw);

    // Ground decals.
    const dp = this.decalProg;
    gl.useProgram(dp.prog);
    gl.uniformMatrix4fv(dp.u("uViewProj"), false, this.viewProj);
    gl.bindVertexArray(this.quadVao);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    const decal = (x: number, z: number, r: number, c: Vec3, a: number, mode: number, width = 0.1, y = 0.6) => {
      gl.uniform4f(dp.u("uAt"), x, y, z, r);
      gl.uniform4f(dp.u("uColor"), c[0], c[1], c[2], a);
      gl.uniform1i(dp.u("uMode"), mode);
      gl.uniform1f(dp.u("uWidth"), width);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    // Blob shadows (premultiplied "over").
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const black: Vec3 = [0, 0, 0];
    for (const r of game.remotes.values()) if (r.flags & Flag.Alive) decal(r.x + 6, r.y + 7, PLAYER_R * 1.5, black, 0.6, 0);
    if (me.alive) decal(me.x + 6, me.y + 7, PLAYER_R * 1.5, black, 0.6, 0);
    for (const p of game.projectiles) decal(p.x + 8, p.y + 9, p.r * 2.2, black, 0.35, 0);
    // Glowing marks (additive).
    gl.blendFunc(gl.ONE, gl.ONE);
    for (const m of game.meteors) {
      if (m.done) continue;
      const p = Math.min(1, Math.max(0, (now - m.t0) / (m.impact - m.t0)));
      const red = rgb("#ff501e");
      decal(m.x, m.y, m.r, red, 0.1 + p * 0.18, 2);
      decal(m.x, m.y, m.r, rgb("#ff8c3c"), 0.5 + p * 0.4, 1, 0.04, 0.8);
      decal(m.x, m.y, Math.max(1, m.r * p), rgb("#ff8c3c"), 0.4 + p * 0.5, 1, 0.06, 0.9);
    }
    for (const r of game.remotes.values()) {
      if (!(r.flags & Flag.Alive)) continue;
      decal(r.x, r.y, PLAYER_R + 6, rgb(r.color), 0.35, 1, 0.12);
      if (r.flags & Flag.Slowed) decal(r.x, r.y, PLAYER_R + 10, rgb("#78dcff"), 0.7, 1, 0.12, 0.8);
      if (r.flags & Flag.Shielded) decal(r.x, r.y, PLAYER_R + 16, rgb("#fff0b4"), 0.5 + 0.3 * Math.sin(this.time * 12), 1, 0.06, 0.9);
    }
    if (me.alive) {
      decal(me.x, me.y, PLAYER_R + 6, [1, 1, 1], 0.55, 1, 0.14);
      if (now < me.slowUntil) decal(me.x, me.y, PLAYER_R + 10, rgb("#78dcff"), 0.7, 1, 0.12, 0.8);
      if (now < me.shieldUntil) decal(me.x, me.y, PLAYER_R + 16, rgb("#fff0b4"), 0.5 + 0.3 * Math.sin(this.time * 12), 1, 0.06, 0.9);
      const mw = game.mouseWorld();
      decal(mw.x, mw.y, 12, [1, 1, 1], 0.3, 1, 0.16);
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      const age = (this.time - r.t) / 0.5;
      if (age >= 1) {
        this.rings.splice(i, 1);
        continue;
      }
      const rad = r.r * (0.3 + age * 0.7);
      decal(r.x, r.z, rad, r.color, 1 - age, 1, Math.min(0.5, (4 * (1 - age) + 1) / rad), 1);
    }

    // Glow sprites.
    if (this.spriteCount) {
      const sp = this.spriteProg;
      gl.useProgram(sp.prog);
      gl.uniformMatrix4fv(sp.u("uViewProj"), false, this.viewProj);
      gl.uniform3fv(sp.u("uRight"), this.right);
      gl.uniform3fv(sp.u("uUp"), this.up);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.spriteData, 0, this.spriteCount * 8);
      gl.bindVertexArray(this.spriteVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.spriteCount);
    }
    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  private drawArena(draw: (mesh: Mesh, model: Mat4, color: Vec3, emissive?: number) => void): void {
    const M = this.mesh;
    const at = (x: number, y: number, z: number) => translate(identity(), x, y, z);
    for (const [i, o] of OBSTACLES.entries()) {
      if (o.kind === "circle") {
        if (i === 0) {
          // The central altar: two stepped tiers and a floating crystal.
          draw(M.cyl, scale(at(o.x, 0, o.y), o.r, 18, o.r), STONE_DARK);
          draw(M.cyl, scale(at(o.x, 18, o.y), o.r * 0.72, 16, o.r * 0.72), STONE);
          draw(M.cyl, scale(at(o.x, 34, o.y), o.r * 0.5, 5, o.r * 0.5), STONE_TRIM);
          const gem = at(o.x, 92 + Math.sin(this.time * 1.3) * 6, o.y);
          rotateY(gem, this.time * 0.8);
          draw(M.gem, scale(gem, 15, 28, 15), rgb("#b77bff"), 0.8);
          continue;
        }
        const hgt = obstacleHeight(o);
        draw(M.cyl, scale(at(o.x, 0, o.y), o.r * 1.14, 10, o.r * 1.14), STONE_DARK);
        draw(M.pillar, scale(at(o.x, 10, o.y), o.r, hgt - 22, o.r), STONE);
        draw(M.cyl, scale(at(o.x, hgt - 12, o.y), o.r * 1.1, 12, o.r * 1.1), STONE_TRIM);
      } else {
        const hgt = obstacleHeight(o);
        draw(M.box, scale(at(o.x + o.w / 2, 0, o.y + o.h / 2), o.w, hgt - 8, o.h), STONE);
        draw(M.box, scale(at(o.x + o.w / 2, hgt - 8, o.y + o.h / 2), o.w + 8, 8, o.h + 8), STONE_TRIM);
      }
    }
    // Arena walls with a trim, and braziers on top.
    const wall = (x: number, z: number, w: number, d: number) => {
      draw(M.box, scale(at(x, 0, z), w, WALL_H, d), STONE_DARK);
      draw(M.box, scale(at(x, WALL_H, z), w + 6, 6, d + 6), STONE_TRIM);
    };
    wall(WORLD_W / 2, -WALL_T / 2, WORLD_W + WALL_T * 2, WALL_T);
    wall(WORLD_W / 2, WORLD_H + WALL_T / 2, WORLD_W + WALL_T * 2, WALL_T);
    wall(-WALL_T / 2, WORLD_H / 2, WALL_T, WORLD_H);
    wall(WORLD_W + WALL_T / 2, WORLD_H / 2, WALL_T, WORLD_H);
    for (const [bx, bz] of this.braziers) {
      draw(M.robe, scale(at(bx, WALL_H + 6, bz), 9, 10, 9), STONE);
      draw(M.cyl, scale(at(bx, WALL_H + 16, bz), 13, 6, 13), rgb("#2a2420"));
    }
  }

  private drawWizard(
    draw: (mesh: Mesh, model: Mat4, color: Vec3, emissive?: number, tint?: [number, number, number, number]) => void,
    key: number | "me", x: number, z: number, aim: number, color: string, flash: number, slowed: boolean,
  ): void {
    const M = this.mesh;
    const w = this.walkers.get(key);
    const lift = w ? Math.abs(Math.sin(w.phase)) * 3 * w.move : 0;
    const lean = w ? -0.08 * w.move : 0;
    const base = rgb(color);
    const dark: Vec3 = [base[0] * 0.45, base[1] * 0.45, base[2] * 0.5];
    const tint: [number, number, number, number] = flash > 0 ? [1, 1, 1, Math.min(0.8, flash * 0.8)] : slowed ? [0.55, 0.85, 1, 0.35] : [0, 0, 0, 0];

    const root = translate(identity(), x, lift, z);
    rotateY(root, -aim);
    rotateZ(root, lean);
    const part = (dx: number, dy: number, dz: number) => translate(clone(root), dx, dy, dz);

    draw(M.robe, scale(part(0, 0, 0), 17, 32, 17), base, 0, tint);
    draw(M.cyl, scale(part(0, 14, 0), 13.5, 3, 13.5), dark, 0, tint);
    draw(M.ball, scale(part(0, 37, 0), 9, 9, 9), dark, 0, tint);
    // Glowing eyes under the hood.
    draw(M.ball, scale(part(7.2, 37.5, -3), 1.5, 1.8, 1.5), [1, 0.95, 0.8], 1);
    draw(M.ball, scale(part(7.2, 37.5, 3), 1.5, 1.8, 1.5), [1, 0.95, 0.8], 1);
    // Hat: brim and a cone leaning back.
    draw(M.cyl, scale(part(0, 43, 0), 16, 2, 16), dark, 0, tint);
    draw(M.cone, scale(rotateZ(part(0, 44, 0), 0.28), 10, 27, 10), base, 0, tint);
    // Staff in the right hand, leaning forward.
    draw(M.cyl, scale(rotateZ(part(6, 2, 13), -0.2), 1.7, 58, 1.7), rgb("#8a6b43"));
    draw(M.gem, scale(part(17.5, 59, 13), 4.5, 6, 4.5), base, 0.9);
  }

  // ---- overlay ----------------------------------------------------------------

  private drawOverlay(now: number, dt: number, mw: { x: number; y: number }): void {
    const g = this.g;
    const game = this.game;
    const me = game.me;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);

    // Names, levels and health above wizards.
    const label = (x: number, z: number, name: string, level: number, hp: number, maxHp: number, self: boolean) => {
      const s = this.toScreen(x, 92, z);
      if (!s) return;
      const bw = 46;
      const by = s.y;
      g.fillStyle = "rgba(0,0,0,0.6)";
      g.fillRect(s.x - bw / 2 - 1, by - 1, bw + 2, 6);
      const frac = Math.max(0, Math.min(1, hp / Math.max(1, maxHp)));
      g.fillStyle = frac > 0.5 ? "#5ee07a" : frac > 0.25 ? "#f0c541" : "#f0524f";
      g.fillRect(s.x - bw / 2, by, bw * frac, 4);
      g.font = "600 12px ui-rounded, system-ui, sans-serif";
      g.textAlign = "center";
      g.fillStyle = "rgba(0,0,0,0.7)";
      g.fillText(`${name} · ${level}`, s.x + 1, by - 5);
      g.fillStyle = self ? "#fff" : "#e8e2ff";
      g.fillText(`${name} · ${level}`, s.x, by - 6);
    };
    for (const r of game.remotes.values()) if (r.flags & Flag.Alive) label(r.x, r.y, r.name, r.level, r.hp, r.maxHp, false);
    if (me.alive) label(me.x, me.y, game.ctx.name, me.level, me.hp, game.st.maxHp, true);

    // Damage numbers rise from the hit.
    g.textAlign = "center";
    g.font = "700 16px ui-rounded, system-ui, sans-serif";
    for (let i = this.floaters.length - 1; i >= 0; i--) {
      const f = this.floaters[i];
      const age = this.time - f.t;
      if (age > 0.9) {
        this.floaters.splice(i, 1);
        continue;
      }
      const s = this.toScreen(f.x, 70 + age * 50, f.z);
      if (!s) continue;
      g.globalAlpha = 1 - age / 0.9;
      g.fillStyle = "#000";
      g.fillText(f.text, s.x + 1, s.y + 1);
      g.fillStyle = f.color;
      g.fillText(f.text, s.x, s.y);
    }
    g.globalAlpha = 1;

    // Crosshair at the cursor (the canvas hides the system cursor).
    if (me.alive) {
      const s = this.toScreen(mw.x, AIM_H, mw.y);
      if (s) {
        g.strokeStyle = "rgba(255,255,255,0.45)";
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(s.x, s.y, 9, 0, TAU);
        g.moveTo(s.x - 14, s.y);
        g.lineTo(s.x - 5, s.y);
        g.moveTo(s.x + 5, s.y);
        g.lineTo(s.x + 14, s.y);
        g.stroke();
      }
    }

    if (this.lost) {
      g.textAlign = "center";
      g.fillStyle = "#fff";
      g.font = "600 16px ui-rounded, system-ui, sans-serif";
      g.fillText("The 3D view was lost. Go back to the lobby and rejoin.", this.w / 2, this.h / 2 - 60);
    }
    this.overlay.draw(g, this.w, this.h, now, dt);
  }
}

/** The falling rock: in from the upper right, steep enough to stay on screen. */
function meteorAt(x: number, z: number, p: number): Vec3 {
  const fall = (1 - p) * 380;
  return [x + fall * 0.35, 18 + fall, z - fall * 0.1];
}

function obstacleHeight(o: (typeof OBSTACLES)[number]): number {
  if (o.kind === "circle") return o.r >= 80 ? 40 : 66 + o.r * 0.7;
  return 54;
}

function norm(v: Vec3): Vec3 {
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l];
}

function quad(gl: WebGL2RenderingContext, xy: number[]): WebGLVertexArrayObject {
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(xy), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  return vao;
}
