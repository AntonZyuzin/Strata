/**
 * The camera of «Стан» (S12 §9.4), after Dipper's map of communities: input
 * moves a goal and the picture eases after it, a turn let go in motion runs
 * on and slows, and the camera holds on to what was chosen — turns and zooms
 * go round it until it is let go. It knows no renderer: numbers in, a view out.
 */

export interface View {
  /** Round the axis, above the ground (radians), and from what is looked at. */
  yaw: number;
  pitch: number;
  dist: number;
  /** The axis, and the height looked at. */
  x: number;
  y: number;
  z: number;
  /** From the axis towards the eye: turns go round the axis, tilts and zooms — about a bookcase's near side. */
  front: number;
  /** Along the screen: a place off the middle of a side, still turning round the axis. */
  slide: number;
}

/** What is looked at, and the eye. */
export function placeOf(v: View): { at: [number, number, number]; eye: [number, number, number] } {
  const { right, back } = basis(v.yaw, v.pitch);
  const at: [number, number, number] = [
    v.x + Math.sin(v.yaw) * v.front + right[0] * v.slide,
    v.y,
    v.z + Math.cos(v.yaw) * v.front + right[2] * v.slide,
  ];
  return {
    at,
    eye: [at[0] + back[0] * v.dist, at[1] + back[1] * v.dist, at[2] + back[2] * v.dist],
  };
}

const START: View = { yaw: 0, pitch: 0.5, dist: 40, x: 0, y: 0, z: 0, front: 0, slide: 0 };

/** A bookcase the camera holds on to. */
export interface Hold {
  x: number;
  z: number;
  /** From its axis to its sides, half a side's length, and its height. */
  r: number;
  half: number;
  h: number;
  /** Zoomed out this far it is let go. */
  far: number;
}

const DEG = Math.PI / 180;
/** The lens: a narrow perspective keeps shapes plain and still gives depth. */
export const FOV = 35;
export const HALF = Math.tan((FOV / 2) * DEG);
export const PITCH = { min: 3 * DEG, max: 80 * DEG };

/** How fast each part closes in on its goal, 1/s. */
const RATE = { turn: 14, zoom: 9, move: 8, inset: 9, drive: 12 };
/** A turn let go in motion fades over about a second. */
const SPIN = { decay: 3.2, max: 2.6, least: 0.12 };
/** Radians to a CSS pixel in the open; round a bookcase its side goes with the hand, a side in 400 px at most. */
const TURN = { free: 0.0055, least: 0.0026, pitch: 0.0042 };
/** Held movement keys: this part of the distance in a second, and a zoom at a bookcase, 1/s. */
const DRIVE = { way: 0.62, zoom: 1.1 };
/** Round a bookcase a turn that ends this near a side or a corner ends on it. */
const SNAP = 9 * DEG;
const FACE = 30 * DEG;
const SIDE = 60 * DEG;

/** Closer to what is looked at it does not come. */
const NEAREST = 1.2;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** The short way round from `a` to `b`. */
export function turnGap(a: number, b: number): number {
  const w = Math.PI * 2;
  return ((((b - a) % w) + w * 1.5) % w) - w / 2;
}

/** Right and up on the screen, and back towards the camera. */
export function basis(yaw: number, pitch: number) {
  const [sy, cy, sp, cp] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)];
  return {
    right: [cy, 0, -sy] as const,
    up: [-sy * sp, cp, -cy * sp] as const,
    back: [sy * cp, sp, cy * cp] as const,
  };
}

export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * The view on the axis x, z that shows all the points inside the margins (CSS
 * px), as near as that allows: a ring seen from above is a flat oval, a
 * sphere round it would leave half the window empty.
 */
