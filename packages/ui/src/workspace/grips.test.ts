import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CANVAS_MIN,
  cellsDragged,
  clampSize,
  dragged,
  dragValue,
  EDGES,
  edgeKey,
  LAYERS_CH,
  PANEL_CH,
  roomMax,
} from './grips';

describe('a size is kept in whole units between its bounds (06 §2.2)', () => {
  it('rounds to the nearest whole unit', () => {
    expect(clampSize(40.4, 32, 60)).toBe(40);
    expect(clampSize(40.6, 32, 60)).toBe(41);
    expect(clampSize(40.5, 32, 60)).toBe(41);
  });

  it('keeps a value at its least at least (07 §8.2)', () => {
    expect(clampSize(10, 32, 60)).toBe(32);
    expect(clampSize(32, 32, 60)).toBe(32);
  });

  it('keeps a value at its most at most (06 §2.2)', () => {
    expect(clampSize(80, 32, 60)).toBe(60);
    expect(clampSize(60, 32, 60)).toBe(60);
  });

  it('gives the least when the bounds are the wrong way round', () => {
    expect(clampSize(50, 32, 20)).toBe(32);
    expect(clampSize(20, 32, 20)).toBe(32);
  });
});

describe('a drag gives its value by the way the pointer goes (06 §2.2)', () => {
  it('widens as the pointer goes right when it grows right', () => {
    expect(dragValue(32, 100, 140, 'right', 8)).toBe(37);
    expect(dragValue(32, 100, 100, 'right', 8)).toBe(32);
  });

  it('widens as the pointer goes left when it grows left', () => {
    expect(dragValue(32, 100, 60, 'left', 8)).toBe(37);
    expect(dragValue(32, 100, 100, 'left', 8)).toBe(32);
  });

  it('gives less as the pointer goes back the other way', () => {
    expect(dragValue(320, 500, 600, 'left', 1)).toBe(220);
    expect(dragValue(320, 500, 400, 'left', 1)).toBe(420);
    expect(dragValue(320, 500, 600, 'right', 1)).toBe(420);
  });
});

describe('an edge is moved by its arrows in units (06 §2.2, 07 §8.2)', () => {
  const s = { min: 32, max: 60, step: 1, bigStep: 8, grow: 'right' as const, homeEnd: true };

  it('steps by one a unit and by eight with Shift', () => {
    expect(edgeKey('ArrowRight', false, 40, s)).toBe(41);
    expect(edgeKey('ArrowLeft', false, 40, s)).toBe(39);
    expect(edgeKey('ArrowRight', true, 40, s)).toBe(48);
  });

  it('keeps the least at the least and the most at the most', () => {
    expect(edgeKey('ArrowLeft', true, 40, s)).toBe(32);
    expect(edgeKey('ArrowRight', true, 40, s)).toBe(48);
    expect(edgeKey('ArrowRight', true, 59, s)).toBe(60);
    expect(edgeKey('Home', false, 40, s)).toBe(32);
    expect(edgeKey('End', false, 40, s)).toBe(60);
  });

  it('gives the least when the most is under the least', () => {
    expect(edgeKey('End', false, 40, { ...s, max: 20 })).toBe(32);
  });

  it('swaps the arrows when it grows left', () => {
    const left = { ...s, grow: 'left' as const };
    expect(edgeKey('ArrowLeft', false, 40, left)).toBe(41);
    expect(edgeKey('ArrowRight', false, 40, left)).toBe(39);
    expect(edgeKey('ArrowLeft', true, 40, left)).toBe(48);
  });

  it('leaves the other keys to the Chrome', () => {
    expect(edgeKey('Enter', false, 40, s)).toBeNull();
    expect(edgeKey('ArrowUp', false, 40, s)).toBeNull();
    expect(edgeKey('ArrowDown', false, 40, s)).toBeNull();
  });

  it('has no Home and no End when they are not given', () => {
    const bare = { ...s, homeEnd: false };
    expect(edgeKey('Home', false, 40, bare)).toBeNull();
    expect(edgeKey('End', false, 40, bare)).toBeNull();
    expect(edgeKey('ArrowRight', false, 40, bare)).toBe(41);
  });
});

describe('an edge stops where the canvas keeps its least (06 §2.2)', () => {
  it('gives the whole room the canvas can spare', () => {
    expect(CANVAS_MIN).toBe(320);
    expect(roomMax(256, 800, 8, 32)).toBe(Math.floor((256 + 800 - 320) / 8));
    expect(roomMax(256, 800, 8, 32)).toBe(92);
  });

  it('gives the least when there is no room left', () => {
    expect(roomMax(256, 100, 8, 32)).toBe(32);
    expect(roomMax(320, 0, 8, 32)).toBe(32);
  });

  it('never divides by nothing', () => {
    expect(roomMax(256, 800, 0, 32)).toBe(32);
    expect(roomMax(256, 800, -8, 32)).toBe(32);
  });
});

