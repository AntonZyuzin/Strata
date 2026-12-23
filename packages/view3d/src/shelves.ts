import { FLAG, isCluster, KIND, STATE, type StarMapExtract } from './extract';

/**
 * «Стан» as a place with shelves (S12 §9.2). The space itself is the core in
 * the middle; each of its folders and projects is a six-sided bookcase round
 * it; every folder inside takes whole sides of its shelves, its own figure
 * first, its nodes after it, a kind together.
 * No physics: a layout is a function of the tree, so the first frame needs
 * no worker and no cache.
 *
 * The world: x to the right, y up, z towards the viewer of the first turn.
 * A bookcase stands with a corner to that viewer, so that two of its sides are
 * read at once: side 0 — to the left of the corner, side 1 — to the right, the
 * others follow round.
 */

/** Between figures on a shelf, and between shelves. */
export const SLOT = 0.74;
export const FLOOR = 0.9;
/** A shelf's board, a bookcase's pedestal and roof. */
export const BOARD = 0.07;
export const PEDESTAL = 0.26;
/** From a side's face back to its figures' middle. */
export const INSET = 0.2;
/** Free at each end of a side. */
const MARGIN = 0.16;
/** Between bookcases, and the first ring's fill: more top folders go inside it (Q-08-20). */
const GAP = 2;
const RING = 16;

const COS30 = Math.sqrt(3) / 2;

/** The camera's yaw that faces a side. */
export function sideYaw(side: number): number {
  return (side - 0.5) * (Math.PI / 3);
}

/** Outward normal of a side, x and z. */
export function sideNormal(side: number): readonly [number, number] {
  return [Math.sin(sideYaw(side)), Math.cos(sideYaw(side))];
}

export interface Tower {
  /** Its top folder or project; 0 — the core: the space itself and the nodes that lie in no folder. */
  top: number;
  x: number;
  z: number;
  /** Figures to a side. */
  m: number;
  /** From the axis to a side and to a corner. */
  apothem: number;
  radius: number;
  floors: number;
  /** Where its roof lies; the core's top. */
  height: number;
}

/** The core is at least this wide, figures to a side, and never narrower than the widest bookcase. */
const CORE_SIDE = 3;
/** Over its platform. */
const LIFT = 0.34;
/** The hexagon round the core, in its own radii: with the core in it, it is the app's mark (✅ Q-16-15). */
export const CELL = 13 / 7;

/**
 * The core (S12 §9.2): where its platform is, on which the space's own nodes
 * stand in the open, the core's middle over it and its radius. Its hexagon
 * reaches the platform's sides.
 */
export function coreOf(t: Pick<Tower, 'floors' | 'apothem'>): {
  foot: number;
  y: number;
  r: number;
} {
  const foot = PEDESTAL + (t.floors - 1) * FLOOR + BOARD;
  const r = t.apothem / CELL;
  return { foot, y: foot + LIFT + r, r };
}

/** A folder's shelves: sides `side … side + sides − 1` of floor `floor`, counted from the top, and whole floors under it. */
export interface Section {
  body: number;
  tower: number;
  /** Below its bookcase's top folder. */
  depth: number;
  runs: { floor: number; side: number; sides: number }[];
  /** What its shelves span. */
  y0: number;
  y1: number;
  /** The camera's yaw that reads it best: two of its sides at once, or its only one. */
  yaw: number;
}

export interface Shelves {
  towers: Tower[];
  /** Folders and projects, parents first; the root's is there if it holds nodes of its own. */
  sections: Section[];
  /** The section of each folder and project: its index in `sections`, −1 — none. */
  sectionOf: Int32Array;
  /** Each body's bookcase, floor from the top, side and slot; a top folder stands on the roof: floor −1. */
  tower: Int32Array;
  floor: Int32Array;
  side: Int8Array;
  slot: Int16Array;
  /** The foot of each body's figure. */
  pos: Float32Array;
  /** Who stands at a tower's floor, side and slot. */
  at(tower: number, floor: number, side: number, slot: number): number;
}

/** Children of each body, in body order (creation order, 08 §3.3). */
export function childrenOf(x: StarMapExtract): number[][] {
  const lists: number[][] = Array.from({ length: x.count }, () => []);
  for (let b = 1; b < x.count; b++) {
    const p = x.primaryNet[b] ?? -1;
    (lists[p > 0 && p < x.count && isCluster(x.kind[p] ?? 1) ? p : 0] as number[]).push(b);
  }
  return lists;
}