export function fitView(
  points: Float32Array,
  yaw: number,
  pitch: number,
  w: number,
  h: number,
  m: Margins,
  x = 0,
  z = 0,
): View {
  const { right, up, back } = basis(yaw, pitch);
  const px = (2 * HALF) / Math.max(1, h);
  const wide = Math.max(1, w - m.left - m.right) * px;
  const high = Math.max(1, h - m.top - m.bottom) * px;
  const midY = ((m.bottom - m.top) / 2) * px;
  let y = 0;
  let dist = 60;
  for (let k = 0; k < 40; k++) {
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    let behind = false;
    for (let i = 0; i + 2 < points.length; i += 3) {
      const dx = (points[i] as number) - x;
      const dy = (points[i + 1] as number) - y;
      const dz = (points[i + 2] as number) - z;
      const depth = dist - (dx * back[0] + dy * back[1] + dz * back[2]);
      if (depth < 0.5) {
        behind = true;
        break;
      }
      const sx = (dx * right[0] + dz * right[2]) / depth;
      const sy = (dx * up[0] + dy * up[1] + dz * up[2]) / depth;
      x0 = Math.min(x0, sx);
      x1 = Math.max(x1, sx);
      y0 = Math.min(y0, sy);
      y1 = Math.max(y1, sy);
    }
    if (behind) {
      dist *= 1.6;
      continue;
    }
    if (x1 < x0) break;
    // The orbit's axis stays put, so sideways it is the wider half that must fit.
    const off = (y0 + y1) / 2 - midY;
    const ratio = Math.max((2 * Math.max(-x0, x1)) / wide, (y1 - y0) / high);
    y += (off * dist) / Math.max(0.2, Math.cos(pitch));
    dist = Math.max(2, dist * clamp(ratio, 0.5, 2));
    if (Math.abs(ratio - 1) < 0.002 && Math.abs(off) < 0.002) break;
  }
  return { yaw, pitch, dist, x, y, z, front: 0, slide: 0 };
}

interface Flight {
  from: View;
  to: View;
  t: number;
  ms: number;
  /** How much farther out, and higher, half way: over the bookcases between. */
  over: number;
}

export class OrbitCamera {
  at: View = { ...START };
  goal: View = { ...START };
  /** The whole space: zoomed out to it, the camera comes back to its middle. */
  home: View = { ...START };
  hold: Hold | null = null;
  /** «Меньше движения» (07 §11.5): no flights, no run-on. */
  calm = false;
  /** CSS size of the view. */
  width = 1;
  height = 1;
  /** What a panel covers at the right, CSS px: the picture is centred in the rest. */
  inset = 0;
  private insetGoal = 0;
  private spin = 0;
  private flight: Flight | null = null;
  /** Held movement keys, to the right and ahead, and how far their speed has got to them. */
  private keys = { right: 0, ahead: 0 };
  private pace = { right: 0, ahead: 0 };
  /** Where the target may go: from the middle, and up. */
  reach = { r: 40, y: 20 };

  /** World units to a CSS pixel at a distance. */
  perPx(dist = this.at.dist): number {
    return (2 * dist * HALF) / Math.max(1, this.height);
  }

  private get turnRate(): number {
    const h = this.hold;
    if (!h) return TURN.free;
    return clamp(this.perPx(this.goal.dist) / h.r, TURN.least, TURN.free);
  }

  /** Any input takes over a flight where it is. */
  interrupt(): void {
    this.spin = 0;
    if (!this.flight) return;
    this.flight = null;
    this.goal = { ...this.at };
  }

  /** A drag by CSS pixels: what is under the hand goes with it. */
  rotate(dx: number, dy: number): void {
    this.interrupt();
    this.goal.yaw -= dx * this.turnRate;
    this.goal.pitch = clamp(this.goal.pitch + dy * TURN.pitch, PITCH.min, PITCH.max);
  }

