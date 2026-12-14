import { describe, expect, it } from 'vitest';
import {
  activeField,
  activePane,
  allPanes,
  besideOf,
  dropStep,
  newPane,
  otherPane,
  type Panes,
} from './panes';

describe('the canvases of the screen (ADR-0015)', () => {
  it('works with the first canvas while it is alone', () => {
    const panes = { current: { first: newPane('root'), second: null, active: 'first' } as Panes };
    expect(activePane(panes.current)).toBe(panes.current.first);
    expect(otherPane(panes.current)).toBeNull();
    expect(allPanes(panes.current)).toEqual([panes.current.first]);
    // A second canvas named active before it is there leaves the first one so.
    panes.current.active = 'second';
    expect(activePane(panes.current)).toBe(panes.current.first);
  });

  it('reads and writes the active canvas through a field', () => {
    const first = newPane('root');
    const second = newPane('net');
    const panes = { current: { first, second, active: 'first' } as Panes };
    const net = activeField(panes, 'net');
    expect(net.current).toBe('root');
    panes.current.active = 'second';
    expect(net.current).toBe('net');
    expect(otherPane(panes.current)).toBe(first);
    net.current = 'other';
    expect(second.net).toBe('other');
    expect(first.net).toBe('root');
    expect(allPanes(panes.current)).toEqual([first, second]);
  });
});

describe('a network opened beside, nodes dropped beside (B6.1)', () => {
  it('opens a network in a second canvas, or in the one not active', () => {
    // One canvas: a second one is made for it.
    expect(besideOf('first', false)).toBe('second');
    // Two: the one not active shows it — the first while the second is active.
    expect(besideOf('first', true)).toBe('second');
    expect(besideOf('second', true)).toBe('first');
  });

  it('moves nodes dropped into the network they are in, saying nothing of «already here»', () => {
    expect(dropStep('move', 'a', 'a')).toEqual({
      key: 'proto.change.moveMany',
      sayHere: false,
      left: false,
    });
    expect(dropStep('copy', 'a', 'a')).toEqual({
      key: 'proto.change.copy',
      sayHere: false,
      left: false,
    });
  });

  it('carries nodes into another network: «Перенести», a copy or an appearance', () => {
    expect(dropStep('move', 'a', 'b')).toEqual({
      key: 'ws.change.relocate',
      sayHere: true,
      left: true,
    });
    expect(dropStep('copy', 'a', 'b')).toEqual({
      key: 'proto.change.copy',
      sayHere: false,
      left: false,
    });
    expect(dropStep('appear', 'a', 'b')).toEqual({
      key: 'ws.change.placeIn',
      sayHere: false,
      left: false,
    });
  });
});
