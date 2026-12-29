import { palette, people } from '@strata/design-tokens';
import * as THREE from 'three';
import { ALIAS, KIND } from './extract';
import { CELL } from './shelves';
import { type Rgb, rgb } from './tone';

/**
 * Figures of the kinds (S12 §9.3): each is its icon in the round — the sheet
 * of a note, the board on its foot, the list with a head and rows, the
 * hourglass of a task, the framed picture of an asset, the folder and the
 * suitcase of a project (07 §6.1). A kind is told by its silhouette first,
 * then by its colour; what is drawn on a face comes in as the figure grows.
 *
 * A figure stands at its origin, y up, and looks along +z; units are the
 * scene's, a figure fits a slot (0.62 wide, 0.56 high).
 *
 * The space itself is the core: the app's mark in the round (✅ Q-16-15), a
 * node of paper in a lime hexagon, both alight. Its unit is the node's radius.
 */

export type Shape =
  | 'note'
  | 'board'
  | 'checklist'
  | 'asset'
  | 'task'
  | 'network'
  | 'project'
  | 'core';

export const SHAPE_OF: Partial<Record<number, Shape>> = {
  [KIND.network]: 'network',
  [KIND.note]: 'note',
  [KIND.board]: 'board',
  [KIND.checklist]: 'checklist',
  [KIND.asset]: 'asset',
  [KIND.project]: 'project',
  [KIND.task]: 'task',
  [ALIAS[KIND.network]]: 'network',
  [ALIAS[KIND.project]]: 'project',
};

/** A figure's box, for the frame round it: half its width, its height, half its depth. */
export const BOX: Record<Shape, readonly [number, number, number]> = {
  note: [0.2, 0.54, 0.04],
  board: [0.31, 0.54, 0.07],
  checklist: [0.26, 0.55, 0.06],
  asset: [0.28, 0.42, 0.05],
  task: [0.2, 0.54, 0.2],
  network: [0.31, 0.48, 0.09],
  project: [0.31, 0.5, 0.1],
  core: [CELL, 2, CELL],
};

/** What a face is made of; from `noteFace` on something is drawn on it. */
const PART = {
  paper: 0,
  shade: 1,
  frame: 2,
  wood: 3,
  glass: 4,
  manila: 5,
  manilaBack: 6,
  leather: 7,
  strap: 8,
  head: 9,
  mat: 11,
  core: 12,
  cell: 13,
  rim: 14,
  noteFace: 20,
  boardFace: 21,
  listFace: 22,
  assetFace: 23,
  caseFace: 24,
} as const;

/** Bits of a figure's look (07 §4.5). */
export const LOOK = {
  /** Its own or its kind's colour is set: the parts that take one take it. */
  tint: 1,
  closed: 2,
  paused: 4,
  soon: 8,
  overdue: 16,
} as const;

/** Figures of one shape. */
export interface Figures {
  count: number;
  /** x, y, z of the foot. */
  base: Float32Array;
  /** Where it looks: x and z of its outward direction. */
  turn: Float32Array;
  /** Scale along its x, y, z. */
  size: Float32Array;
  tint: Float32Array;
  look: Float32Array;
  /** Pick id: body + 1; 0 — not pickable. */
  pick: Float32Array;
}

export function figures(count: number): Figures {
  return {
    count,
    base: new Float32Array(count * 3),
    turn: new Float32Array(count * 2),
    size: new Float32Array(count * 3).fill(1),
    tint: new Float32Array(count * 3),
    look: new Float32Array(count),
    pick: new Float32Array(count),
  };
}

