import { describe, expect, it } from 'vitest';
import {
  backgroundDots,
  backgroundKey,
  DOTS_DEFAULT,
  groundOf,
  paintGround,
  pictureBackground,
  pictureKey,
  presetBackground,
} from './backgrounds';
import type { Pane } from './panes';

describe('a background’s picture and its dots (07 §7.1–7.2)', () => {
  it('keeps one picture whatever its dots: they lie over it, nothing is made again', () => {
    expect(pictureKey(presetBackground('dusk', 0))).toBe(pictureKey(presetBackground('dusk', 0.8)));
    expect(pictureKey(pictureBackground('a'.repeat(64), 0))).toBe(
      pictureKey(pictureBackground('a'.repeat(64))),
    );
    expect(pictureKey(presetBackground('dusk'))).not.toBe(pictureKey(presetBackground('dust')));
    // The readable mode's derivative is another (07 §11.4).
    expect(pictureKey(presetBackground('dusk'), true)).not.toBe(
      pictureKey(presetBackground('dusk')),
    );
  });

  it('takes none for «Туман» with the defaults: the same picture, no crossfade', () => {
    expect(pictureKey(null)).toBe(pictureKey(presetBackground('fog', 0.8)));
    expect(pictureKey(null, true)).toBe(pictureKey(presetBackground('fog'), true));
  });

  it('tells a background with other dots apart: a step that changed them is seen', () => {
    expect(backgroundKey(presetBackground('dusk', 0))).not.toBe(
      backgroundKey(presetBackground('dusk', 0.8)),
    );
  });

  it('shows faint dots where a background names none', () => {
    expect(backgroundDots(null)).toBe(DOTS_DEFAULT);
    expect(backgroundDots(presetBackground('dust', 0))).toBe(0);
    expect(presetBackground('dust').dots).toBe(DOTS_DEFAULT);
  });
});

describe('a canvas’s ground (07 §7.4, ADR-0015)', () => {
  it('is the network’s own, else the workspace’s, else «Туман»', () => {
    const dusk = presetBackground('dusk');
    const dust = presetBackground('dust');
    expect(groundOf({ background: dust, workspace_background: dusk })).toBe(dust);
    expect(groundOf({ workspace_background: dusk })).toBe(dusk);
    expect(groundOf({})).toBeNull();
    expect(groundOf(null)).toBeNull();
  });

  it('is painted once per picture: a canvas made active again fades nothing in', async () => {
    const pictures: number[] = [];
    const dots: number[] = [];
    const view = {
      background: { container: { visible: true } },
      setBackgroundDots: (d: number) => dots.push(d),
      setBackground: () => pictures.push(1),
    };
    const p = { view, ground: null } as unknown as Pane;
    const asset = () => Promise.reject(new Error('no pictures here'));
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    // The readable mode's plain ground: no canvas of the page needed (07 §11.4).
    paintGround(p, presetBackground('dusk'), true, asset);
    await settle();
    expect(pictures).toHaveLength(1);
    // The same picture with other dots: the dots only.
    paintGround(p, presetBackground('dusk', 0.8), true, asset);
    await settle();
    expect(pictures).toHaveLength(1);
    expect(dots).toEqual([DOTS_DEFAULT, 0.8]);
    // Another picture is painted.
    paintGround(p, presetBackground('dust'), true, asset);
    await settle();
    expect(pictures).toHaveLength(2);
    // Without the background layer (`&plain`) nothing is.
    view.background.container.visible = false;
    paintGround(p, presetBackground('depth'), true, asset);
    await settle();
    expect(pictures).toHaveLength(2);
    expect(dots).toHaveLength(3);
  });
});
