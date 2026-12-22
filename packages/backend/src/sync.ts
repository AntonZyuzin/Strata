import type { ViewGhost, ViewNode } from './core';
import {
  type AttrKey,
  type CopyAt,
  type Core,
  type CoreFold,
  type CoreOp,
  type Flag,
  type History,
  isFinal,
  type NetworkView,
  type NodeAttrs,
} from './core';
import {
  type Changeset,
  dueOf,
  type Fold,
  Graph,
  type GraphEvent,
  type GraphNode,
  ghostId,
  ghostSpot,
  isGhostId,
  lookOf,
  type NodeKind,
  newNode,
  type Op,
  type Tx,
  today,
} from './graph';

/**
 * The canvas and the core in step (15 §3.3). The canvas edits a `Graph` —
 * its working copy of one network — at once, as the gesture happens; this
 * class repeats every step in the core, in order: a gesture, the rest of it
 * (`amend`), its cancel, undo and redo. The core checks the model's rules and
 * writes; when it refuses a step, the network is read again from the core,
 * which is the source of truth (NFR-69).
 *
 * Deleting is the trash (05 §11): the core puts the node there and keeps its
 * wires hidden, so «Вернуть из корзины» brings them back too. The graph takes
 * the wires off first, as steps of its own; they are not sent.
 *
 * Fields of a node (05 §6.1) are graph operations too, so the properties
 * panel and the canvas share one undo.
 */

/** A roll-up's look (07 §4.6): progress, and whether something inside burns. */
function foldOf(f: CoreFold, day: string): Fold {
  const due = dueOf(f.nearest, day);
  return {
    done: f.done,
    total: f.total,
    burning: due === 'overdue' ? 'overdue' : due === 'soon' || due === 'today' ? 'soon' : null,
  };
}

/** The attributes among a node's fields as the core gives them. */
function attrsOf(n: ViewNode): NodeAttrs {
  const { id, kind, name, x, y, fold, external, appearance, places, size, ...attrs } = n;
  return attrs;
}

/** A node of the canvas as the core gives it: its attributes, its look and derived marks. */
function nodeOf(
  n: ViewNode,
  icon: (kind: NodeKind) => number,
  personColor: (id: string) => number,
  day: string,
): GraphNode {
  const node = newNode({
    id: n.id,
    name: n.name,
    kind: n.kind,
    icon: icon(n.kind),
    x: n.x,
    y: n.y,
    attrs: attrsOf(n),
  });
  Object.assign(node, lookOf(node, day, personColor));
  if (n.fold) node.fold = foldOf(n.fold, day);
  node.external = n.external ?? 0;
  node.appearance = n.appearance ?? false;
  node.places = n.places ?? 1;
  node.size = n.size ?? null;
  return node;
}

/**
 * A graph of one network as the core sees it: `icon` picks each node's icon,
 * `personColor` the dots of its assignees (05 §10).
 */
export function graphOf(
  view: NetworkView,
  icon: (kind: NodeKind) => number,
  personColor: (id: string) => number = () => 0,
  day: () => string = () => today(),
): Graph {
  const g = new Graph();
  g.personColor = personColor;
  g.day = day;
  g.kindColors = true;
  g.derive({ key: 'core.change.load' }, (tx) => {
    for (const n of view.nodes) tx.add(nodeOf(n, icon, personColor, day()));
    for (const e of view.edges) tx.connect(e.from, e.to);
    // The dots and the routes through them (05 §9.2).
    for (const d of view.dots ?? []) tx.putDot({ ...d });
    for (const e of view.edges) if (e.dots?.length) tx.route(e.from, e.to, e.dots);
    for (const ghost of view.ghosts) addGhost(g, tx, ghost, icon('note'));
    tx.wireShape(view.wire_style ?? null);
  });
  g.setRollups(view.rollups);
  g.clearHistory();
  return g;
}

/**
 * A ghost on the canvas (05 §8.5): a node of the canvas only, beside its
 * note, with the wire of its link. The core keeps it as a wire.
 */
function addGhost(graph: Graph, tx: Tx, ghost: ViewGhost, icon: number): void {
  const from = graph.nodes.get(ghost.from);
  if (!from) return;
  const id = ghostId(ghost.edge);
  tx.add(
    newNode({
      id,
      name: ghost.name,
      kind: 'note',
      icon,
      ghost: true,
      ghostOf: ghost.from,
      ...ghostSpot(from, ghost.name),
    }),
  );
  tx.connect(ghost.from, id);
}

/** A finished node: its own status is final (05 §6.3). */
export function finished(n: GraphNode): boolean {
  return isFinal(n.attrs.status);
}

