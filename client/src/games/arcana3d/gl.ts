// A tiny WebGL2 toolkit for Arcana 3D: column-major 4×4 matrices, shader
// programs, flat-shaded low-poly meshes and CSS colour parsing. No dependencies.

export type Mat4 = Float32Array;
export type Vec3 = [number, number, number];

export function identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

export function perspective(fovy: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovy / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
}

export function lookAt(eye: Vec3, center: Vec3, up: Vec3): Mat4 {
  let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
  let l = Math.hypot(zx, zy, zz);
  zx /= l; zy /= l; zz /= l;
  let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
  l = Math.hypot(xx, xy, xz);
  xx /= l; xy /= l; xz /= l;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  const m = new Float32Array(16);
  m[0] = xx; m[1] = yx; m[2] = zx;
  m[4] = xy; m[5] = yy; m[6] = zy;
  m[8] = xz; m[9] = yz; m[10] = zz;
  m[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  m[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  m[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  m[15] = 1;
  return m;
}

export function mul(a: Mat4, b: Mat4): Mat4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return o;
}

export function invert(m: Mat4): Mat4 | null {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  det = 1 / det;
  return new Float32Array([
    (a11 * b11 - a12 * b10 + a13 * b09) * det, (a02 * b10 - a01 * b11 - a03 * b09) * det,
    (a31 * b05 - a32 * b04 + a33 * b03) * det, (a22 * b04 - a21 * b05 - a23 * b03) * det,
    (a12 * b08 - a10 * b11 - a13 * b07) * det, (a00 * b11 - a02 * b08 + a03 * b07) * det,
    (a32 * b02 - a30 * b05 - a33 * b01) * det, (a20 * b05 - a22 * b02 + a23 * b01) * det,
    (a10 * b10 - a11 * b08 + a13 * b06) * det, (a01 * b08 - a00 * b10 - a03 * b06) * det,
    (a30 * b04 - a31 * b02 + a33 * b00) * det, (a21 * b02 - a20 * b04 - a23 * b00) * det,
    (a11 * b07 - a10 * b09 - a12 * b06) * det, (a00 * b09 - a01 * b07 + a02 * b06) * det,
    (a31 * b01 - a30 * b03 - a32 * b00) * det, (a20 * b03 - a21 * b01 + a22 * b00) * det,
  ]);
}

/** Apply `m` to a point (w = 1) and return the homogeneous result. */
export function apply(m: Mat4, x: number, y: number, z: number): [number, number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
    m[3] * x + m[7] * y + m[11] * z + m[15],
  ];
}

// In-place right-multiplications, so `translate(rotateY(m, a), …)` reads parent → child.

export function translate(m: Mat4, x: number, y: number, z: number): Mat4 {
  for (let r = 0; r < 4; r++) m[12 + r] += m[r] * x + m[4 + r] * y + m[8 + r] * z;
  return m;
}

export function scale(m: Mat4, x: number, y: number, z: number): Mat4 {
  for (let r = 0; r < 4; r++) {
    m[r] *= x;
    m[4 + r] *= y;
    m[8 + r] *= z;
  }
  return m;
}

function rotate(m: Mat4, a: number, i: number, j: number): Mat4 {
  // Columns i and j become c·i + s·j and c·j − s·i.
  const c = Math.cos(a);
  const s = Math.sin(a);
  for (let r = 0; r < 4; r++) {
    const u = m[i * 4 + r];
    const v = m[j * 4 + r];
    m[i * 4 + r] = c * u + s * v;
    m[j * 4 + r] = c * v - s * u;
  }
  return m;
}

/** Rotation about +X (Y toward Z). */
export const rotateX = (m: Mat4, a: number) => rotate(m, a, 1, 2);
/** Rotation about +Y (Z toward X); `rotateY(m, -a)` turns +X toward +Z by `a`. */
export const rotateY = (m: Mat4, a: number) => rotate(m, a, 2, 0);
/** Rotation about +Z (X toward Y). */
export const rotateZ = (m: Mat4, a: number) => rotate(m, a, 0, 1);

export const clone = (m: Mat4): Mat4 => new Float32Array(m);

// ---- shaders -----------------------------------------------------------------

export interface Program {
  prog: WebGLProgram;
  u(name: string): WebGLUniformLocation | null;
}

export function program(gl: WebGL2RenderingContext, vs: string, fs: string): Program {
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`shader: ${gl.getShaderInfoLog(s)}`);
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`link: ${gl.getProgramInfoLog(prog)}`);
  const cache = new Map<string, WebGLUniformLocation | null>();
  return {
    prog,
    u(name) {
      let l = cache.get(name);
      if (l === undefined) {
        l = gl.getUniformLocation(prog, name);
        cache.set(name, l);
      }
      return l;
    },
  };
}

// ---- meshes ------------------------------------------------------------------

