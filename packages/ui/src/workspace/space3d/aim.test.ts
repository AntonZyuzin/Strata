import { describe, expect, it } from 'vitest';
import { meant, type Near } from './aim';

const WALL = 1;
const FOLDER = 2;
const NOTE = 3;
const near = (body: number, px: number, more: Partial<Near> = {}): Near => ({
  body,
  px,
  behind: false,
  figure: Infinity,
  place: false,
  ...more,
});
/** The bookcase right under the pointer, its own figure far up on the roof. */
const wall = near(WALL, 0, { behind: true, figure: 120 });

/** S12 §9.4: the magnet. */
describe('meant', () => {
  it('takes a figure some pixels off, not the wall under the pointer', () => {
    expect(meant([wall, near(NOTE, 8)], -1)).toBe(NOTE);
    expect(meant([wall, near(NOTE, 12)], -1)).toBe(WALL);
    expect(meant([near(NOTE, 8), near(4, 5)], -1)).toBe(4);
    expect(meant([], -1)).toBe(-1);
  });

  it('takes a folder on a shelf by its figure as any other', () => {
    // Beside the figure, on the wall.
    const beside = near(FOLDER, 6, { behind: true, figure: 6 });
    expect(meant([wall, beside], -1)).toBe(FOLDER);
    expect(meant([wall, near(FOLDER, 4, { behind: true, figure: 4 })], WALL)).toBe(FOLDER);
    // On it, a note's edge near: the note does not take the press.
    const on = near(FOLDER, 0, { behind: true, figure: 0 });
    expect(meant([on, near(NOTE, 4)], -1)).toBe(FOLDER);
    expect(meant([on, near(NOTE, 4, { place: true })], NOTE)).toBe(FOLDER);
  });

  it('a folder’s shelf lets go first what stands on it', () => {
    const shelf = near(FOLDER, 0, { behind: true, figure: 60 });
    expect(meant([shelf, near(NOTE, 8)], -1)).toBe(NOTE);
    expect(meant([shelf, near(NOTE, 14)], -1)).toBe(FOLDER);
  });

  it('all of a figure’s place is the figure’s, a folder’s too', () => {
    expect(meant([wall, near(NOTE, 16, { place: true })], -1)).toBe(NOTE);
    const folder = near(FOLDER, 16, { behind: true, figure: 20, place: true });
    expect(meant([wall, folder], -1)).toBe(FOLDER);
    // Up to another one's outline.
    expect(meant([near(NOTE, 16, { place: true }), near(4, 3)], -1)).toBe(4);
  });

  it('keeps what was meant until another is clearly nearer', () => {
    const [a, b] = [near(NOTE, 6), near(4, 5)];
    expect(meant([a, b], NOTE)).toBe(NOTE);
    expect(meant([a, b], 4)).toBe(4);
    expect(meant([near(NOTE, 9), b], NOTE)).toBe(4);
  });
});
