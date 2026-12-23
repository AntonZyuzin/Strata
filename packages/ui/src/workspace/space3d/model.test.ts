import { ALIAS, FLAG, isCluster, KIND } from '@strata/view3d';
import { describe, expect, it } from 'vitest';
import { type Item3d, modelOf, placeKey, sameSpace } from './model';

/** «Игра»: «Арт» with «Эскиз», «Код» where «Эскиз» and «Арт» itself appear too. */
const items = (): Item3d[] => [
  { id: 'root', name: 'Игра', kind: 'network' },
  { id: 'art', name: 'Арт', kind: 'network', parent: 'root', appears: ['code'], color: 3 },
  { id: 'code', name: 'Код', kind: 'project', parent: 'root' },
  {
    id: 'sketch',
    name: 'Эскиз',
    kind: 'note',
    parent: 'art',
    appears: ['code'],
    flags: FLAG.key,
  },
];
const wires = [{ from: 'sketch', to: 'code' }];

describe('modelOf (08 §8.3)', () => {
  it('is every node once, then a figure for each appearance on the other folder’s shelf', () => {
    const m = modelOf(items(), wires);
    expect(m.real).toBe(4);
    expect(m.x.count).toBe(6);
    const here = m.body.get(placeKey('sketch', 'code')) as number;
    expect(here).toBeGreaterThanOrEqual(m.real);
    expect(m.ids[here]).toBe('sketch');
    expect(m.names[here]).toBe('Эскиз');
    expect(m.of[here]).toBe(m.body.get('sketch'));
    expect(m.x.primaryNet[here]).toBe(m.body.get('code'));
    // As key as the node is, and marked as an appearance.
    expect(m.x.flags[here]).toBe(FLAG.key | FLAG.here);
  });

  it('gives a folder that appears a figure, not a second bookcase', () => {
    const m = modelOf(items(), wires);
    const real = m.body.get('art') as number;
    const here = m.body.get(placeKey('art', 'code')) as number;
    expect(m.x.kind[real]).toBe(KIND.network);
    expect(m.x.kind[here]).toBe(ALIAS[KIND.network]);
    expect(isCluster(m.x.kind[real] as number)).toBe(true);
    expect(isCluster(m.x.kind[here] as number)).toBe(false);
    expect(m.color?.[here]).toBe(3);
  });

  it('has a space with nothing in it', () => {
    const m = modelOf([{ id: 'root', name: 'Пусто', kind: 'network' }], []);
    expect([m.x.count, m.real, m.names]).toEqual([1, 1, ['Пусто']]);
  });
});

describe('sameSpace', () => {
  const a = { items: items(), wires };

  it('is one that draws the same picture', () => {
    expect(sameSpace(a, { items: items(), wires: [{ from: 'sketch', to: 'code' }] })).toBe(true);
  });

  it.each<[string, (i: Item3d) => Item3d]>([
    ['a name', (i) => ({ ...i, name: `${i.name}!` })],
    ['a place', (i) => ({ ...i, parent: 'code' })],
    ['a flag', (i) => ({ ...i, flags: 0 })],
    ['an appearance', (i) => ({ ...i, appears: [] })],
    ['a colour', (i) => ({ ...i, color: 1 })],
    ['a deadline', (i) => ({ ...i, due: 'overdue' }) as Item3d],
  ])('is not one with %s changed', (_, change) => {
    const b = items();
    b[3] = change(b[3] as Item3d);
    expect(sameSpace(a, { items: b, wires })).toBe(false);
  });

  it('is not one with a wire turned round', () => {
    expect(sameSpace(a, { items: items(), wires: [{ from: 'code', to: 'sketch' }] })).toBe(false);
  });
});
