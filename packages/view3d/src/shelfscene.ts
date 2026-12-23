import { palette, people } from '@strata/design-tokens';
import { type Bodies, FLAG, isCluster, KIND, STATE } from './extract';
import { BOX, type Figures, figures, LOOK, SHAPE_OF, type Shape } from './figures';
import {
  BOARD,
  childrenOf,
  coreOf,
  FLOOR,
  INSET,
  PEDESTAL,
  type Shelves,
  SLOT,
  shelvesOf,
  sideNormal,
  sideYaw,
  type Tower,
} from './shelves';
import { mix, type Rgb, rgb } from './tone';

/** The space with its nodes' names and own colours. */
export interface SpaceModel {
  x: Bodies;
  names: readonly string[];
  /** A node's own colour: an index into the people palette (07 §2.2), −1 — none. */
  color?: Int8Array;
}

/** How deep a shelf is, from its edge to the wall behind it. */
export const SHELF = 0.5;
/** A roof's figure stands large, the larger the wider its bookcase: it is the bookcase's sign from afar. */
export function roofScale(t: Tower): number {
  return 1.6 * (t.radius / 1.8) ** 0.8;
}
/** How high a bookcase is with its roof's figure, and the core. */
export function topOf(t: Tower): number {
  return t.height + (t.top === 0 ? 0 : roofScale(t) * 0.5);
}
/** An appearance is a step smaller than the node itself (05 §5). */
const HERE = 0.78;
/** A key node stands on a plinth, a step above the others: half its width, and its height. */
const STAND = { wide: 0.29, high: 0.09, tone: rgb('#8b8b95') };

const COS30 = Math.sqrt(3) / 2;

/** The bookcases' own tones (07 §2.2): from the shaded back to the lit edge. */
export const WOOD = {
  ground: rgb('#1c1c1f'),
  middle: rgb('#161618'),
  shade: rgb('#0c0c0d'),
  wall: rgb('#29292d'),
  board: rgb('#4a4a51'),
  edge: rgb('#5a5a62'),
  slab: rgb('#3f3f45'),
};
/** The core's light on something of this tone, in flat steps. */
export function lightOn(tone: Rgb, k: number): Rgb {
  return mix(tone, rgb(palette.paper), k);
}
/** A shelf's edge by its owner: a folder's manila, a project's violet. */
const EDGE: Partial<Record<number, Rgb>> = {
  [KIND.network]: rgb('#a97d55'),
  [KIND.project]: rgb(people[4]),
};

/** Parts of the bookcases: one side of a floor, a divider between folders, a six-sided slab. */
export type Part = 'bay' | 'fin' | 'slab';
export interface Parts {
  count: number;
  /** The axis x, the foot's y, the axis z. */
  base: Float32Array;
  turn: Float32Array;
  /** From the axis to a side (bay) or to a corner (fin, slab), and the height. */
  dim: Float32Array;
  tint: Float32Array;
  /** 1 — an owner's edge: the tint is its; 0 — plain. */
  look: Float32Array;
  pick: Float32Array;
  tower: Float32Array;
}

export interface ShelfScene {
  model: SpaceModel;
  shelves: Shelves;
  kids: number[][];
  shapes: { shape: Shape; f: Figures; tower: Float32Array }[];
  parts: Record<Part, Parts>;
  /** Of each body: whose shelf it stands on, and whose bookcase: bodies + 1. */
  groups: Float32Array;
  /** A figure's scale. */
  scale: Float32Array;
  /** What the space spans, without roof figures' names: the ground's radius and the height. */
  radius: number;
  height: number;
}

class Buf {
  base: number[] = [];
  turn: number[] = [];
  dim: number[] = [];
  tint: number[] = [];
  look: number[] = [];
  pick: number[] = [];
  tower: number[] = [];
  add(
    base: readonly [number, number, number],
    turn: readonly [number, number],
    dim: readonly [number, number],
    tint: Rgb,
    look: number,
    pick: number,
    tower: number,
  ): void {
    this.base.push(...base);
    this.turn.push(...turn);
    this.dim.push(...dim);
    this.tint.push(...tint);
    this.look.push(look);
    this.pick.push(pick);
    this.tower.push(tower);
  }
  done(): Parts {
    const f = (a: number[]) => Float32Array.from(a);
    return {
      count: this.pick.length,
      base: f(this.base),
      turn: f(this.turn),
      dim: f(this.dim),
      tint: f(this.tint),
      look: f(this.look),
      pick: f(this.pick),
      tower: f(this.tower),
    };
  }
}

/** Pick id of the ground: seen, never pressed. */
export const GROUND_ID = 16777214;