  /** Let go at a speed (CSS px/s): the turn runs on; round a bookcase it ends on a side if one is near. */
  release(vx: number): void {
    const v = this.calm ? 0 : clamp(-vx * this.turnRate, -SPIN.max, SPIN.max);
    const run = Math.abs(v) < SPIN.least ? 0 : v;
    const end = this.goal.yaw + run / SPIN.decay;
    const side = Math.round(end / FACE) * FACE;
    if (this.hold && Math.abs(end - side) < SNAP) {
      const way = side - this.goal.yaw;
      if (run && Math.sign(way) === Math.sign(run)) this.spin = way * SPIN.decay;
      else this.goal.yaw = side;
      return;
    }
    this.spin = run;
  }

  /** A turn by whole sides, from the keys and the buttons: a corner stays a corner, a side — a side. */
  turn(steps: number): void {
    // From where the last turn goes, not from where it is: quick presses add up.
    const face = Math.round(this.goal.yaw / FACE) * FACE;
    this.fly({ yaw: face + steps * SIDE }, undefined, false);
  }

  /** Zooms by a factor of distance, towards a point if the camera holds nothing. */
  zoom(factor: number, to?: readonly [number, number, number] | null): void {
    this.interrupt();
    const g = this.goal;
    const top = this.home.dist;
    const next = clamp(g.dist * factor, NEAREST, top * 1.5);
    if (factor > 1) {
      if (this.hold && next > this.hold.far) this.letGo();
      g.slide *= clamp(1 - (next - g.dist) / Math.max(1, (this.hold?.far ?? top) - g.dist), 0, 1);
      // On the way out the target comes back to the middle, and is there with the whole space in view.
      if (!this.hold && g.dist < top) {
        const k = clamp((next - g.dist) / (top - g.dist), 0, 1);
        g.x += (this.home.x - g.x) * k;
        g.y += (this.home.y - g.y) * k;
        g.z += (this.home.z - g.z) * k;
      }
    } else if (!this.hold && to) {
      const f = next / g.dist;
      g.x = to[0] + (g.x - to[0]) * f;
      g.y = to[1] + (g.y - to[1]) * f;
      g.z = to[2] + (g.z - to[2]) * f;
    }
    g.dist = next;
  }

  /** The bookcase is held no more; the picture stays where it is. */
  letGo(): void {
    this.hold = null;
    for (const v of [this.at, this.goal]) {
      const { at } = placeOf(v);
      v.x = at[0];
      v.z = at[2];
      v.front = 0;
      v.slide = 0;
    }
  }

  /** Movement keys are held: 1 — at full speed that way, more — faster, 0 — let go. */
  drive(right: number, ahead: number): void {
    if (right === this.keys.right && ahead === this.keys.ahead) return;
    if (right || ahead) this.interrupt();
    this.keys = { right, ahead };
  }

  /**
   * A step of it: over the ground in the open, the farther the eye the faster;
   * at a bookcase — along its side, and closer or away.
   */
  private go(right: number, ahead: number): void {
    const g = this.goal;
    if (this.hold) {
      if (ahead) this.zoom(Math.exp(-ahead * DRIVE.zoom));
      if (right && this.hold) {
        g.slide += right * DRIVE.way * Math.max(4, g.dist);
        if (Math.abs(g.slide) > this.hold.half + 1.2) this.letGo();
      }
      return;
    }
    const way = DRIVE.way * Math.max(4, g.dist);
    const side = basis(g.yaw, g.pitch).right;
    g.x += (side[0] * right - Math.sin(g.yaw) * ahead) * way;
    g.z += (side[2] * right - Math.cos(g.yaw) * ahead) * way;
    this.keepIn();
  }

  /** No farther from the middle than the place goes. */
  private keepIn(): void {
    const g = this.goal;
    const out = Math.hypot(g.x, g.z) / this.reach.r;
    if (out <= 1) return;
    g.x /= out;
    g.z /= out;
  }

