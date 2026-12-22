import { describe, expect, it } from 'vitest';
import { beside, CLOSEST, parting, placeOf, together } from './pins';

const pin = (id: string, x: number, y: number) => ({ id, x, y });

describe('pins on a board (06 §20.1)', () => {
  it('ride with their item, and stay where they were without it', () => {
    const at = { x: 10, y: 20, item: 'a', dx: 3, dy: 4 };
    expect(placeOf(at, new Map([['a', { x: 100, y: 200 }]]))).toEqual({ x: 103, y: 204 });
    expect(placeOf(at, new Map())).toEqual({ x: 10, y: 20 });
    expect(placeOf({ x: 1, y: 2 }, new Map([['a', { x: 100, y: 200 }]]))).toEqual({ x: 1, y: 2 });
  });

  it('close ones are one till the zoom parts them', () => {
    const pins = [pin('a', 0, 0), pin('b', 10, 5), pin('c', 100, 0)];
    const ids = (zoom: number) => together(pins, zoom).map((g) => g.map((p) => p.id));
    expect(ids(1)).toEqual([['a', 'b'], ['c']]);
    expect(ids(0.1)).toEqual([['a', 'b', 'c']]);
    expect(ids(3)).toEqual([['a'], ['b'], ['c']]);
  });

  it('a click on a group brings to a zoom that parts it, or tells there is none', () => {
    const v = parting([pin('a', 0, 0), pin('b', 20, 0)], 1);
    expect(v).toEqual({ x: 10, y: 0, zoom: 2.4 });
    expect(together([pin('a', 0, 0), pin('b', 20, 0)], v?.zoom ?? 0)).toHaveLength(2);
    expect(parting([pin('a', 5, 5), pin('b', 5, 5)], 1)).toBeNull();
    expect(parting([pin('a', 0, 0), pin('b', 1, 0)], 1)).toBeNull();
    expect(parting([pin('a', 0, 0), pin('b', 6, 0)], CLOSEST)).toBeNull();
  });

  it('a card stands by its pin and wholly on the stage', () => {
    const stage = { width: 800, height: 500 };
    const card = { width: 300, height: 200 };
    expect(beside({ x: 100, y: 200 }, card, stage, 16)).toEqual({ x: 132, y: 168 });
    // No room at the right: at the left.
    expect(beside({ x: 700, y: 200 }, card, stage, 16)).toEqual({ x: 392, y: 168 });
    expect(beside({ x: 100, y: 490 }, card, stage, 16).y).toBe(292);
    // A pin out of sight keeps the card at the edge.
    expect(beside({ x: -900, y: -900 }, card, stage, 16)).toEqual({ x: 8, y: 8 });
    // Narrower than the card: what fits of it, from the left.
    expect(beside({ x: 100, y: 10 }, card, { width: 200, height: 500 }, 16).x).toBe(8);
  });
});
