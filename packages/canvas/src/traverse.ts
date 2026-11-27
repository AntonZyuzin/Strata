import type { Graph } from '@strata/backend';

/**
 * Walking the network from the keyboard (06 §10.3): the arrows go to the
 * nearest node in their direction, `PgUp` / `PgDn` along the chain to an
 * input or an output, `Shift+PgUp` / `Shift+PgDn` to the neighbours fed by
 * the same input. Ghosts are no nodes (05 §8.5): no key lands on one.
 */

export type Dir = 'left' | 'right' | 'up' | 'down';

interface Point {
  id: string;
  x: number;
  y: number;
}

const UNIT: Record<Dir, readonly [number, number]> = {
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
};

/** Across the direction at most this many times along it: a cone of about 60°. */
const CONE = Math.tan((60 * Math.PI) / 180);

function nodesOf(graph: Graph): Point[] {
  return [...graph.nodes.values()].filter((n) => !n.ghostOf);
}

/**
 * The node nearest to `from` in direction `dir`: ahead of it, within the
 * cone, by the distance along plus twice the distance across — a node
 * straight ahead wins over a nearer one off to the side.
 */
export function nearestInDirection(
  from: { x: number; y: number },
  dir: Dir,
  nodes: Iterable<Point>,
  skip?: string,
): string | null {
  const [ux, uy] = UNIT[dir];
  let best: { id: string; score: number } | null = null;
  for (const n of nodes) {
    if (n.id === skip) continue;
    const dx = n.x - from.x;
    const dy = n.y - from.y;
    const along = dx * ux + dy * uy;
    const across = Math.abs(dx * uy - dy * ux);
    if (along <= 0 || across > along * CONE) continue;
    const score = along + 2 * across;
    if (!best || score < best.score) best = { id: n.id, score };
  }
  return best?.id ?? null;
}

/** The node nearest to a point: the arrows start there with nothing selected. */
export function nearestTo(p: { x: number; y: number }, nodes: Iterable<Point>): string | null {
  let best: { id: string; d: number } | null = null;
  for (const n of nodes) {
    const d = Math.hypot(n.x - p.x, n.y - p.y);
    if (!best || d < best.d) best = { id: n.id, d };
  }
  return best?.id ?? null;
}

/**
 * The current node among the `chosen` (06 §11), the one the keys start
 * from: kept while it is chosen, else `added` — what a gesture added last —
 * else the last one chosen; none when nothing is.
 */
export function currentAmong(
  chosen: ReadonlySet<string>,
  current: string | null,
  added: string | null = null,
): string | null {
  if (current && chosen.has(current)) return current;
  if (added && chosen.has(added)) return added;
  return [...chosen].at(-1) ?? null;
}

/**
 * The current node while it is chosen (06 §11): what `Enter`, `I`, `F2` act
 * on, where the arrows, `PgUp` / `PgDn` and a new node start. After `Esc`
 * it stays for `P` alone: none — the keys start in the middle of the view.
 */
export function chosenCurrent(chosen: ReadonlySet<string>, current: string | null): string | null {
  return current !== null && chosen.has(current) ? current : null;
}

/**
 * The node whose wires `Alt+PgUp` / `Alt+PgDn` walk (06 §6.1): the current
 * one while it is chosen, or while the wire they chose — the selection now —
 * is its, for the next one.
 */
export function wiresFrom(
  chosen: ReadonlySet<string>,
  current: string | null,
  wire: readonly [string, string] | null,
): string | null {
  if (current === null) return null;
  return chosen.has(current) || wire?.includes(current) ? current : null;
}

/** The arrow's step from `id`, or from the point `centre` with no node chosen. */
export function arrowStep(
  graph: Graph,
  id: string | null,
  dir: Dir,
  centre: { x: number; y: number },
): string | null {
  const nodes = nodesOf(graph);
  const from = id ? graph.nodes.get(id) : undefined;
  if (!from || from.ghostOf) return nearestTo(centre, nodes);
  return nearestInDirection(from, dir, nodes, from.id);
}

/**
 * `Shift`+arrows (06 §10.3, owner 2026-11-15): to a node wired to `id` — an
 * input or an output — that way: the nearest in the arrows' cone, else the
 * one whose bearing is closest to the arrow; none ahead — none.
 */
