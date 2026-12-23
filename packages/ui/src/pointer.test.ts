import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dropSeries, pointerMoved } from './pointer';

describe('rows follow a moving pointer only (09 §3.5)', () => {
  it('a pointer resting where a list opens is no move; a move after it is', () => {
    const moved = pointerMoved();
    expect(moved({ clientX: 10, clientY: 20 })).toBe(false);
    expect(moved({ clientX: 10, clientY: 20 })).toBe(false);
    expect(moved({ clientX: 11, clientY: 20 })).toBe(true);
    expect(moved({ clientX: 11, clientY: 25 })).toBe(true);
  });
});

describe('the rest of a double click goes with the list it was made in (09 §3.2)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** A choice was made at x = 100: does a press reach the page after it. */
  function chosen() {
    const page = new EventTarget();
    vi.stubGlobal('window', page);
    dropSeries({ clientX: 100, clientY: 100 });
    let got = 0;
    page.addEventListener('pointerdown', () => got++);
    const send = (type: string, x: number) => {
      const e = new Event(type, { cancelable: true });
      page.dispatchEvent(Object.assign(e, { clientX: x, clientY: 100 }));
    };
    return {
      move: (x: number) => send('pointermove', x),
      press: (x: number) => {
        send('pointerdown', x);
        return got > 0;
      },
    };
  }

  it('the second click does not reach the page, a hand trembling between them', () => {
    const { move, press } = chosen();
    move(103);
    expect(press(102)).toBe(false);
    vi.advanceTimersByTime(499);
    expect(press(100)).toBe(false);
  });

  it('one elsewhere, later, or after the pointer has been away does', () => {
    expect(chosen().press(140)).toBe(true);

    const later = chosen();
    vi.advanceTimersByTime(500);
    expect(later.press(100)).toBe(true);

    const back = chosen();
    back.move(400);
    back.move(100);
    expect(back.press(100)).toBe(true);
  });
});
