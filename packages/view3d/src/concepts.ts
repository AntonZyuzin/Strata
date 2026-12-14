import { palette, people } from '@strata/design-tokens';
import { FLAG, isCluster, KIND, STATE, type StarMapExtract } from './extract';
import {
  cellX,
  cellZ,
  childrenOf,
  loomLayout,
  radiusFor,
  reliefLayout,
  spiralUpTo,
  type TreeShape,
} from './hexes';
import { type Lines, type Rgb, rgb, type Solids, STYLE, solids } from './pixelview';

/**
 * Scenes of the three concepts of the 3D view spike (S12 §3) on one pixel
 * pipeline: «Соты» (the relief), «Этажи» (trays of canvases), «Стан»
 * (spindles and threads). Each is built from the 3D extract (08 §8.3) at
 * once — no physics — and says where each body's wires start and where its
 * label stands.
 */

export type ConceptId = 'relief' | 'floors' | 'loom';
export const CONCEPTS: readonly ConceptId[] = ['relief', 'floors', 'loom'];

export interface SpaceModel {
  x: StarMapExtract;
  names: readonly string[];
  /** A node's own colour: an index into the people palette (07 §2.2), −1 — none. */
  color?: Int8Array;
}

export interface Anchor {
  body: number;
  x: number;
  y: number;
  z: number;
  /** Bigger first when labels collide. */
  weight: number;
  /** A folder's or project's label: an inverse plate. */
  plate: boolean;
  /** How wide its body is, world units: a plateau's name waits until the plateau is big enough. */
  r: number;
  /** Its own text instead of the body's name: a bundle's count, «×12». */
  text?: string;
  /** A top group's name: shown at any zoom while there is room (S12 §3.3). */
  always?: boolean;
}

/** How a link bends: up over the relief, or in across the loom's ring. */
export type Bow = 'up' | 'centre';

export interface ConceptScene {
  solids: { name: string; flatTop: boolean; s: Solids }[];
  lines: { name: string; l: Lines }[];
  /** Where a body's wires leave: x, y, z per body. */
  ends: Float32Array;
  anchors: Anchor[];
  bounds: { x: number; y: number; z: number; r: number };
  bow?: Bow;
  /** Where to look at a body from, x and z per body: a flight to it comes from that side (S12 §3.3). */
  view?: Float32Array;
}

const T = {
  paper: rgb(palette.paper),
  fog: rgb(palette.fogText),
  muted: rgb(palette.gray200),
  done: rgb(palette.gray250),
  doneSide: rgb(palette.gray400),
  yellow: rgb(palette.yellow500),
  red: rgb(palette.red500),
  lime: rgb(palette.lime400),
};
/** Plateau tops by depth: the Chrome's surfaces, a step lighter each level, capped. */
const LEVELS: Rgb[] = ['#1a1a1c', '#26262a', '#303035', '#3a3a3f', '#444449'].map(rgb);
const kindTone: Partial<Record<number, Rgb>> = {
  [KIND.task]: rgb(people[3]),
  [KIND.project]: rgb(people[4]),
  [KIND.checklist]: rgb(people[0]),
};

export function treeOf(x: StarMapExtract): TreeShape {
  const extra = new Uint32Array(x.count);
  const ap = x.appear ?? new Uint32Array();
  for (let i = 1; i < ap.length; i += 2) {
    const net = ap[i] as number;
    extra[net] = (extra[net] ?? 0) + 1;
  }
  return {
    count: x.count,
    primaryNet: x.primaryNet,
    isCluster: (b) => isCluster(x.kind[b] ?? 0),
    extra,
  };
}

function put(t: Float32Array, i: number, c: Rgb): void {
  t[i * 3] = c[0];
  t[i * 3 + 1] = c[1];
  t[i * 3 + 2] = c[2];
}

