import { describe, expect, it } from 'vitest';
import { basis, fitView, HALF, inTheWay, OrbitCamera, placeOf, stepOf, turnGap } from './camera';

const DEG = Math.PI / 180;
function camera(): OrbitCamera {
  const c = new OrbitCamera();
  c.width = 1280;
  c.height = 800;
  c.home = { yaw: 0, pitch: 27 * DEG, dist: 60, x: 0, y: 3, z: 0, front: 0, slide: 0 };
  c.fly(c.home, 0);
  return c;
}
const hold = { x: 10, z: -4, r: 2.4, half: 1.4, h: 8, far: 30 };
const held = { x: hold.x, z: hold.z, y: 4, front: hold.r };
/** Runs it until it stops; returns the time that took, ms. */
function rest(c: OrbitCamera, limit = 5000): number {
  let ms = 0;
  while (c.update(1 / 60) && ms < limit) ms += 1000 / 60;
  return ms;
}

/** S12 §9.4. */
describe('OrbitCamera', () => {
  it('eases to its goal and says when it is there', () => {
    const c = camera();
    c.rotate(200, 0);
    expect(c.at.yaw).toBe(0);
    c.update(1 / 60);
    expect(c.at.yaw).toBeLessThan(0);
    expect(c.at.yaw).toBeGreaterThan(c.goal.yaw);
    rest(c);
    expect(c.at.yaw).toBeCloseTo(-1.1, 5);
    expect(c.update(1 / 60)).toBe(false);
  });

  it('a flight takes its time where a frame is slow too', () => {
    const took = (frame: number) => {
      const c = camera();
      c.fly({ ...c.home, yaw: 2, dist: 20 }, 600);
      let [now, last, going] = [10_000, 0, false];
      for (;;) {
        going = c.update(stepOf(now, last, going));
        last = now;
        if (!going || now > 60_000) return now - 10_000;
        now += frame;
      }
    };
    for (const frame of [1000 / 60, 100, 300]) {
      expect(took(frame)).toBeGreaterThan(550);
      expect(took(frame)).toBeLessThan(600 + 2.5 * frame);
    }
    // After a rest, however long, the first frame is a step like any other.
    expect(stepOf(90_000, 10, false)).toBeCloseTo(1 / 60, 9);
  });

  it('runs on after a release in motion, and not after a still one', () => {
    const c = camera();
    c.rotate(100, 0);
    c.release(900);
    const from = c.goal.yaw;
    const ms = rest(c);
    expect(c.at.yaw).toBeLessThan(from - 0.5);
    expect(ms).toBeGreaterThan(600);
    expect(ms).toBeLessThan(3000);
    c.rotate(100, 0);
    c.release(5);
    const still = c.goal.yaw;
    rest(c);
    expect(c.at.yaw).toBeCloseTo(still, 5);
  });

  it('round a bookcase its side goes with the hand', () => {
    const c = camera();
    c.hold = hold;
    c.fly({ ...held, dist: 10 }, 0);
    const perPx = c.perPx(10);
    c.rotate(100, 0);
    rest(c);
    // 100 px of the hand are 100 px of the near side.
    expect(-c.at.yaw * hold.r).toBeCloseTo(100 * perPx, 5);
    // Close to it a side still takes no more than 400 px of the hand.
    c.fly({ yaw: 0, dist: 3 }, 0);
    c.rotate(405, 0);
    rest(c);
    expect(-c.at.yaw).toBeGreaterThan(60 * DEG);
  });

  it('round a bookcase a turn that ends near a side or a corner ends on it', () => {
    const c = camera();
    c.hold = hold;
    c.fly({ ...held, dist: 5, yaw: 53 * DEG }, 0);
    c.release(0);
    rest(c);
    expect(c.at.yaw).toBeCloseTo(60 * DEG, 5);
    c.fly({ yaw: 44 * DEG }, 0);
    c.release(0);
    rest(c);
    expect(c.at.yaw).toBeCloseTo(44 * DEG, 5);
    // In motion too: it ends exactly on the side it would have come near to.
    for (const v of [-420, -520, 460, 700]) {
      c.fly({ yaw: 5 * DEG }, 0);
      c.release(v);
      rest(c);
      const off = Math.abs(turnGap(c.at.yaw, Math.round(c.at.yaw / (30 * DEG)) * 30 * DEG));
      expect(off < 1e-4 || off > 8 * DEG).toBe(true);
    }
  });

  it('holds on to the bookcase while zooming, lets it go far out and comes back to the middle', () => {
    const c = camera();
    c.hold = hold;
    c.fly({ ...held, dist: 6 }, 0);
    c.zoom(0.5, [0, 0, 0]);
    rest(c);
    expect([c.at.x, c.at.z]).toEqual([hold.x, hold.z]);
    expect(c.at.dist).toBeCloseTo(3, 2);
    for (let k = 0; k < 40; k++) c.zoom(1.2);
    rest(c);
    expect(c.hold).toBeNull();
    expect(c.at.x).toBeCloseTo(0, 3);
    expect(c.at.z).toBeCloseTo(0, 3);
    expect(c.at.dist).toBeCloseTo(90, 1);
  });

  it('zooms towards a point: it stays where it was on the screen', () => {
    const c = camera();
    const p = [6, 1, -8] as const;
    const seen = () => {
      const { right, up, back } = basis(c.at.yaw, c.at.pitch);
      const d = [p[0] - c.at.x, p[1] - c.at.y, p[2] - c.at.z] as const;
      const dot = (v: readonly [number, number, number]) => d[0] * v[0] + d[1] * v[1] + d[2] * v[2];
      const depth = c.at.dist - dot(back);
      return [dot(right) / depth, dot(up) / depth] as const;
    };
    const was = seen();
    c.zoom(0.4, p);
    rest(c);
    const now = seen();
    expect(now[0]).toBeCloseTo(was[0], 3);
    expect(now[1]).toBeCloseTo(was[1], 3);
  });

  it('pans along a bookcase’s side without letting it go, past its end lets it go in place', () => {
    const c = camera();
    c.hold = hold;
    c.fly({ ...held, dist: 6 }, 0);
    for (let k = 0; k < 20; k++) c.pan(0, 6);
    expect(c.goal.y).toBeGreaterThan(4);
    expect(c.goal.y).toBeLessThanOrEqual(hold.h);
    c.pan(-120, 0);
    expect(c.hold).not.toBeNull();
    expect(c.goal.x).toBe(hold.x);
    expect(c.goal.slide).toBeCloseTo(120 * c.perPx(6), 5);
    for (let k = 0; k < 60; k++) c.pan(-12, 0);
    expect(c.hold).toBeNull();
    expect(c.goal.slide).toBe(0);
    expect(c.goal.front).toBe(0);
    expect(c.goal.x).toBeGreaterThan(hold.x + hold.half);
  });

  it('tilts about the near side, not the axis: what is looked at stays in the middle', () => {
    const c = camera();
    c.hold = hold;
    c.fly({ ...held, dist: 6, pitch: 10 * DEG }, 0);
    const was = placeOf(c.at).at;
    c.rotate(0, 80);
    rest(c);
    expect(c.at.pitch).toBeGreaterThan(20 * DEG);
    expect(placeOf(c.at).at).toEqual(was);
    // A turn goes round the axis: the side comes with it.
    c.rotate(-200, 0);
    rest(c);
    const { at } = placeOf(c.at);
    expect(Math.hypot(at[0] - hold.x, at[2] - hold.z)).toBeCloseTo(hold.r, 5);
  });

  it('flies in the time its way asks, out and over what is between, and stops at any input', () => {
    const c = camera();
    c.fly({ x: 12, z: -10, y: 3, dist: 9 });
    expect(c.moving).toBe(true);
    const ms = rest(c);
    expect(ms).toBeGreaterThan(500);
    expect(ms).toBeLessThanOrEqual(1120);
    expect(c.at).toEqual(c.goal);
    let far = 0;
    c.fly({ x: -12, z: 10, y: 3, dist: 9 });
    while (c.update(1 / 60)) far = Math.max(far, c.at.dist);
    expect(far).toBeGreaterThan(12);
    c.fly({ x: 0, z: 0, dist: 60 });
    for (let k = 0; k < 12; k++) c.update(1 / 60);
    const mid = { ...c.at };
    c.rotate(0, 0);
    expect(c.moving).toBe(false);
    expect(c.goal.x).toBeCloseTo(mid.x, 6);
  });

  it('goes along with a bookcase that moves on the ground, in a flight too', () => {
    const c = camera();
    c.fly({ ...held, dist: 9 }, 0);
    const before = { ...c.at };
    c.shift(4, -2);
    expect(c.moving).toBe(false);
    expect(c.at).toEqual({ ...before, x: before.x + 4, z: before.z - 2 });
    c.fly({ x: 0, z: 0, dist: 30 });
    for (let k = 0; k < 6; k++) c.update(1 / 60);
    c.shift(1, 1);
    rest(c);
    expect(c.at.x).toBeCloseTo(1, 6);
    expect(c.at.z).toBeCloseTo(1, 6);
  });

  it('jumps with «Меньше движения»', () => {
    const c = camera();
    c.calm = true;
    c.fly({ x: 5, dist: 12 });
    expect(c.at.x).toBe(5);
    c.rotate(50, 0);
    c.release(2000);
    c.update(1 / 60);
    expect(c.at.yaw).toBeCloseTo(-0.275, 5);
    expect(c.update(1 / 60)).toBe(false);
  });

  it('turns by whole sides: a corner stays a corner, a side a side', () => {
    const c = camera();
    c.turn(1);
    rest(c);
    expect(c.at.yaw).toBeCloseTo(60 * DEG, 5);
    c.fly({ yaw: 32 * DEG }, 0);
    c.turn(-1);
    rest(c);
    expect(c.at.yaw).toBeCloseTo(-30 * DEG, 5);
    c.turn(1);
    c.turn(1);
    rest(c);
    expect(c.at.yaw).toBeCloseTo(90 * DEG, 5);
  });
});

