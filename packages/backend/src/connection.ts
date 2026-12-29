import { CoreError } from './core';
import type { Carrier, Line, Role } from './server-api';

/**
 * The live connection of a window to its server (ADR-0018, `strata-server`'s
 * `live.rs`): the core's calls go out numbered, their answers and others'
 * changes come in. A connection that breaks is dialled again; what was asked
 * meanwhile waits and goes out then. A write sent and not answered is asked
 * again with its number: within one run of the server it is done once. After
 * a restart nobody knows — it fails as `unsure`, and the screen reads again.
 */

/** One's roles in a workspace and on the boards one sees there. */
export interface SpaceAccess {
  /** Null — one is not in the workspace, only on a board of it. */
  role: Role | null;
  boards: Readonly<Record<string, Role>>;
}

export type LinkState =
  /** The first connection is being made. */
  | 'connecting'
  | 'online'
  /** Broken: dialled again by itself. */
  | 'offline'
  /** The server knows nobody by this window's session: it is to sign in. */
  | 'signed-out'
  | 'closed';

export type ServerEvent =
  | { type: 'state'; state: LinkState }
  /** What waits for its answer changed: writes not yet known to be kept. */
  | { type: 'waiting'; writes: number }
  /** To be read again; `docs` null — every open document, one may have missed some. */
  | { type: 'changed'; ws: string; by: string | null; graph: boolean; docs: string[] | null }
  | { type: 'access'; ws: string; access: SpaceAccess }
  /** The lists of workspaces and boards changed. */
  | { type: 'lists' }
  /** The comments on a board changed (05 §15); null — on any of the workspace. */
  | { type: 'talk'; ws: string; canvas: string | null }
  /** One is told of something new, or has read it elsewhere (06 §20.5). */
  | { type: 'notices' };

/** Calls that only read: asked again freely. */
const READS = new Set([
  'workspace',
  'view',
  'placeable',
  'history',
  'journal',
  'changesetNodes',
  'trash',
  'trashPreview',
  'openDoc',
  'pullDoc',
  'edited',
  'node',
  'tree',
  'wires',
  'external',
  'people',
  'ownIcons',
  'boardFacts',
  'asset',
  'importProgress',
  'interrupted',
  'resolve',
  'linkTargets',
  'threads',
]);
/** Writes that come to the same done twice: an update of a document, a file by its content. */
const TWICE = new Set([
  'pushDoc',
  'putAsset',
  'editComment',
  'moveThread',
  'resolveThread',
  'react',
  'readThreads',
]);

interface Call {
  n: number;
  ws: string;
  request: string;
  name: string;
  sent: boolean;
  done: (answer: string) => void;
  fail: (e: Error) => void;
}

/** What tells the time and waits; tests pass their own. */
export interface Clockwork {
  now(): number;
  after(ms: number, f: () => void): () => void;
}

const clockwork: Clockwork = {
  now: () => Date.now(),
  after: (ms, f) => {
    const id = setTimeout(f, ms);
    return () => clearTimeout(id);
  },
};

const FIRST_WAIT = 400;
const LONGEST_WAIT = 15_000;
/** The server ends a connection silent for 70 s; proxies, for a minute. */
const PING = 20_000;

/** Whether `text` is over `max` bytes as it goes: counted only when it may be. */
function over(text: string, max: number): boolean {
  if (text.length > max) return true;
  return text.length * 3 > max && new TextEncoder().encode(text).length > max;
}