export function wiredStep(graph: Graph, id: string, dir: Dir): string | null {
  const from = graph.nodes.get(id);
  if (!from || from.ghostOf) return null;
  const ids = new Set([...graph.inputs(id), ...graph.outputs(id)]);
  ids.delete(id);
  const ends = [...ids]
    .map((e) => graph.nodes.get(e))
    .filter((n): n is NonNullable<typeof n> => !!n && !n.ghostOf);
  const cone = nearestInDirection(from, dir, ends);
  if (cone) return cone;
  const [ux, uy] = UNIT[dir];
  let best: { id: string; cos: number; d: number } | null = null;
  for (const n of ends) {
    const dx = n.x - from.x;
    const dy = n.y - from.y;
    const d = Math.hypot(dx, dy);
    const cos = d > 0 ? (dx * ux + dy * uy) / d : 0;
    if (cos <= 0) continue;
    if (!best || cos > best.cos || (cos === best.cos && d < best.d)) best = { id: n.id, cos, d };
  }
  return best?.id ?? null;
}

/**
 * `PgUp` / `PgDn` (06 §10.3 «По цепочке»): up to an input, down to an output;
 * of several, the one most in that direction, else the nearest.
 */
export function chainStep(graph: Graph, id: string, up: boolean): string | null {
  const from = graph.nodes.get(id);
  if (!from) return null;
  const ends = (up ? graph.inputs(id) : graph.outputs(id))
    .map((e) => graph.nodes.get(e))
    .filter((n): n is NonNullable<typeof n> => !!n && !n.ghostOf);
  if (ends.length === 0) return null;
  return nearestInDirection(from, up ? 'up' : 'down', ends) ?? nearestTo(from, ends);
}

/**
 * `PgUp` / `PgDn` from `id` (06 §10.3): along the chain, with `Shift` to
 * the neighbours; with no node chosen — the node nearest to `centre`, the
 * middle of the view, where the arrows start too.
 */
export function pageStep(
  graph: Graph,
  id: string | null,
  down: boolean,
  neighbours: boolean,
  centre: { x: number; y: number },
): string | null {
  const from = id ? graph.nodes.get(id) : undefined;
  if (!from || from.ghostOf) return nearestTo(centre, nodesOf(graph));
  return neighbours ? siblingStep(graph, from.id, down) : chainStep(graph, from.id, !down);
}

/**
 * `Shift+PgUp` / `Shift+PgDn` (06 §10.3 «По соседям»): the previous or next
 * of the nodes fed by the same inputs, left to right; none past the ends.
 */
export function siblingStep(graph: Graph, id: string, next: boolean): string | null {
  const ids = new Set<string>();
  for (const p of graph.inputs(id)) for (const o of graph.outputs(p)) ids.add(o);
  const row = [...ids]
    .map((s) => graph.nodes.get(s))
    .filter((n): n is NonNullable<typeof n> => !!n && !n.ghostOf)
    .sort((a, b) => a.x - b.x || a.y - b.y || a.id.localeCompare(b.id));
  const at = row.findIndex((n) => n.id === id);
  if (at < 0) return null;
  return row[at + (next ? 1 : -1)]?.id ?? null;
}

/**
 * The branch up or down the stream from `id` (06 §11 «Ветка вверх / вниз»):
 * the node and every node it is fed by — or that it feeds — in this
 * network, each once though the wires go round (05 §8.2).
 */
export function branchOf(graph: Graph, id: string, up: boolean): string[] {
  const seen = new Set<string>();
  const stack = [id];
  for (let n = stack.pop(); n !== undefined; n = stack.pop()) {
    const node = graph.nodes.get(n);
    if (seen.has(n) || !node || node.ghostOf) continue;
    seen.add(n);
    for (const next of up ? graph.inputs(n) : graph.outputs(n)) {
      if (!seen.has(next)) stack.push(next);
    }
  }
  return [...seen];
}

/**
 * `Alt+PgDn` / `Alt+PgUp` (06 §6.1): the outgoing or incoming wire of `id`;
 * pressed again — the next one, the far ends left to right, round to the
 * first. `after` is the wire chosen now.
 */
export function wireStep(
  graph: Graph,
  id: string,
  out: boolean,
  after: readonly [string, string] | null,
): [string, string] | null {
  const wires = (out ? graph.outputs(id) : graph.inputs(id))
    .map((e) => graph.nodes.get(e))
    .filter((n): n is NonNullable<typeof n> => !!n && !n.ghostOf)
    .sort((a, b) => a.x - b.x || a.y - b.y || a.id.localeCompare(b.id))
    .map((n): [string, string] => (out ? [id, n.id] : [n.id, id]));
  const at = after ? wires.findIndex(([f, t]) => f === after[0] && t === after[1]) : -1;
  return wires[(at + 1) % wires.length] ?? null;
}