/** A node's look as a column: height, top, rim (band or state), style bits. */
function nodeLook(
  m: SpaceModel,
  b: number,
): { h: number; top: Rgb; rim: Rgb; side: Rgb; style: number } {
  const kind = m.x.kind[b] ?? KIND.note;
  const flags = m.x.flags[b] ?? 0;
  const state = m.x.state[b] ?? STATE.plain;
  let h = kind === KIND.task ? 0.46 : kind === KIND.asset ? 0.24 : kind === KIND.note ? 0.28 : 0.34;
  let style = 0;
  let rim: Rgb = T.paper;
  const own = m.color?.[b] ?? -1;
  const tint = own >= 0 ? rgb(people[own] ?? people[0]) : kindTone[kind];
  if (tint) {
    rim = tint;
    style |= STYLE.band;
  }
  if (flags & FLAG.key) {
    h += 0.42;
    style |= STYLE.key;
  }
  if (state === STATE.closed)
    return { h: 0.08, top: T.done, rim: T.done, side: T.doneSide, style: 0 };
  if (flags & FLAG.pause) {
    h *= 0.8;
    style |= STYLE.paused;
  }
  if (state === STATE.soon || state === STATE.today) {
    rim = T.yellow;
    style |= STYLE.band;
  } else if (state === STATE.overdue) {
    rim = T.red;
    style |= STYLE.band;
  }
  return { h, top: T.paper, rim, side: T.paper, style };
}

/** The control point of a link's arc: over a lift, or pulled in towards the ring's centre. */
function control(ax: number, ay: number, az: number, bx: number, by: number, bz: number, bow: Bow) {
  if (bow === 'centre') return [(ax + bx) * 0.15, (ay + by) / 2 + 0.4, (az + bz) * 0.15] as const;
  const lift = 0.8 + Math.hypot(bx - ax, bz - az) * 0.14;
  return [(ax + bx) / 2, Math.max(ay, by) + lift, (az + bz) / 2] as const;
}

/** Quadratic arcs, `seg` segments each: from a to b over a lift. */
export function arcs(
  pairs: readonly [number, number, number, number, number, number, number, Rgb][],
  seg = 14,
  bow: Bow = 'up',
): Lines {
  const pos = new Float32Array(pairs.length * seg * 6);
  const color = new Float32Array(pairs.length * seg * 6);
  const weak = new Float32Array(pairs.length * seg * 2);
  let k = 0;
  for (const [ax, ay, az, bx, by, bz, d, c] of pairs) {
    const [mx, my, mz] = control(ax, ay, az, bx, by, bz, bow);
    let px = ax;
    let py = ay;
    let pz = az;
    for (let i = 1; i <= seg; i++) {
      const t = i / seg;
      const u = 1 - t;
      const x = u * u * ax + 2 * u * t * mx + t * t * bx;
      const y = u * u * ay + 2 * u * t * my + t * t * by;
      const z = u * u * az + 2 * u * t * mz + t * t * bz;
      pos.set([px, py, pz, x, y, z], k * 6);
      color.set([c[0], c[1], c[2], c[0], c[1], c[2]], k * 6);
      weak[k * 2] = d;
      weak[k * 2 + 1] = d;
      k++;
      px = x;
      py = y;
      pz = z;
    }
  }
  return { pos, color, weak };
}

/** Top cluster of each body: the root's child it is under, or the root. */
function topsOf(m: SpaceModel): Int32Array {
  const n = m.x.count;
  const top = new Int32Array(n);
  for (let b = 1; b < n; b++) {
    const p = m.x.primaryNet[b] ?? 0;
    top[b] = p <= 0 ? (isCluster(m.x.kind[b] ?? 0) ? b : 0) : (top[p] ?? 0);
  }
  return top;
}