describe('fitView', () => {
  it('fills the window inside the margins', () => {
    const pts: number[] = [];
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      const high = 2 + (k % 5);
      pts.push(Math.cos(a) * 14, 0, Math.sin(a) * 14, Math.cos(a) * 14, high, Math.sin(a) * 14);
    }
    const m = { top: 60, right: 24, bottom: 48, left: 24 };
    const v = fitView(Float32Array.from(pts), 0, 27 * DEG, 1280, 800, m);
    const { right, up, back } = basis(v.yaw, v.pitch);
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i < pts.length; i += 3) {
      const d = [
        (pts[i] as number) - v.x,
        (pts[i + 1] as number) - v.y,
        (pts[i + 2] as number) - v.z,
      ] as const;
      const dot = (u: readonly [number, number, number]) => d[0] * u[0] + d[1] * u[1] + d[2] * u[2];
      const depth = v.dist - dot(back);
      const sx = 640 + (dot(right) / depth / HALF) * 400;
      const sy = 400 - (dot(up) / depth / HALF) * 400;
      [x0, x1, y0, y1] = [Math.min(x0, sx), Math.max(x1, sx), Math.min(y0, sy), Math.max(y1, sy)];
    }
    expect(x0).toBeGreaterThan(m.left - 2);
    expect(x1).toBeLessThan(1280 - m.right + 2);
    expect(y0).toBeGreaterThan(m.top - 3);
    expect(y1).toBeLessThan(800 - m.bottom + 3);
    // One way or the other it touches them.
    expect(Math.min(x0 - m.left, y0 - m.top)).toBeLessThan(4);
  });
});

