import { describe, expect, it } from 'vitest';
import { KIND, STATE, type StarMapExtract } from './extract';
import { shelfScene } from './shelfscene';
import { linksOf, threads } from './threads';

/** Two folders of `n` notes each; the first note is wired to all of the second folder and to two of its own. */
function scene(n: number) {
  const kind = [KIND.network, KIND.network, KIND.network, ...Array(n * 2).fill(KIND.note)];
  const parent = [-1, 0, 0, ...Array(n).fill(1), ...Array(n).fill(2)];
  const edges: number[] = [3, 4, 5, 3];
  for (let i = 0; i < n; i++) edges.push(3, 3 + n + i);
  const x = {
    count: kind.length,
    kind: Uint8Array.from(kind),
    primaryNet: Int32Array.from(parent),
    state: new Uint8Array(kind.length).fill(STATE.plain),
    flags: new Uint8Array(kind.length),
    edges: Uint32Array.from(edges),
  } as unknown as StarMapExtract;
  return shelfScene({ x, names: kind.map((_, b) => `n${b}`) });
}

/** S12 §9.6. */
describe('linksOf', () => {
  it('gives a node’s few links each by itself', () => {
    const links = linksOf(scene(5), 3);
    expect(links).toHaveLength(7);
    expect(links.every((l) => l.n === 1)).toBe(true);
  });

  it('gathers many by the other bookcase, those of its own shelf stay by themselves', () => {
    const s = scene(30);
    expect(linksOf(s, 3)).toEqual([
      { from: 3, to: 2, n: 30 },
      { from: 3, to: 4, n: 1 },
      { from: 5, to: 3, n: 1 },
    ]);
    expect(linksOf(s, 3, Infinity, false)).toHaveLength(32);
  });

  it('gives a folder’s by the other end’s bookcase, and the whole space’s by pairs of bookcases', () => {
    const s = scene(30);
    expect(linksOf(s, 1)).toEqual([{ from: 1, to: 2, n: 30 }]);
    expect(linksOf(s, 0)).toEqual([{ from: 1, to: 2, n: 30 }]);
  });

  it('draws each as one arc, from figure to figure', () => {
    const s = scene(5);
    const links = linksOf(s, 3);
    const t = threads(s, links, 3);
    expect(t.count % links.length).toBe(0);
    expect([...t.ends].every(Number.isFinite)).toBe(true);
  });
});