export interface Mesh {
  vao: WebGLVertexArrayObject;
  count: number;
}

/**
 * Upload triangles (9 floats each) as a flat-shaded mesh: every face gets its own
 * normal, pointed away from `inside` (the shapes are convex), for a faceted look.
 */
export function flatMesh(gl: WebGL2RenderingContext, tris: number[], inside: Vec3): Mesh {
  const n = tris.length / 9;
  const data = new Float32Array(n * 18);
  for (let t = 0; t < n; t++) {
    const p = tris.slice(t * 9, t * 9 + 9);
    const ux = p[3] - p[0], uy = p[4] - p[1], uz = p[5] - p[2];
    const vx = p[6] - p[0], vy = p[7] - p[1], vz = p[8] - p[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    const cx = (p[0] + p[3] + p[6]) / 3 - inside[0];
    const cy = (p[1] + p[4] + p[7]) / 3 - inside[1];
    const cz = (p[2] + p[5] + p[8]) / 3 - inside[2];
    if (nx * cx + ny * cy + nz * cz < 0) {
      nx = -nx; ny = -ny; nz = -nz;
    }
    for (let v = 0; v < 3; v++) data.set([p[v * 3], p[v * 3 + 1], p[v * 3 + 2], nx, ny, nz], (t * 3 + v) * 6);
  }
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
  gl.bindVertexArray(null);
  return { vao, count: n * 3 };
}

/** A capped frustum along +Y from 0 to 1: bottom radius 1, top radius `top` (0 = cone). */
export function frustum(gl: WebGL2RenderingContext, segments: number, top: number): Mesh {
  const t: number[] = [];
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
    t.push(c0, 0, s0, c1, 0, s1, c1 * top, 1, s1 * top);
    if (top > 0) {
      t.push(c0, 0, s0, c1 * top, 1, s1 * top, c0 * top, 1, s0 * top);
      t.push(0, 1, 0, c0 * top, 1, s0 * top, c1 * top, 1, s1 * top);
    }
    t.push(0, 0, 0, c1, 0, s1, c0, 0, s0);
  }
  return flatMesh(gl, t, [0, 0.4, 0]);
}

/** A box spanning x, z ∈ [-0.5, 0.5] and y ∈ [0, 1]. */
export function box(gl: WebGL2RenderingContext): Mesh {
  const v = (x: number, y: number, z: number) => [x - 0.5, y, z - 0.5];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
  const t = [
    ...quad(v(0, 0, 0), v(1, 0, 0), v(1, 1, 0), v(0, 1, 0)),
    ...quad(v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)),
    ...quad(v(0, 0, 0), v(0, 0, 1), v(0, 1, 1), v(0, 1, 0)),
    ...quad(v(1, 0, 0), v(1, 0, 1), v(1, 1, 1), v(1, 1, 0)),
    ...quad(v(0, 1, 0), v(1, 1, 0), v(1, 1, 1), v(0, 1, 1)),
    ...quad(v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1)),
  ];
  return flatMesh(gl, t, [0, 0.5, 0]);
}

/** A unit sphere centred on the origin, `rings` × `segments` facets. */
export function sphere(gl: WebGL2RenderingContext, rings: number, segments: number): Mesh {
  const p = (i: number, j: number) => {
    const th = (i / rings) * Math.PI;
    const ph = (j / segments) * Math.PI * 2;
    return [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
  };
  const t: number[] = [];
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < segments; j++) {
      const a = p(i, j), b = p(i + 1, j), c = p(i + 1, j + 1), d = p(i, j + 1);
      if (i > 0) t.push(...a, ...b, ...d);
      if (i < rings - 1) t.push(...b, ...c, ...d);
    }
  }
  return flatMesh(gl, t, [0, 0, 0]);
}

/** A unit octahedron (a crystal), centred on the origin. */
export function octahedron(gl: WebGL2RenderingContext): Mesh {
  const ring = [[1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1]];
  const t: number[] = [];
  for (let i = 0; i < 4; i++) {
    const a = ring[i], b = ring[(i + 1) % 4];
    t.push(0, 1, 0, ...a, ...b, 0, -1, 0, ...a, ...b);
  }
  return flatMesh(gl, t, [0, 0, 0]);
}

// ---- colours -----------------------------------------------------------------

const colors = new Map<string, Vec3>();
let probe: CanvasRenderingContext2D | null = null;

/** Any opaque CSS colour (hex, hsl, names) as linear-ish 0..1 RGB. */
export function rgb(css: string): Vec3 {
  let c = colors.get(css);
  if (c) return c;
  probe ??= document.createElement("canvas").getContext("2d")!;
  probe.fillStyle = "#000";
  probe.fillStyle = css;
  const hex = String(probe.fillStyle);
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
  c = m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : [1, 1, 1];
  colors.set(css, c);
  return c;
}
