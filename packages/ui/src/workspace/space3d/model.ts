import {
  ALIAS,
  FLAG,
  isCluster,
  type SpaceItem,
  type SpaceWire,
  spaceExtract,
} from '@strata/view3d';
import type { StageModel } from './stage';

/** A node of the space as its 3D view needs it (08 §2): the tree's item. */
export interface Item3d extends SpaceItem {
  name: string;
  deadline?: string | undefined;
  /** Its own colour, an index into the people palette (07 §2.2). */
  color?: number | undefined;
}

/**
 * The space as bodies (08 §8.3): every live node by its primary placement,
 * then its appearances (05 §5) — each a figure of its own on the other
 * folder's shelf. A folder that appears somewhere is its figure alone there:
 * its bookcase is one, where it lies.
 */
export function modelOf(items: readonly Item3d[], wires: readonly SpaceWire[]): StageModel {
  const { x, ids, body } = spaceExtract(items, wires);
  const by = new Map(items.map((i) => [i.id, i]));
  const real = x.count;
  const pairs = x.appear ?? new Uint32Array();
  const count = real + pairs.length / 2;
  const grow = <T extends Uint8Array | Int32Array | Uint32Array>(
    a: T,
    make: new (n: number) => T,
  ) => {
    const out = new make(count);
    out.set(a);
    return out;
  };
  const kind = grow(x.kind as Uint8Array, Uint8Array);
  const flags = grow(x.flags as Uint8Array, Uint8Array);
  const state = grow(x.state as Uint8Array, Uint8Array);
  const primaryNet = grow(x.primaryNet as Int32Array, Int32Array);
  const subtreeSize = grow(x.subtreeSize as Uint32Array, Uint32Array);
  const of = Int32Array.from({ length: count }, (_, b) => b);
  const nodes = [...ids];
  const at = new Map(body);
  for (let k = 0; k * 2 < pairs.length; k++) {
    const [b, net] = [pairs[k * 2] as number, pairs[k * 2 + 1] as number];
    const e = real + k;
    kind[e] = isCluster(x.kind[b] ?? 1)
      ? ALIAS[x.kind[b] as keyof typeof ALIAS]
      : (x.kind[b] as number);
    flags[e] = (x.flags[b] as number) | FLAG.here;
    state[e] = x.state[b] as number;
    primaryNet[e] = net;
    subtreeSize[e] = 1;
    of[e] = b;
    nodes.push(ids[b] as string);
    at.set(placeKey(ids[b] as string, ids[net] as string), e);
  }
  return {
    x: { count, kind, flags, state, primaryNet, edges: x.edges, subtreeSize },
    real,
    of,
    ids: nodes,
    body: at,
    names: nodes.map((id) => by.get(id)?.name ?? ''),
    color: Int8Array.from(nodes, (id) => by.get(id)?.color ?? -1),
  };
}

/** An appearance's key in `StageModel.body`: the node and the network it appears in. */
export function placeKey(node: string, net: string): string {
  return `${node}@${net}`;
}

/** Nothing of what the view draws has changed. */
export function sameSpace(
  a: { items: readonly Item3d[]; wires: readonly SpaceWire[] },
  b: { items: readonly Item3d[]; wires: readonly SpaceWire[] },
): boolean {
  if (a.items.length !== b.items.length || a.wires.length !== b.wires.length) return false;
  return (
    a.items.every((p, i) => {
      const q = b.items[i] as Item3d;
      return (
        p.id === q.id &&
        p.name === q.name &&
        p.kind === q.kind &&
        p.parent === q.parent &&
        p.status === q.status &&
        p.flags === q.flags &&
        p.due === q.due &&
        p.color === q.color &&
        (p.appears?.join() ?? '') === (q.appears?.join() ?? '')
      );
    }) && a.wires.every((p, i) => p.from === b.wires[i]?.from && p.to === b.wires[i]?.to)
  );
}