  /** Drags the scene by CSS pixels: along a bookcase's side while it is held, past its end it is let go. */
  pan(dx: number, dy: number): void {
    this.interrupt();
    const g = this.goal;
    const k = this.perPx(g.dist);
    const { right } = basis(g.yaw, g.pitch);
    if (this.hold) {
      g.y = clamp(g.y + dy * k, 0, this.hold.h);
      g.slide -= dx * k;
      // Past the end of its side it is let go.
      if (Math.abs(g.slide) < this.hold.half + 1.2) return;
      this.letGo();
      return;
    }
    g.x -= right[0] * dx * k;
    g.z -= right[2] * dx * k;
    // Low over the ground the hand lifts the scene; from above it moves it away.
    const lift = clamp((50 * DEG - g.pitch) / (30 * DEG), 0, 1);
    g.y = clamp(g.y + dy * k * lift, 0, this.reach.y);
    const away = (dy * k * (1 - lift)) / Math.max(0.5, Math.sin(g.pitch));
    g.x -= Math.sin(g.yaw) * away;
    g.z -= Math.cos(g.yaw) * away;
    this.keepIn();
  }

  /** Flies to a view; far ones go out and over what is between. */
  fly(next: Partial<View>, ms?: number, shortWay = true): void {
    const from = { ...this.at };
    const to = { ...this.goal, ...next };
    this.spin = 0;
    to.pitch = clamp(to.pitch, PITCH.min, PITCH.max);
    if (shortWay) to.yaw = from.yaw + turnGap(from.yaw, to.yaw);
    const way = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z, to.slide - from.slide);
    const effort =
      way + Math.abs(to.yaw - from.yaw) * 2 + Math.abs(Math.log(to.dist / from.dist)) * 3;
    const time = ms ?? clamp(160 + 230 * Math.log2(1 + effort), 200, 1100);
    this.goal = to;
    if (this.calm || time <= 0) {
      this.at = { ...to };
      this.flight = null;
      return;
    }
    const over = clamp((way / (from.dist + to.dist) - 0.25) * 0.8, 0, 1.4);
    this.flight = { from, to: { ...to }, t: 0, ms: time, over };
  }

  /** The bookcase it holds has moved on the ground: the picture of it stands still. */
  shift(dx: number, dz: number): void {
    const f = this.flight;
    for (const v of f ? [this.at, this.goal, f.from, f.to] : [this.at, this.goal]) {
      v.x += dx;
      v.z += dz;
    }
  }

  /** Room for a panel at the right. */
  setInset(px: number): void {
    this.insetGoal = px;
    if (this.calm) this.inset = px;
  }

  /** Moves the picture on; true while it is still going. */
  update(dt: number): boolean {
    const near = (rate: number) => 1 - Math.exp(-rate * dt);
    this.inset += (this.insetGoal - this.inset) * near(RATE.inset);
    if (Math.abs(this.insetGoal - this.inset) < 0.5) this.inset = this.insetGoal;
    const sliding = this.inset !== this.insetGoal;
    const p = this.pace;
    // Movement the hand itself drives stays with «Меньше движения» too, without the easing.
    const up = this.calm ? 1 : near(RATE.drive);
    p.right += (this.keys.right - p.right) * up;
    p.ahead += (this.keys.ahead - p.ahead) * up;
    if (Math.abs(p.right) + Math.abs(p.ahead) < 0.01) [p.right, p.ahead] = [0, 0];
    else this.go(p.right * dt, p.ahead * dt);
    const driving =
      p.right !== 0 || p.ahead !== 0 || this.keys.right !== 0 || this.keys.ahead !== 0;
    const f = this.flight;
    if (f) {
      f.t = Math.min(1, f.t + (dt * 1000) / f.ms);
      const e = f.t * f.t * f.t * (f.t * (f.t * 6 - 15) + 10);
      const mix = (a: number, b: number) => a + (b - a) * e;
      const arc = f.over * Math.sin(Math.PI * e);
      this.at = {
        yaw: mix(f.from.yaw, f.to.yaw),
        pitch: Math.min(PITCH.max, mix(f.from.pitch, f.to.pitch) + arc * 0.25),
        // Distance in log scale: a zoom feels even all the way.
        dist: Math.exp(mix(Math.log(f.from.dist), Math.log(f.to.dist))) * (1 + arc),
        x: mix(f.from.x, f.to.x),
        y: mix(f.from.y, f.to.y),
        z: mix(f.from.z, f.to.z),
        front: mix(f.from.front, f.to.front),
        slide: mix(f.from.slide, f.to.slide),
      };
      if (f.t < 1) return true;
      this.at = { ...f.to };
      this.flight = null;
      return sliding;
    }
    if (this.spin) {
      // The way it goes in this step of a fading spin, exactly: it ends where `release` said.
      this.goal.yaw += (this.spin / SPIN.decay) * (1 - Math.exp(-SPIN.decay * dt));
      this.spin *= Math.exp(-SPIN.decay * dt);
      if (Math.abs(this.spin) < 0.004) {
        this.goal.yaw += this.spin / SPIN.decay;
        this.spin = 0;
      }
    }
    const [a, g] = [this.at, this.goal];
    if (this.calm) {
      this.at = { ...g };
      return sliding || driving;
    }
    a.yaw += (g.yaw - a.yaw) * near(RATE.turn);
    a.pitch += (g.pitch - a.pitch) * near(RATE.turn);
    a.dist = Math.exp(Math.log(a.dist) + (Math.log(g.dist) - Math.log(a.dist)) * near(RATE.zoom));
    for (const k of ['x', 'y', 'z', 'front', 'slide'] as const)
      a[k] += (g[k] - a[k]) * near(RATE.move);
    const still =
      !this.spin &&
      Math.abs(g.yaw - a.yaw) < 2e-4 &&
      Math.abs(g.pitch - a.pitch) < 2e-4 &&
      Math.abs(a.dist / g.dist - 1) < 2e-4 &&
      Math.hypot(g.x - a.x, g.y - a.y, g.z - a.z, g.front - a.front, g.slide - a.slide) <
        g.dist * 2e-4;
    if (still) this.at = { ...g };
    return !still || sliding || driving;
  }

  /** A flight or a run-on: what was asked is not on the screen yet. */
  get moving(): boolean {
    return this.flight !== null || this.spin !== 0;
  }
}