/** Wires between top clusters, bundled: a dark arc for a few, a bright one for many. */
function bundles(
  m: SpaceModel,
  ends: Float32Array,
  top: Int32Array,
  limit = 16,
  bow: Bow = 'up',
  keep?: (a: number, b: number) => boolean,
): Lines {
  const count = new Map<number, number>();
  const e = m.x.edges;
  for (let i = 0; i + 1 < e.length; i += 2) {
    let a = top[e[i] as number] ?? 0;
    let b = top[e[i + 1] as number] ?? 0;
    if (a === b || (keep && !keep(a, b))) continue;
    if (a > b) [a, b] = [b, a];
    const key = a * m.x.count + b;
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  const pairs: [number, number, number, number, number, number, number, Rgb][] = [];
  // The strongest links only (S12 §3.1): a selected plateau shows all of its own.
  const strong = [...count].sort((a, b) => b[1] - a[1]).slice(0, limit);
  for (const [key, c] of strong) {
    const a = Math.floor(key / m.x.count);
    const b = key % m.x.count;
    pairs.push([
      ends[a * 3] as number,
      ends[a * 3 + 1] as number,
      ends[a * 3 + 2] as number,
      ends[b * 3] as number,
      ends[b * 3 + 1] as number,
      ends[b * 3 + 2] as number,
      c >= 8 ? 0 : c >= 3 ? 1 : 2,
      T.muted,
    ]);
  }
  return arcs(pairs, 14, bow);
}

/** What the scene spans: the box of the bodies' ends, a sphere round it. */
function boundsOf(ends: Float32Array, pad: number): ConceptScene['bounds'] {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < ends.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = ends[i + k] as number;
      lo[k] = Math.min(lo[k] as number, v);
      hi[k] = Math.max(hi[k] as number, v);
    }
  }
  if (!((lo[0] as number) <= (hi[0] as number))) return { x: 0, y: 0, z: 0, r: 4 };
  const c = lo.map((v, k) => (v + (hi[k] as number)) / 2) as [number, number, number];
  let r = 0;
  for (let i = 0; i + 2 < ends.length; i += 3) {
    r = Math.max(
      r,
      Math.hypot(
        (ends[i] as number) - c[0],
        (ends[i + 1] as number) - c[1],
        (ends[i + 2] as number) - c[2],
      ),
    );
  }
  return { x: c[0], y: c[1], z: c[2], r: r + pad };
}

/** Steps between plateaus. */
const STEP = 0.55;

