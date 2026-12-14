/**
 * Hex cells for the 3D view spike (S12): axial coordinates of a pointy-top
 * grid — the node's hexagon, point up (ADR-0011) — and the layouts of the
 * three concepts. None of them runs physics: a layout is a function of the
 * tree and the wires, so the first frame needs no worker and no cache
 * (S12 §1.2: the star map's first `M` waited for a full layout).
 *
 * The world: x to the right, z towards the viewer, y up; neighbouring cells
 * are 1 apart.
 */

/** Axial steps to the six neighbours, in ring order. */
const DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

export const SQRT3 = Math.sqrt(3);

/** Distance between two cells, in steps. */
export function hexDistance(aq: number, ar: number, bq = 0, br = 0): number {
  const dq = aq - bq;
  const dr = ar - br;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

/** Cells in a disc of radius `n`: 3n² + 3n + 1. */
export function discCells(n: number): number {
  return 3 * n * (n + 1) + 1;
}

/** The smallest radius whose disc holds `cells`. */
export function radiusFor(cells: number): number {
  if (cells <= 1) return 0;
  let n = Math.max(0, Math.floor((Math.sqrt(12 * cells - 3) - 3) / 6));
  while (discCells(n) < cells) n++;
  return n;
}

/** World x and z of a cell's centre: neighbours are 1 apart. */
export function cellX(q: number, r: number): number {
  return q + r / 2;
}
export function cellZ(r: number): number {
  return (r * SQRT3) / 2;
}

/**
 * The cells of a disc of radius `n`, ring by ring from the centre:
 * `[q0, r0, q1, r1, …]`; ring `k` starts at index `discCells(k − 1)`.
 */
export function spiral(n: number): Int32Array {
  const out = new Int32Array(discCells(n) * 2);
  let k = 2;
  for (let ring = 1; ring <= n; ring++) {
    let q = -ring;
    let r = ring;
    for (const [dq, dr] of DIRS) {
      for (let step = 0; step < ring; step++) {
        out[k++] = q;
        out[k++] = r;
        q += dq;
        r += dr;
      }
    }
  }
  return out;
}

let spiralCache = spiral(64);
export function spiralUpTo(n: number): Int32Array {
  if (discCells(n) * 2 > spiralCache.length)
    spiralCache = spiral(Math.max(n, 2 * radiusOf(spiralCache)));
  return spiralCache;
}
function radiusOf(s: Int32Array): number {
  return radiusFor(s.length / 2);
}

/** The tree the layouts read: the 3D extract's (08 §8.3). */
export interface TreeShape {
  count: number;
  /** Body of the network of the primary placement; −1 for the root. */
  primaryNet: Int32Array;
  /** A folder or a project: a plateau of its own. */
  isCluster: (body: number) => boolean;
  /** Cells a cluster keeps after its leaves: its appearances (05 §5). */
  extra?: Uint32Array;
}

/** Children of each body, in body order (creation order, 08 §3.3). */
export function childrenOf(tree: TreeShape): Int32Array[] {
  const lists: number[][] = Array.from({ length: tree.count }, () => []);
  for (let b = 1; b < tree.count; b++) {
    const p = tree.primaryNet[b] ?? -1;
    (lists[p > 0 && p < tree.count && tree.isCluster(p) ? p : 0] as number[]).push(b);
  }
  return lists.map((l) => Int32Array.from(l));
}

export interface ReliefLayout {
  /** Each body's cell, absolute: q, r. A cluster's is its plateau's centre. */
  cell: Int32Array;
  /** A cluster's hub, absolute q, r: its leaves spiral out from it, then its spare cells. */
  hub: Int32Array;
  /** The terrace each body stands on: the root's plateau is 0; a cluster's — its own plateau. */
  level: Uint16Array;
  /** A cluster's plateau radius in cells (its outer ring stays empty); 0 for others. */
  radius: Uint16Array;
  /** A cluster's leaves and spare cells: the hub's disc spans `radiusFor` of it. */
  leaves: Uint32Array;
  /** Clusters, parents first. */
  clusters: Int32Array;
}

const KEY = 1 << 16;
const keyOf = (q: number, r: number) => (q + 32768) * KEY + (r + 32768);

/**
 * The relief (S12 §3.1): every cluster is a plateau, a disc of cells. Its
 * own leaves fill a spiral around a hub; its child clusters, largest first,
 * take the first free place on the spiral outside the leaves, a ring apart;
 * the plateau is then centred on what it holds, an empty ring round it. A
 * child's plateau stands one step higher than its parent's.
 */
export function reliefLayout(tree: TreeShape): ReliefLayout {
  const n = tree.count;
  const kids = childrenOf(tree);
  const radius = new Uint16Array(n);
  const leaves = new Uint32Array(n);
  /** Each cluster's child clusters' offsets from its plateau's centre: q, r per child. */
  const offsets = new Map<number, Int32Array>();
  /** Each cluster's hub, from its plateau's centre. */
  const hubs = new Map<number, [number, number]>();
  // Bodies are parents first: sizes go from the last to the first.
  const order: number[] = [];
  if (n > 0) {
    const queue = [0];
    for (let k = 0; k < queue.length; k++) {
      const b = queue[k] as number;
      order.push(b);
      for (const c of kids[b] as Int32Array) if (tree.isCluster(c)) queue.push(c);
    }
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const b = order[i] as number;
    const subs = subsOf(kids[b] as Int32Array, tree, radius);
    let own = tree.extra?.[b] ?? 0;
    for (const c of kids[b] as Int32Array) if (!tree.isCluster(c)) own++;
    leaves[b] = own;
    const r0 = own > 0 ? radiusFor(own) : 0;
    const placed = placeDiscs(subs, radius, r0);
    // Centre the plateau on what it holds: the hub's disc and the child discs.
    const items: number[] = [0, 0, r0];
    subs.forEach((c, j) => {
      items.push(placed[j * 2] as number, placed[j * 2 + 1] as number, radius[c] as number);
    });
    let lo = [Infinity, Infinity, Infinity];
    let hi = [-Infinity, -Infinity, -Infinity];
    for (let j = 0; j < items.length; j += 3) {
      const q = items[j] as number;
      const r = items[j + 1] as number;
      const rc = items[j + 2] as number;
      const cube = [q, r, -q - r];
      lo = lo.map((v, k) => Math.min(v, (cube[k] as number) - rc));
      hi = hi.map((v, k) => Math.max(v, (cube[k] as number) + rc));
    }
    const mq = Math.round(((lo[0] as number) + (hi[0] as number)) / 2);
    const mr = Math.round(((lo[1] as number) + (hi[1] as number)) / 2);
    let best: [number, number] = [0, 0];
    let need = Infinity;
    for (let dq = -2; dq <= 2; dq++) {
      for (let dr = -2; dr <= 2; dr++) {
        let m = 0;
        for (let j = 0; j < items.length; j += 3) {
          const d = hexDistance(items[j] as number, items[j + 1] as number, mq + dq, mr + dr);
          m = Math.max(m, d + (items[j + 2] as number));
        }
        if (m < need) {
          need = m;
          best = [mq + dq, mr + dr];
        }
      }
    }
    hubs.set(b, [-best[0], -best[1]]);
    offsets.set(
      b,
      placed.map((v, j) => v - (j % 2 === 0 ? best[0] : best[1])),
    );
    radius[b] = need + 1;
  }
  const cell = new Int32Array(n * 2);
  const hub = new Int32Array(n * 2);
  const level = new Uint16Array(n);
  for (const b of order) {
    const q0 = cell[b * 2] as number;
    const r0c = cell[b * 2 + 1] as number;
    const lv = b === 0 ? 0 : (level[b] as number);
    const [hq, hr] = hubs.get(b) ?? [0, 0];
    hub[b * 2] = q0 + hq;
    hub[b * 2 + 1] = r0c + hr;
    const spots = spiralUpTo(radiusFor(Math.max(1, leaves[b] as number)));
    const off = offsets.get(b) as Int32Array;
    let leaf = 0;
    for (const c of kids[b] as Int32Array) {
      if (tree.isCluster(c)) continue;
      cell[c * 2] = q0 + hq + (spots[leaf * 2] as number);
      cell[c * 2 + 1] = r0c + hr + (spots[leaf * 2 + 1] as number);
      level[c] = lv;
      leaf++;
    }
    subsOf(kids[b] as Int32Array, tree, radius).forEach((c, j) => {
      cell[c * 2] = q0 + (off[j * 2] as number);
      cell[c * 2 + 1] = r0c + (off[j * 2 + 1] as number);
      level[c] = lv + 1;
    });
  }
  return { cell, hub, level, radius, leaves, clusters: Int32Array.from(order) };
}

/** A cluster's child clusters, largest first: the order discs are placed in. */
function subsOf(list: Int32Array, tree: TreeShape, radius: Uint16Array): number[] {
  const subs = [...list].filter((c) => tree.isCluster(c));
  return subs.sort((a, c) => (radius[c] as number) - (radius[a] as number) || a - c);
}

/**
 * Places discs of `radius[c]` for each of `subs` (largest first) round the
 * leaves' disc of radius `r0`, a ring apart: each at the first free place
 * on the spiral. Larger discs go first, so a placed disc overlapping the new
 * one must cover a cell of the new one's ring at `rc + 1` or its centre:
 * those are all the cells to check. A place refused for a disc of one size
 * stays refused, so the next disc of that size looks on from there.
 */
function placeDiscs(subs: readonly number[], radius: Uint16Array, r0: number): Int32Array {
  const out = new Int32Array(subs.length * 2);
  const taken = new Set<number>();
  const from = new Map<number, number>();
  let limit = 8;
  let spots = spiralUpTo(limit);
  let ring = new Int32Array(64);
  for (let i = 0; i < subs.length; i++) {
    const rc = radius[subs[i] as number] as number;
    if (ring.length < (rc + 2) * 12) ring = new Int32Array((rc + 2) * 12);
    let k = from.get(rc) ?? discCells(r0 + rc + 1);
    for (; ; k++) {
      while (k >= discCells(limit)) {
        limit *= 2;
        spots = spiralUpTo(limit);
      }
      const q = spots[k * 2] as number;
      const r = spots[k * 2 + 1] as number;
      if (taken.has(keyOf(q, r))) continue;
      const m = ringCells(q, r, rc + 1, ring);
      let free = true;
      for (let j = 0; j < m; j++) {
        if (taken.has(keyOf(ring[j * 2] as number, ring[j * 2 + 1] as number))) {
          free = false;
          break;
        }
      }
      if (free) break;
    }
    from.set(rc, k + 1);
    const cq = spots[k * 2] as number;
    const cr = spots[k * 2 + 1] as number;
    out[i * 2] = cq;
    out[i * 2 + 1] = cr;
    const disc = spiralUpTo(rc);
    for (let j = 0; j < discCells(rc); j++) {
      taken.add(keyOf(cq + (disc[j * 2] as number), cr + (disc[j * 2 + 1] as number)));
    }
  }
  return out;
}

/** The ring of radius `k` around q, r into `out`; returns its cell count. */
function ringCells(q: number, r: number, k: number, out: Int32Array): number {
  if (k === 0) {
    out[0] = q;
    out[1] = r;
    return 1;
  }
  let cq = q - k;
  let cr = r + k;
  let m = 0;
  for (const [dq, dr] of DIRS) {
    for (let step = 0; step < k; step++) {
      out[m * 2] = cq;
      out[m * 2 + 1] = cr;
      m++;
      cq += dq;
      cr += dr;
    }
  }
  return m;
}

/** The far side of the ring at the camera's first turn (the camera stands at 60°). */
const BACK = (-2 * Math.PI) / 3;

/** A cluster's part of its spindle: its collar at `y0`, its own leaves up to `y1`. */
export interface LoomSection {
  body: number;
  spindle: number;
  y0: number;
  y1: number;
  /** Depth below the spindle's top cluster. */
  depth: number;
}

export interface LoomLayout {
  /** A leaf's bead: x, y, z; a cluster's — its section's base on the spindle's axis. */
  pos: Float32Array;
  /** The spindle of each body. */
  spindle: Int32Array;
  /** Spindles: their top cluster (−1 for the root's own leaves), x, z, height, the beads' radius. */
  spindles: { top: number; x: number; z: number; height: number; r: number }[];
  /** Sections bottom to top on each spindle, a spindle's clusters in pre-order. */
  sections: LoomSection[];
}

/**
 * «Стан» (S12 §3.3): a spindle for each of the root's clusters and one for
 * its own leaves, on a ring. Up a spindle go its clusters in pre-order, a
 * section each: a collar, then the cluster's own leaves in rings of beads —
 * as many to a ring as keeps the spindle squat. A section starts a ring.
 */
export function loomLayout(tree: TreeShape, step = 0.45): LoomLayout {
  const n = tree.count;
  const kids = childrenOf(tree);
  const tops = n > 0 ? [...(kids[0] as Int32Array)].filter((c) => tree.isCluster(c)) : [];
  const count = tops.length + 1;
  const spindleOf = new Int32Array(n).fill(tops.length);
  const depth = new Uint16Array(n);
  const runs: number[][] = Array.from({ length: count }, () => []);
  if (n > 0) (runs[tops.length] as number[]).push(0);
  tops.forEach((t, s) => {
    const stack = [t];
    while (stack.length) {
      const c = stack.pop() as number;
      spindleOf[c] = s;
      depth[c] = c === t ? 0 : (depth[tree.primaryNet[c] as number] as number) + 1;
      (runs[s] as number[]).push(c);
      const subs = [...(kids[c] as Int32Array)].filter((k) => tree.isCluster(k));
      for (let i = subs.length - 1; i >= 0; i--) stack.push(subs[i] as number);
    }
  });
  const leavesOf = (c: number) => [...(kids[c] as Int32Array)].filter((k) => !tree.isCluster(k));
  const per = runs.map((run) => {
    const m = run.reduce((sum, c) => sum + leavesOf(c).length, 0);
    return Math.max(6, Math.round(Math.sqrt(m) * 1.3));
  });
  const rad = per.map((l) => Math.max(0.7, (l * 0.62) / (2 * Math.PI)));
  const ringR = Math.max(4, rad.reduce((sum, r) => sum + 2 * r + 2.2, 0) / (2 * Math.PI));
  // The biggest spindle at the back of the ring, the smaller ones in turn to
  // either side of it, the smallest in front: at the first turn none hides another.
  const bySize = [...rad.keys()].sort((a, b) => (rad[b] as number) - (rad[a] as number) || a - b);
  const around: number[] = [];
  bySize.forEach((s, i) => {
    if (i % 2) around.push(s);
    else around.unshift(s);
  });
  const width = (s: number) => (2 * (rad[s] as number) + 2.2) / ringR;
  const big = around.indexOf(bySize[0] ?? 0);
  let a0 =
    BACK - around.slice(0, big).reduce((sum, s) => sum + width(s), 0) - width(bySize[0] ?? 0) / 2;
  const spindles = rad.map((r, i) => ({
    top: i < tops.length ? (tops[i] as number) : -1,
    x: 0,
    z: 0,
    height: 0,
    r,
  }));
  for (const s of around) {
    const a = a0 + width(s) / 2;
    a0 += width(s);
    const sp = spindles[s] as (typeof spindles)[number];
    sp.x = Math.cos(a) * ringR;
    sp.z = Math.sin(a) * ringR;
  }
  const pos = new Float32Array(n * 3);
  const sections: LoomSection[] = [];
  runs.forEach((run, s) => {
    const sp = spindles[s] as (typeof spindles)[number];
    const l = per[s] as number;
    let y = 0.3;
    for (const c of run) {
      const own = leavesOf(c);
      const y0 = y;
      own.forEach((b, k) => {
        spindleOf[b] = s;
        const ring = Math.floor(k / l);
        const a = (((k % l) + (ring % 2) * 0.5) / l) * Math.PI * 2;
        pos[b * 3] = sp.x + Math.cos(a) * sp.r;
        pos[b * 3 + 1] = y0 + 0.2 + ring * step;
        pos[b * 3 + 2] = sp.z + Math.sin(a) * sp.r;
      });
      const y1 = y0 + 0.2 + Math.ceil(own.length / l) * step;
      pos.set([sp.x, y0, sp.z], c * 3);
      sections.push({ body: c, spindle: s, y0, y1, depth: depth[c] as number });
      y = y1 + 0.1;
    }
    sp.height = y;
  });
  return { pos, spindle: spindleOf, spindles, sections };
}