/** On a shelf: tasks first, then what is written, drawn and kept. */
const KIND_ORDER: Partial<Record<number, number>> = {
  [KIND.task]: 0,
  [KIND.note]: 1,
  [KIND.checklist]: 2,
  [KIND.board]: 3,
  [KIND.asset]: 4,
};
/** Of one kind: what burns first, what is over last. */
const STATE_ORDER: Partial<Record<number, number>> = {
  [STATE.overdue]: 0,
  [STATE.today]: 1,
  [STATE.soon]: 2,
  [STATE.plain]: 3,
  [STATE.closed]: 5,
};

export function shelfOrder(x: StarMapExtract, b: number): number {
  const flags = x.flags[b] ?? 0;
  const paused = flags & FLAG.pause ? 1 : 0;
  const state = STATE_ORDER[x.state[b] ?? 0] ?? 3;
  return (
    (KIND_ORDER[x.kind[b] ?? 1] ?? 5) * 100 +
    (state === 3 && paused ? 4 : state) * 10 +
    (flags & FLAG.key ? 0 : 1)
  );
}

/**
 * Floors of a bookcase, `m` figures to a side: each folder takes whole
 * sides. One that fits in what is left of a floor goes there, else it starts
 * its own; a big one takes whole floors and shares its last.
 */
function floorsFor(needs: readonly number[], m: number) {
  const runs: Section['runs'][] = [];
  const rows: { of: number; sides: number }[][] = [];
  let left = 0;
  needs.forEach((n, i) => {
    let sides = Math.ceil(n / m);
    runs.push([]);
    if (sides > left) left = 0;
    while (sides > 0) {
      if (left === 0) {
        rows.push([]);
        left = 6;
      }
      const take = Math.min(left, sides);
      (rows[rows.length - 1] as (typeof rows)[number]).push({ of: i, sides: take });
      sides -= take;
      left -= take;
    }
  });
  // A floor is read from its front to the right, round the bookcase.
  rows.forEach((row, floor) => {
    let side = 0;
    for (const { of, sides } of row) {
      (runs[of] as Section['runs']).push({ floor, side, sides });
      side += sides;
    }
  });
  return { runs, floors: rows.length };
}

/** As narrow as keeps a bookcase squat: at most a quarter higher than wide. */
function widthFor(needs: readonly number[], squat = 1.25): number {
  for (let m = 2; m < 24; m++) {
    const wide = 2 * COS30 * (m * SLOT + 2 * MARGIN);
    if (floorsFor(needs, m).floors * FLOOR <= wide * squat + 0.3) return m;
  }
  return 24;
}