/** «Соты» (S12 §3.1). */
export function reliefScene(m: SpaceModel): ConceptScene {
  const x = m.x;
  const n = x.count;
  const tree = treeOf(x);
  const lay = reliefLayout(tree);
  const kids = childrenOf(tree);
  const clusters = [...lay.clusters];
  const leaves: number[] = [];
  for (let b = 0; b < n; b++) if (!tree.isCluster(b)) leaves.push(b);
  // Appearances: a dashed cell in each network the node also lies in, after its leaves.
  const ghosts: [number, number, number][] = [];
  const used = new Map<number, number>();
  const ap = x.appear ?? new Uint32Array();
  for (let i = 0; i + 1 < ap.length; i += 2) {
    const b = ap[i] as number;
    const net = ap[i + 1] as number;
    let own = 0;
    for (const c of kids[net] ?? []) if (!tree.isCluster(c)) own++;
    const k = own + (used.get(net) ?? 0);
    used.set(net, (used.get(net) ?? 0) + 1);
    const s = spiralUpTo(radiusFor(Math.max(1, lay.leaves[net] as number)));
    if (k * 2 + 1 >= s.length) continue;
    ghosts.push([
      b,
      (lay.hub[net * 2] as number) + (s[k * 2] as number),
      (lay.hub[net * 2 + 1] as number) + (s[k * 2 + 1] as number),
    ]);
  }
  const plates = solids(clusters.length);
  clusters.forEach((c, i) => {
    const q = lay.cell[c * 2] as number;
    const r = lay.cell[c * 2 + 1] as number;
    const lv = lay.level[c] as number;
    const y0 = c === 0 ? -0.6 : (lv - 1) * STEP;
    const h = c === 0 ? 0.6 : STEP;
    plates.base.set([cellX(q, r), y0, cellZ(r)], i * 3);
    const kind = x.kind[c] ?? KIND.network;
    const own = m.color?.[c] ?? -1;
    const tint = own >= 0 ? rgb(people[own] ?? people[0]) : kindTone[kind];
    plates.dim.set([h, (lay.radius[c] as number) - 0.1, tint ? STYLE.band : 0], i * 3);
    const tone = LEVELS[Math.min(lv, LEVELS.length - 1)] as Rgb;
    put(plates.top, i, tone);
    put(plates.rim, i, tint ?? T.paper);
    put(plates.side, i, [tone[0] * 0.85, tone[1] * 0.85, tone[2] * 0.85]);
    plates.pick[i] = c + 1;
  });
  const cols = solids(leaves.length + ghosts.length);
  const ends = new Float32Array(n * 3);
  leaves.forEach((b, i) => {
    const q = lay.cell[b * 2] as number;
    const r = lay.cell[b * 2 + 1] as number;
    const y0 = (lay.level[b] as number) * STEP;
    const look = nodeLook(m, b);
    cols.base.set([cellX(q, r), y0, cellZ(r)], i * 3);
    cols.dim.set([look.h, 0.42, look.style], i * 3);
    put(cols.top, i, look.top);
    put(cols.rim, i, look.rim);
    put(cols.side, i, look.side);
    cols.pick[i] = b + 1;
    ends.set([cellX(q, r), y0 + look.h, cellZ(r)], b * 3);
  });
  ghosts.forEach(([b, q, r], j) => {
    const i = leaves.length + j;
    const net = x.primaryNet[b] ?? 0;
    const y0 = (lay.level[net] ?? 0) * STEP;
    cols.base.set([cellX(q, r), y0 + 0.01, cellZ(r)], i * 3);
    cols.dim.set([0.02, 0.42, STYLE.ghost], i * 3);
    put(cols.top, i, T.paper);
    put(cols.rim, i, T.fog);
    put(cols.side, i, T.paper);
    cols.pick[i] = b + 1;
  });
  for (const c of clusters) {
    const q = lay.cell[c * 2] as number;
    const r = lay.cell[c * 2 + 1] as number;
    ends.set([cellX(q, r), (lay.level[c] as number) * STEP, cellZ(r)], c * 3);
  }
  const anchors: Anchor[] = [];
  for (const c of clusters) {
    if (c === 0) continue;
    const q = lay.cell[c * 2] as number;
    const r = lay.cell[c * 2 + 1] as number;
    const R = lay.radius[c] as number;
    anchors.push({
      body: c,
      x: cellX(q, r),
      y: (lay.level[c] as number) * STEP,
      z: cellZ(r) + (R - 0.1) * 0.86,
      weight: 1000 + (x.subtreeSize[c] ?? 1),
      plate: true,
      r: R - 0.1,
    });
  }
  for (const b of leaves) {
    anchors.push({
      body: b,
      x: ends[b * 3] as number,
      y: ends[b * 3 + 1] as number,
      z: ends[b * 3 + 2] as number,
      weight: ((x.flags[b] ?? 0) & FLAG.key ? 50 : 0) + (x.state[b] === STATE.overdue ? 40 : 0),
      plate: false,
      r: 0.5,
    });
  }
  const R0 = lay.radius[0] ?? 1;
  let depth = 0;
  for (const c of clusters) depth = Math.max(depth, lay.level[c] as number);
  return {
    solids: [
      { name: 'plates', flatTop: true, s: plates },
      { name: 'nodes', flatTop: false, s: cols },
    ],
    lines: [{ name: 'bundles', l: bundles(m, ends, topsOf(m)) }],
    ends,
    anchors,
    bounds: { x: 0, y: (depth * STEP) / 2, z: 0, r: R0 + 2 + depth * STEP },
  };
}

/** Straight segments: a tray's stalk to its parent. */
function straight(
  pairs: readonly [number, number, number, number, number, number, number, Rgb][],
): Lines {
  const pos = new Float32Array(pairs.length * 6);
  const color = new Float32Array(pairs.length * 6);
  const weak = new Float32Array(pairs.length * 2);
  pairs.forEach(([ax, ay, az, bx, by, bz, d, c], i) => {
    pos.set([ax, ay, az, bx, by, bz], i * 6);
    color.set([c[0], c[1], c[2], c[0], c[1], c[2]], i * 6);
    weak[i * 2] = d;
    weak[i * 2 + 1] = d;
  });
  return { pos, color, weak };
}

/** Each body's own network: a cluster is its own, a leaf — its primary placement's. */
function netsOf(m: SpaceModel): Int32Array {
  return Int32Array.from(m.x.primaryNet, (p, b) =>
    isCluster(m.x.kind[b] ?? 1) ? b : Math.max(0, p),
  );
}

/**
 * «Этажи» (S12 §3.2): each network a tray of its own leaves, a floor lower
 * for each level of depth, hung from its parent's by a stalk. The trays
 * stand where the relief puts their hubs, so none lies under another; a
 * tray shows a hex packing — the full concept would show the 2D canvas.
 */