describe('a grid is sized in whole cells (06 §2.2, 07 §8.2)', () => {
  const from = { cols: 8, rows: 5 };
  const min = { cols: 8, rows: 5 };
  const max = { cols: 14, rows: 9 };

  it('counts the cells the pointer crossed, rounding them', () => {
    expect(cellsDragged(from, 'e', 85, 0, 40, min, max)).toEqual({ cols: 10, rows: 5 });
    expect(cellsDragged(from, 's', 0, 41, 40, min, max)).toEqual({ cols: 8, rows: 6 });
    expect(cellsDragged(from, 'se', 120, 80, 40, min, max)).toEqual({ cols: 11, rows: 7 });
  });

  it('keeps the least at the least and the most at the most', () => {
    expect(cellsDragged(from, 'se', -400, -400, 40, min, max)).toEqual({ cols: 8, rows: 5 });
    expect(cellsDragged(from, 'se', 4000, 4000, 40, min, max)).toEqual({ cols: 14, rows: 9 });
    expect(cellsDragged(from, 'e', 4000, 0, 40, min, max)).toEqual({ cols: 14, rows: 5 });
  });

  it('leaves the cells it does not drag alone', () => {
    expect(cellsDragged(from, 'n', 120, 80, 40, min, max)).toEqual({ cols: 8, rows: 5 });
    expect(cellsDragged(from, 'w', 120, 80, 40, min, max)).toEqual({ cols: 8, rows: 5 });
    expect(cellsDragged(from, 'move', 120, 80, 40, min, max)).toEqual({ cols: 8, rows: 5 });
  });

  it('gives no cell at all when the pitch is nothing', () => {
    expect(cellsDragged(from, 'se', 120, 80, 0, min, max)).toEqual({ cols: 8, rows: 5 });
    expect(cellsDragged(from, 'se', 120, 80, -40, min, max)).toEqual({ cols: 8, rows: 5 });
  });
});

describe('a frame is dragged by an edge or a corner (06 §2.2)', () => {
  const from = { left: 100, top: 50, width: 400, height: 300 };
  const min = { width: 240, height: 160 };

  it('moves the edge it takes, keeping the far one', () => {
    expect(dragged(from, 'e', 50, 0, min)).toEqual({ left: 100, top: 50, width: 450, height: 300 });
    expect(dragged(from, 's', 0, 10, min)).toEqual({ left: 100, top: 50, width: 400, height: 310 });
    expect(dragged(from, 'w', 50, 0, min)).toEqual({ left: 150, top: 50, width: 350, height: 300 });
    expect(dragged(from, 'n', 0, -20, min)).toEqual({
      left: 100,
      top: 30,
      width: 400,
      height: 320,
    });
  });

  it('takes a corner by both of its edges', () => {
    expect(dragged(from, 'se', 10, 10, min)).toEqual({
      left: 100,
      top: 50,
      width: 410,
      height: 310,
    });
    expect(dragged(from, 'nw', -10, -10, min)).toEqual({
      left: 90,
      top: 40,
      width: 410,
      height: 310,
    });
  });

  it('keeps its least at its least', () => {
    expect(dragged(from, 'w', 300, 0, min)).toEqual({
      left: 260,
      top: 50,
      width: 240,
      height: 300,
    });
    expect(dragged(from, 'n', 0, 400, min)).toEqual({
      left: 100,
      top: 190,
      width: 400,
      height: 160,
    });
  });

  it('moves the title plate without sizing it', () => {
    expect(dragged(from, 'move', 5, 6, min)).toEqual({
      left: 105,
      top: 56,
      width: 400,
      height: 300,
    });
  });
});

describe('a floating window is sized by its eight edges and corners (06 §2.2)', () => {
  it('holds the eight edges and corners, and no title plate', () => {
    expect([...EDGES].sort()).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
    expect(EDGES).not.toContain('move');
    expect(EDGES.length).toBe(8);
  });
});

describe('the defaults are the ones the Chrome is given (07 §8.2)', () => {
  it('agrees with the panels’ widths in chrome.css', () => {
    const css = readFileSync(new URL('../chrome.css', import.meta.url), 'utf8');
    expect(css).toContain(`--layers-w: ${LAYERS_CH}ch;`);
    expect(css).toContain(`--panel-w: ${PANEL_CH}ch;`);
    expect(LAYERS_CH).toBe(32);
    expect(PANEL_CH).toBe(46);
  });
});
