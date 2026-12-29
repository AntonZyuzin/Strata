import { describe, expect, it } from 'vitest';
import { type Clockwork, Connection, type ServerEvent } from './connection';
import type { Carrier, LineEvents } from './server-api';

/** A clock moved by hand. */
function clock() {
  let now = 0;
  let waits: { at: number; f: () => void }[] = [];
  const time: Clockwork = {
    now: () => now,
    after: (ms, f) => {
      const w = { at: now + ms, f };
      waits.push(w);
      return () => {
        waits = waits.filter((x) => x !== w);
      };
    },
  };
  const pass = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const next = waits.filter((w) => w.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      now = next.at;
      waits = waits.filter((w) => w !== next);
      next.f();
    }
    now = end;
  };
  return { time, pass };
}

/** The server's side: each line dialled, what it was sent, what it says. */
function server() {
  const lines: { on: LineEvents; sent: Record<string, unknown>[]; shut: boolean }[] = [];
  const carrier: Carrier = {
    request: () => Promise.reject(new Error('not asked')),
    connect(on) {
      const line = { on, sent: [] as Record<string, unknown>[], shut: false };
      lines.push(line);
      return {
        send: (text) => line.sent.push(JSON.parse(text) as Record<string, unknown>),
        close: () => {
          line.shut = true;
        },
      };
    },
  };
  const at = () => {
    const l = lines.at(-1);
    if (!l) throw new Error('nobody dialled');
    return l;
  };
  return {
    lines,
    carrier,
    /** The line now. */
    at,
    /** It opens, and the hello is answered. */
    welcome: (epoch = 'one', me: string | null = 'anna', max = 1000) => {
      at().on.open();
      at().on.message(JSON.stringify({ t: 'welcome', me, epoch, max }));
    },
    say: (m: object) => at().on.message(JSON.stringify(m)),
    answer: (n: number, res: string) => at().on.message(`{"t":"answer","n":${n},"res":${res}}`),
    calls: () =>
      at()
        .sent.filter((m) => m.t === 'call')
        .map((m) => [m.n, (m.req as { call: string }).call]),
  };
}

function start() {
  const s = server();
  const c = clock();
  const conn = new Connection(s.carrier, { client: 'window-1' }, c.time);
  const heard: ServerEvent[] = [];
  conn.subscribe((e) => heard.push(e));
  return { ...s, ...c, conn, heard };
}

const view = JSON.stringify({ call: 'view', net: 'n' });
const apply = JSON.stringify({ call: 'apply', ops: [], label: { key: 't' } });
const push = JSON.stringify({ call: 'pushDoc', doc: 'content/a', update: '' });

