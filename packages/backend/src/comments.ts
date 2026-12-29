import type { Connection } from './connection';
import { CoreError } from './core';

/**
 * Comments on a board of a server (05 §15, 06 §20, ADR-0019): asked over the
 * same line as the core's calls, read again whenever the server says the
 * talk has changed. Nothing is said without a connection: what one typed
 * stays with the window, which tells so.
 */

/** Where a thread stands: a point of the board, or a region from it; on an item — the way from its corner. */
export interface Spot {
  x: number;
  y: number;
  w?: number;
  h?: number;
  item?: string;
  dx?: number;
  dy?: number;
}

export interface Reaction {
  sign: string;
  /** Account ids, the first to give it first. */
  people: readonly string[];
}

export interface Comment {
  id: string;
  author: string;
  ts: number;
  /** Plain text; a person is named as `<@id>`. */
  text: string;
  editedAt: number | null;
  reactions: readonly Reaction[];
}

export interface Thread {
  id: string;
  at: Spot;
  ts: number;
  unread: boolean;
  resolved: { ts: number; by: string } | null;
  comments: readonly Comment[];
}

/** One the talk names, or may name. */
export interface Talker {
  id: string;
  name: string;
  login: string;
  /** They see the board: may be mentioned. */
  sees: boolean;
}

export interface TalkState {
  /** Read once at least. */
  ready: boolean;
  threads: readonly Thread[];
  people: ReadonlyMap<string, Talker>;
}

/** What one is told of (06 §20.5). */
export interface Notice {
  space: string;
  board: string;
  /** The board's name. */
  name: string;
  thread: string;
  comment: string;
  /** Named in it; else an answer in a thread of theirs. */
  named: boolean;
  author: string;
  authorName: string;
  ts: number;
  text: string;
  seen: boolean;
}

/** An answer to a call about the talk; a refusal is thrown. */
function answered(text: string): unknown {
  const v = JSON.parse(text) as {
    type: string;
    message?: string;
    invalid?: boolean;
    code?: string;
  };
  if (v.type === 'error') throw new CoreError(v.message ?? '', v.invalid === true, v.code);
  return v;
}

/** How many comments one sees on a board: what a copy of it leaves behind (05 §17, 06 §21.2). */
export async function countComments(
  line: Pick<Connection, 'call'>,
  ws: string,
  canvas: string,
): Promise<number> {
  const said = answered(await line.call(ws, JSON.stringify({ call: 'threads', canvas })));
  const { threads } = said as { threads: Thread[] };
  return threads.reduce((n, th) => n + th.comments.length, 0);
}

/** The talk of one board while its window is open. */
export class Talk {
  private now: TalkState = { ready: false, threads: [], people: new Map() };
  private readonly listeners = new Set<() => void>();
  private readonly off: () => void;
  private reading: Promise<void> | null = null;
  private again = false;
  private closed = false;

  constructor(
    private readonly line: Pick<Connection, 'state' | 'call' | 'subscribe'>,
    private readonly ws: string,
    readonly canvas: string,
  ) {
    this.off = line.subscribe((e) => {
      if (e.type === 'talk' && e.ws === ws && (e.canvas === null || e.canvas === canvas)) {
        void this.read();
      }
    });
    void this.read();
  }

  get state(): TalkState {
    return this.now;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  close(): void {
    this.closed = true;
    this.off();
    this.listeners.clear();
  }

  /** Reads it all; asked while it reads — once more after. Closed to one, it is empty. */
  read(): Promise<void> {
    if (this.reading) {
      this.again = true;
      return this.reading;
    }
    this.reading = this.ask({ call: 'threads', canvas: this.canvas })
      .then(
        (v) => {
          const { threads, people } = v as { threads: Thread[]; people: Talker[] };
          this.become({ ready: true, threads, people: new Map(people.map((p) => [p.id, p])) });
        },
        // If access was revoked or the board is gone, drop stale cached threads.
        (e: unknown) => {
          if (e instanceof CoreError && (e.code === 'closed' || e.code === 'gone')) {
            this.become({ ready: true, threads: [], people: new Map() });
          }
        },
      )
      .finally(() => {
        this.reading = null;
        if (!this.again || this.closed) return;
        this.again = false;
        void this.read();
      });
    return this.reading;
  }

  start(at: Spot, text: string): Promise<Thread | null> {
    return this.say({ call: 'startThread', canvas: this.canvas, at, text });
  }

  reply(thread: string, text: string): Promise<Thread | null> {
    return this.say({ call: 'reply', thread, text });
  }

  edit(comment: string, text: string): Promise<Thread | null> {
    return this.say({ call: 'editComment', comment, text });
  }

  /** The first comment goes with the whole thread. */
  remove(comment: string): Promise<Thread | null> {
    return this.say({ call: 'deleteComment', comment });
  }

  move(thread: string, at: Spot): Promise<Thread | null> {
    // Where it was let go of at once, whatever the way to the server takes.
    const was = this.now;
    this.become({
      ...was,
      threads: was.threads.map((t) => (t.id === thread ? { ...t, at } : t)),
    });
    return this.say({ call: 'moveThread', thread, at }).catch((e: unknown) => {
      void this.read();
      throw e;
    });
  }

  resolve(thread: string, on: boolean): Promise<Thread | null> {
    return this.say({ call: 'resolveThread', thread, on });
  }

  react(comment: string, sign: string, on: boolean): Promise<Thread | null> {
    return this.say({ call: 'react', comment, sign, on });
  }

  /** Read by oneself, or not; without a thread — all of the board. */
  async mark(thread: string | null, on: boolean): Promise<void> {
    await this.ask({ call: 'readThreads', canvas: this.canvas, thread, on });
    // One's own words are never new to one: the server counts the others'.
    if (!on) return this.read();
    this.become({
      ...this.now,
      threads: this.now.threads.map((t) =>
        (thread === null || t.id === thread) && t.unread ? { ...t, unread: false } : t,
      ),
    });
  }

  // ---

  private become(state: TalkState): void {
    if (this.closed) return;
    this.now = state;
    for (const fn of [...this.listeners]) fn();
  }

  /** A step of one's own: its thread as the server has it now; null — gone. */
  private async say(request: object): Promise<Thread | null> {
    const v = (await this.ask(request)) as { type: string; thread: Thread | string | null };
    const threads = this.now.threads;
    if (v.type === 'threadGone' || v.thread === null || typeof v.thread === 'string') {
      const gone = typeof v.thread === 'string' ? v.thread : '';
      this.become({ ...this.now, threads: threads.filter((t) => t.id !== gone) });
      return null;
    }
    const now = v.thread;
    this.become({
      ...this.now,
      threads: threads.some((t) => t.id === now.id)
        ? threads.map((t) => (t.id === now.id ? now : t))
        : [...threads, now],
    });
    return now;
  }

  private async ask(request: object): Promise<unknown> {
    const reads = (request as { call: string }).call === 'threads';
    // Said later, by itself, it would surprise: the one who wrote it says when.
    if (!reads && this.line.state !== 'online') {
      throw new CoreError('no connection to the server', false, 'offline');
    }
    return answered(await this.line.call(this.ws, JSON.stringify(request)));
  }
}