/** Core operations for the graph's operations of one step in network `net`. */
export function opsOf(changeset: Changeset, net: string): CoreOp[] {
  const removed = new Set(changeset.ops.flatMap((op) => (op.t === 'remove' ? [op.id] : [])));
  const copies = new Set(copiesOf(changeset).map((c) => c.copy));
  const out: CoreOp[] = [];
  for (const op of changeset.ops) {
    // A ghost is the core's wire, not a node: what happens to it on the
    // canvas follows the note's text (05 §8.5).
    if (touchesGhost(op)) continue;
    // A copy and the wires between copies are the core's copy (06 §12.1).
    if (op.t === 'add' && op.copyOf) continue;
    if (op.t === 'connect' && copies.has(op.from) && copies.has(op.to)) continue;
    const core = opOf(op, net, removed);
    if (core) out.push(core);
  }
  return out;
}

/**
 * The copies a step makes (06 §12.1, `Alt`+drag): the core copies each —
 * content, fields, wires drawn between them, all inside — under the id the
 * canvas gave it, at its size here (06 §4.2).
 */
export function copiesOf(changeset: Changeset): CopyAt[] {
  return changeset.ops.flatMap((op) =>
    op.t === 'add' && op.copyOf
      ? [
          {
            id: op.copyOf,
            x: op.node.x,
            y: op.node.y,
            size: op.node.size ?? undefined,
            copy: op.node.id,
          },
        ]
      : [],
  );
}

function touchesGhost(op: Op): boolean {
  switch (op.t) {
    case 'add':
      return isGhostId(op.node.id);
    case 'connect':
    case 'disconnect':
    case 'route':
      return isGhostId(op.from) || isGhostId(op.to);
    case 'wireShape':
    case 'dot':
      return false;
    default:
      return isGhostId(op.id);
  }
}

function opOf(op: Op, net: string, removed: Set<string>): CoreOp | null {
  switch (op.t) {
    case 'add': {
      const n: GraphNode = op.node;
      return {
        op: 'createNode',
        id: n.id,
        kind: n.kind,
        name: n.name,
        net,
        x: n.x,
        y: n.y,
      };
    }
    case 'remove':
      // «Убрать отсюда»: the core sends the last placement's node to the trash (05 §5).
      return op.everywhere ? { op: 'trash', ids: [op.id] } : { op: 'unplace', id: op.id, net };
    case 'move':
      return { op: 'move', net, id: op.id, x: op.x, y: op.y };
    case 'size':
      return { op: 'setSize', id: op.id, net, size: op.size };
    case 'rename':
      return { op: 'rename', id: op.id, name: op.name };
    case 'connect':
      return { op: 'connect', from: op.from, to: op.to };
    case 'disconnect':
      // A wire of a node going to the trash stays in the core, hidden.
      if (removed.has(op.from) || removed.has(op.to)) return null;
      return { op: 'disconnect', from: op.from, to: op.to };
    case 'attr':
      return { op: 'setAttr', id: op.id, key: op.key, value: op.value };
    case 'assign':
      return { op: 'assign', id: op.id, person: op.person, on: op.on };
    case 'flag':
      return { op: 'setFlag', id: op.id, flag: op.flag, on: op.on };
    case 'wireShape':
      return { op: 'setWireStyle', net, style: op.value };
    case 'dot':
      // A dot no wire goes through any more: the core's own sweep (06 §6.6).
      if (op.swept) return null;
      return op.dot
        ? { op: 'putDot', net, id: op.id, x: op.dot.x, y: op.dot.y, pinned: op.dot.pinned }
        : { op: 'removeDot', net, id: op.id };
    case 'route':
      // The route of a wire that goes with its node goes in the core too.
      if (removed.has(op.from) || removed.has(op.to)) return null;
      return { op: 'setRoute', net, from: op.from, to: op.to, dots: op.dots };
  }
}

export class CoreSync {
  private queue: Promise<unknown> = Promise.resolve();
  private broken = false;
  private readonly off: () => void;

  constructor(
    private readonly core: Core,
    graph: Graph,
    readonly net: string,
    /** The core refused or failed a step: the caller reads the network again. */
    private readonly onError: (e: unknown) => void,
    /** The core's undo and redo after each step: the session's, across networks. */
    private readonly onHistory: (h: History) => void = () => undefined,
    /**
     * What reaches the core before each step: the content windows' edits
     * (10 §2.4), so a step that takes a window's node to the trash finds the
     * text typed a moment before it written (06 §2.2).
     */
    private readonly before: () => Promise<void> = () => Promise.resolve(),
  ) {
    this.off = graph.subscribe((e) => this.follow(e));
  }