export function shelvesOf(x: StarMapExtract): Shelves {
  const n = x.count;
  const kids = childrenOf(x);
  const cluster = (b: number) => isCluster(x.kind[b] ?? 1);
  const leavesOf = (c: number) =>
    (kids[c] ?? [])
      .filter((b) => !cluster(b))
      .map((b) => [shelfOrder(x, b), b] as const)
      .sort((a, b) => a[0] - b[0] || a[1] - b[1])
      .map(([, b]) => b);
  const own = new Map<number, number[]>();
  const tops = (kids[0] ?? []).filter(cluster);
  // The core is the last: it is measured by the others.
  if (n > 0) tops.push(0);

  const towers: Tower[] = [];
  const sections: Section[] = [];
  const sectionOf = new Int32Array(n).fill(-1);
  const tower = new Int32Array(n).fill(-1);
  const floor = new Int32Array(n).fill(-1);
  const side = new Int8Array(n);
  const slot = new Int16Array(n);

  tops.forEach((top, t) => {
    // The top folder's own nodes under its roof, then its folders depth first.
    const order: [number, number][] = [];
    const stack: [number, number][] = [[top, 0]];
    while (stack.length) {
      const [c, depth] = stack.pop() as [number, number];
      order.push([c, depth]);
      if (c === 0) continue;
      const subs = (kids[c] ?? []).filter(cluster);
      for (let i = subs.length - 1; i >= 0; i--) stack.push([subs[i] as number, depth + 1]);
    }
    // The top folder's figure is on the roof; any other's is first on its shelf.
    const needs = order.map(([c]) => {
      const list = leavesOf(c);
      own.set(c, list);
      return list.length + (c === top ? 0 : 1);
    });
    const core = top === 0;
    const m = core
      ? Math.max(CORE_SIDE, widthFor(needs, 0.4), ...towers.map((w) => w.m))
      : widthFor(needs);
    const { runs, floors: filled } = floorsFor(needs, m);
    const floors = core ? Math.max(1, filled) : filled;
    const radius = m * SLOT + 2 * MARGIN;
    const apothem = radius * COS30;
    const over = coreOf({ floors, apothem });
    towers.push({
      top,
      x: 0,
      z: 0,
      m,
      radius,
      apothem,
      floors,
      height: core ? over.y + over.r : PEDESTAL + floors * FLOOR + BOARD,
    });
    const yOf = (f: number) => PEDESTAL + (floors - 1 - f) * FLOOR + BOARD;
    order.forEach(([c, depth], i) => {
      const run = runs[i] as Section['runs'];
      const last = run[run.length - 1]?.floor ?? -1;
      const first = run[0]?.floor ?? -1;
      sectionOf[c] = sections.length;
      tower[c] = t;
      const s: Section = {
        body: c,
        tower: t,
        depth,
        runs: run,
        y0: run.length ? yOf(last) : PEDESTAL + floors * FLOOR,
        y1: run.length ? yOf(first) + FLOOR : PEDESTAL + floors * FLOOR + BOARD,
        // From the corner between its first two sides, or straight at its only one.
        yaw: run[0] ? sideYaw(run[0].side + (run[0].sides > 1 ? 0.5 : 0)) : 0,
      };
      sections.push(s);
      const all = c === top ? (own.get(c) as number[]) : [c, ...(own.get(c) as number[])];
      let k = 0;
      // Few nodes of the space's own stand before the core, round the corner that looks at the viewer.
      const few = core && all.length <= 2 * m;
      if (few && all.length) s.runs = [{ floor: 0, side: 0, sides: 2 }];
      let skip = few ? m - Math.ceil(all.length / 2) : 0;
      for (const r of s.runs) {
        for (let sd = r.side; sd < r.side + r.sides; sd++) {
          for (let p = Math.min(skip, m); p < m && k < all.length; p++, k++) {
            const b = all[k] as number;
            tower[b] = t;
            floor[b] = r.floor;
            side[b] = sd;
            slot[b] = p;
          }
          skip = 0;
        }
      }
    });
  });
  placeTowers(towers);

  const pos = new Float32Array(n * 3);
  // Empty places: −1. A tower's block starts at its base.
  const bases: number[] = [];
  let total = 0;
  for (const t of towers) {
    bases.push(total);
    total += t.floors * 6 * t.m;
  }
  const grid = new Int32Array(total).fill(-1);
  for (let b = 0; b < n; b++) {
    const i = tower[b] as number;
    const t = towers[i];
    if (!t) continue;
    if ((floor[b] as number) < 0) {
      pos.set([t.x, t.height, t.z], b * 3);
      continue;
    }
    const [nx, nz] = sideNormal(side[b] as number);
    const along = ((slot[b] as number) - (t.m - 1) / 2) * SLOT;
    const out = t.apothem - INSET;
    pos.set(
      [
        t.x + nx * out + nz * along,
        PEDESTAL + (t.floors - 1 - (floor[b] as number)) * FLOOR + BOARD,
        t.z + nz * out - nx * along,
      ],
      b * 3,
    );
    grid[
      (bases[i] as number) +
        ((floor[b] as number) * 6 + (side[b] as number)) * t.m +
        (slot[b] as number)
    ] = b;
  }
  return {
    towers,
    sections,
    sectionOf,
    tower,
    floor,
    side,
    slot,
    pos,
    at(i, f, s, p) {
      const t = towers[i];
      if (!t || f < 0 || f >= t.floors || p < 0 || p >= t.m) return -1;
      return grid[(bases[i] as number) + (f * 6 + (((s % 6) + 6) % 6)) * t.m + p] ?? -1;
    },
  };
}

/**
 * Bookcases on a ring round the core, the biggest at its back, the smallest in
 * front: at the first turn none hides another, and none is straight behind the
 * core.
 * Past sixteen the smaller ones stand inside, ring in ring — low, so that
 * nothing is lost behind them from any side (Q-08-20).
 */