export function floorsScene(m: SpaceModel): ConceptScene {
  const x = m.x;
  const n = x.count;
  const tree = treeOf(x);
  const lay = reliefLayout(tree);
  const FLOOR = 2.6;
  const clusters = [...lay.clusters];
  const leaves: number[] = [];
  for (let b = 0; b < n; b++) if (!tree.isCluster(b)) leaves.push(b);
  const ends = new Float32Array(n * 3);
  const trays = solids(clusters.length);
  let depth = 0;
  const trayR = (c: number) => radiusFor(Math.max(1, lay.leaves[c] as number)) + 0.9;
  clusters.forEach((c, i) => {
    const lv = lay.level[c] as number;
    depth = Math.max(depth, lv);
    const hx = cellX(lay.hub[c * 2] as number, lay.hub[c * 2 + 1] as number);
    const hz = cellZ(lay.hub[c * 2 + 1] as number);
    const top = -lv * FLOOR;
    trays.base.set([hx, top - 0.25, hz], i * 3);
    const tint = kindTone[x.kind[c] ?? KIND.network];
    trays.dim.set([0.25, trayR(c), tint ? STYLE.band : 0], i * 3);
    const tone = LEVELS[Math.min(lv + 1, LEVELS.length - 1)] as Rgb;
    put(trays.top, i, tone);
    put(trays.rim, i, tint ?? T.paper);
    put(trays.side, i, [tone[0] * 0.85, tone[1] * 0.85, tone[2] * 0.85]);
    trays.pick[i] = c + 1;
    ends.set([hx, top, hz], c * 3);
  });
  const cols = solids(leaves.length);
  leaves.forEach((b, i) => {
    const look = nodeLook(m, b);
    const q = lay.cell[b * 2] as number;
    const r = lay.cell[b * 2 + 1] as number;
    const y0 = -(lay.level[b] as number) * FLOOR;
    cols.base.set([cellX(q, r), y0, cellZ(r)], i * 3);
    cols.dim.set([look.h, 0.42, look.style], i * 3);
    put(cols.top, i, look.top);
    put(cols.rim, i, look.rim);
    put(cols.side, i, look.side);
    cols.pick[i] = b + 1;
    ends.set([cellX(q, r), y0 + look.h, cellZ(r)], b * 3);
  });
  const stalks: [number, number, number, number, number, number, number, Rgb][] = [];
  for (const c of clusters) {
    const p = x.primaryNet[c] ?? -1;
    if (p < 0 || !tree.isCluster(p)) continue;
    stalks.push([
      ends[p * 3] as number,
      (ends[p * 3 + 1] as number) - 0.25,
      ends[p * 3 + 2] as number,
      ends[c * 3] as number,
      ends[c * 3 + 1] as number,
      ends[c * 3 + 2] as number,
      1,
      T.muted,
    ]);
  }
  const anchors: Anchor[] = clusters
    .filter((c) => c !== 0)
    .map((c) => ({
      body: c,
      x: ends[c * 3] as number,
      y: ends[c * 3 + 1] as number,
      z: (ends[c * 3 + 2] as number) + trayR(c) * 0.86,
      weight: 1000 + (x.subtreeSize[c] ?? 1),
      plate: true,
      r: trayR(c),
    }));
  return {
    solids: [
      { name: 'plates', flatTop: true, s: trays },
      { name: 'nodes', flatTop: false, s: cols },
    ],
    lines: [
      { name: 'stalks', l: straight(stalks) },
      { name: 'bundles', l: bundles(m, ends, netsOf(m)) },
    ],
    ends,
    anchors,
    bounds: boundsOf(ends, 2),
  };
}

/**
 * «Стан» (S12 §3.3): spindles on a ring; up each, its clusters' sections —
 * a collar and the cluster's own beads; threads run between sections of
 * different spindles, bundled, bending in across the ring.
 */
