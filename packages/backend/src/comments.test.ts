import { describe, expect, it } from 'vitest';
import { Talk, type Thread } from './comments';
import type { LinkState, ServerEvent } from './connection';

const thread = (id: string, text: string, unread = false): Thread => ({
  id,
  at: { x: 1, y: 2 },
  ts: 1,
  unread,
  resolved: null,
  comments: [{ id: `${id}-1`, author: 'anna', ts: 1, text, editedAt: null, reactions: [] }],
});

/** A line whose answers are given by hand. */
function line(state: LinkState = 'online') {
  const asked: { req: Record<string, unknown>; done: (v: object) => void }[] = [];
  let heard: (e: ServerEvent) => void = () => undefined;
  const on = {
    state,
    call: (_ws: string, request: string) =>
      new Promise<string>((done) => {
        asked.push({
          req: JSON.parse(request) as Record<string, unknown>,
          done: (v) => done(JSON.stringify(v)),
        });
      }),
    subscribe: (fn: (e: ServerEvent) => void) => {
      heard = fn;
      return () => {
        heard = () => undefined;
      };
    },
  };
  return {
    on,
    asked,
    names: () => asked.map((a) => a.req.call),
    say: (e: ServerEvent) => heard(e),
    /** Answers the last asked and lets the answer in. */
    answer: async (v: object) => {
      asked.at(-1)?.done(v);
      await new Promise((r) => setTimeout(r));
    },
  };
}

const told = (threads: Thread[]) => ({
  type: 'threads',
  threads,
  people: [{ id: 'anna', name: 'Анна', login: 'anna', sees: true }],
});

describe('the talk on a board (05 §15)', () => {
  it('reads again when the server says so, once for many words said at once', async () => {
    const l = line();
    const talk = new Talk(l.on, 'w', 'b');
    await l.answer(told([thread('t', 'Привет')]));
    expect(talk.state.threads.map((t) => t.id)).toEqual(['t']);
    expect(talk.state.people.get('anna')?.name).toBe('Анна');
    l.say({ type: 'talk', ws: 'w', canvas: 'other' });
    l.say({ type: 'talk', ws: 'x', canvas: 'b' });
    expect(l.asked).toHaveLength(1);
    for (let i = 0; i < 3; i++) l.say({ type: 'talk', ws: 'w', canvas: 'b' });
    expect(l.asked).toHaveLength(2);
    // What was said while it read is read after.
    await l.answer(told([thread('t', 'Привет')]));
    expect(l.asked).toHaveLength(3);
    await l.answer(told([]));
    expect(talk.state.threads).toEqual([]);
    expect(l.asked).toHaveLength(3);
    talk.close();
    l.say({ type: 'talk', ws: 'w', canvas: null });
    expect(l.asked).toHaveLength(3);
  });

  it('takes its own steps as the server answers them', async () => {
    const l = line();
    const talk = new Talk(l.on, 'w', 'b');
    await l.answer(told([]));
    const started = talk.start({ x: 5, y: 6 }, 'Кто?');
    await l.answer({ type: 'thread', thread: thread('t', 'Кто?') });
    expect((await started)?.id).toBe('t');
    expect(talk.state.threads).toHaveLength(1);
    // Moved, it stands there before the answer.
    void talk.move('t', { x: 50, y: 60 });
    expect(talk.state.threads[0]?.at).toEqual({ x: 50, y: 60 });
    await l.answer({ type: 'thread', thread: { ...thread('t', 'Кто?'), at: { x: 50, y: 60 } } });
    const gone = talk.remove('t-1');
    await l.answer({ type: 'threadGone', thread: 't' });
    expect(await gone).toBeNull();
    expect(talk.state.threads).toEqual([]);
  });

  it('marks a thread read by itself, and asks what is unread', async () => {
    const l = line();
    const talk = new Talk(l.on, 'w', 'b');
    await l.answer(told([thread('t', 'а', true), thread('u', 'б', true)]));
    const read = talk.mark('t', true);
    await l.answer({ type: 'done' });
    await read;
    expect(talk.state.threads.map((t) => t.unread)).toEqual([false, true]);
    void talk.mark('t', false);
    await l.answer({ type: 'done' });
    expect(l.names().at(-1)).toBe('threads');
  });

  it('says nothing without a connection, and passes a refusal on', async () => {
    const l = line('offline');
    const talk = new Talk(l.on, 'w', 'b');
    await expect(talk.reply('t', 'да')).rejects.toMatchObject({ code: 'offline' });
    // It waits to read; nothing else was asked.
    expect(l.names()).toEqual(['threads']);
    l.on.state = 'online';
    const refused = expect(talk.reply('t', 'да')).rejects.toMatchObject({ code: 'forbidden' });
    await l.answer({ type: 'error', message: 'no', invalid: true, code: 'forbidden' });
    await refused;
  });

  it('clears cached threads when access to the board is revoked', async () => {
    const l = line();
    const talk = new Talk(l.on, 'w', 'b');
    await l.answer(told([thread('t', 'Секрет')]));
    expect(talk.state.threads).toHaveLength(1);
    l.say({ type: 'talk', ws: 'w', canvas: 'b' });
    await l.answer({ type: 'error', message: 'closed', invalid: true, code: 'closed' });
    expect(talk.state.threads).toEqual([]);
    expect(talk.state.people.size).toBe(0);
  });
});