/** What a body is drawn as; the root is the core. */
export function shapeOf(x: Bodies, b: number): Shape {
  return b === 0 ? 'core' : (SHAPE_OF[x.kind[b] ?? KIND.note] ?? 'note');
}

export function lookOf(m: SpaceModel, b: number): number {
  const flags = m.x.flags[b] ?? 0;
  const state = m.x.state[b] ?? STATE.plain;
  return (
    ((m.color?.[b] ?? -1) >= 0 ? LOOK.tint : 0) |
    (state === STATE.closed ? LOOK.closed : 0) |
    (flags & FLAG.pause ? LOOK.paused : 0) |
    (state === STATE.soon || state === STATE.today ? LOOK.soon : 0) |
    (state === STATE.overdue ? LOOK.overdue : 0)
  );
}

export function shelfScene(model: SpaceModel): ShelfScene {
  const x = model.x;
  const n = x.count;
  const shelves = shelvesOf(x);
  const { towers, sections } = shelves;
  const own = (b: number): Rgb => rgb(people[model.color?.[b] ?? -1] ?? palette.paper);

  // Figures, one mesh to a kind.
  const scale = new Float32Array(n);
  const groups = new Float32Array(n * 2);
  const lists = new Map<Shape, number[]>();
  for (let b = 0; b < n; b++) {
    const t = towers[shelves.tower[b] as number];
    if (!t) continue;
    const roof = (shelves.floor[b] as number) < 0;
    const shape = shapeOf(x, b);
    scale[b] =
      b === 0 ? coreOf(t).r : roof ? roofScale(t) : (x.flags[b] ?? 0) & FLAG.here ? HERE : 1;
    groups[b * 2] = (isCluster(x.kind[b] ?? 1) ? b : Math.max(0, x.primaryNet[b] ?? 0)) + 1;
    groups[b * 2 + 1] = t.top + 1;
    const list = lists.get(shape);
    if (list) list.push(b);
    else lists.set(shape, [b]);
  }
  const slab = new Buf();
  const shapes: ShelfScene['shapes'] = [];
  for (const [shape, list] of lists) {
    const f = figures(list.length);
    const tower = new Float32Array(list.length);
    list.forEach((b, i) => {
      const [px, py, pz] = [0, 1, 2].map((k) => shelves.pos[b * 3 + k] as number) as [
        number,
        number,
        number,
      ];
      const s = scale[b] as number;
      const key = (shelves.floor[b] as number) >= 0 && ((x.flags[b] ?? 0) & FLAG.key) !== 0;
      if (key) {
        // Turned so that a flat side of it goes along the shelf's edge.
        const yaw = sideYaw(shelves.side[b] as number) + Math.PI / 6;
        slab.add(
          [px, py, pz],
          [Math.sin(yaw), Math.cos(yaw)],
          [STAND.wide, STAND.high],
          STAND.tone,
          0,
          b + 1,
          shelves.tower[b] as number,
        );
      }
      // The core hangs by its middle, its place is its top.
      f.base.set([px, b === 0 ? py - 2 * s : py + (key ? STAND.high : 0), pz], i * 3);
      f.turn.set(b === 0 ? [0, 1] : sideNormal(shelves.side[b] as number), i * 2);
      f.size.set([s, s, s], i * 3);
      f.look[i] = lookOf(model, b);
      f.tint.set(own(b), i * 3);
      f.pick[i] = b + 1;
      tower[i] = shelves.tower[b] as number;
    });
    shapes.push({ shape, f, tower });
  }

  // Shelves: whose each side of each floor is.
  const bay = new Buf();
  const fin = new Buf();
  const owner = towers.map((t) => new Int32Array(t.floors * 6).fill(-1));
  for (const s of sections) {
    for (const r of s.runs)
      for (let k = 0; k < r.sides; k++)
        (owner[s.tower] as Int32Array)[r.floor * 6 + ((((r.side + k) % 6) + 6) % 6)] = s.body;
  }
  let radius = 0;
  let height = 0;
  towers.forEach((t, i) => {
    radius = Math.max(radius, Math.hypot(t.x, t.z) + t.radius);
    height = Math.max(height, t.height);
    const mine = owner[i] as Int32Array;
    const up = [0, 1] as const;
    slab.add([t.x, 0, t.z], up, [t.radius * 1.03, PEDESTAL], WOOD.slab, 0, t.top + 1, i);
    const core = t.top === 0;
    if (core) {
      // An open platform, lit from above in steps; the shelves under it are for what it has no room for.
      const { foot, r } = coreOf(t);
      const lit = [
        [t.radius * 1.03, 0],
        [r * 1.3, 0.22],
        [r * 0.8, 0.5],
      ] as const;
      lit.forEach(([wide, k], step) => {
        const y = foot - BOARD + step * 0.006;
        slab.add([t.x, y, t.z], up, [wide, BOARD], lightOn(WOOD.edge, k), 0, 1, i);
      });
    }
    for (let f = core ? 1 : 0; f < t.floors; f++) {
      const y = PEDESTAL + (t.floors - 1 - f) * FLOOR;
      for (let s = 0; s < 6; s++) {
        const o = mine[f * 6 + s] as number;
        const tint =
          o < 0 ? WOOD.edge : (model.color?.[o] ?? -1) >= 0 ? own(o) : EDGE[x.kind[o] ?? 0];
        bay.add(
          [t.x, y, t.z],
          sideNormal(s),
          [t.apothem, FLOOR],
          o === 0 || !tint ? WOOD.edge : tint,
          o > 0 ? 1 : 0,
          (o < 0 ? t.top : o) + 1,
          i,
        );
        const next = mine[f * 6 + ((s + 1) % 6)] as number;
        // A divider where one folder ends and another begins; a lone folder needs none.
        if (o !== next) {
          const [ax, az] = sideNormal(s);
          const [bx, bz] = sideNormal(s + 1);
          const l = Math.hypot(ax + bx, az + bz);
          fin.add(
            [t.x, y, t.z],
            [(ax + bx) / l, (az + bz) / l],
            [t.radius, FLOOR],
            WOOD.edge,
            0,
            (o < 0 ? (next < 0 ? t.top : next) : o) + 1,
            i,
          );
        }
      }
    }
    if (core) return;
    slab.add(
      [t.x, t.height - BOARD, t.z],
      up,
      [t.radius * 1.03, BOARD * 1.6],
      WOOD.edge,
      0,
      t.top + 1,
      i,
    );
  });
  return {
    model,
    shelves,
    kids: childrenOf(x),
    shapes,
    parts: { bay: bay.done(), fin: fin.done(), slab: slab.done() },
    groups,
    scale,
    radius: radius + 2.2,
    height,
  };
}

