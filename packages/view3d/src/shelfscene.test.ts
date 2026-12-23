import { describe, expect, it } from 'vitest';
import { type Bodies, FLAG, KIND, STATE } from './extract';
import { clearTilt, cornersOf, offOutline, placeAt, shelfScene } from './shelfscene';
import { BOARD, coreOf, FLOOR, PEDESTAL, sideNormal, type Tower } from './shelves';

/** A folder on the roof with `n` notes, the second of them a key one, and a folder of two under it. */
function space(n: number): Bodies {
  const kind = [
    KIND.network,
    KIND.network,
    ...Array(n).fill(KIND.note),
    KIND.network,
    KIND.task,
    KIND.task,
  ];
  const sub = n + 2;
  const parent = [-1, 0, ...Array(n).fill(1), 1, sub, sub];
  const count = kind.length;
  return {
    count,
    kind: Uint8Array.from(kind),
    primaryNet: Int32Array.from(parent),
    state: new Uint8Array(count).fill(STATE.plain),
    flags: Uint8Array.from(kind, (_, b) => (b === 3 ? FLAG.key : 0)),
    edges: new Uint32Array(0),
  } as unknown as Bodies;
}
const scene = (n = 5) => {
  const x = space(n);
  return shelfScene({ x, names: Array.from(x.kind, (_, b) => `n${b}`) });
};

/** S12 §9.4: a figure's place on its shelf is pressed as the figure. */
describe('placeAt', () => {
  const s = scene();
  const { shelves } = s;
  /** Looks at a point of a body's place from straight before its side: along the side and up from its foot. */
  const look = (b: number, along: number, up: number, tilt = 0) => {
    const [nx, nz] = sideNormal(shelves.side[b] as number);
    const [x, y, z] = [0, 1, 2].map((k) => shelves.pos[b * 3 + k] as number) as [
      number,
      number,
      number,
    ];
    const at = [x + nz * along, y + up, z - nx * along] as const;
    const way = [-nx, -tilt, -nz] as const;
    return placeAt(
      s,
      shelves.tower[b] as number,
      [at[0] + nx * 6, at[1] + tilt * 6, at[2] + nz * 6],
      way,
    );
  };

  it('is the figure’s from one neighbour’s place to the other’s, up to the next shelf', () => {
    for (const b of [2, 3, 4, 8, 9]) {
      expect(look(b, 0, 0.3)).toBe(b);
      expect(look(b, 0.3, 0.05)).toBe(b);
      expect(look(b, -0.3, FLOOR - BOARD - 0.05)).toBe(b);
      // From above it is seen into the shelf's depth.
      expect(look(b, 0, 0.1, 0.5)).toBe(b);
    }
  });

  it('is nobody’s on a board’s edge, a roof, a pedestal and an empty place', () => {
    expect(look(2, 0, -BOARD / 2 - 0.01)).toBe(-1);
    const top = shelves.towers[0];
    expect(top).toBeDefined();
    if (!top) return;
    const [nx, nz] = sideNormal(0);
    const from = (y: number) => placeAt(s, 0, [top.x + nx * 9, y, top.z + nz * 9], [-nx, 0, -nz]);
    expect(from(PEDESTAL / 2)).toBe(-1);
    expect(from(top.height + 0.5)).toBe(-1);
    // The folder of two takes a side; the places after them are empty.
    const last = Math.max(8, 9);
    expect(look(last, 0.74 * 2, 0.3)).toBe(-1);
  });

  it('goes down with a bookcase out of the way', () => {
    const b = 2;
    const [nx, nz] = sideNormal(shelves.side[b] as number);
    const [x, y, z] = [0, 1, 2].map((k) => shelves.pos[b * 3 + k] as number) as [
      number,
      number,
      number,
    ];
    const eye = [x + nx * 6, y + 0.3 - 2, z + nz * 6] as const;
    expect(placeAt(s, 0, eye, [-nx, 0, -nz], 2)).toBe(b);
  });
});

/** S12 §9.3. */
describe('shelfScene', () => {
  it('stands a key node on a plinth, pressed as the node', () => {
    const s = scene();
    const { slab } = s.parts;
    const picks = [...slab.pick];
    // A bookcase's pedestal and roof, and the plinth.
    expect(picks.filter((p) => p === 3 + 1)).toHaveLength(1);
    const i = picks.indexOf(4);
    const notes = s.shapes.find((g) => g.shape === 'note');
    const at = [...(notes?.f.pick ?? [])].indexOf(4);
    expect(slab.base[i * 3 + 1]).toBeCloseTo(s.shelves.pos[3 * 3 + 1] as number);
    expect(notes?.f.base[at * 3 + 1]).toBeCloseTo(
      (slab.base[i * 3 + 1] as number) + (slab.dim[i * 2 + 1] as number),
    );
  });
});