function placeTowers(towers: Tower[]): void {
  const size = (i: number) => (towers[i] as Tower).radius * 1000 + (towers[i] as Tower).floors;
  // The last is the core: it stays in the middle.
  const order = [...towers.keys()].slice(0, -1).sort((a, b) => size(b) - size(a) || a - b);
  const core = (towers[towers.length - 1]?.radius ?? 0) + GAP;
  const span = (list: readonly number[]) =>
    list.reduce((sum, i) => sum + 2 * (towers[i] as Tower).radius + GAP, 0) / (2 * Math.PI);
  const widest = (list: readonly number[]) =>
    list.reduce((w, i) => Math.max(w, (towers[i] as Tower).radius), 0);
  if (!order.length) return;
  const outer = order.slice(0, RING);
  const rest = order.slice(RING);
  let R = Math.max(core + widest(outer), span(outer) * 1.12);
  let rings: { r: number; list: number[] }[] = [];
  for (; ; R *= 1.06) {
    rings = [{ r: R, list: outer }];
    let r = R - widest(outer);
    let k = 0;
    while (k < rest.length) {
      const wide = (towers[rest[k] as number] as Tower).radius;
      r -= GAP + wide;
      if (r < Math.max(R * 0.25, core + wide)) break;
      const list: number[] = [];
      while (k < rest.length && span([...list, rest[k] as number]) <= r)
        list.push(rest[k++] as number);
      if (!list.length) break;
      rings.push({ r, list });
      r -= wide;
    }
    if (k >= rest.length) break;
  }
  for (const { r, list } of rings) {
    // The biggest at the back, the next in turn to either side of it.
    const around: number[] = [];
    list.forEach((s, i) => {
      if (i % 2) around.push(s);
      else around.unshift(s);
    });
    const big = around.indexOf(list[0] as number);
    const own = around.map((s) => 2 * (towers[s] as Tower).radius + GAP);
    const spare = 2 * Math.PI * r - own.reduce((sum, w) => sum + w, 0);
    // To the left and right of the first viewer the ring is seen along: more room there, or one hides another.
    // Straight behind the core, and before it, is a gap between two: it hides none.
    let mids = own.map((_, i) => -Math.PI / 2 + ((i - big - 0.5) / own.length) * Math.PI * 2);
    for (let k = 0; k < 6; k++) {
      const side = mids.map((a) => 0.2 + Math.cos(a) ** 2);
      const all = side.reduce((sum, w) => sum + w, 0);
      const wide = own.map((w, i) => (w + (spare * (side[i] as number)) / all) / r);
      let a = -Math.PI / 2 - (wide[big] as number);
      for (let i = 0; i < big; i++) a -= wide[i] as number;
      mids = wide.map((w) => {
        a += w;
        return a - w / 2;
      });
    }
    // The only one stands beside it.
    if (mids.length === 1) mids = [0];
    around.forEach((s, i) => {
      (towers[s] as Tower).x = Math.cos(mids[i] as number) * r;
      (towers[s] as Tower).z = Math.sin(mids[i] as number) * r;
    });
  }
}

/** The four ways to walk from a figure along the shelves with the arrows (S12 §9.5). */
export type Step = 'left' | 'right' | 'up' | 'down';

/**
 * The figure next to a body: along its floor round the bookcase, or on the
 * nearest shelf above or below that has one, as near in place as there is.
 */
export function stepFrom(s: Shelves, body: number, step: Step): number {
  const i = s.tower[body] ?? -1;
  const t = s.towers[i];
  const f = s.floor[body] ?? -1;
  if (!t || f < 0) return -1;
  const from = (s.side[body] as number) * t.m + (s.slot[body] as number);
  const round = 6 * t.m;
  const get = (floor: number, k: number) => {
    const w = ((k % round) + round) % round;
    return s.at(i, floor, Math.floor(w / t.m), w % t.m);
  };
  if (step === 'left' || step === 'right') {
    const d = step === 'right' ? 1 : -1;
    for (let k = 1; k < round; k++) {
      const b = get(f, from + d * k);
      if (b >= 0) return b;
    }
    return -1;
  }
  const d = step === 'down' ? 1 : -1;
  for (let g = f + d; g >= 0 && g < t.floors; g += d) {
    for (let k = 0; k <= round / 2; k++) {
      const b = get(g, from + k);
      if (b >= 0) return b;
      const c = get(g, from - k);
      if (c >= 0) return c;
    }
  }
  return -1;
}