  destroy(): void {
    this.off();
  }

  /** Resolves when every step so far is written. */
  settled(): Promise<void> {
    return this.queue.then(() => undefined);
  }

  private send(f: () => Promise<History>): void {
    // After a refusal the steps queued behind it no longer match the core:
    // they are dropped, and the caller starts over from the core's network.
    this.queue = this.queue.then(async () => {
      if (this.broken) return;
      await this.before();
      if (!this.broken) this.onHistory(await f());
    });
    this.queue = this.queue.catch((e: unknown) => {
      if (this.broken) return;
      this.broken = true;
      this.onError(e);
    });
  }

  private follow(e: GraphEvent): void {
    // A look is the core's own derived state, read back from it.
    if (e.type === 'look') return;
    const cs = e.changeset;
    // System changes (the core's own text wires, a reload) come from the core.
    if (cs.source !== 'user') return;
    switch (e.type) {
      case 'apply': {
        const ops = opsOf(cs, this.net);
        const copies = copiesOf(cs);
        if (copies.length > 0) {
          // The core's copy is the step (a copy never amends, `Tx.copy`); the
          // rest of the gesture goes into it.
          this.send(async () => {
            const { history } = await this.core.copyNodes(copies, this.net, cs.label);
            return ops.length > 0 ? this.core.apply(ops, cs.label, true) : history;
          });
          return;
        }
        if (ops.length === 0 && !e.amend) return;
        this.send(() => this.core.apply(ops, cs.label, e.amend));
        return;
      }
      case 'undo':
        this.send(() => this.core.undo());
        return;
      case 'redo':
        this.send(() => this.core.redo());
        return;
      case 'cancel':
        this.send(() => this.core.cancel());
        return;
    }
  }
}

/**
 * Brings the graph's roll-ups to what the core says (05 §6.4): a tick, a new
 * subtask or a wire changes the progress arc of a task, project or folder
 * beside it, which only the core counts. Derived state, outside undo. A
 * list's count is its panel's while one ticks (the core gets its document
 * in batches): it is left alone.
 */
export function followFolds(graph: Graph, view: NetworkView, day: string = graph.day()): void {
  for (const n of view.nodes) {
    if (n.kind === 'checklist' || !graph.nodes.has(n.id)) continue;
    graph.setFold(n.id, n.fold ? foldOf(n.fold, day) : null);
  }
}

/**
 * Brings «↗N», the roll-up wires and the appearances' marks to what the
 * core says (05 §5, §8.3, 06 §12.2, §13.3): a wire, a placement or the
 * trash elsewhere changes them, which only the core sees. Derived state,
 * outside undo.
 */
export function followExternal(graph: Graph, view: NetworkView): void {
  for (const n of view.nodes) {
    graph.setExternal(n.id, n.external ?? 0);
    // A placement made or taken away elsewhere: the shortcut and «×N» (05 §5).
    graph.setPlacement(n.id, n.appearance ?? false, n.places ?? 1);
  }
  // Bubbles the graph no longer has (a step since the question) draw nothing.
  graph.setRollups(view.rollups.filter((r) => graph.nodes.has(r.a) && graph.nodes.has(r.b)));
}

/**
 * Brings link assets to their previews from the core (05 §4.4, ✅ Q-13-16),
 * outside undo: the picture, and the page's title for a link the user has
 * not named. The core's step of the system, read back.
 */
export function followPreviews(graph: Graph, view: NetworkView): void {
  graph.derive({ key: 'core.change.preview' }, (tx) => {
    for (const n of view.nodes) {
      const g = graph.nodes.get(n.id);
      if (!g || n.kind !== 'asset') continue;
      if (g.name !== n.name) tx.rename(n.id, n.name);
      if ((g.attrs.preview ?? null) !== (n.preview ?? null)) {
        tx.attr(n.id, 'preview', n.preview ?? null);
      }
    }
  });
}

/**
 * Brings the graph's wires to what the core says, outside undo: text wires
 * that the core made or took away after a note changed (05 §8.2 rule 4).
 */
export function followWires(graph: Graph, view: NetworkView): void {
  const want = new Set(view.edges.map((e) => `${e.from}\u0000${e.to}`));
  graph.derive({ key: 'core.change.links' }, (tx) => {
    for (const [from, to] of graph.edges()) {
      // Ghosts' wires are `followGhosts`'.
      if (isGhostId(to)) continue;
      if (!want.has(`${from}\u0000${to}`)) tx.disconnect(from, to);
    }
    for (const e of view.edges) {
      if (!graph.hasEdge(e.from, e.to)) tx.connect(e.from, e.to);
    }
  });
}