/**
 * How far a frame moves the picture on, s: by the time since the one before,
 * so that a flight takes its own time where frames are slow too; the first
 * one after a rest is a step like any other.
 */
export function stepOf(now: number, last: number, going: boolean): number {
  return going ? Math.min(0.25, Math.max(0, now - last) / 1000) : 1 / 60;
}

/**
 * Does a bookcase stand between the eye and what it looks at (S12 §9.4): such
 * ones go down into the ground. `wide` — the tangent of half the view's width.
 */
export function inTheWay(
  v: View,
  hold: Hold | null,
  t: { x: number; z: number; radius: number; height: number },
  wide: number,
): boolean {
  if (hold && t.x === hold.x && t.z === hold.z) return false;
  const { right } = basis(v.yaw, v.pitch);
  const [bx, bz] = [Math.sin(v.yaw), Math.cos(v.yaw)];
  const { at, eye } = placeOf(v);
  const ground = Math.hypot(eye[0] - at[0], eye[2] - at[2]);
  const [dx, dz] = [t.x - eye[0], t.z - eye[2]];
  // Along the look, from the eye; and aside from it.
  const deep = -(dx * bx + dz * bz);
  const aside = Math.abs(dx * right[0] + dz * right[2]);
  if (deep + t.radius < 0 || deep - t.radius * 0.5 > ground) return false;
  if (aside > t.radius + Math.max(0, deep) * wide) return false;
  // Seen over its roof, it hides nothing.
  const low = Math.max(0, v.y - v.dist * HALF);
  const over = eye[1] + (low - eye[1]) * clamp((deep - t.radius) / Math.max(1, ground), 0, 1);
  return t.height + t.radius * 0.5 > over;
}
