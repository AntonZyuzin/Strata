import { describe, expect, it } from 'vitest';
import { loomScene, treeOf } from './concepts';
import { isCluster, syntheticExtract } from './extract';
import { hexDistance, loomLayout, reliefLayout } from './hexes';

/** «Соты» (S12 §3.1): the relief's layout is deterministic, tight and never overlaps. */
describe('reliefLayout', () => {
  const x = syntheticExtract({ nodes: 3000, edges: 4000, seed: 3 });
  const tree = treeOf(x);
  const lay = reliefLayout(tree);
  const at = (b: number): [number, number] => [
    lay.cell[b * 2] as number,
    lay.cell[b * 2 + 1] as number,
  ];

  it('is the same for the same space', () => {
    const again = reliefLayout(treeOf(x));
    expect(again.cell).toEqual(lay.cell);
    expect(again.radius).toEqual(lay.radius);
  });

  it('gives every node a cell of its own', () => {
    const seen = new Set<string>();
    for (let b = 1; b < x.count; b++) {
      if (tree.isCluster(b)) continue;
      const key = at(b).join(',');
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it('keeps a plateau inside its parent and a ring from its siblings', () => {
    const kids = new Map<number, number[]>();
    for (const c of lay.clusters) {
      if (c === 0) continue;
      const p = x.primaryNet[c] as number;
      expect(hexDistance(...at(c), ...at(p)) + (lay.radius[c] as number)).toBeLessThanOrEqual(
        (lay.radius[p] as number) - 1,
      );
      expect(lay.level[c]).toBe((lay.level[p] as number) + 1);
      kids.set(p, [...(kids.get(p) ?? []), c]);
    }
    for (const list of kids.values()) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i] as number;
          const b = list[j] as number;
          expect(hexDistance(...at(a), ...at(b))).toBeGreaterThanOrEqual(
            (lay.radius[a] as number) + (lay.radius[b] as number) + 2,
          );
        }
      }
    }
  });

  it('puts a node on its network’s plateau, off its sub-plateaus', () => {
    for (let b = 1; b < x.count; b++) {
      if (tree.isCluster(b)) continue;
      const p = x.primaryNet[b] as number;
      expect(lay.level[b]).toBe(lay.level[p]);
      expect(hexDistance(...at(b), ...at(p))).toBeLessThan(lay.radius[p] as number);
      for (const c of lay.clusters) {
        if (x.primaryNet[c] === p)
          expect(hexDistance(...at(b), ...at(c))).toBeGreaterThan(lay.radius[c] as number);
      }
    }
  });
});

/** «Стан» (S12 §3.3): a section for each cluster, stacked up its spindle, its nodes inside it. */
describe('loomLayout', () => {
  const x = syntheticExtract({ nodes: 3000, edges: 4000, seed: 3 });
  const tree = treeOf(x);
  const lay = loomLayout(tree);
  const at = new Map(lay.sections.map((s) => [s.body, s]));

  it('is the same for the same space', () => {
    expect(loomLayout(treeOf(x)).pos).toEqual(lay.pos);
  });

  it('gives every cluster a section above its parent’s, on its spindle', () => {
    for (let b = 0; b < x.count; b++) if (tree.isCluster(b)) expect(at.has(b)).toBe(true);
    for (const s of lay.sections) {
      expect(s.y1).toBeGreaterThan(s.y0);
      const p = x.primaryNet[s.body] as number;
      if (p <= 0) continue;
      const ps = at.get(p);
      expect(ps?.spindle).toBe(s.spindle);
      expect(s.y0).toBeGreaterThan(ps?.y1 ?? Infinity);
    }
  });

  it('stacks a spindle’s sections without overlap', () => {
    const top = new Map<number, number>();
    for (const s of lay.sections) {
      expect(s.y0).toBeGreaterThanOrEqual(top.get(s.spindle) ?? 0);
      top.set(s.spindle, s.y1);
    }
  });

  it('puts a node’s bead inside its network’s section', () => {
    for (let b = 1; b < x.count; b++) {
      if (tree.isCluster(b)) continue;
      const s = at.get(Math.max(0, x.primaryNet[b] as number));
      const y = lay.pos[b * 3 + 1] as number;
      expect(lay.spindle[b]).toBe(s?.spindle);
      expect(y).toBeGreaterThanOrEqual(s?.y0 ?? Infinity);
      expect(y).toBeLessThanOrEqual(s?.y1 ?? -Infinity);
    }
  });

  it('builds the scene of 20 000 nodes at once, without physics', () => {
    const big = syntheticExtract({ nodes: 20_000, edges: 30_000, seed: 5 });
    const t = performance.now();
    const scene = loomScene({ x: big, names: [] });
    const ms = performance.now() - t;
    console.info(`loom scene, 20 000 nodes: ${ms.toFixed(0)} ms`);
    const leaves = big.kind.filter((k) => !isCluster(k)).length;
    // Every node a bead, every folder and project a collar: each picks as itself.
    const picked = (i: number) => (scene.solids[i]?.s.pick ?? []).filter((p) => p > 0).length;
    expect(picked(1)).toBe(leaves);
    expect(picked(0)).toBe(big.count - leaves);
    expect(ms).toBeLessThan(1000);
  });
});
