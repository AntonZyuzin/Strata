import { Graph, newNode } from '@strata/backend';
import { describe, expect, it } from 'vitest';
import {
  arrowStep,
  branchOf,
  chainStep,
  chosenCurrent,
  currentAmong,
  nearestInDirection,
  pageStep,
  siblingStep,
  wiredStep,
  wireStep,
  wiresFrom,
} from './traverse';

/** A network: `P` above, its outputs `A B C` left to right, `D` under `B`. */
function net(): Graph {
  const g = new Graph();
  g.transaction({ key: 't' }, (tx) => {
    const add = (id: string, x: number, y: number) =>
      tx.add(newNode({ id, name: id, kind: 'note', icon: 0, x, y }));
    add('P', 0, -200);
    add('A', -200, 0);
    add('B', 0, 0);
    add('C', 200, 0);
    add('D', 20, 200);
    add('Q', 600, -200);
    tx.connect('P', 'A');
    tx.connect('P', 'B');
    tx.connect('P', 'C');
    tx.connect('B', 'D');
    tx.connect('Q', 'B');
  });
  return g;
}

describe('walking the network from the keyboard (06 §10.3)', () => {
  it('the arrows go to the nearest node ahead, straight ahead first', () => {
    const g = net();
    expect(arrowStep(g, 'B', 'left', { x: 0, y: 0 })).toBe('A');
    expect(arrowStep(g, 'B', 'right', { x: 0, y: 0 })).toBe('C');
    expect(arrowStep(g, 'B', 'up', { x: 0, y: 0 })).toBe('P');
    expect(arrowStep(g, 'B', 'down', { x: 0, y: 0 })).toBe('D');
    // Nothing ahead: no step.
    expect(arrowStep(g, 'A', 'left', { x: 0, y: 0 })).toBeNull();
    // Nothing chosen: the node nearest to the middle of the screen.
    expect(arrowStep(g, null, 'right', { x: 190, y: 10 })).toBe('C');
    // A node far off to the side is not «ahead».
    expect(nearestInDirection({ x: 0, y: 0 }, 'right', [{ id: 'x', x: 10, y: 400 }])).toBeNull();
  });

  it('PgUp and PgDn go along the chain, Shift with them to the neighbours', () => {
    const g = net();
    // Two inputs: the one most above wins.
    expect(chainStep(g, 'B', true)).toBe('P');
    expect(chainStep(g, 'B', false)).toBe('D');
    expect(chainStep(g, 'D', false)).toBeNull();
    expect(siblingStep(g, 'B', false)).toBe('A');
    expect(siblingStep(g, 'B', true)).toBe('C');
    expect(siblingStep(g, 'C', true)).toBeNull();
    expect(siblingStep(g, 'P', true)).toBeNull();
  });

  it('Shift and the arrows go along wires only (owner 2026-11-15)', () => {
    const g = net();
    // B is wired to P (up), Q (up and right), D (down); A and C beside it are not.
    expect(wiredStep(g, 'B', 'up')).toBe('P');
    expect(wiredStep(g, 'B', 'down')).toBe('D');
    expect(wiredStep(g, 'B', 'left')).toBeNull();
    // No wire within the cone to the right: the wired node whose bearing is nearest.
    expect(wiredStep(g, 'B', 'right')).toBe('Q');
    // A plain arrow goes to the unwired neighbour.
    expect(arrowStep(g, 'B', 'right', { x: 0, y: 0 })).toBe('C');
    // From A, its only wire goes up and right to P.
    expect(wiredStep(g, 'A', 'right')).toBe('P');
    expect(wiredStep(g, 'A', 'down')).toBeNull();
  });

  it('no key lands on a ghost (05 §8.5)', () => {
    const g = net();
    g.derive({ key: 't' }, (tx) => {
      tx.add(
        newNode({
          id: '?g',
          name: 'Идея',
          kind: 'note',
          icon: 0,
          x: -100,
          y: 0,
          ghost: true,
          ghostOf: 'B',
        }),
      );
      tx.connect('B', '?g');
    });
    expect(arrowStep(g, 'B', 'left', { x: 0, y: 0 })).toBe('A');
    expect(chainStep(g, 'B', false)).toBe('D');
  });
});

