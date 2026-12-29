/**
 * In-memory graph of one network for the clickable prototype (16 §3.2, step
 * 0.3) and for `pnpm dev` without the core. It applies the wire rules and
 * operations of 05 §8.2 and §8.4 and keeps an undo stack of changesets
 * (05 §11, 06 §1.2). Milestone 1A replaces it with the Rust core behind the
 * same calls; nodes carry their placement in this network directly (05 §9.2).
 */

import { type AttrKey, FLAGS, type Flag, type NodeAttrs, type WireShape } from './core';

/**
 * Kinds of 05 §4.2 (ADR-0010): a folder (`network`), a project — a task one
 * can dive into, a task, a note, a board, a list, an asset.
 */
export type NodeKind = 'network' | 'project' | 'task' | 'note' | 'board' | 'checklist' | 'asset';

/** Kinds one dives into: a folder or a project. */
export function hasCanvas(kind: NodeKind): boolean {
  return kind === 'network' || kind === 'project';
}

/** Kinds with the task's fields: status, priority, dates, assignees (05 §4.3). */
export function isTask(kind: NodeKind): boolean {
  return kind === 'task' || kind === 'project';
}

/**
 * Deadline state of 07 §4.6. The core derives it from the date and the viewer's
 * day (05 §6.3); the prototype stores the state to show every look.
 */
export type Due = 'none' | 'far' | 'soon' | 'today' | 'overdue';
/** A task's status as the canvas draws it (05 §4.3): «Приостановлено» stands apart (ADR-0014). */
export type Status = 'open' | 'paused' | 'done' | 'cancelled';

/** Roll-up of a network (05 §6.4): finished of all, and whether something inside burns. */
export interface Fold {
  done: number;
  total: number;
  burning: 'soon' | 'overdue' | null;
}

/** Bubble sizes by hand (06 §4.2): S 32 · M 48 · L 72 · XL 108. */
export type NodeSize = 's' | 'm' | 'l' | 'xl';

export interface GraphNode {
  id: string;
  name: string;
  kind: NodeKind;
  /** Index into the icon presets (07 §6.3). */
  icon: number;
  /** Flag «Ключевая» (05 §7). */
  key: boolean;
  due: Due;
  status: Status;
  /** Flag «Шаблон» (05 §7). */
  template: boolean;
  /** `[[X]]` without a node yet (05 §8.5). */
  ghost: boolean;
  /**
   * The note whose `[[X]]` this ghost is: the ghost stands beside it and
   * follows it (06 §14). Null for a node and for the prototype's ghost.
   */
  ghostOf: string | null;
  /** This placement is not the node's primary one (05 §5). */
  appearance: boolean;
  /** The networks it is placed in, this one among them: «×N» (06 §12.2). */
  places: number;
  /** Wires to nodes not placed in this network (05 §8.3). */
  external: number;
  /** Assignees as indices into the people palette (07 §2.2). */
  assignees: number[];
  /** Node colour, an index into the people palette (05 §4.1, ☑ Q-05-8). */
  color: number | null;
  /** Roll-up for folders, projects, tasks and lists; null for other kinds. */
  fold: Fold | null;
  /** Placement in this network, world units (05 §9.2). */
  x: number;
  y: number;
  /** Its bubble's size in this network, set by hand (06 §4.2); null — by the rules. */
  size: NodeSize | null;
  /** The fields as the core keeps them (05 §6.1); the look fields above follow them. */
  attrs: NodeAttrs;
}

/** Ids of ghosts on the canvas: the wire's key after `?`, never a node's (05 §4.1). */
export function ghostId(edge: string): string {
  return `?${edge}`;
}

export function isGhostId(id: string): boolean {
  return id.startsWith('?');
}

/** World units from a note to its ghosts (06 §14). */
export const GHOST_DISTANCE = 88;

/**
 * Where a ghost stands (06 §14): beside its note, at an angle by the hash of
 * its name, so the same `[[X]]` stands in the same place. Not stored; a
 * ghost is not dragged.
 */
export function ghostSpot(
  source: { x: number; y: number },
  name: string,
): { x: number; y: number } {
  // FNV-1a over UTF-16 units: stable across sessions and engines.
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const a = ((h >>> 0) / 0x1_0000_0000) * 2 * Math.PI;
  return { x: source.x + GHOST_DISTANCE * Math.cos(a), y: source.y + GHOST_DISTANCE * Math.sin(a) };
}

/**
 * A dot on a wire (05 §9.2, 06 §6.6): a point of this network the routes of
 * its wires go through. Every wire through a dot comes from one source; an
 * unpinned dot no wire goes through goes, a pinned one stays.
 */
