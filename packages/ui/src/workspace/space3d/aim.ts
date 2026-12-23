/**
 * What a press takes (S12 §9.4, 08 §5.1): not only what is right under the
 * pointer but the nearest thing within the magnet's reach.
 */

/** The pointer takes what is this near to it on the screen, CSS px. */
export const MAGNET = 18;
/** A figure's place on its shelf is its own up to this near to another one's outline, CSS px. */
export const PLACE = 5;
/** The shelf behind a figure lets it go first; what was aimed at keeps the aim. */
const BEHIND = 9;
const KEEP = 3;

export interface Near {
  body: number;
  /** To what is seen of it, CSS px. */
  px: number;
  /** A bookcase, a folder's shelf, the core: what stands on it or before it goes first. */
  behind: boolean;
  /** To the figure a folder has on that shelf or roof, CSS px; none — `Infinity`. */
  figure: number;
  /** The pointer is in its place on the shelf. */
  place: boolean;
}

/** The body meant, −1 — none; `aim` — the one meant before. */
export function meant(near: Iterable<Near>, aim: number): number {
  let best = -1;
  let cost = Infinity;
  for (const { body, px, behind, figure, place } of near) {
    const off = (d: number) => (place ? Math.min(d, PLACE) : d);
    // A folder is a shelf and the figure on it: by the figure it is taken as any other is.
    const c =
      Math.min(off(px) + (behind ? BEHIND : 0), off(Math.max(px, figure))) -
      (body === aim ? KEEP : 0);
    if (c < cost) {
      cost = c;
      best = body;
    }
  }
  return best;
}