describe('a branch and the wires of the current node (06 §11, §6.1)', () => {
  it('a branch up is the node and all that feeds it; down, all it feeds', () => {
    const g = net();
    expect(branchOf(g, 'B', true).sort()).toEqual(['B', 'P', 'Q']);
    expect(branchOf(g, 'B', false).sort()).toEqual(['B', 'D']);
    expect(branchOf(g, 'P', false).sort()).toEqual(['A', 'B', 'C', 'D', 'P']);
  });

  it('a branch walks each node once though the wires go round (05 §8.2)', () => {
    const g = net();
    g.transaction({ key: 't' }, (tx) => tx.connect('D', 'P'));
    expect(branchOf(g, 'B', false).sort()).toEqual(['A', 'B', 'C', 'D', 'P']);
  });

  it('Alt+PgDn takes the outgoing wires left to right, round to the first', () => {
    const g = net();
    const first = wireStep(g, 'P', true, null);
    expect(first).toEqual(['P', 'A']);
    const second = wireStep(g, 'P', true, first);
    expect(second).toEqual(['P', 'B']);
    expect(wireStep(g, 'P', true, ['P', 'C'])).toEqual(['P', 'A']);
    // Alt+PgUp: the incoming ones; none — none.
    expect(wireStep(g, 'B', false, null)).toEqual(['P', 'B']);
    expect(wireStep(g, 'B', false, ['P', 'B'])).toEqual(['Q', 'B']);
    expect(wireStep(g, 'P', false, null)).toBeNull();
  });

  it('the current node is one of the chosen while any are (06 §11)', () => {
    const chosen = new Set(['A', 'B', 'C']);
    // Chosen again, it stays.
    expect(currentAmong(chosen, 'B', 'C')).toBe('B');
    // Not chosen: the one a gesture added last, else the last chosen.
    expect(currentAmong(chosen, 'P', 'A')).toBe('A');
    expect(currentAmong(chosen, 'P')).toBe('C');
    expect(currentAmong(chosen, null, 'Q')).toBe('C');
    // Nothing chosen: none.
    expect(currentAmong(new Set(), 'B', 'B')).toBeNull();
  });

  it('after Esc the keys start in the middle of the view, not at the current node (06 §11, §10.3)', () => {
    const g = net();
    // The camera went off to Q: the middle of the view is by it.
    const middle = { x: 580, y: -180 };
    // B is current, chosen: the keys start from it.
    const chosen = chosenCurrent(new Set(['B']), 'B');
    expect(chosen).toBe('B');
    expect(arrowStep(g, chosen, 'right', middle)).toBe('C');
    // PgDn, PgUp; with Shift — the neighbours.
    expect(pageStep(g, chosen, true, false, middle)).toBe('D');
    expect(pageStep(g, chosen, false, false, middle)).toBe('P');
    expect(pageStep(g, chosen, true, true, middle)).toBe('C');
    expect(pageStep(g, chosen, false, true, middle)).toBe('A');
    // Esc left it unchosen, for P alone: the arrows and PgUp / PgDn take
    // the node in the middle, not a neighbour of B out of sight.
    const none = chosenCurrent(new Set(), 'B');
    expect(none).toBeNull();
    expect(arrowStep(g, none, 'right', middle)).toBe('Q');
    expect(pageStep(g, none, false, false, middle)).toBe('Q');
    expect(pageStep(g, none, true, true, middle)).toBe('Q');
  });

  it('Alt+PgDn walks the wires of the current node while it or its wire is chosen (06 §6.1)', () => {
    // Chosen: its wires.
    expect(wiresFrom(new Set(['B']), 'B', null)).toBe('B');
    // Its wire chosen by Alt+PgDn, the node not: pressed again — the next wire of B.
    expect(wiresFrom(new Set(), 'B', ['B', 'D'])).toBe('B');
    expect(wiresFrom(new Set(), 'B', ['Q', 'B'])).toBe('B');
    // After Esc, or another node's wire chosen: none.
    expect(wiresFrom(new Set(), 'B', null)).toBeNull();
    expect(wiresFrom(new Set(), 'B', ['P', 'A'])).toBeNull();
    expect(wiresFrom(new Set(['A']), null, null)).toBeNull();
  });
});
