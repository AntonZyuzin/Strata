import type { Spot } from '@strata/backend';

/** A point of the board. */
export interface Point {
  x: number;
  y: number;
}

/** A thread's pin where it stands now. */
export interface Pin extends Point {
  id: string;
}

/** Pins nearer than this on the screen are one, px: a pin's side, almost. */
export const NEAR = 24;
/** No closer than this does a click on pins bring one. */
export const CLOSEST = 4;

/** Where a thread stands (05 §15): by its item's corner, or — with none on the board — where it was. */
export function placeOf(at: Spot, corners: ReadonlyMap<string, Point>): Point {
  const corner = at.item === undefined ? undefined : corners.get(at.item);
  return corner ? { x: corner.x + (at.dx ?? 0), y: corner.y + (at.dy ?? 0) } : { x: at.x, y: at.y };
}

/** Pins that stand together at this zoom, the first of them giving the place. */
export function together(pins: readonly Pin[], zoom: number, near = NEAR): Pin[][] {
  const groups: Pin[][] = [];
  for (const p of pins) {
    const g = groups.find(([a]) => a && apart(a, p) * zoom < near);
    if (g) g.push(p);
    else groups.push([p]);
  }
  return groups;
}

function apart(a: Point, b: Point): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

/**
 * The view a click on pins that stand together leads to: their middle, near
 * enough for some of them to part. Null — no zoom parts them.
 */
export function parting(
  pins: readonly Pin[],
  zoom: number,
  near = NEAR,
): (Point & { zoom: number }) | null {
  const xs = pins.map((p) => p.x);
  const ys = pins.map((p) => p.y);
  const [l, r] = [Math.min(...xs), Math.max(...xs)];
  const [t, b] = [Math.min(...ys), Math.max(...ys)];
  const span = Math.max(r - l, b - t);
  // Twice as far as it takes: the group opens, and does not just come apart.
  const wanted = Math.min(CLOSEST, (2 * near) / span);
  if (span === 0 || span * wanted < near || wanted <= zoom) return null;
  return { x: (l + r) / 2, y: (t + b) / 2, zoom: wanted };
}

/**
 * Where a card of `size` stands by a pin at `at` on a stage: at its right,
 * else at its left, wholly on the stage.
 */
export function beside(
  at: Point,
  size: { width: number; height: number },
  stage: { width: number; height: number },
  gap: number,
): Point {
  const room = (v: number, side: number, whole: number) =>
    Math.max(gap / 2, Math.min(v, whole - side - gap / 2));
  const right = at.x + gap * 2;
  const fits = right + size.width <= stage.width;
  const left = at.x - size.width - gap / 2;
  return {
    x: room(fits || left < 0 ? right : left, size.width, stage.width),
    y: room(at.y - gap * 2, size.height, stage.height),
  };
}