/** The icons' own colours, taken to flat tones (07 §6.1). */
const TONES: Record<string, Rgb> = {
  paperTone: rgb(palette.paper),
  shadeTone: rgb('#b9b6ad'),
  frameTone: rgb('#55555c'),
  woodTone: rgb('#b9783f'),
  glassTone: rgb('#dfe9f2'),
  sandTone: rgb(people[3]),
  manilaTone: rgb('#dca878'),
  manilaBackTone: rgb('#a97d55'),
  leatherTone: rgb('#96601f'),
  strapTone: rgb('#4d3111'),
  headTone: rgb(people[0]),
  lineTone: rgb('#8f8d86'),
  inkTone: rgb(palette.ink600),
  stickerTone: rgb('#f0bf3c'),
  blueTone: rgb('#2f6fde'),
  redTone: rgb('#d8404a'),
  skyTone: rgb('#3fc6dd'),
  hillTone: rgb('#7db4f5'),
  soonTone: rgb(palette.yellow500),
  overdueTone: rgb(palette.red500),
  cellTone: rgb(palette.lime400),
  rimTone: rgb('#d3cfc4'),
};

interface Mesh {
  pos: number[];
  nrm: number[];
  uv: number[];
  part: number[];
}
type P3 = readonly [number, number, number];

function tri(m: Mesh, a: P3, b: P3, c: P3, part: number): void {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const l = Math.hypot(n[0] as number, n[1] as number, n[2] as number) || 1;
  for (const p of [a, b, c]) {
    m.pos.push(...p);
    m.nrm.push((n[0] as number) / l, (n[1] as number) / l, (n[2] as number) / l);
    // What is drawn on a face is drawn in the figure's own x and y.
    m.uv.push(p[0], p[1]);
    m.part.push(part);
  }
}

function quad(m: Mesh, a: P3, b: P3, c: P3, d: P3, part: number): void {
  tri(m, a, b, c, part);
  tri(m, a, c, d, part);
}

/** A box from corner to corner; its front may be of another part; nobody sees its floor. */
function box(m: Mesh, lo: P3, hi: P3, part: number, front = part, back = part): void {
  const [x0, y0, z0] = lo;
  const [x1, y1, z1] = hi;
  quad(m, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], front);
  quad(m, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], back);
  quad(m, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], part);
  quad(m, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], part);
  quad(m, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], part);
}

/** A flat shape cut from a sheet: its front and back, and its edge all round. */
function sheet(
  m: Mesh,
  pts: readonly (readonly [number, number])[],
  z0: number,
  z1: number,
  part: number,
  front: number,
): void {
  const [o] = pts;
  if (!o) return;
  for (let i = 1; i + 1 < pts.length; i++) {
    const [b, c] = [pts[i], pts[i + 1]];
    if (!b || !c) continue;
    tri(m, [...o, z1], [...b, z1], [...c, z1], front);
    tri(m, [...o, z0], [...c, z0], [...b, z0], part);
  }
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length];
    if (b) quad(m, [...a, z0], [...b, z0], [...b, z1], [...a, z1], part);
  });
}

/** A flat convex face with a rim `w` wide of another part. */
function framed(m: Mesh, pts: readonly P3[], w: number, part: number, rim: number): void {
  const [a, b, c] = pts;
  if (!a || !b || !c) return;
  const sub = (p: P3, q: P3): P3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  const cross = (p: P3, q: P3): P3 => [
    p[1] * q[2] - p[2] * q[1],
    p[2] * q[0] - p[0] * q[2],
    p[0] * q[1] - p[1] * q[0],
  ];
  const unit = (p: P3): P3 => {
    const l = Math.hypot(...p) || 1;
    return [p[0] / l, p[1] / l, p[2] / l];
  };
  const n = unit(cross(sub(b, a), sub(c, a)));
  const at = (i: number) => pts[(i + pts.length) % pts.length] as P3;
  // Each corner goes in along both its edges' inward normals.
  const inner = pts.map((p, i): P3 => {
    const u = unit(cross(n, sub(p, at(i - 1))));
    const v = unit(cross(n, sub(at(i + 1), p)));
    const k = w / (1 + u[0] * v[0] + u[1] * v[1] + u[2] * v[2]);
    return [p[0] + (u[0] + v[0]) * k, p[1] + (u[1] + v[1]) * k, p[2] + (u[2] + v[2]) * k];
  });
  const q = (i: number) => inner[(i + pts.length) % pts.length] as P3;
  for (let i = 1; i + 1 < pts.length; i++) tri(m, q(0), q(i), q(i + 1), part);
  for (let i = 0; i < pts.length; i++) quad(m, at(i), at(i + 1), q(i + 1), q(i), rim);
}