export const SHELF_CORNER = SHELF / COS30;

/** Directions of a bookcase's corners, x and z: one looks at the first viewer. */
export const CORNERS: readonly (readonly [number, number])[] = Array.from({ length: 6 }, (_, k) => [
  Math.sin((k * Math.PI) / 3),
  Math.cos((k * Math.PI) / 3),
]);

/** The figure's middle, and where it looks. */
export function figureAt(
  s: ShelfScene,
  b: number,
): { p: [number, number, number]; n: [number, number]; roof: boolean } {
  const { shelves } = s;
  const roof = (shelves.floor[b] ?? -1) < 0;
  const high = BOX[shapeOf(s.model.x, b)][1] * (s.scale[b] || 1);
  const [nx, nz] = sideNormal(shelves.side[b] ?? 0);
  const at = b * 3;
  return {
    p: [
      shelves.pos[at] as number,
      (shelves.pos[at + 1] as number) + (b === 0 ? 0 : high / 2),
      shelves.pos[at + 2] as number,
    ],
    n: [nx, nz],
    roof,
  };
}

/** Corners of what a body is, world: a figure's box; `whole` — a folder's shelves turned to the viewer, a top one's bookcase. */
export function cornersOf(s: ShelfScene, b: number, whole: boolean, yaw: number): number[] {
  const { shelves, model } = s;
  const out: number[] = [];
  const t = shelves.towers[shelves.tower[b] ?? -1];
  if (!t) return out;
  const i = shelves.sectionOf[b] ?? -1;
  const section = shelves.sections[i];
  if (whole && section) {
    if (section.depth === 0) {
      const top = topOf(t);
      const facing: [number, number][] = [];
      for (const [cx, cz] of CORNERS) facing.push([t.x + cx * t.radius, t.z + cz * t.radius]);
      for (const [x, z] of facing) out.push(x, 0, z, x, t.height, z);
      if (b !== 0) out.push(t.x, top, t.z);
      return out;
    }
    const look = [Math.sin(yaw), Math.cos(yaw)] as const;
    for (const facing of [true, false]) {
      for (const r of section.runs) {
        const y = PEDESTAL + (t.floors - 1 - r.floor) * FLOOR;
        for (let k = 0; k < r.sides; k++) {
          const [nx, nz] = sideNormal(r.side + k);
          if (facing && nx * look[0] + nz * look[1] < 0.3) continue;
          for (const e of [-1, 1]) {
            const [px, pz] = [
              t.x + nx * t.apothem + (nz * e * t.radius) / 2,
              t.z + nz * t.apothem - (nx * e * t.radius) / 2,
            ];
            out.push(px, y, pz, px, y + FLOOR, pz);
          }
        }
      }
      if (out.length) return out;
    }
  }
  const k = s.scale[b] || 1;
  const [hw, h, hd] = BOX[shapeOf(model.x, b)];
  const [nx, nz] = sideNormal(shelves.side[b] ?? 0);
  const [px, py, pz] = [0, 1, 2].map((q) => shelves.pos[b * 3 + q] as number) as [
    number,
    number,
    number,
  ];
  // The core's place is its top.
  const foot = b === 0 ? py - h * k : py;
  for (const ex of [-hw, hw])
    for (const ez of [-hd, hd])
      for (const ey of [0, h])
        out.push(px + (nz * ex + nx * ez) * k, foot + ey * k, pz + (-nx * ex + nz * ez) * k);
  return out;
}