export interface Dot {
  id: string;
  /** World units of this network. */
  x: number;
  y: number;
  pinned: boolean;
}

/** A plain node: open, no deadline, no flags. */
export function newNode(
  base: Pick<GraphNode, 'id' | 'name' | 'kind' | 'icon' | 'x' | 'y'> & Partial<GraphNode>,
): GraphNode {
  return {
    key: false,
    due: 'none',
    status: 'open',
    template: false,
    ghost: false,
    ghostOf: null,
    appearance: false,
    places: 1,
    external: 0,
    assignees: [],
    color: null,
    fold: null,
    attrs: {},
    size: null,
    ...base,
  };
}

/** A kind's colour when the node has none of its own (07 §2.2, §4.3): tasks read at a glance. */
export const KIND_COLOR: Partial<Record<NodeKind, number>> = {
  task: 3,
  project: 4,
  checklist: 0,
};

/** Days before a deadline when the node starts to glow (05 §6.3, N = 3). */
export const SOON_DAYS = 3;

/** Today as `YYYY-MM-DD` in the viewer's time zone (05 §6.3: deadlines are the viewer's days). */
export function today(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** The viewer's clock as `HH:MM` (05 §6.1: a deadline's time is the viewer's). */
export function clockNow(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(now.getHours())}:${p(now.getMinutes())}`;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/**
 * A deadline's state for the viewer's day (07 §4.6). A deadline is a day,
 * `YYYY-MM-DD`, or a day and a time, `YYYY-MM-DDTHH:MM` (05 §6.1): on its
 * day it is «today» until its time has passed, then «overdue».
 */
export function dueOf(deadline: string | undefined, day: string, time = clockNow()): Due {
  if (!deadline) return 'none';
  const [date = deadline, at] = deadline.split('T');
  const d = daysBetween(day, date);
  if (d < 0) return 'overdue';
  if (d === 0) return at && time > at ? 'overdue' : 'today';
  return d <= SOON_DAYS ? 'soon' : 'far';
}

/**
 * The look of a node from its fields (07 §4.5–4.6): status, deadline,
 * colour, the assignees' dots, the flags. A node with no fields keeps its look.
 */
export function lookOf(
  node: GraphNode,
  day: string,
  personColor: (id: string) => number,
): Partial<GraphNode> {
  const a = node.attrs;
  const final = a.status === 'done' || a.status === 'cancelled';
  const look: Partial<GraphNode> = {
    status:
      a.status === 'done' || a.status === 'cancelled' || a.status === 'paused' ? a.status : 'open',
    due: final ? 'none' : dueOf(a.deadline, day),
    color: a.color ?? KIND_COLOR[node.kind] ?? null,
    assignees: (a.assignees ?? []).map(personColor),
  };
  if (a.flags) {
    look.key = a.flags.includes('key');
    look.template = a.flags.includes('template');
  }
  return look;
}

/** The node's flags (05 §7): its fields', or, in the prototype's demo, its look's. */
export function flagsOf(node: GraphNode): Flag[] {
  if (node.attrs.flags) return node.attrs.flags;
  return FLAGS.filter((f) => (f === 'key' && node.key) || (f === 'template' && node.template));
}

export type Op =
  /** `copyOf`: a copy of that node, made by the core with all it holds (06 §12.1). */
  | { t: 'add'; node: GraphNode; copyOf?: string }
  /**
   * The node leaves this network (05 §5): «Убрать отсюда», its placement
   * here goes; `everywhere` — «Удалить везде», the node goes to the trash.
   */
  | { t: 'remove'; id: string; everywhere?: boolean }
  | { t: 'move'; id: string; x: number; y: number }
  /** Its bubble's size here (06 §4.2); null — by the rules. */
  | { t: 'size'; id: string; size: NodeSize | null }
  | { t: 'connect'; from: string; to: string }
  | { t: 'disconnect'; from: string; to: string }
  | { t: 'rename'; id: string; name: string }
  | { t: 'attr'; id: string; key: AttrKey; value: string | number | null }
  | { t: 'assign'; id: string; person: string; on: boolean }
  /** A flag of 05 §7 set or cleared. */
  | { t: 'flag'; id: string; flag: Flag; on: boolean }
  /** The network's wire style (06 §6.2); null — Bézier. */
  | { t: 'wireShape'; value: WireShape | null }
  /**
   * A dot put — made, moved, pinned — or, with null, taken away (06 §6.6).
   * `swept`: it went because no wire goes through it any more, which the
   * core finds itself — and a wire hidden in its trash still goes through it.
   */
  | { t: 'dot'; id: string; dot: Dot | null; swept?: boolean }
  /** The dots wire `from → to` goes through here, in order (05 §9.2); none — straight. */
  | { t: 'route'; from: string; to: string; dots: string[] };

/** Human-readable changeset label: an i18n key and its parameters, translated by the UI. */
export interface ChangeLabel {
  key: string;
  params?: Record<string, string | number>;
}

export interface Changeset {
  id: number;
  label: ChangeLabel;
  /**
   * 05 §11: changesets carry their source. `system` is derived state — wires
   * of `[[links]]` in a note's text (05 §8.2 rule 4) — and stays out of undo.
   */
  source: 'user' | 'system';
  ops: Op[];
  /** Applied in reverse order to undo. */
  inverse: Op[];
}

/**
 * What happened to the graph. `amend` marks the rest of a gesture folded into
 * the last step (its new operations only, and the step's label); `cancel` is
 * a step reverted and forgotten (Esc). A core behind the graph repeats them
 * (15 §3.3).
 */
export type GraphEvent =
  | { type: 'apply'; changeset: Changeset; amend: boolean }
  | { type: 'undo' | 'redo' | 'cancel'; changeset: Changeset }
  /**
   * A look changed with no step: a node's (a list's ticks in its window, a
   * roll-up or «↗N» read back from the core) or, with no id, the network's
   * roll-up wires.
   */
  | { type: 'look'; id: string | null };

/**
 * A roll-up wire (05 §8.3, 06 §13.3): `count` wires between nodes inside a
 * network placed here and other nodes, drawn between the bubbles `a` and
 * `b` placed here, both ways together. Only a view: no wire of the graph.
 */
export interface Rollup {
  a: string;
  b: string;
  count: number;
}

/** 06 §1.2, NFR-79: 200 steps per session. */
export const UNDO_DEPTH = 200;

/** Collects operations of one gesture; every call applies at once and records its inverse. */
export interface Tx {
  add(node: GraphNode): void;
  /**
   * A copy of node `of` (06 §12.1), as `node` shows it here: the core copies
   * the rest — content, fields, everything inside — under `node`'s id. The
   * first step of a gesture, never an amended one.
   */
  copy(node: GraphNode, of: string): void;
  /** Out of this network (05 §5); `everywhere` — to the trash, from every network. */
  remove(id: string, everywhere?: boolean): void;
  move(id: string, x: number, y: number): void;
  /** Its bubble's size in this network (06 §4.2); null — by the rules. */
  size(id: string, size: NodeSize | null): void;
  /** 05 §8.2 rule 2: no self-loop, at most one wire per ordered pair. False when skipped. */
  connect(from: string, to: string): boolean;
  disconnect(from: string, to: string): boolean;
  rename(id: string, name: string): void;
  /** A field of 05 §6.1; null clears it. */
  attr(id: string, key: AttrKey, value: string | number | null): void;
  assign(id: string, person: string, on: boolean): void;
  flag(id: string, flag: Flag, on: boolean): void;
  wireShape(value: WireShape | null): void;
  /** A dot made, moved, pinned or unpinned (06 §6.6). */
  putDot(dot: Dot): void;
  /** A dot taken away (06 §6.6): the wires through it go straight, the links stay. */
  removeDot(id: string): void;
  /**
   * The dots wire `from → to` goes through here, in order (05 §9.2): dots
   * that are, each once, every wire through a dot from one source (06 §6.6).
   * False when refused.
   */
  route(from: string, to: string, dots: readonly string[]): boolean;
}

/** The key of wire `from → to` in this network's routes. */
function routeKey(from: string, to: string): string {
  return `${from}\u0000${to}`;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export class Graph {
  readonly nodes = new Map<string, GraphNode>();
  /** The dots of this network's wires (05 §9.2), by id. Changed through `Tx`. */
  readonly dots = new Map<string, Dot>();
  /** Routes through the dots, by `routeKey`; a straight wire has none. */
  private readonly routes = new Map<string, string[]>();
  private readonly outs = new Map<string, Set<string>>();
  private readonly ins = new Map<string, Set<string>>();
  private undoStack: Changeset[] = [];
  private redoStack: Changeset[] = [];
  private nextId = 1;
  private readonly listeners = new Set<(e: GraphEvent) => void>();
  /** People's colours (05 §10) for the assignees' dots. */
  personColor: (id: string) => number = () => 0;
  /** The viewer's day for deadlines; a fixed one in tests. */
  day: () => string = () => today();
  /** A new task, project or list takes its kind's colour (07 §2.2); off in the prototype's demo. */
  kindColors = false;
  /**
   * Set — steps are refused here: a viewer of a server's workspace (05 §16).
   * Told each time one is tried; what follows the core goes on.
   */
  locked: (() => void) | null = null;
  /** How this network draws its wires (05 §9.2, 06 §6.2); null — Bézier. Set through `Tx`. */
  private shape: WireShape | null = null;
  private rolled: readonly Rollup[] = [];
  private stamp = 0;

  get wireShape(): WireShape {
    return this.shape ?? 'bezier';
  }

  /** The network's roll-up wires as the core counts them (06 §13.3). */
  get rollups(): readonly Rollup[] {
    return this.rolled;
  }

  /**
   * Grows with every change: an answer of the core asked for before the
   * latest one may be behind the graph, and must not overwrite it.
   */
  get version(): number {
    return this.stamp;
  }

  subscribe(fn: (e: GraphEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  hasEdge(from: string, to: string): boolean {
    return this.outs.get(from)?.has(to) ?? false;
  }

  outputs(id: string): string[] {
    return [...(this.outs.get(id) ?? [])];
  }

  inputs(id: string): string[] {
    return [...(this.ins.get(id) ?? [])];
  }

  /** The dots wire `from → to` goes through here, in order (05 §9.2); none — straight. */
  route(from: string, to: string): readonly string[] {
    return this.routes.get(routeKey(from, to)) ?? [];
  }

  /** The wires through dot `id`, as [from, to]. */
  wiresThrough(id: string): [string, string][] {
    const out: [string, string][] = [];
    for (const [from, to] of this.edges())
      if (this.route(from, to).includes(id)) out.push([from, to]);
    return out;
  }

  /** The source of the wires through dot `id` (06 §6.6: one); null — none goes through it. */
  sourceOf(id: string): string | null {
    return this.wiresThrough(id)[0]?.[0] ?? null;
  }

  /** All wires as [from, to]. */
  edges(): [string, string][] {
    const out: [string, string][] = [];
    for (const [from, tos] of this.outs) for (const to of tos) out.push([from, to]);
    return out;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Label of the step `undo()` would revert. */
  get undoLabel(): ChangeLabel | null {
    return this.undoStack.at(-1)?.label ?? null;
  }

  /**
   * Runs one gesture as one changeset and one undo step (06 §1.2). Returns
   * null when the gesture changed nothing, so no empty steps reach the stack.
   */
  transaction(label: ChangeLabel, build: (tx: Tx) => void): Changeset | null {
    if (this.refuses()) return null;
    return this.apply(label, build, 'user', false);
  }

  /** One who only looks (05 §16) is told so: what would change the network is not begun. */
  refuses(): boolean {
    this.locked?.();
    return this.locked !== null;
  }

  /**
   * Applies derived changes with the source `system` (05 §11): wires that
   * follow the text of a note. They are not steps of the user's undo.
   */
  derive(label: ChangeLabel, build: (tx: Tx) => void): Changeset | null {
    return this.apply(label, build, 'system', false);
  }

  private apply(
    label: ChangeLabel,
    build: (tx: Tx) => void,
    source: Changeset['source'],
    amend: boolean,
  ): Changeset | null {
    const ops: Op[] = [];
    const inverse: Op[] = [];
    const run = (op: Op): boolean => {
      const inv = this.applyOp(op);
      if (!inv) return false;
      ops.push(op);
      inverse.push(...inv);
      return true;
    };
    const tx: Tx = {
      add: (node) => {
        run({ t: 'add', node: { ...node } });
      },
      copy: (node, of) => {
        // The core's copy is a step of its own (06 §12.1): it starts a gesture.
        if (amend) throw new Error('a copy starts a step, it does not amend one');
        run({ t: 'add', node: { ...node }, copyOf: of });
      },
      remove: (id, everywhere) => {
        // A note's ghosts go with it (05 §8.5), and come back with it.
        const ghosts = this.outputs(id).filter((o) => this.nodes.get(o)?.ghostOf === id);
        // Wires go first, each as its own operation, so undo restores them.
        for (const to of this.outputs(id)) run({ t: 'disconnect', from: id, to });
        for (const from of this.inputs(id)) run({ t: 'disconnect', from, to: id });
        run(everywhere ? { t: 'remove', id, everywhere } : { t: 'remove', id });
        for (const g of ghosts) run({ t: 'remove', id: g });
      },
      move: (id, x, y) => {
        run({ t: 'move', id, x, y });
      },
      size: (id, size) => {
        run({ t: 'size', id, size });
      },
      connect: (from, to) => run({ t: 'connect', from, to }),
      disconnect: (from, to) => run({ t: 'disconnect', from, to }),
      rename: (id, name) => {
        run({ t: 'rename', id, name });
      },
      attr: (id, key, value) => {
        run({ t: 'attr', id, key, value });
      },
      assign: (id, person, on) => {
        run({ t: 'assign', id, person, on });
      },
      flag: (id, flag, on) => {
        run({ t: 'flag', id, flag, on });
      },
      wireShape: (value) => {
        run({ t: 'wireShape', value });
      },
      putDot: (dot) => {
        run({ t: 'dot', id: dot.id, dot: { ...dot } });
      },
      removeDot: (id) => {
        if (!this.dots.has(id)) return;
        // The wires through it go straight first, so undo brings the routes back.
        for (const [from, to] of this.wiresThrough(id)) {
          run({ t: 'route', from, to, dots: this.route(from, to).filter((d) => d !== id) });
        }
        run({ t: 'dot', id, dot: null });
      },
      route: (from, to, dots) => {
        if (!this.hasEdge(from, to) || new Set(dots).size !== dots.length) return false;
        for (const d of dots) {
          if (!this.dots.has(d)) return false;
          // One input (06 §6.6): every other wire through the dot comes from `from`.
          const others = this.wiresThrough(d).filter(([f, t]) => f !== from || t !== to);
          if (others.some(([f]) => f !== from)) return false;
        }
        run({ t: 'route', from, to, dots: [...dots] });
        return true;
      },
    };
    try {
      build(tx);
      // An unpinned dot no wire goes through goes (06 §6.6), in the same step.
      for (const dot of [...this.dots.values()]) {
        if (!dot.pinned && this.wiresThrough(dot.id).length === 0) {
          run({ t: 'dot', id: dot.id, dot: null, swept: true });
        }
      }
    } catch (e) {
      // A gesture that fails half-way leaves no trace.
      for (let i = inverse.length - 1; i >= 0; i--) this.applyOp(inverse[i] as Op);
      throw e;
    }
    if (ops.length === 0) return null;
    const changeset: Changeset = { id: this.nextId++, label, source, ops, inverse };
    if (source === 'user') {
      if (!amend) this.undoStack.push(changeset);
      if (this.undoStack.length > UNDO_DEPTH) this.undoStack.shift();
      this.redoStack = [];
    }
    if (!amend) this.emit({ type: 'apply', changeset, amend: false });
    return changeset;
  }

  /**
   * Adds operations to the last step, for a gesture that continues after a
   * first commit: naming a node right after creating it (06 §5.5), or the
   * move that ends a drag after a shake. Optionally renames the step.
   */
  amend(build: (tx: Tx) => void, label?: ChangeLabel): Changeset | null {
    const last = this.undoStack.at(-1);
    if (!last) return this.transaction(label ?? { key: 'change' }, build);
    if (this.refuses()) return null;
    const cs = this.apply(label ?? last.label, build, 'user', true);
    // Fold the new operations into the previous step.
    if (cs) {
      last.ops.push(...cs.ops);
      last.inverse.push(...cs.inverse);
    }
    if (label) last.label = label;
    this.emit({
      type: 'apply',
      amend: true,
      changeset: cs ?? { ...last, ops: [], inverse: [] },
    });
    return last;
  }

  /** Reverts the last step without keeping it for redo: a gesture cancelled with Esc. */
  revertLast(): void {
    const cs = this.undoStack.pop();
    if (!cs) return;
    for (let i = cs.inverse.length - 1; i >= 0; i--) this.applyOp(cs.inverse[i] as Op);
    this.emit({ type: 'cancel', changeset: cs });
  }

  undo(): Changeset | null {
    if (this.undoStack.length > 0 && this.refuses()) return null;
    const cs = this.undoStack.pop();
    if (!cs) return null;
    for (let i = cs.inverse.length - 1; i >= 0; i--) this.applyOp(cs.inverse[i] as Op);
    this.redoStack.push(cs);
    this.emit({ type: 'undo', changeset: cs });
    return cs;
  }

  redo(): Changeset | null {
    if (this.redoStack.length > 0 && this.refuses()) return null;
    const cs = this.redoStack.pop();
    if (!cs) return null;
    for (const op of cs.ops) this.applyOp(op);
    this.undoStack.push(cs);
    this.emit({ type: 'redo', changeset: cs });
    return cs;
  }

  /**
   * A node's roll-up as it is now (05 §6.4): a list's ticks in its panel, or
   * the core's count after a step. Derived state: no step, nothing for the core.
   */
  setFold(id: string, fold: Fold | null): void {
    const n = this.nodes.get(id);
    if (!n) return;
    const same =
      n.fold === fold ||
      (n.fold &&
        fold &&
        n.fold.done === fold.done &&
        n.fold.total === fold.total &&
        n.fold.burning === fold.burning);
    if (same) return;
    n.fold = fold;
    this.emit({ type: 'look', id });
  }

  /**
   * A node's wires to nodes not placed here, «↗N» (05 §8.3), as the core
   * counts them after a step. Derived state: no step, nothing for the core.
   */
  setExternal(id: string, count: number): void {
    const n = this.nodes.get(id);
    if (!n || n.external === count) return;
    n.external = count;
    this.emit({ type: 'look', id });
  }

  /**
   * Whether this placement is an appearance and in how many networks the
   * node lies (05 §5, 06 §12.2), as the core says after a step; derived
   * state, as `setExternal`.
   */
  setPlacement(id: string, appearance: boolean, places: number): void {
    const n = this.nodes.get(id);
    if (!n || (n.appearance === appearance && n.places === places)) return;
    n.appearance = appearance;
    n.places = places;
    this.emit({ type: 'look', id });
  }

  /** The roll-up wires as the core counts them; derived state, as `setExternal`. */
  setRollups(list: readonly Rollup[]): void {
    const same =
      list.length === this.rolled.length &&
      list.every((r, i) => {
        const was = this.rolled[i];
        return was && was.a === r.a && was.b === r.b && was.count === r.count;
      });
    if (same) return;
    this.rolled = list;
    this.emit({ type: 'look', id: null });
  }

  /** Forgets undo and redo, for example after loading the demo network. */
  clearHistory(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  private emit(e: GraphEvent) {
    this.stamp++;
    for (const fn of this.listeners) fn(e);
  }

  /** Applies one operation; returns its inverse, or null when it is a no-op or not allowed. */
  private applyOp(op: Op): Op[] | null {
    switch (op.t) {
      case 'add': {
        if (this.nodes.has(op.node.id)) return null;
        const node = { ...op.node };
        const tint = KIND_COLOR[node.kind];
        if (
          this.kindColors &&
          node.color === null &&
          tint !== undefined &&
          node.attrs.color === undefined
        ) {
          node.color = tint;
        }
        this.nodes.set(op.node.id, node);
        return [{ t: 'remove', id: op.node.id }];
      }
      case 'remove': {
        const node = this.nodes.get(op.id);
        if (!node) return null;
        // Tx.remove takes the wires off first, each a step of its own. Wires
        // left here are derived (source system, `[[links]]`) and go with the
        // node when undo or redo removes it; its inverse brings them back.
        const back: Op[] = [];
        for (const to of [...(this.outs.get(op.id) ?? [])]) {
          back.push(...(this.applyOp({ t: 'disconnect', from: op.id, to }) ?? []));
        }
        for (const from of [...(this.ins.get(op.id) ?? [])]) {
          back.push(...(this.applyOp({ t: 'disconnect', from, to: op.id }) ?? []));
        }
        this.nodes.delete(op.id);
        // Undo applies inverses from the end: the node first, then its wires.
        return [...back, { t: 'add', node }];
      }
      case 'move': {
        const node = this.nodes.get(op.id);
        // A ghost stands where its note puts it (06 §14).
        if (!node || node.ghostOf !== null || (node.x === op.x && node.y === op.y)) return null;
        const back: Op = { t: 'move', id: op.id, x: node.x, y: node.y };
        node.x = op.x;
        node.y = op.y;
        // Its ghosts stand beside it (06 §14): derived, no operation of their own.
        for (const o of this.outs.get(op.id) ?? []) {
          const g = this.nodes.get(o);
          if (g?.ghostOf === op.id) Object.assign(g, ghostSpot(node, g.name));
        }
        return [back];
      }
      case 'size': {
        const node = this.nodes.get(op.id);
        if (!node || node.ghostOf !== null || node.size === op.size) return null;
        // A new object: the view remakes a node whose radius changed.
        this.nodes.set(op.id, { ...node, size: op.size });
        return [{ t: 'size', id: op.id, size: node.size }];
      }
      case 'rename': {
        const node = this.nodes.get(op.id);
        if (!node || node.name === op.name) return null;
        const back: Op = { t: 'rename', id: op.id, name: node.name };
        node.name = op.name;
        // A ghost's place is by its name (06 §14).
        const source = node.ghostOf === null ? undefined : this.nodes.get(node.ghostOf);
        if (source) Object.assign(node, ghostSpot(source, node.name));
        return [back];
      }
      case 'attr': {
        const node = this.nodes.get(op.id);
        if (!node) return null;
        const before = (node.attrs[op.key] as string | number | undefined) ?? null;
        if (before === op.value) return null;
        const attrs: NodeAttrs = { ...node.attrs };
        if (op.value === null) delete attrs[op.key];
        else (attrs as Record<string, unknown>)[op.key] = op.value;
        // A new object: the view redraws a node whose object changed.
        const next = { ...node, attrs };
        this.nodes.set(op.id, Object.assign(next, lookOf(next, this.day(), this.personColor)));
        return [{ t: 'attr', id: op.id, key: op.key, value: before }];
      }
      case 'assign': {
        const node = this.nodes.get(op.id);
        if (!node) return null;
        const list = node.attrs.assignees ?? [];
        if (list.includes(op.person) === op.on) return null;
        const assignees = op.on ? [...list, op.person].sort() : list.filter((p) => p !== op.person);
        const next = { ...node, attrs: { ...node.attrs, assignees } };
        this.nodes.set(op.id, Object.assign(next, lookOf(next, this.day(), this.personColor)));
        return [{ t: 'assign', id: op.id, person: op.person, on: !op.on }];
      }
      case 'flag': {
        const node = this.nodes.get(op.id);
        if (!node) return null;
        const had = flagsOf(node);
        if (had.includes(op.flag) === op.on) return null;
        const flags = FLAGS.filter((f) => (f === op.flag ? op.on : had.includes(f)));
        const next = { ...node, attrs: { ...node.attrs, flags } };
        this.nodes.set(op.id, Object.assign(next, lookOf(next, this.day(), this.personColor)));
        return [{ t: 'flag', id: op.id, flag: op.flag, on: !op.on }];
      }
      case 'connect': {
        if (op.from === op.to) return null; // 05 §8.2 rule 2: no self-loop
        const a = this.nodes.get(op.from);
        const b = this.nodes.get(op.to);
        if (!a || !b) return null;
        // A ghost has one wire, from its note (05 §8.5).
        if (a.ghostOf !== null || (b.ghostOf !== null && b.ghostOf !== op.from)) return null;
        if (this.hasEdge(op.from, op.to)) return null; // one wire per ordered pair
        set(this.outs, op.from).add(op.to);
        set(this.ins, op.to).add(op.from);
        return [{ t: 'disconnect', from: op.from, to: op.to }];
      }
      case 'disconnect': {
        if (!this.hasEdge(op.from, op.to)) return null;
        this.outs.get(op.from)?.delete(op.to);
        this.ins.get(op.to)?.delete(op.from);
        const back: Op[] = [{ t: 'connect', from: op.from, to: op.to }];
        // Its route goes with it (05 §9.2); undo brings both back.
        const key = routeKey(op.from, op.to);
        const dots = this.routes.get(key);
        if (dots) {
          this.routes.delete(key);
          back.push({ t: 'route', from: op.from, to: op.to, dots });
        }
        return back;
      }
      case 'wireShape': {
        if (this.shape === op.value) return null;
        const back: Op = { t: 'wireShape', value: this.shape };
        this.shape = op.value;
        return [back];
      }
      case 'dot': {
        const was = this.dots.get(op.id) ?? null;
        const same =
          was === op.dot ||
          (was !== null &&
            op.dot !== null &&
            was.x === op.dot.x &&
            was.y === op.dot.y &&
            was.pinned === op.dot.pinned);
        if (same) return null;
        if (op.dot) this.dots.set(op.id, { ...op.dot, id: op.id });
        else this.dots.delete(op.id);
        return [{ t: 'dot', id: op.id, dot: was }];
      }
      case 'route': {
        const key = routeKey(op.from, op.to);
        const was = this.routes.get(key) ?? [];
        if (sameList(was, op.dots)) return null;
        if (op.dots.length > 0) this.routes.set(key, [...op.dots]);
        else this.routes.delete(key);
        return [{ t: 'route', from: op.from, to: op.to, dots: was }];
      }
    }
  }
}

function set(map: Map<string, Set<string>>, key: string): Set<string> {
  let s = map.get(key);
  if (!s) {
    s = new Set();
    map.set(key, s);
  }
  return s;
}

/**
 * Insert X into the wire A → B (05 §8.4): A → B goes, A → X and X → B come.
 * 💡 Precondition: X has no wires in this network. Returns false when not met.
 *
 * `piece` — which piece of a wire through dots X was dropped on (05 §9.2):
 * piece i runs from the i-th point of A, its dots, B to the next; none —
 * the last. A → X keeps the dots before the piece, X → B those after it. A
 * piece that ends at a dot is every wire's that goes the same way to that
 * dot: X goes into all of them, the branches after the dot (05 §8.4).
 */
export function insertIntoWire(
  graph: Graph,
  tx: Tx,
  x: string,
  from: string,
  to: string,
  piece?: number,
): boolean {
  if (!canInsert(graph, x) || !graph.hasEdge(from, to) || x === from || x === to) return false;
  const route = graph.route(from, to);
  const i = Math.max(0, Math.min(piece ?? route.length, route.length));
  const head = route.slice(0, i + 1);
  const along =
    i < route.length
      ? graph.outputs(from).filter((t) => sameList(graph.route(from, t).slice(0, i + 1), head))
      : [to];
  const tails = along.map((t) => [t, graph.route(from, t).slice(i)] as const);
  for (const t of along) tx.disconnect(from, t);
  tx.connect(from, x);
  tx.route(from, x, route.slice(0, i));
  for (const [t, rest] of tails) {
    tx.connect(x, t);
    // Keep every downstream dot not still held by another wire from `from` (06 §6.6).
    const usable = rest.filter((d) => graph.wiresThrough(d).every(([f]) => f === x));
    if (usable.length > 0) tx.route(x, t, usable);
  }
  return true;
}

/**
 * A flag switched on nodes (06 §8): set on all when one of them lacks it,
 * else cleared on all. True when it is set.
 */
export function switchFlag(graph: Graph, tx: Tx, ids: readonly string[], flag: Flag): boolean {
  const nodes = ids.flatMap((id) => graph.nodes.get(id) ?? []);
  const on = nodes.some((n) => !flagsOf(n).includes(flag));
  for (const n of nodes) tx.flag(n.id, flag, on);
  return on;
}

/** 05 §8.4 precondition for inserting into a wire: the node has no wires. */
export function canInsert(graph: Graph, x: string): boolean {
  return graph.inputs(x).length === 0 && graph.outputs(x).length === 0;
}

export interface ShakeResult {
  /** Inputs of the node before the shake. */
  inputs: number;
  /** The chain was healed: the single input now feeds every output. */
  healed: boolean;
}

/**
 * Shake X out of its chains (05 §8.4, ✅ D1): all its wires go; with at most
 * one input P, P is connected to every output of X. With two or more inputs X
 * is only disconnected (☑ Q-06-1; the caller shows a toast with undo).
 */
export function shake(graph: Graph, tx: Tx, x: string): ShakeResult {
  const ins = graph.inputs(x);
  // A ghost's wire is its `[[link]]`: the text keeps it (05 §8.2 rule 5).
  const outs = graph.outputs(x).filter((o) => graph.nodes.get(o)?.ghostOf !== x);
  for (const p of ins) tx.disconnect(p, x);
  for (const o of outs) tx.disconnect(x, o);
  const p = ins.length === 1 ? ins[0] : undefined;
  if (p !== undefined) for (const o of outs) tx.connect(p, o); // skips loops and existing pairs
  return { inputs: ins.length, healed: p !== undefined && outs.length > 0 };
}

/**
 * Extract a set (Mod+Shift+X, 06 §6.7): wires that cross the set's border go;
 * if the set has at most one distinct external source, that source is
 * connected to every external target. Wires inside the set stay.
 */
export function extract(graph: Graph, tx: Tx, ids: readonly string[]): ShakeResult {
  const inSet = new Set(ids);
  const sources = new Set<string>();
  const targets = new Set<string>();
  const cut: [string, string][] = [];
  for (const id of ids) {
    for (const p of graph.inputs(id)) {
      if (!inSet.has(p)) {
        sources.add(p);
        cut.push([p, id]);
      }
    }
    for (const o of graph.outputs(id)) {
      if (!inSet.has(o) && graph.nodes.get(o)?.ghostOf !== id) {
        targets.add(o);
        cut.push([id, o]);
      }
    }
  }
  for (const [a, b] of cut) tx.disconnect(a, b);
  const [p] = sources.size === 1 ? [...sources] : [];
  if (p !== undefined) for (const o of targets) tx.connect(p, o);
  return { inputs: sources.size, healed: p !== undefined && targets.size > 0 };
}

/** Nodes reachable downstream of `start`, cycles allowed (05 §8.2 rule 3). */
export function downstream(graph: Graph, start: string): Set<string> {
  const seen = new Set<string>([start]);
  const stack = [start];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    for (const o of graph.outputs(id)) {
      if (!seen.has(o)) {
        seen.add(o);
        stack.push(o);
      }
    }
  }
  return seen;
}