/** S12 §9.5: movement by held keys. */
describe('drive', () => {
  const run = (c: OrbitCamera, seconds: number) => {
    for (let k = 0; k < seconds * 60; k++) c.update(1 / 60);
  };

  it('goes over the ground the way it looks, as long as the key is down', () => {
    const c = camera();
    c.reach = { r: 200, y: 20 };
    c.fly({ yaw: 90 * DEG }, 0);
    c.drive(0, 1);
    run(c, 1);
    // It looks from +x, so ahead is to −x.
    expect(c.goal.x).toBeLessThan(-20);
    expect(c.goal.z).toBeCloseTo(0, 5);
    expect(c.goal.dist).toBe(60);
    c.drive(0, 0);
    const ms = rest(c);
    expect(ms).toBeLessThan(1500);
    const { x } = c.at;
    run(c, 0.5);
    expect(c.at.x).toBe(x);
  });

  it('goes to the right on the screen, and no farther than the place goes', () => {
    const c = camera();
    c.reach = { r: 25, y: 20 };
    c.drive(1, 0);
    run(c, 0.4);
    expect(c.goal.x).toBeGreaterThan(5);
    run(c, 5);
    expect(Math.hypot(c.goal.x, c.goal.z)).toBeCloseTo(25, 5);
  });

  it('at a bookcase goes along its side, and past its end lets it go', () => {
    const c = camera();
    c.hold = hold;
    c.fly({ ...held, dist: 6 }, 0);
    c.drive(1, 0);
    run(c, 0.2);
    expect(c.hold).toBe(hold);
    expect(c.goal.slide).toBeGreaterThan(0);
    run(c, 1);
    expect(c.hold).toBeNull();
  });

  it('at a bookcase ahead is closer', () => {
    const c = camera();
    c.hold = hold;
    c.fly({ ...held, dist: 6 }, 0);
    c.drive(0, 1);
    run(c, 0.5);
    expect(c.goal.dist).toBeLessThan(4.5);
    expect(c.hold).toBe(hold);
  });
});

describe('inTheWay', () => {
  const v = { yaw: 0, pitch: 10 * DEG, dist: 8, x: 0, y: 1, z: 0, front: 2, slide: 0 };
  const own = { x: 0, z: 0, r: 2, half: 1.2, h: 4, far: 30 };
  const case_ = (x: number, z: number, height = 4) => ({ x, z, radius: 2, height });

  it('is a bookcase between the eye and what it looks at', () => {
    expect(inTheWay(v, own, case_(0, 6), 0.5)).toBe(true);
    expect(inTheWay(v, own, case_(2, 7), 0.5)).toBe(true);
  });

  it('is not one behind it, behind the eye, aside, or the one held', () => {
    expect(inTheWay(v, own, case_(0, -8), 0.5)).toBe(false);
    expect(inTheWay(v, own, case_(0, 16), 0.5)).toBe(false);
    expect(inTheWay(v, own, case_(9, 6), 0.5)).toBe(false);
    expect(inTheWay(v, own, case_(0, 0), 0.5)).toBe(false);
  });

  it('is not one seen over', () => {
    const over = { ...v, pitch: 60 * DEG, dist: 30 };
    expect(inTheWay(over, own, case_(0, 8, 2), 0.5)).toBe(false);
  });
});