export function loomScene(m: SpaceModel): ConceptScene {
  const x = m.x;
  const n = x.count;
  const tree = treeOf(x);
  const lay = loomLayout(tree);
  const sp = lay.spindles;
  let ringR = 0;
  for (const s of sp) ringR = Math.max(ringR, Math.hypot(s.x, s.z) + s.r);
  const ends = new Float32Array(n * 3);
  const plates = solids(1 + lay.sections.length);
  plates.base.set([0, -0.5, 0], 0);
  plates.dim.set([0.5, ringR + 2.5, 0], 0);
  put(plates.top, 0, LEVELS[0] as Rgb);
  put(plates.rim, 0, T.paper);
  put(plates.side, 0, LEVELS[1] as Rgb);
  const anchors: Anchor[] = [];
  const view = new Float32Array(n * 2);
  lay.sections.forEach((sec, i) => {
    const j = i + 1;
    const s = sp[sec.spindle] as (typeof sp)[number];
    const c = sec.body;
    // The spindle's own cluster stands on a pedestal; a sub-cluster is a collar.
    const pedestal = c === 0 || c === s.top;
    const own = m.color?.[c] ?? -1;
    const tint = own >= 0 ? rgb(people[own] ?? people[0]) : kindTone[x.kind[c] ?? KIND.network];
    const h = pedestal ? 0.3 : 0.12;
    const wide = s.r + (pedestal ? 0.7 : 0.45);
    plates.base.set([s.x, sec.y0 - h, s.z], j * 3);
    plates.dim.set([h, wide, tint ? STYLE.band : 0], j * 3);
    const tone = LEVELS[Math.min(sec.depth + 2, LEVELS.length - 1)] as Rgb;
    put(plates.top, j, tone);
    put(plates.rim, j, tint ?? T.paper);
    put(plates.side, j, [tone[0] * 0.85, tone[1] * 0.85, tone[2] * 0.85]);
    plates.pick[j] = c + 1;
    // A section's threads leave from its middle on the side facing the ring's centre; its name stands outside.
    const d = Math.hypot(s.x, s.z) || 1;
    const ux = s.x / d;
    const uz = s.z / d;
    // A section is seen from outside the ring.
    view.set([ux, uz], c * 2);
    ends.set([s.x - ux * (s.r + 0.2), (sec.y0 + sec.y1) / 2, s.z - uz * (s.r + 0.2)], c * 3);
    anchors.push({
      body: c,
      x: s.x + ux * wide,
      y: sec.y0,
      z: s.z + uz * wide,
      weight: (pedestal ? 1000 : 500) + (x.subtreeSize[c] ?? 1),
      plate: true,
      r: pedestal ? wide : s.r * 0.8,
      always: pedestal,
    });
  });
  const leaves: number[] = [];
  for (let b = 0; b < n; b++) if (!tree.isCluster(b)) leaves.push(b);
  const beads = solids(leaves.length + sp.length);
  leaves.forEach((b, k) => {
    const look = nodeLook(m, b);
    const px = lay.pos[b * 3] as number;
    const py = lay.pos[b * 3 + 1] as number;
    const pz = lay.pos[b * 3 + 2] as number;
    beads.base.set([px, py, pz], k * 3);
    beads.dim.set([Math.min(look.h, 0.3), 0.27, look.style], k * 3);
    put(beads.top, k, look.top);
    put(beads.rim, k, look.rim);
    put(beads.side, k, look.side);
    beads.pick[k] = b + 1;
    ends.set([px, py + 0.15, pz], b * 3);
    // A bead is seen from outside its spindle, not through its neighbours.
    const own = sp[lay.spindle[b] as number];
    const ox = px - (own?.x ?? 0);
    const oz = pz - (own?.z ?? 0);
    const ol = Math.hypot(ox, oz) || 1;
    view.set([ox / ol, oz / ol], b * 2);
    anchors.push({
      body: b,
      x: px,
      y: py + 0.3,
      z: pz,
      weight: ((x.flags[b] ?? 0) & FLAG.key ? 50 : 0) + (x.state[b] === STATE.overdue ? 40 : 0),
      plate: false,
      r: 0.3,
    });
  });
  sp.forEach((s, i) => {
    const k = leaves.length + i;
    beads.base.set([s.x, 0.3, s.z], k * 3);
    beads.dim.set([Math.max(0.5, s.height - 0.3), 0.14, 0], k * 3);
    put(beads.top, k, T.fog);
    put(beads.rim, k, T.fog);
    put(beads.side, k, T.muted);
    beads.pick[k] = 0;
  });
  const nets = netsOf(m);
  const across = (a: number, b: number) => lay.spindle[a] !== lay.spindle[b];
  return {
    solids: [
      { name: 'plates', flatTop: true, s: plates },
      { name: 'nodes', flatTop: false, s: beads },
    ],
    // The strongest 24: more turn the ring's middle into a tangle.
    lines: [{ name: 'bundles', l: bundles(m, ends, nets, 24, 'centre', across) }],
    ends,
    anchors,
    bounds: boundsOf(ends, 2),
    bow: 'centre',
    view,
  };
}