describe('the live connection (ADR-0018)', () => {
  it('says who it is, then what waited for it, and takes the answers by their numbers', async () => {
    const { conn, welcome, at, answer, say } = start();
    const opened = conn.open('ws1');
    const a = conn.call('ws1', view);
    const b = conn.call('ws1', apply);
    expect(at().sent).toEqual([]);
    welcome();
    expect(at().sent.map((m) => m.t)).toEqual(['hello', 'open', 'call', 'call']);
    expect(at().sent[0]).toEqual({ t: 'hello', client: 'window-1' });
    say({ t: 'opened', ws: 'ws1', role: 'editor', boards: { b1: 'owner' } });
    expect(await opened).toEqual({ role: 'editor', boards: { b1: 'owner' } });
    expect(conn.access('ws1')?.role).toBe('editor');
    // Out of order: each finds its own. The words of the core come as they are.
    answer(2, '{"type":"applied","history":{}}');
    answer(1, '{"type":"view","view":{"a":"}"}}');
    expect(await b).toBe('{"type":"applied","history":{}}');
    expect(await a).toBe('{"type":"view","view":{"a":"}"}}');
    expect(conn.state).toBe('online');
  });

  it('a break is mended by itself: what was not answered is asked again by its number', async () => {
    const { conn, welcome, at, answer, calls, lines, pass, heard } = start();
    welcome();
    const lost = conn.call('ws1', apply);
    expect(conn.unsaved).toBe(1);
    at().on.close();
    expect(conn.state).toBe('offline');
    // Asked while the line is down: it waits.
    const later = conn.call('ws1', view);
    expect(lines).toHaveLength(1);
    pass(1000);
    expect(lines).toHaveLength(2);
    welcome();
    expect(calls()).toEqual([
      [1, 'apply'],
      [2, 'view'],
    ]);
    answer(1, '{"type":"applied"}');
    answer(2, '{"type":"view"}');
    await Promise.all([lost, later]);
    expect(conn.unsaved).toBe(0);
    expect(heard.filter((e) => e.type === 'waiting').map((e) => e.writes)).toEqual([1, 0]);
  });

  it('what is over the server’s limit is refused here: sent, it would end the line each time', async () => {
    const { conn, welcome, answer, calls, lines } = start();
    const large = JSON.stringify({ call: 'pushDoc', doc: 'content/a', update: 'A'.repeat(1000) });
    // By its bytes: 600 letters of two each.
    const words = JSON.stringify({ call: 'apply', ops: [], label: { key: 'я'.repeat(600) } });
    const waited = conn.call('ws1', large);
    const next = conn.call('ws1', push);
    welcome();
    await expect(waited).rejects.toMatchObject({ code: 'too-large' });
    await expect(conn.call('ws1', words)).rejects.toMatchObject({ code: 'too-large' });
    expect(calls()).toEqual([[2, 'pushDoc']]);
    answer(2, '{}');
    await next;
    expect(conn.unsaved).toBe(0);
    expect(lines).toHaveLength(1);
  });

  it('after a restart of the server a write nobody answered fails, the rest is asked again', async () => {
    const { conn, welcome, at, answer, calls, pass } = start();
    welcome('one');
    const write = conn.call('ws1', apply);
    const text = conn.call('ws1', push);
    const read = conn.call('ws1', view);
    at().on.close();
    // Never sent: nothing to be unsure of.
    const fresh = conn.call('ws1', apply);
    pass(1000);
    welcome('two');
    await expect(write).rejects.toMatchObject({ code: 'unsure' });
    expect(calls()).toEqual([
      [2, 'pushDoc'],
      [3, 'view'],
      [4, 'apply'],
    ]);
    for (const n of [2, 3, 4]) answer(n, '{}');
    await Promise.all([text, read, fresh]);
  });

  it('back online, the open workspaces are opened again and read again', async () => {
    const { conn, welcome, at, say, pass, heard } = start();
    welcome();
    const first = conn.open('ws1');
    say({ t: 'opened', ws: 'ws1', role: 'editor', boards: {} });
    await first;
    at().on.close();
    pass(1000);
    heard.length = 0;
    welcome();
    expect(at().sent.map((m) => m.t)).toEqual(['hello', 'open']);
    expect(heard).toEqual([
      { type: 'state', state: 'online' },
      { type: 'lists' },
      { type: 'notices' },
      { type: 'changed', ws: 'ws1', by: null, graph: true, docs: null },
      { type: 'talk', ws: 'ws1', canvas: null },
    ]);
    // Taken out of it meanwhile: said as any change of access is.
    say({ t: 'opened', ws: 'ws1', error: 'closed' });
    expect(heard.at(-1)).toEqual({ type: 'access', ws: 'ws1', access: { role: null, boards: {} } });
    expect(conn.access('ws1')).toBeNull();
  });

  it('signed out, it stops: what waits fails, nothing is dialled', async () => {
    const { conn, at, say, pass, lines } = start();
    at().on.open();
    const call = conn.call('ws1', view);
    const open = conn.open('ws1');
    say({ t: 'refused', error: 'signed-out' });
    await expect(call).rejects.toMatchObject({ code: 'signed-out' });
    await expect(open).rejects.toMatchObject({ code: 'signed-out' });
    expect(conn.state).toBe('signed-out');
    pass(60_000);
    expect(lines).toHaveLength(1);
    await expect(conn.call('ws1', view)).rejects.toMatchObject({ code: 'signed-out' });
  });

  it('a line that went dead without a word is found by a ping nobody answers', () => {
    const { conn, welcome, at, say, pass, lines } = start();
    welcome();
    pass(20_000);
    expect(at().sent.at(-1)).toEqual({ t: 'ping' });
    say({ t: 'pong' });
    // Held back by the browser, the page's clock jumps: an answered ping is no reason to dial.
    pass(20_000);
    say({ t: 'pong' });
    expect(conn.state).toBe('online');
    expect(lines).toHaveLength(1);
    pass(40_000);
    expect(lines[0]?.shut).toBe(true);
    expect(conn.state).toBe('offline');
  });

  it('it waits longer after each failure, not over 15 s, and not at all when told to hurry', () => {
    const { conn, at, pass, lines } = start();
    const waits: number[] = [];
    for (let i = 0; i < 9; i++) {
      at().on.close();
      const n = lines.length;
      let ms = 0;
      while (lines.length === n) {
        pass(50);
        ms += 50;
      }
      waits.push(ms);
    }
    expect(waits[0]).toBeLessThanOrEqual(550);
    expect(Math.max(...waits)).toBeLessThanOrEqual(19_000);
    expect(waits.at(-1)).toBeGreaterThan(10_000);
    at().on.close();
    const n = lines.length;
    conn.hurry();
    expect(lines).toHaveLength(n + 1);
    // Already dialling: once is enough.
    conn.hurry();
    expect(lines).toHaveLength(n + 1);
  });

  it('a late word of a line given up is not heard', () => {
    const { conn, welcome, lines, pass, heard } = start();
    welcome();
    const old = lines[0];
    old?.on.close();
    pass(1000);
    welcome();
    heard.length = 0;
    old?.on.message(JSON.stringify({ t: 'lists' }));
    old?.on.close();
    expect(heard).toEqual([]);
    expect(conn.state).toBe('online');
  });

  it('closes the dead transport on drop and rejects pending open() on leave()', async () => {
    const { conn, welcome, at, say, lines, heard } = start();
    const pending = conn.open('ws1');
    expect(conn.isOpen('ws1')).toBe(true);
    conn.leave('ws1');
    expect(conn.isOpen('ws1')).toBe(false);
    await expect(pending).rejects.toMatchObject({ code: 'closed' });

    welcome();
    heard.length = 0;
    // A late `opened` for a workspace already left must not emit access.
    say({ t: 'opened', ws: 'ws1', role: 'editor', boards: {} });
    expect(heard).toEqual([]);
    expect(conn.access('ws1')).toBeNull();

    // When a line drops via remote close, `lost()` still calls close() to release native state.
    at().on.close();
    expect(lines[0]?.shut).toBe(true);
  });
});