/** S12 §9.2: the space itself in the middle. */
describe('the core', () => {
  /** `n` notes of the space's own and one folder. */
  const own = (n: number) => {
    const kind = [KIND.network, KIND.network, ...Array(n).fill(KIND.note)];
    const x = {
      count: kind.length,
      kind: Uint8Array.from(kind),
      primaryNet: Int32Array.from([-1, 0, ...Array(n).fill(0)]),
      state: new Uint8Array(kind.length).fill(STATE.plain),
      flags: new Uint8Array(kind.length),
      edges: new Uint32Array(0),
    } as unknown as Bodies;
    const s = shelfScene({ x, names: kind.map((_, b) => `n${b}`) });
    const i = s.shelves.towers.findIndex((t) => t.top === 0);
    return { s, i, t: s.shelves.towers[i] as Tower };
  };

  it('is one figure over its platform, pressed as the space', () => {
    const { s, t } = own(3);
    const core = s.shapes.filter((g) => g.shape === 'core');
    expect(core.map((g) => [...g.f.pick])).toEqual([[1]]);
    const { y, r } = coreOf(t);
    expect(core[0]?.f.base[1]).toBeCloseTo(y - r);
    expect(core[0]?.f.size[0]).toBeCloseTo(r);
    const high = cornersOf(s, 0, false, 0).filter((_, i) => i % 3 === 1);
    expect(Math.min(...high)).toBeCloseTo(y - r);
    expect(Math.max(...high)).toBeCloseTo(y + r);
  });

  it('is what is pressed past the figures round it; on the shelves below a place is the figure’s', () => {
    const { s, i, t } = own(60);
    expect(t.floors).toBeGreaterThan(1);
    const { shelves } = s;
    const at = (b: number) => {
      const [nx, nz] = sideNormal(shelves.side[b] as number);
      const [x, y, z] = [0, 1, 2].map((k) => shelves.pos[b * 3 + k] as number) as [
        number,
        number,
        number,
      ];
      return placeAt(s, i, [x + nx * 6, y + 0.3, z + nz * 6], [-nx, 0, -nz]);
    };
    for (let b = 2; b < s.model.x.count; b++) {
      expect(at(b)).toBe(shelves.floor[b] === 0 ? -1 : b);
    }
  });

  it('is seen from home over big bookcases before it: the view is tilted more, never past the limit', () => {
    const [least, most] = [0.4, 0.75];
    const { t } = own(3);
    const ahead = (height: number, z: number, x = 0): Tower => ({ ...t, top: 1, x, z, height });
    expect(clearTilt([t, ahead(1.2, 12)], least, most)).toBeCloseTo(least);
    const tilt = clearTilt([t, ahead(9, 14)], least, most);
    expect(tilt).toBeGreaterThan(least);
    // Over the roof's near edge the core's middle is in sight.
    const { y } = coreOf(t);
    expect(y + Math.tan(tilt) * (14 - t.radius)).toBeGreaterThan(9);
    expect(clearTilt([t, ahead(60, 14)], least, most)).toBe(most);
    // Behind the core and aside from it nothing is in the way.
    expect(clearTilt([t, ahead(60, -14), ahead(60, 14, 20)], least, most)).toBeCloseTo(least);
  });
});

/** S12 §9.4: a folder on a shelf is taken by its figure, whose corners these are. */
describe('offOutline', () => {
  // A square stood on its corner, a point inside it and one corner twice.
  const points = [
    [10, 0],
    [0, 10],
    [12, 9],
    [20, 10],
    [10, 20],
    [10, 20],
  ] as const;

  it('is nothing inside, though a rectangle round the corners is wider', () => {
    expect(offOutline(points, 10, 10)).toBe(0);
    expect(offOutline(points, 6, 6)).toBe(0);
    // In the rectangle, off the square: its side is (0, 10)–(10, 0).
    expect(offOutline(points, 2, 2)).toBeCloseTo(6 / Math.SQRT2, 9);
  });

  it('outside is how far the nearest side or corner is', () => {
    expect(offOutline(points, 10, -7)).toBeCloseTo(7, 9);
    expect(offOutline(points, 17, 17)).toBeCloseTo(4 / Math.SQRT2, 9);
    expect(offOutline(points, 25, 10)).toBeCloseTo(5, 9);
    // Seen edge on, a figure is a line.
    const line = [
      [0, 0],
      [10, 0],
      [4, 0],
    ] as const;
    expect(offOutline(line, 5, 3)).toBeCloseTo(3, 9);
    expect(offOutline(line, 14, 3)).toBeCloseTo(5, 9);
  });
});