/** How far a point is from the outline drawn round `points`, a figure's corners on the screen; 0 — inside it. */
export function offOutline(
  points: readonly (readonly [number, number])[],
  x: number,
  y: number,
): number {
  type P = readonly [number, number];
  const cross = (o: P, a: P, b: P) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: readonly P[]) => {
    const h: P[] = [];
    for (const p of list) {
      while (h.length > 1 && cross(h[h.length - 2] as P, h[h.length - 1] as P, p) <= 0) h.pop();
      h.push(p);
    }
    return h.slice(0, -1);
  };
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const hull = [...half(sorted), ...half(sorted.toReversed())];
  let inside = hull.length > 2;
  let best = Infinity;
  hull.forEach((a, i) => {
    const b = hull[(i + 1) % hull.length] as P;
    if (cross(a, b, [x, y]) < 0) inside = false;
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const t = ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1);
    const k = Math.max(0, Math.min(1, t));
    best = Math.min(best, Math.hypot(x - a[0] - dx * k, y - a[1] - dy * k));
  });
  return inside ? 0 : best;
}

/**
 * The figure whose place on a bookcase's shelf a ray goes into: all of the
 * place is the figure's, not its outline only — between the bulbs of an
 * hourglass too. −1 — a board's edge, a roof, an empty place.
 */
export function placeAt(
  s: ShelfScene,
  tower: number,
  eye: readonly [number, number, number],
  way: readonly [number, number, number],
  sunk = 0,
): number {
  const t = s.shelves.towers[tower];
  if (!t) return -1;
  // Where the ray comes in: the farthest of the sides that look at the eye.
  let [side, k] = [-1, -Infinity];
  for (let i = 0; i < 6; i++) {
    const [nx, nz] = sideNormal(i);
    const toward = -(way[0] * nx + way[2] * nz);
    if (toward < 1e-4) continue;
    const at = ((eye[0] - t.x) * nx + (eye[2] - t.z) * nz - t.apothem) / toward;
    if (at > k) [side, k] = [i, at];
  }
  if (side < 0 || k <= 0) return -1;
  const up = (eye[1] + way[1] * k + sunk - PEDESTAL) / FLOOR;
  const floor = t.floors - 1 - Math.floor(up);
  if (up < 0 || floor < 0 || (up - Math.floor(up)) * FLOOR < BOARD) return -1;
  // Round the core they stand in the open: past a figure is the core.
  if (t.top === 0 && floor === 0) return -1;
  // Along the side it is read where the figures stand, a little behind the face.
  const [nx, nz] = sideNormal(side);
  k += INSET / -(way[0] * nx + way[2] * nz);
  const along = (eye[0] + way[0] * k - t.x) * nz - (eye[2] + way[2] * k - t.z) * nx;
  return s.shelves.at(tower, floor, side, Math.round(along / SLOT + (t.m - 1) / 2));
}

/**
 * The tilt at which the core is seen over the bookcases before it, radians:
 * `least` where they are low, up to `most`.
 */
export function clearTilt(towers: readonly Tower[], least: number, most: number): number {
  const core = towers.find((t) => t.top === 0);
  if (!core) return least;
  const { y, r } = coreOf(core);
  let slope = Math.tan(least);
  for (const t of towers) {
    if (t === core || t.z <= t.radius || Math.abs(t.x) > t.radius + r) continue;
    slope = Math.max(slope, (t.height - (y - r / 2)) / (t.z - t.radius));
  }
  return Math.min(most, Math.atan(slope));
}

export function towerOf(s: ShelfScene, b: number): Tower | undefined {
  return s.shelves.towers[s.shelves.tower[b] ?? -1];
}