export function conceptScene(id: ConceptId, m: SpaceModel): ConceptScene {
  return id === 'floors' ? floorsScene(m) : id === 'loom' ? loomScene(m) : reliefScene(m);
}

/** A folder's or project's links: wires leaving its subtree, counted by the network at the other end. */
function linksOf(m: SpaceModel, body: number): Map<number, number> {
  const x = m.x;
  const e = x.edges;
  const inside = (b: number): boolean => {
    for (let p = b, k = 0; p >= 0 && k < 64; p = x.primaryNet[p] ?? -1, k++)
      if (p === body) return true;
    return false;
  };
  const count = new Map<number, number>();
  for (let i = 0; i + 1 < e.length; i += 2) {
    const a = e[i] as number;
    const b = e[i + 1] as number;
    const ia = inside(a);
    if (ia === inside(b)) continue;
    const o = ia ? b : a;
    const other = isCluster(x.kind[o] ?? 1) ? o : (x.primaryNet[o] ?? 0);
    count.set(other, (count.get(other) ?? 0) + 1);
  }
  return count;
}

/**
 * The selected body's wires (S12 §3.1, §3.3): a node's — each wire as an
 * arc; a folder's or project's — the wires leaving its subtree, bundled by
 * the network at the other end, dark for a few and bright for many.
 */
export function wiresOf(m: SpaceModel, scene: ConceptScene, body: number): Lines {
  const at = scene.ends;
  const arc = (
    a: number,
    b: number,
    d: number,
  ): [number, number, number, number, number, number, number, Rgb] => [
    at[a * 3] as number,
    at[a * 3 + 1] as number,
    at[a * 3 + 2] as number,
    at[b * 3] as number,
    at[b * 3 + 1] as number,
    at[b * 3 + 2] as number,
    d,
    T.paper,
  ];
  if (!isCluster(m.x.kind[body] ?? 1)) {
    const pairs: ReturnType<typeof arc>[] = [];
    const e = m.x.edges;
    for (let i = 0; i + 1 < e.length; i += 2) {
      const a = e[i] as number;
      const b = e[i + 1] as number;
      if (a === body || b === body) pairs.push(arc(a, b, 0));
    }
    return arcs(pairs, 14, scene.bow);
  }
  return arcs(
    [...linksOf(m, body)].map(([net, c]) => arc(body, net, c >= 8 ? 0 : c >= 3 ? 1 : 2)),
    14,
    scene.bow,
  );
}

/** «×N» on each of a selected folder's bundles, by its far end: how strong each link is. */
export function linkMarks(
  m: SpaceModel,
  scene: ConceptScene,
  body: number,
  text: (n: number) => string,
): Anchor[] {
  if (!isCluster(m.x.kind[body] ?? 1)) return [];
  const at = scene.ends;
  const bow = scene.bow ?? 'up';
  return [...linksOf(m, body)].map(([net, c]) => {
    const a = [at[body * 3], at[body * 3 + 1], at[body * 3 + 2]] as number[];
    const b = [at[net * 3], at[net * 3 + 1], at[net * 3 + 2]] as number[];
    const k = control(
      a[0] as number,
      a[1] as number,
      a[2] as number,
      b[0] as number,
      b[1] as number,
      b[2] as number,
      bow,
    );
    // Near the far end: each count stands by the group it leads to.
    const at8 = (i: 0 | 1 | 2) => 0.04 * (a[i] as number) + 0.32 * k[i] + 0.64 * (b[i] as number);
    return {
      body: net,
      x: at8(0),
      y: at8(1),
      z: at8(2),
      weight: c,
      plate: false,
      r: 0,
      text: text(c),
    };
  });
}