/** Six flat sides from one ring to another, and a lid on top. */
function drum(
  m: Mesh,
  r0: number,
  y0: number,
  r1: number,
  y1: number,
  part: number,
  lid: boolean,
): void {
  const at = (k: number, r: number, y: number): P3 => {
    const a = (k * Math.PI) / 3;
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  };
  for (let k = 0; k < 6; k++) {
    quad(m, at(k + 1, r0, y0), at(k, r0, y0), at(k, r1, y1), at(k + 1, r1, y1), part);
    if (lid) tri(m, [0, y1, 0], at(k + 1, r1, y1), at(k, r1, y1), part);
  }
}

const BUILD: Record<Shape, (m: Mesh) => void> = {
  note(m) {
    // A sheet with its corner folded.
    sheet(
      m,
      [
        [-0.2, 0],
        [0.2, 0],
        [0.2, 0.41],
        [0.07, 0.54],
        [-0.2, 0.54],
      ],
      -0.03,
      0.03,
      PART.shade,
      PART.noteFace,
    );
    tri(m, [0.07, 0.41, 0.034], [0.2, 0.41, 0.034], [0.07, 0.54, 0.034], PART.shade);
  },
  board(m) {
    box(m, [-0.21, 0, -0.07], [0.21, 0.05, 0.07], PART.wood);
    box(m, [-0.14, 0.05, -0.02], [-0.09, 0.13, 0.02], PART.wood);
    box(m, [0.09, 0.05, -0.02], [0.14, 0.13, 0.02], PART.wood);
    box(m, [-0.31, 0.13, -0.025], [0.31, 0.54, 0.025], PART.frame, PART.boardFace);
  },
  checklist(m) {
    box(m, [-0.22, 0, -0.03], [0.22, 0.45, 0.03], PART.shade, PART.listFace);
    box(m, [-0.26, 0.44, -0.055], [0.26, 0.55, 0.055], PART.head);
  },
  asset(m) {
    // A picture in a frame, leaning back a little.
    const lean = (p: P3): P3 => [p[0], p[1] * 0.985, p[2] - p[1] * 0.17 + 0.03];
    const flat: Mesh = { pos: [], nrm: [], uv: [], part: [] };
    box(flat, [-0.28, 0, -0.025], [0.28, 0.42, 0.025], PART.mat, PART.assetFace);
    for (let i = 0; i < flat.part.length; i += 3) {
      const at = (k: number): P3 => [
        flat.pos[k * 3] as number,
        flat.pos[k * 3 + 1] as number,
        flat.pos[k * 3 + 2] as number,
      ];
      const from = m.uv.length;
      tri(m, lean(at(i)), lean(at(i + 1)), lean(at(i + 2)), flat.part[i] as number);
      // The picture stays as it was drawn on the upright frame.
      for (let k = 0; k < 6; k++) m.uv[from + k] = flat.uv[i * 2 + k] as number;
    }
  },
  task(m) {
    drum(m, 0.2, 0, 0.2, 0.06, PART.wood, true);
    drum(m, 0.155, 0.06, 0.03, 0.27, PART.glass, false);
    drum(m, 0.03, 0.27, 0.155, 0.48, PART.glass, false);
    drum(m, 0.2, 0.48, 0.2, 0.54, PART.wood, true);
  },
  network(m) {
    // The back leaf with its tab, the front one lower.
    sheet(
      m,
      [
        [-0.31, 0],
        [0.31, 0],
        [0.31, 0.42],
        [-0.02, 0.42],
        [-0.07, 0.48],
        [-0.27, 0.48],
        [-0.31, 0.44],
      ],
      -0.09,
      -0.02,
      PART.manilaBack,
      PART.manilaBack,
    );
    box(m, [-0.31, 0, -0.02], [0.31, 0.36, 0.09], PART.manila);
  },
  project(m) {
    box(m, [-0.31, 0, -0.1], [0.31, 0.39, 0.1], PART.leather, PART.caseFace, PART.caseFace);
    box(m, [-0.13, 0.39, -0.025], [-0.08, 0.46, 0.025], PART.strap);
    box(m, [0.08, 0.39, -0.025], [0.13, 0.46, 0.025], PART.strap);
    box(m, [-0.13, 0.45, -0.025], [0.13, 0.5, 0.025], PART.strap);
  },
  core(m) {
    // A corner of it looks at the first viewer, as the bookcases' do: from any side it is a hexagon with a point up.
    const at = (k: number, r: number, y: number): P3 => {
      const a = (k * Math.PI) / 3;
      return [Math.sin(a) * r, y, Math.cos(a) * r];
    };
    const [r0, r1, y0, y1] = [CELL - 0.26, CELL, 0.92, 1.08];
    for (let k = 0; k < 6; k++) {
      for (const face of [
        [at(k, 1, 0.5), at(k + 1, 1, 0.5), at(k + 1, 1, 1.5), at(k, 1, 1.5)],
        [at(k, 1, 1.5), at(k + 1, 1, 1.5), [0, 2, 0]],
        [at(k + 1, 1, 0.5), at(k, 1, 0.5), [0, 0, 0]],
      ] as const)
        framed(m, face, 0.05, PART.core, PART.rim);
      quad(m, at(k, r1, y0), at(k + 1, r1, y0), at(k + 1, r1, y1), at(k, r1, y1), PART.cell);
      quad(m, at(k + 1, r0, y0), at(k, r0, y0), at(k, r0, y1), at(k + 1, r0, y1), PART.cell);
      quad(m, at(k, r1, y1), at(k + 1, r1, y1), at(k + 1, r0, y1), at(k, r0, y1), PART.cell);
      quad(m, at(k + 1, r1, y0), at(k, r1, y0), at(k, r0, y0), at(k + 1, r0, y0), PART.cell);
    }
  },
};