/** The answer's own words: `{"t":"answer","n":7,"res":…}`, `res` as the core said it. */
const ANSWER = /^\{"t":"answer","n":(\d+),"res":/;

export class Connection {
  private line: Line | null = null;
  private dialled = 0;
  private tries = 0;
  private now: LinkState = 'connecting';
  private epoch: string | null = null;
  /** The largest message the server hears, bytes: a longer one ends the line. */
  private largest = Number.POSITIVE_INFINITY;
  private last = 0;
  private readonly calls = new Map<number, Call>();
  private readonly spaces = new Map<string, SpaceAccess | null>();
  private readonly opening = new Map<
    string,
    { done: (a: SpaceAccess) => void; fail: (e: Error) => void }[]
  >();
  private readonly listeners = new Set<(e: ServerEvent) => void>();
  private stopWaiting: () => void = () => undefined;
  private stopPing: () => void = () => undefined;
  private pinged = false;
  private writes = 0;
  /** The account of this window as the server knows it; null — a guest. */
  me: string | null = null;

  constructor(
    private readonly carrier: Carrier,
    /** This window, and the link a guest came by. */
    private readonly hello: { client: string; link?: string },
    private readonly time: Clockwork = clockwork,
  ) {
    this.dial();
  }

  get state(): LinkState {
    return this.now;
  }

  /** Writes not yet known to be kept. */
  get unsaved(): number {
    return this.writes;
  }

  subscribe(fn: (e: ServerEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: ServerEvent): void {
    for (const fn of [...this.listeners]) fn(e);
  }

  private become(state: LinkState): void {
    if (this.now === state) return;
    this.now = state;
    this.emit({ type: 'state', state });
  }

  /** One's roles in `ws`; null — not open here. */
  access(ws: string): SpaceAccess | null {
    return this.spaces.get(ws) ?? null;
  }

  /** Whether `ws` is currently subscribed (including while offline or opening). */
  isOpen(ws: string): boolean {
    return this.spaces.has(ws);
  }

  /** From now on `ws` is told of; its roles back. A workspace not there for one fails, `closed`. */
  open(ws: string): Promise<SpaceAccess> {
    return new Promise((done, fail) => {
      if (this.now === 'signed-out' || this.now === 'closed') {
        fail(this.ended());
        return;
      }
      if (!this.spaces.has(ws)) this.spaces.set(ws, null);
      const waiting = this.opening.get(ws);
      if (waiting) waiting.push({ done, fail });
      else {
        this.opening.set(ws, [{ done, fail }]);
        if (this.now === 'online') this.say({ t: 'open', ws });
      }
    });
  }

  leave(ws: string): void {
    this.spaces.delete(ws);
    const waiting = this.opening.get(ws);
    if (waiting) {
      this.opening.delete(ws);
      const e = new CoreError('left the workspace before it opened', false, 'closed');
      for (const w of waiting) w.fail(e);
    }
    if (this.now === 'online') this.say({ t: 'leave', ws });
  }

  /** A call of the core of `ws`, JSON both ways. */
  call(ws: string, request: string): Promise<string> {
    return new Promise((done, fail) => {
      if (this.now === 'signed-out' || this.now === 'closed') {
        fail(this.ended());
        return;
      }
      const name = (JSON.parse(request) as { call: string }).call;
      const call: Call = { n: ++this.last, ws, request, name, sent: false, done, fail };
      this.calls.set(call.n, call);
      this.count();
      if (this.now === 'online') this.send(call);
    });
  }

  /** Dials at once, when a wait is on: the network is back, the window is seen again. */
  hurry(): void {
    if (this.now !== 'offline' || this.line) return;
    this.stopWaiting();
    this.tries = 0;
    this.dial();
  }

  close(): void {
    if (this.now === 'closed') return;
    this.end('closed');
  }

  // ---

  private ended(): CoreError {
    return new CoreError(
      this.now === 'signed-out' ? 'signed out of the server' : 'the connection is closed',
      false,
      this.now === 'signed-out' ? 'signed-out' : 'offline',
    );
  }

  private end(state: 'signed-out' | 'closed'): void {
    this.become(state);
    this.dialled++;
    this.stopWaiting();
    this.stopPing();
    this.line?.close();
    this.line = null;
    const e = this.ended();
    for (const c of [...this.calls.values()]) c.fail(e);
    this.calls.clear();
    for (const w of [...this.opening.values()].flat()) w.fail(e);
    this.opening.clear();
    this.count();
  }

  private say(message: object): void {
    this.line?.send(JSON.stringify(message));
  }

  private send(c: Call): void {
    // The request is JSON already: not read and written once more.
    const text = `{"t":"call","n":${c.n},"ws":${JSON.stringify(c.ws)},"req":${c.request}}`;
    if (over(text, this.largest)) {
      // The line would end on it, and on it again each time it is mended.
      this.calls.delete(c.n);
      this.count();
      c.fail(new CoreError(`a call over ${this.largest} bytes`, true, 'too-large'));
      return;
    }
    c.sent = true;
    this.line?.send(text);
  }

  private count(): void {
    let n = 0;
    for (const c of this.calls.values()) if (!READS.has(c.name)) n++;
    if (n === this.writes) return;
    this.writes = n;
    this.emit({ type: 'waiting', writes: n });
  }

  private dial(): void {
    const at = ++this.dialled;
    const mine = (f: () => void) => () => {
      if (at === this.dialled) f();
    };
    try {
      this.line = this.carrier.connect({
        open: mine(() => this.say({ t: 'hello', ...this.hello })),
        message: (text) => {
          if (at === this.dialled) this.hear(text);
        },
        close: mine(() => this.lost()),
      });
    } catch {
      this.lost();
    }
  }

  private lost(): void {
    this.dialled++;
    const dead = this.line;
    this.line = null;
    dead?.close();
    this.stopPing();
    this.become('offline');
    // Many windows of a restarted server do not come back in one moment.
    const wait = Math.min(LONGEST_WAIT, FIRST_WAIT * 2 ** this.tries++);
    this.stopWaiting = this.time.after(wait * (0.75 + Math.random() / 2), () => this.dial());
  }

  /**
   * A line that is dead without a word — a laptop woken, a network changed:
   * a ping not answered by the next one ends it. By the count of pings, not
   * by the clock: a page out of sight has its timers held back.
   */
  private beat(): void {
    this.stopPing = this.time.after(PING, () => {
      if (this.pinged) {
        this.lost();
        return;
      }
      this.pinged = true;
      this.say({ t: 'ping' });
      this.beat();
    });
  }

  private hear(text: string): void {
    this.pinged = false;
    const answer = ANSWER.exec(text);
    if (answer) {
      const n = Number(answer[1]);
      const call = this.calls.get(n);
      this.calls.delete(n);
      this.count();
      call?.done(text.slice(answer[0].length, -1));
      return;
    }
    const m = JSON.parse(text) as Record<string, unknown> & { t: string };
    const ws = m.ws as string;
    switch (m.t) {
      case 'welcome':
        this.largest = (m.max as number | undefined) ?? Number.POSITIVE_INFINITY;
        this.welcome(m.me as string | null, m.epoch as string);
        return;
      case 'refused':
        this.end('signed-out');
        return;
      case 'opened':
        this.opened(ws, m);
        return;
      case 'changed':
        this.emit({
          type: 'changed',
          ws,
          by: (m.by as string | undefined) ?? null,
          graph: m.graph === true,
          docs: (m.docs as string[] | undefined) ?? [],
        });
        return;
      case 'access':
        this.told(ws, m);
        return;
      case 'lists':
        this.emit({ type: 'lists' });
        return;
      case 'talk':
        this.emit({ type: 'talk', ws, canvas: m.canvas as string });
        return;
      case 'notices':
        this.emit({ type: 'notices' });
        return;
      default:
      // `pong`; a word of a newer server.
    }
  }

  private welcome(me: string | null, epoch: string): void {
    const again = this.epoch !== null;
    const restarted = again && this.epoch !== epoch;
    this.me = me;
    this.epoch = epoch;
    this.tries = 0;
    this.pinged = false;
    this.beat();
    for (const ws of this.spaces.keys()) this.say({ t: 'open', ws });
    for (const c of [...this.calls.values()]) {
      if (c.sent && restarted && !READS.has(c.name) && !TWICE.has(c.name)) {
        this.calls.delete(c.n);
        c.fail(new CoreError('the server restarted: the change may be lost', false, 'unsure'));
      } else this.send(c);
    }
    this.count();
    this.become('online');
    if (!again) return;
    // What others did meanwhile was not told.
    this.emit({ type: 'lists' });
    this.emit({ type: 'notices' });
    for (const ws of this.spaces.keys()) {
      this.emit({ type: 'changed', ws, by: null, graph: true, docs: null });
      this.emit({ type: 'talk', ws, canvas: null });
    }
  }

  private opened(ws: string, m: Record<string, unknown>): void {
    const waiting = this.opening.get(ws) ?? [];
    this.opening.delete(ws);
    if (!this.spaces.has(ws)) return;
    if (typeof m.error === 'string') {
      const known = this.spaces.get(ws);
      this.spaces.delete(ws);
      const e = new CoreError('the workspace is not there', true, m.error);
      for (const w of waiting) w.fail(e);
      // Open before, and closed to one while the line was down.
      if (known) this.emit({ type: 'access', ws, access: { role: null, boards: {} } });
      return;
    }
    const access = this.told(ws, m);
    for (const w of waiting) w.done(access);
  }

  private told(ws: string, m: Record<string, unknown>): SpaceAccess {
    const access: SpaceAccess = {
      role: (m.role as Role | null | undefined) ?? null,
      boards: (m.boards as Record<string, Role> | undefined) ?? {},
    };
    if (this.spaces.has(ws)) this.spaces.set(ws, access);
    this.emit({ type: 'access', ws, access });
    return access;
  }
}
