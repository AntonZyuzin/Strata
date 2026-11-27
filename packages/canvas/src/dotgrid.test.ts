import { describe, expect, it } from 'vitest';
import { DOT_STEP, dotCover, dotLevel, dotOrigin, FULL_PX, levelStrength, MIN_PX } from './dotgrid';

/**
 * How strongly the dots of world level `j` — the grid of 24 × 2^j world
 * units, its points not on level j + 1 — show at `zoom`, as the shader
 * picks it: 0 below the finest level drawn, the last strength above it.
 */
function seen(j: number, zoom: number): number {
  const { pitch, strengths } = dotLevel(zoom);
  const k = Math.round(Math.log2((DOT_STEP * 2 ** j * zoom) / pitch));
  return k < 0 ? 0 : (strengths[Math.min(k, strengths.length - 1)] as number);
}

/** The zooms of the canvas (06 §3: 5–800 %), 1 % apart. */
const ZOOMS: number[] = [];
for (let z = 0.05; z <= 8; z *= 1.01) ZOOMS.push(z);

describe('the dots that move with the canvas (07 §7.2, ☑ B4)', () => {
  it('stand on the nudge grid; its finest level drawn is at least MIN_PX apart', () => {
    expect(dotLevel(1).pitch).toBe(DOT_STEP);
    expect(dotLevel(4).pitch).toBe(DOT_STEP * 4);
    for (const zoom of ZOOMS) {
      const { pitch } = dotLevel(zoom);
      expect(pitch).toBeGreaterThanOrEqual(MIN_PX);
      // A power of two of the nudge's step, never finer than it.
      const k = Math.log2(pitch / (DOT_STEP * zoom));
      expect(Math.abs(k - Math.round(k))).toBeLessThan(1e-9);
      expect(Math.round(k)).toBeGreaterThanOrEqual(0);
      // Doubled only while too dense: half of it would be under MIN_PX.
      if (Math.round(k) > 0) expect(pitch / 2).toBeLessThan(MIN_PX);
    }
  });

  it('show a level by its density on the screen: none at MIN_PX, all at FULL_PX, smooth at both ends', () => {
    expect(levelStrength(MIN_PX)).toBe(0);
    expect(levelStrength(MIN_PX / 2)).toBe(0);
    expect(levelStrength(FULL_PX)).toBe(1);
    expect(levelStrength(FULL_PX * 4)).toBe(1);
    expect(levelStrength(Math.sqrt(MIN_PX * FULL_PX))).toBeCloseTo(0.5, 9);
    // Flat at the ends: no kink where a level comes in or is full.
    expect(levelStrength(MIN_PX * 1.01)).toBeLessThan(1e-3);
    expect(levelStrength(FULL_PX / 1.01)).toBeGreaterThan(1 - 1e-3);
  });

  it("change each level's strength smoothly and only one way as the view zooms", () => {
    for (let j = 0; j <= 10; j++) {
      for (let i = 1; i < ZOOMS.length; i++) {
        const before = seen(j, ZOOMS[i - 1] as number);
        const after = seen(j, ZOOMS[i] as number);
        expect(Math.abs(after - before), `level ${j} at ${ZOOMS[i]}`).toBeLessThanOrEqual(0.03);
        expect(after, `level ${j} at ${ZOOMS[i]}`).toBeGreaterThanOrEqual(before - 1e-12);
      }
    }
  });

  it('look the same at every octave: twice the zoom shows a level as the next one up', () => {
    for (const zoom of ZOOMS.filter((z) => z <= 4)) {
      for (let j = 0; j <= 8; j++) {
        expect(seen(j, 2 * zoom)).toBeCloseTo(seen(j + 1, zoom), 12);
      }
    }
  });

  it('at 100 % show about a quarter as many clear dots as the nudge grid has points', () => {
    // The 24 px points between the 48 px ones are faint, the 48 px ones clear.
    const { pitch, strengths } = dotLevel(1);
    expect(pitch).toBe(24);
    expect(strengths[0]).toBeLessThan(0.25);
    expect(strengths[1]).toBeGreaterThan(0.75);
    expect(strengths[2]).toBe(1);
  });

  it("keep a dot's weight and middle at any fraction of a pixel: what the pixels cover sums to its side", () => {
    // The shader's coverage along one axis, summed over the pixels' middles
    // (i + 0.5) for a dot whose middle is at x0 device px.
    for (const side of [1, 2, 3, 4, 6]) {
      for (let k = 0; k < 100; k++) {
        const x0 = 10 + k / 100;
        let weight = 0;
        let moment = 0;
        for (let i = 0; i < 20; i++) {
          const c = dotCover(i + 0.5 - x0, side);
          expect(c).toBeGreaterThanOrEqual(0);
          expect(c).toBeLessThanOrEqual(1);
          weight += c;
          moment += c * (i + 0.5);
        }
        expect(weight, `side ${side} at ${x0}`).toBeCloseTo(side, 9);
        expect(moment / weight, `side ${side} at ${x0}`).toBeCloseTo(x0, 9);
      }
    }
  });

  it('bring the origin near the screen by whole periods of the levels only', () => {
    for (const pitch of [16, 19.92, 24, 31.5]) {
      for (const at of [0, 7.3, -7.3, 1e6 + 0.37, -1e7 - 0.37]) {
        const o = dotOrigin(at, pitch);
        expect(o).toBeGreaterThanOrEqual(0);
        expect(o).toBeLessThan(16 * pitch);
        // Moved by whole periods: every level's points stay where they were.
        const periods = (at - o) / (16 * pitch);
        expect(Math.abs(periods - Math.round(periods))).toBeLessThan(1e-6);
      }
    }
  });
});