/** A shape's geometry: position, normal, uv, part; flat normals. */
export function shapeGeometry(shape: Shape): THREE.BufferGeometry {
  const m: Mesh = { pos: [], nrm: [], uv: [], part: [] };
  BUILD[shape](m);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(m.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(m.nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(m.uv, 2));
  g.setAttribute('part', new THREE.Float32BufferAttribute(m.part, 1));
  return g;
}

/** Bookcases that stand in the way go down into the ground, their roofs level with it (S12 §9.4). */
export const SINK_WIDTH = 1024;
export const SINK_GLSL = /* glsl */ `
uniform highp sampler2D sinkTex;
in float iTower;
float sunk() {
  int t = int(iTower + 0.5);
  return texelFetch(sinkTex, ivec2(t % ${SINK_WIDTH}, t / ${SINK_WIDTH}), 0).r;
}
`;

const FIGURE_VS = /* glsl */ `
precision highp float;
precision highp int;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
${SINK_GLSL}
in vec3 position;
in vec3 normal;
in vec2 uv;
in float part;
in vec3 iBase;
in vec2 iTurn;
in vec3 iSize;
in vec3 iTint;
in float iLook;
in float iPick;
out vec3 vNormal;
out vec2 vUv;
out float vPart;
out vec3 vTint;
out float vLook;
out float vPick;
/* Its own x runs along the shelf to the right, its z out of the side. */
vec3 turned(vec3 p) {
  return vec3(p.x * iTurn.y + p.z * iTurn.x, p.y, p.z * iTurn.y - p.x * iTurn.x);
}
void main() {
  vNormal = turned(normal);
  vUv = uv;
  vPart = part;
  vTint = iTint;
  vLook = iLook;
  vPick = iPick;
  vec3 at = turned(position * iSize) + iBase;
  at.y -= sunk();
  gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.0);
}
`;

const FIGURE_FS = /* glsl */ `
precision highp float;
precision highp int;
in vec3 vNormal;
in vec2 vUv;
in float vPart;
in vec3 vTint;
in float vLook;
in float vPick;
${Object.keys(TONES)
  .map((k) => `uniform vec3 ${k};`)
  .join('\n')}
uniform vec3 lightDir;
uniform vec3 bgTone;
layout(location = 0) out highp vec4 outTone;
layout(location = 1) out highp vec4 outPick;

vec4 packId(float id) {
  float n = floor(id + 0.5);
  float r = mod(n, 256.0);
  float g = mod(floor(n / 256.0), 256.0);
  float b = floor(n / 65536.0);
  return vec4(r, g, b, 255.0) / 255.0;
}

/* 1 inside the box round c with half sides h. */
float within(vec2 p, vec2 c, vec2 h) {
  vec2 d = abs(p - c);
  return d.x <= h.x && d.y <= h.y ? 1.0 : 0.0;
}

void main() {
  int look = int(vLook + 0.5);
  int part = int(vPart + 0.5);
  bool tinted = (look & 1) != 0;
  bool closed = (look & 2) != 0;
  vec2 p = vUv;
  /* Scene pixels to a unit of the figure: what is drawn comes in as they grow, or it would shimmer. */
  float px = 1.0 / max(fwidth(p.y), 1e-5);
  float coarse = smoothstep(15.0, 24.0, px);
  float fine = smoothstep(34.0, 52.0, px);
  bool due = !closed && (look & 24) != 0;
  vec3 dueTone = (look & 16) != 0 ? overdueTone : soonTone;
  vec3 tone = paperTone;
  if (part == 1) tone = shadeTone;
  else if (part == 2) tone = tinted ? vTint : frameTone;
  else if (part == 3) tone = due ? dueTone : (tinted ? vTint : woodTone);
  else if (part == 4) {
    /* The sand runs down as the deadline nears; over, it is all below. */
    float up = closed || (look & 16) != 0 ? 0.0 : ((look & 8) != 0 ? 0.33 : 0.42);
    float low = closed || (look & 16) != 0 ? 0.2 : ((look & 8) != 0 ? 0.15 : 0.1);
    bool sand = p.y > 0.27 ? p.y < up : p.y < low;
    tone = sand ? (due ? dueTone : sandTone) : glassTone;
  }
  else if (part == 5) tone = tinted ? vTint : manilaTone;
  else if (part == 6) tone = tinted ? vTint * 0.72 : manilaBackTone;
  else if (part == 7) tone = tinted ? vTint : leatherTone;
  else if (part == 8) tone = tinted ? vTint * 0.5 : strapTone;
  else if (part == 9) tone = tinted ? vTint : headTone;
  else if (part == 11) tone = tinted ? vTint : paperTone;
  else if (part == 13) tone = cellTone;
  else if (part == 14) tone = rimTone;
  else if (part == 20) {
    float lines = 0.0;
    lines += within(p, vec2(-0.06, 0.45), vec2(0.07, 0.014));
    lines += within(p, vec2(-0.045, 0.37), vec2(0.085, 0.014));
    lines += within(p, vec2(0.0, 0.29), vec2(0.13, 0.014));
    lines += within(p, vec2(-0.02, 0.21), vec2(0.11, 0.014));
    lines += within(p, vec2(0.0, 0.13), vec2(0.13, 0.014));
    lines += within(p, vec2(-0.07, 0.055), vec2(0.06, 0.014));
    tone = mix(tone, lineTone, lines * fine);
    if (tinted && p.y > 0.5) tone = vTint;
  }
  else if (part == 21) {
    vec2 q = abs(p - vec2(0.0, 0.335));
    if (q.x > 0.285 || q.y > 0.18) tone = tinted ? vTint : frameTone;
    else {
      tone = mix(tone, stickerTone, within(p, vec2(-0.16, 0.415), vec2(0.075, 0.065)) * coarse);
      float ring = within(p, vec2(0.15, 0.415), vec2(0.075, 0.065)) * (1.0 - within(p, vec2(0.15, 0.415), vec2(0.035, 0.028)) * fine);
      tone = mix(tone, blueTone, ring * coarse);
      float wave = 0.235 + 0.035 * (abs(fract(p.x * 5.0) * 2.0 - 1.0) * 2.0 - 1.0);
      if (abs(p.x) < 0.23 && abs(p.y - wave) < 0.018) tone = mix(tone, redTone, fine);
    }
  }
  else if (part == 22) {
    float rows = 0.0;
    for (int i = 0; i < 4; i++) {
      float y = 0.375 - 0.095 * float(i);
      rows += within(p, vec2(-0.145, y), vec2(0.026, 0.026)) + within(p, vec2(0.045, y), vec2(0.115, 0.014));
    }
    tone = mix(tone, inkTone, rows * fine);
  }
  else if (part == 23) {
    vec2 q = abs(p - vec2(0.0, 0.21));
    if (q.x > 0.235 || q.y > 0.165) tone = tinted ? vTint : paperTone;
    else {
      tone = skyTone;
      if (p.y < 0.31 - abs(p.x - 0.09) * 1.05) tone = mix(tone, hillTone, coarse);
      if (p.y < 0.2 - abs(p.x + 0.1) * 0.9) tone = mix(tone, blueTone, coarse);
      tone = mix(tone, stickerTone, within(p, vec2(-0.13, 0.3), vec2(0.045, 0.04)) * coarse);
    }
  }
  else if (part == 24) {
    tone = tinted ? vTint : leatherTone;
    vec3 strap = tinted ? vTint * 0.5 : strapTone;
    float belt = within(p, vec2(-0.16, 0.2), vec2(0.028, 0.2)) + within(p, vec2(0.16, 0.2), vec2(0.028, 0.2));
    tone = mix(tone, due ? dueTone : strap, belt * coarse);
    vec2 q = abs(p - vec2(0.0, 0.195));
    if (q.x > 0.25 && q.y > 0.135) tone = mix(tone, stickerTone, fine);
  }
  if (closed) tone = vec3(0.26 + 0.3 * dot(tone, vec3(0.3, 0.59, 0.11)));
  if ((look & 4) != 0) tone = mix(mix(tone, vec3(dot(tone, vec3(0.3, 0.59, 0.11))), 0.7), bgTone, 0.45);
  /* Flat by the face's turn to the light over the viewer's left shoulder. */
  float s = clamp(0.75 + 0.36 * dot(normalize(vNormal), lightDir), 0.5, 1.0);
  /* The core shines by itself: its faces differ by a step only. */
  if (part >= 12 && part <= 14) s = 0.5 + 0.5 * s;
  outTone = vec4(tone * s, 1.0);
  outPick = packId(vPick);
}
`;

/** One material for all figures; the camera sets `lightDir`. */
export function figureMaterial(bg: Rgb, sink: THREE.IUniform): THREE.RawShaderMaterial {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: FIGURE_VS,
    fragmentShader: FIGURE_FS,
    side: THREE.DoubleSide,
    uniforms: {
      ...Object.fromEntries(
        Object.entries(TONES).map(([k, t]) => [k, { value: new THREE.Vector3(...t) }]),
      ),
      bgTone: { value: new THREE.Vector3(...bg) },
      lightDir: { value: new THREE.Vector3(0, 1, 0) },
      sinkTex: sink,
    },
  });
}

/** Shapes' instances as one mesh. */
export function figureMesh(
  shape: Shape,
  f: Figures,
  tower: Float32Array,
  material: THREE.Material,
): THREE.Mesh {
  const g = new THREE.InstancedBufferGeometry();
  const base = shapeGeometry(shape);
  for (const a of ['position', 'normal', 'uv', 'part']) g.setAttribute(a, base.getAttribute(a));
  g.setAttribute('iBase', new THREE.InstancedBufferAttribute(f.base, 3));
  g.setAttribute('iTurn', new THREE.InstancedBufferAttribute(f.turn, 2));
  g.setAttribute('iSize', new THREE.InstancedBufferAttribute(f.size, 3));
  g.setAttribute('iTint', new THREE.InstancedBufferAttribute(f.tint, 3));
  g.setAttribute('iLook', new THREE.InstancedBufferAttribute(f.look, 1));
  g.setAttribute('iPick', new THREE.InstancedBufferAttribute(f.pick, 1));
  g.setAttribute('iTower', new THREE.InstancedBufferAttribute(tower, 1));
  g.instanceCount = f.count;
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  return mesh;
}
