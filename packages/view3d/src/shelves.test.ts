import { describe, expect, it } from 'vitest';
import {
  ALIAS,
  type Bodies,
  isCluster,
  KIND,
  STATE,
  subtreeSizes,
  syntheticExtract,
} from './extract';
import {
  BOARD,
  CELL,
  coreOf,
  FLOOR,
  INSET,
  PEDESTAL,
  type Shelves,
  SLOT,
  shelfOrder,
  shelvesOf,
  stepFrom,
} from './shelves';

/** A space of its own: kinds and parents by hand. */
function space(kinds: number[], parents: number[], state?: number[]): Bodies {
  const primaryNet = Int32Array.from(parents);
  return {
    count: kinds.length,
    kind: Uint8Array.from(kinds),
    flags: new Uint8Array(kinds.length),
    state: Uint8Array.from(state ?? kinds.map(() => 0)),
    primaryNet,
    edges: new Uint32Array(),
    subtreeSize: subtreeSizes(primaryNet),
  };
}

const placeOf = (s: Shelves, b: number) => [s.tower[b], s.floor[b], s.side[b], s.slot[b]].join(',');

/** «Стан» with shelves (S12 §9.2). */
describe('shelvesOf', () => {
  const x = syntheticExtract({ nodes: 3000, edges: 4000, seed: 3 });
  const lay = shelvesOf(x);

  it('is the same for the same space', () => {
    expect(shelvesOf(x).pos).toEqual(lay.pos);
  });

  it('gives every node a place of its own, and `at` finds it', () => {
    const seen = new Set<string>();
    for (let b = 1; b < x.count; b++) {
      expect(lay.tower[b]).toBeGreaterThanOrEqual(0);
      if ((lay.floor[b] as number) < 0) continue;
      const key = placeOf(lay, b);
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      expect(
        lay.at(
          lay.tower[b] as number,
          lay.floor[b] as number,
          lay.side[b] as number,
          lay.slot[b] as number,
        ),
      ).toBe(b);
    }
  });

  it('puts only the top folders on roofs, one to a bookcase', () => {
    const roofs = [];
    for (let b = 1; b < x.count; b++) if ((lay.floor[b] as number) < 0) roofs.push(b);
    expect(roofs.every((b) => isCluster(x.kind[b] as number) && x.primaryNet[b] === 0)).toBe(true);
    expect(new Set(roofs.map((b) => lay.tower[b])).size).toBe(roofs.length);
  });

  it('stands a folder that appears elsewhere as one figure, not as a second bookcase (05 §5)', () => {
    // 1 «Арт» with 2 and 3; 4 «Код» with 5 and «Арт» as it appears there, 6.
    const { note, network, project } = KIND;
    const y = space(
      [network, network, note, note, project, note, ALIAS[network]],
      [-1, 0, 1, 1, 0, 4, 4],
    );
    const at = shelvesOf(y);
    expect(at.tower[6]).toBe(at.tower[4]);
    expect(at.floor[6]).toBeGreaterThanOrEqual(0);
    expect(at.tower[2]).toBe(at.tower[1]);
    expect(at.tower[1]).not.toBe(at.tower[4]);
    // The core and two bookcases: the appearance has brought none.
    expect(at.towers).toHaveLength(3);
  });

  it('gives a folder whole sides: no other folder’s nodes on them', () => {
    const owner = new Map<string, number>();
    for (let b = 1; b < x.count; b++) {
      if ((lay.floor[b] as number) < 0) continue;
      const side = [lay.tower[b], lay.floor[b], lay.side[b]].join(',');
      const net = isCluster(x.kind[b] as number) ? b : Math.max(0, x.primaryNet[b] as number);
      expect(owner.get(side) ?? net).toBe(net);
      owner.set(side, net);
    }
  });

  it('keeps a small folder on one floor and its figure first on it', () => {
    for (const s of lay.sections) {
      const sides = s.runs.reduce((sum, r) => sum + r.sides, 0);
      if (sides <= 6 && sides > 0) expect(new Set(s.runs.map((r) => r.floor)).size).toBe(1);
      if (s.depth > 0) {
        expect(lay.slot[s.body]).toBe(0);
        expect(lay.floor[s.body]).toBe(s.runs[0]?.floor);
        expect(lay.side[s.body]).toBe(s.runs[0]?.side);
      }
    }
  });

  it('stands no bookcase in another, with any number of top folders (Q-08-20)', () => {
    for (const tops of [1, 2, 9, 16, 17, 60, 300]) {
      const kinds: number[] = [KIND.network, ...Array.from({ length: tops }, () => KIND.network)];
      const parents = [-1, ...Array.from({ length: tops }, () => 0)];
      for (let t = 1; t <= tops; t++) {
        for (let i = 0; i < (t * 37) % 41; i++) {
          kinds.push(KIND.note);
          parents.push(t);
        }
      }
      const s = shelvesOf(space(kinds, parents));
      // The bookcases and the core.
      expect(s.towers.length).toBe(tops + 1);
      for (let a = 0; a <= tops; a++) {
        for (let b = a + 1; b <= tops; b++) {
          const [p, q] = [s.towers[a], s.towers[b]];
          if (!p || !q) continue;
          expect(Math.hypot(p.x - q.x, p.z - q.z)).toBeGreaterThan(p.radius + q.radius + 0.5);
        }
      }
    }
  });

  it('has the core in the middle, no narrower than a bookcase, none of them behind it', () => {
    for (const tops of [1, 2, 3, 6, 11, 12, 16]) {
      const kinds: number[] = [KIND.network, ...Array.from({ length: tops }, () => KIND.network)];
      const parents = [-1, ...Array.from({ length: tops }, () => 0)];
      for (let t = 1; t <= tops; t++) {
        for (let i = 0; i < (t * 7) % 23; i++) {
          kinds.push(KIND.note);
          parents.push(t);
        }
      }
      const s = shelvesOf(space(kinds, parents));
      const middle = s.towers.find((t) => t.top === 0);
      expect([middle?.x, middle?.z]).toEqual([0, 0]);
      for (const t of s.towers) {
        expect(middle?.radius).toBeGreaterThanOrEqual(t.radius);
        if (t === middle || t.z > 0) continue;
        expect(Math.abs(t.x), `${tops} top folders`).toBeGreaterThan(t.radius * 0.9);
      }
    }
  });

  /** The core alone with `n` notes of its own. */
  const alone = (n: number) => {
    const s = shelvesOf(
      space(
        [KIND.network, ...Array.from({ length: n }, () => KIND.note)],
        [-1, ...Array.from({ length: n }, () => 0)],
      ),
    );
    const [t] = s.towers;
    if (!t) throw new Error('no core');
    return { s, t };
  };

  it('is a core even with nothing in it, and its hexagon keeps over its platform', () => {
    for (const n of [0, 1, 40]) {
      const { s, t } = alone(n);
      expect([s.towers.length, t.top]).toEqual([1, 0]);
      const { foot, y, r } = coreOf(t);
      expect(foot).toBeCloseTo(PEDESTAL + (t.floors - 1) * FLOOR + BOARD);
      expect(y - r).toBeGreaterThan(foot);
      expect(r * CELL).toBeCloseTo(t.apothem);
      expect(t.height).toBeCloseTo(y + r);
      // Its place is its top: threads leave from there.
      expect([...s.pos.slice(0, 3)].map((v) => Math.round(v * 100))).toEqual([
        0,
        Math.round(t.height * 100),
        0,
      ]);
    }
  });

  it('stands the space’s own nodes before the core, round its front corner', () => {
    for (const n of [1, 2, 3, 5, 6]) {
      const { s, t } = alone(n);
      const xs = Array.from({ length: n }, (_, i) => s.pos[(i + 1) * 3] as number);
      // From the left to the right, as many to either side, each before the core and clear of it.
      expect([...xs].sort((a, b) => a - b)).toEqual(xs);
      expect(
        Math.abs(xs.filter((x) => x < 0).length - xs.filter((x) => x > 0).length),
      ).toBeLessThan(2);
      for (let b = 1; b <= n; b++) {
        expect(s.floor[b]).toBe(0);
        expect(s.pos[b * 3 + 2]).toBeGreaterThan(0);
        expect(Math.hypot(s.pos[b * 3] as number, s.pos[b * 3 + 2] as number)).toBeGreaterThan(
          coreOf(t).r + INSET,
        );
      }
    }
  });

  it('keeps those it has no room for on shelves under its platform', () => {
    const { s, t } = alone(200);
    expect(t.floors).toBeGreaterThan(1);
    // Low and wide: it is the core that is to be seen.
    expect(t.floors * FLOOR).toBeLessThan(t.radius * 2);
    expect(new Set(s.floor.slice(1)).size).toBe(t.floors);
  });

  it('stands a kind together, what burns first and what is over last, from the front to the right', () => {
    const s = shelvesOf(
      space(
        [KIND.network, KIND.network, KIND.asset, KIND.note, KIND.task, KIND.task, KIND.task],
        [-1, 0, 1, 1, 1, 1, 1],
        [0, 0, 0, 0, STATE.closed, STATE.plain, STATE.overdue],
      ),
    );
    const t = s.towers[0];
    const row = [];
    for (let side = 0; side < 6; side++)
      for (let p = 0; p < (t?.m ?? 0); p++) row.push(s.at(0, 0, side, p));
    expect(row.filter((b) => b >= 0)).toEqual([6, 5, 4, 3, 2]);
    expect(shelfOrder(space([KIND.task], [-1], [STATE.today]), 0)).toBe(11);
  });

  it('lays out 20 000 nodes at once, without physics', () => {
    const big = syntheticExtract({ nodes: 20_000, edges: 30_000, seed: 5 });
    const t = performance.now();
    shelvesOf(big);
    const ms = performance.now() - t;
    console.info(`shelves, 20 000 nodes: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(1000);
  });
});

/** The arrows walk along the shelves (S12 §9.5). */
describe('stepFrom', () => {
  const kinds = [KIND.network, KIND.network, ...Array.from({ length: 30 }, () => KIND.note)];
  const s = shelvesOf(space(kinds, [-1, 0, ...Array.from({ length: 30 }, () => 1)]));
  const near = (a: number, b: number) =>
    Math.hypot(
      (s.pos[a * 3] as number) - (s.pos[b * 3] as number),
      (s.pos[a * 3 + 2] as number) - (s.pos[b * 3 + 2] as number),
    );

  it('goes round the bookcase and comes back', () => {
    const first = 2;
    let b = first;
    const seen = new Set<number>();
    do {
      seen.add(b);
      b = stepFrom(s, b, 'right');
      expect(s.floor[b]).toBe(s.floor[first]);
    } while (b !== first && seen.size < 100);
    expect(b).toBe(first);
    expect(stepFrom(s, stepFrom(s, first, 'right'), 'left')).toBe(first);
  });

  it('goes to the shelf above and below, to the nearest place', () => {
    const below = stepFrom(s, 2, 'down');
    expect(s.floor[below]).toBe((s.floor[2] as number) + 1);
    expect(near(2, below)).toBeLessThan(SLOT);
    expect(stepFrom(s, below, 'up')).toBe(2);
    expect(stepFrom(s, 2, 'up')).toBe(-1);
  });
});