/** Attributes that are sets, with operations of their own. */
const SETS = new Set(['assignees', 'flags']);

/** What `was` has of a list and `now` has not, and the other way. */
function listChanges(was: readonly string[], now: readonly string[]): [string, boolean][] {
  return [
    ...was.filter((v) => !now.includes(v)).map((v): [string, boolean] => [v, false]),
    ...now.filter((v) => !was.includes(v)).map((v): [string, boolean] => [v, true]),
  ];
}

/**
 * Brings the whole network to what the core says, outside undo: what others
 * changed on a server (ADR-0018), what an undo there left alone. Nodes keep
 * their place in the selection and in a gesture; only what differs changes.
 */
export function followNetwork(
  graph: Graph,
  view: NetworkView,
  icon: (kind: NodeKind) => number,
): void {
  const day = graph.day();
  graph.derive({ key: 'core.change.member' }, (tx) => {
    const there = new Map(view.nodes.map((n) => [n.id, n]));
    for (const n of [...graph.nodes.values()]) {
      if (n.ghostOf !== null) continue;
      // Another kind is another node to the canvas (05 §4: a task made a project).
      const now = there.get(n.id);
      if (!now || now.kind !== n.kind) tx.remove(n.id);
    }
    for (const n of view.nodes) {
      const g = graph.nodes.get(n.id);
      if (!g) {
        tx.add(nodeOf(n, icon, graph.personColor, day));
        continue;
      }
      tx.rename(n.id, n.name);
      tx.move(n.id, n.x, n.y);
      tx.size(n.id, n.size ?? null);
      const now = attrsOf(n);
      const keys = new Set([...Object.keys(g.attrs), ...Object.keys(now)]);
      for (const k of keys) {
        if (SETS.has(k)) continue;
        const key = k as AttrKey;
        tx.attr(n.id, key, (now[key] as string | number | undefined) ?? null);
      }
      for (const [person, on] of listChanges(g.attrs.assignees ?? [], now.assignees ?? []))
        tx.assign(n.id, person, on);
      for (const [flag, on] of listChanges(g.attrs.flags ?? [], now.flags ?? []))
        tx.flag(n.id, flag as Flag, on);
    }
    // Wires, then the dots and the routes through them (05 §9.2).
    const wires = new Set(view.edges.map((e) => `${e.from}\u0000${e.to}`));
    for (const [from, to] of graph.edges()) {
      if (!isGhostId(to) && !wires.has(`${from}\u0000${to}`)) tx.disconnect(from, to);
    }
    for (const e of view.edges) tx.connect(e.from, e.to);
    const dots = new Map((view.dots ?? []).map((d) => [d.id, d]));
    for (const d of dots.values()) tx.putDot({ ...d });
    // Straight first: a dot two wires change hands of has one source at a time.
    for (const e of view.edges) {
      const now = e.dots ?? [];
      const was = graph.route(e.from, e.to);
      if (was.length !== now.length || was.some((d, i) => d !== now[i])) {
        tx.route(e.from, e.to, []);
      }
    }
    for (const e of view.edges) if (e.dots?.length) tx.route(e.from, e.to, e.dots);
    for (const id of [...graph.dots.keys()]) if (!dots.has(id)) tx.removeDot(id);
    tx.wireShape(view.wire_style ?? null);
  });
  followGhosts(graph, view, icon('note'));
  followFolds(graph, view, day);
  followExternal(graph, view);
}

/**
 * Brings the canvas's ghosts to what the core says, outside undo (05 §8.5):
 * a `[[link]]` to no node gets its ghost, a ghost whose link went or found
 * its node goes, a renamed one follows the text. Each stands beside its note.
 */
export function followGhosts(graph: Graph, view: NetworkView, icon: number): void {
  const want = new Map(view.ghosts.map((g) => [ghostId(g.edge), g]));
  graph.derive({ key: 'core.change.links' }, (tx) => {
    for (const n of [...graph.nodes.values()]) {
      if (n.ghostOf === null) continue;
      const g = want.get(n.id);
      if (!g || g.from !== n.ghostOf) {
        tx.remove(n.id);
        continue;
      }
      if (n.name !== g.name) tx.rename(n.id, g.name);
      if (!graph.hasEdge(g.from, n.id)) tx.connect(g.from, n.id);
    }
    for (const [id, g] of want) {
      if (!graph.nodes.has(id)) addGhost(graph, tx, g, icon);
    }
  });
}
