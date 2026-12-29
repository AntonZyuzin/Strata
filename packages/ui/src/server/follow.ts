import {
  atLeast,
  type Core,
  type CoreSync,
  followNetwork,
  type Graph,
  type Live,
  type NetworkView,
  type NodeKind,
  type SpaceAccess,
} from '@strata/backend';

/** What a step of a viewer comes to (05 §16): said, once in a while; null — one may change here. */
export function viewerLock(a: SpaceAccess | null, say: () => void): (() => void) | null {
  if (!a || atLeast(a.role, 'editor')) return null;
  let last = 0;
  return () => {
    // One gesture may try many steps: said once.
    if (Date.now() - last < 2000) return;
    last = Date.now();
    say();
  };
}

/** A canvas of the screen as following needs it (`workspace/panes.ts`). */
export interface Followed {
  net: string;
  entry: readonly string[];
  graph: Graph | null;
  sync: CoreSync | null;
  view: { iconFor(kind: NodeKind): number } | null;
  info: NetworkView | null;
}

/**
 * Others' steps on the open workspace of a server (ADR-0018): each canvas
 * reads its network again and is brought to it in place, outside undo — what
 * one holds and has chosen stays. A step of one's own made while the answer
 * was on its way asks again: the core is the source of truth, but an old
 * answer is not. A network that is gone — trashed, or closed to one — takes
 * its canvas a level up.
 */
export function followOthers<P extends Followed>(host: {
  live: Live;
  core: Core;
  panes: () => readonly P[];
  /** After loads and undo under way: they replace the graph. */
  queue: <T>(f: () => Promise<T>) => Promise<T>;
  /** The text wires of a canvas, its own bookkeeping. */
  followed: (p: P, view: NetworkView) => void;
  docs: (names: readonly string[] | null) => void;
  /** The tree, the panel, the pictures, the trash read again. */
  refresh: () => void;
  /** Network `net` on canvas `p`, up its path. */
  show: (p: P, net: string, way: readonly string[]) => Promise<void>;
  /** A network one stood in is gone; `space` — the whole workspace is. */
  gone: (space: boolean) => void;
  access: (a: SpaceAccess | null) => void;
  cancelled: () => boolean;
}): () => void {
  let again: ReturnType<typeof setTimeout> | null = null;

  const catchUp = async (p: P): Promise<void> => {
    // A few rounds, for one who works while others do; a canvas that stays
    // ahead is brought to the core by the next change.
    for (let round = 0; round < 5; round++) {
      const g = p.graph;
      if (!g || !p.sync || host.cancelled()) return;
      await p.sync.settled();
      const at = g.version;
      const net = p.net;
      let view: NetworkView;
      try {
        view = await host.core.view(net);
      } catch (e) {
        if (!(await exists(net))) return up(p);
        throw e;
      }
      if (host.cancelled() || p.graph !== g || p.net !== net) return;
      if (g.version !== at) continue;
      followNetwork(g, view, (kind) => p.view?.iconFor(kind) ?? 0);
      p.info = view;
      host.followed(p, view);
      return;
    }
    // Still behind after local edits overlapped every round: schedule another pass.
    if (!host.cancelled()) later();
  };

  const exists = async (net: string): Promise<boolean> => {
    const { root } = await host.core.workspace();
    return net === root || (await host.core.tree()).some((i) => i.id === net);
  };

  const up = async (p: P): Promise<void> => {
    const { root } = await host.core.workspace();
    const there = new Set((await host.core.tree()).map((i) => i.id));
    const way = p.entry.slice(0, -1);
    while (way.length > 0 && way.at(-1) !== root && !there.has(way.at(-1) as string)) way.pop();
    const net = way.at(-1) ?? root;
    host.gone(false);
    await host.show(p, net, way.length > 0 ? way : [root]);
  };

  /** Many steps close together — a drag of another's — are one reading. */
  const later = () => {
    if (again) return;
    again = setTimeout(() => {
      again = null;
      if (host.cancelled()) return;
      void host
        .queue(async () => {
          for (const p of host.panes()) await catchUp(p);
        })
        .then(() => {
          if (!host.cancelled()) host.refresh();
        })
        // A break of the connection: it tells to read all again when it is back.
        .catch(() => undefined);
    }, 60);
  };

  const off = host.live.subscribe((e) => {
    if (host.cancelled()) return;
    if (e.type === 'changed') {
      if (e.docs === null || e.docs.length > 0) host.docs(e.docs);
      if (e.graph) later();
    } else if (e.type === 'access') {
      host.access(e.access);
      if (e.access.role === null) host.gone(true);
      else later();
    }
  });
  host.access(host.live.access);
  return () => {
    off();
    if (again) clearTimeout(again);
  };
}
