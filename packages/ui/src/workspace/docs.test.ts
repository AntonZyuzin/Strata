import { type Core, CoreError } from '@strata/backend';
import { LoroDoc, VersionVector } from 'loro-crdt';
import { describe, expect, it, vi } from 'vitest';
import { CoreDocs } from './docs';

function fakeCore() {
  const pushed: string[] = [];
  const core = {
    openDoc: async () => new LoroDoc().export({ mode: 'snapshot' }),
    pushDoc: vi.fn(async (doc: string) => {
      pushed.push(doc);
      return false;
    }),
  };
  return { core: core as unknown as Core, pushed };
}

describe('content documents to the core (10 §2.4)', () => {
  it('a flush sends only the documents changed here, once', async () => {
    const { core, pushed } = fakeCore();
    const docs = new CoreDocs(
      core,
      () => undefined,
      (e) => {
        throw e;
      },
    );
    const a = await docs.doc('a');
    await docs.doc('b');
    // Opened and read only: nothing to send, so a node undone since is never asked for.
    await docs.flush();
    expect(pushed).toEqual([]);
    a.getText('text').insert(0, 'Свет');
    a.commit();
    await Promise.resolve();
    await docs.flush();
    expect(pushed).toEqual(['content/a']);
    await docs.flush();
    expect(pushed).toEqual(['content/a']);
    docs.destroy();
  });

  it('a document of a node gone for good is neither sent nor asked for (10 §10.4)', async () => {
    const { core, pushed } = fakeCore();
    const pulled: string[] = [];
    Object.assign(core, {
      // An edit list too old to name its documents: every open one is asked.
      edited: async () => ({ seq: 1, docs: null }),
      pullDoc: async (doc: string) => {
        pulled.push(doc);
        return new Uint8Array();
      },
    });
    const docs = new CoreDocs(
      core,
      () => undefined,
      (e) => {
        throw e;
      },
    );
    const gone = await docs.doc('gone');
    await docs.doc('kept');
    gone.getText('text').insert(0, 'Черновик');
    gone.commit();
    // Its edit waits for its batch, as typed text does.
    await Promise.resolve();
    docs.forget(['gone', 'never-open']);
    await docs.flush();
    await docs.follow();
    expect(pushed).toEqual([]);
    expect(pulled).toEqual(['content/kept']);
    docs.destroy();
  });
  it('lets go of what is typed as the role is lowered, tells of it once and reads it anew (05 §16)', async () => {
    const there = new LoroDoc();
    there.getText('text').insert(0, 'Общее');
    there.commit();
    let role = true;
    let room = true;
    const core = {
      openDoc: async () => there.export({ mode: 'snapshot' }),
      pushDoc: async (_: string, update: Uint8Array) => {
        if (!role) throw new CoreError('the role is not enough', true, 'forbidden');
        if (!room) throw new CoreError('over 32 MB', true, 'too-large');
        there.import(update);
        return false;
      },
    } as unknown as Core;
    const errors: unknown[] = [];
    const lost: string[] = [];
    const docs = new CoreDocs(
      core,
      () => undefined,
      (e) => errors.push(e),
      (id, mine, why) => lost.push(`${id}, ${why}: ${mine.getText('text').toString()}`),
    );
    const mine = await docs.doc('n');
    const type = async (text: string) => {
      mine.getText('text').insert(mine.getText('text').length, text);
      mine.commit();
      await Promise.resolve();
    };
    role = false;
    // Two batches on their way: one word of it.
    await type(' и моё');
    const first = docs.flush();
    await type(', и ещё');
    await Promise.all([first, docs.flush()]);
    expect(lost).toEqual(['n, forbidden: Общее и моё, и ещё']);
    expect(errors).toEqual([]);
    // A role given back: what is typed from here on stands on what the server has.
    role = true;
    const again = await docs.doc('n');
    expect(again.getText('text').toString()).toBe('Общее');
    again.getText('text').insert(0, 'Наше ');
    again.commit();
    await Promise.resolve();
    await docs.flush();
    expect(there.getText('text').toString()).toBe('Наше Общее');
    // The same with more than the server takes at once.
    room = false;
    again.getText('text').insert(0, 'Огромное ');
    again.commit();
    await Promise.resolve();
    await docs.flush();
    expect(lost.slice(1)).toEqual(['n, too-large: Огромное Наше Общее']);
    expect((await docs.doc('n')).getText('text').toString()).toBe('Наше Общее');
    docs.destroy();
  });

  it('lets go of a document the core refuses, its node in the trash, and reads the others (06 §2.2)', async () => {
    const there = new LoroDoc();
    there.getText('text').insert(0, 'Новое');
    there.commit();
    const pulled: string[] = [];
    const core = {
      openDoc: async () => new LoroDoc().export({ mode: 'snapshot' }),
      pushDoc: async () => false,
      // An edit list too old to name its documents: every open one is asked.
      edited: async () => ({ seq: 1, docs: null }),
      pullDoc: async (doc: string, since: Uint8Array) => {
        pulled.push(doc);
        if (doc === 'content/gone') {
          throw new CoreError('node gone does not exist or is in the trash', true);
        }
        return there.export({ mode: 'update', from: VersionVector.decode(since) });
      },
    } as unknown as Core;
    const errors: unknown[] = [];
    const docs = new CoreDocs(
      core,
      () => undefined,
      (e) => errors.push(e),
    );
    await docs.doc('gone');
    const kept = await docs.doc('kept');
    await docs.follow();
    expect(errors).toEqual([]);
    expect(kept.getText('text').toString()).toBe('Новое');
    // Let go: never asked for again.
    await docs.follow();
    expect(pulled.filter((d) => d === 'content/gone')).toEqual(['content/gone']);
    docs.destroy();
  });
});

describe("the core's own edits into open documents (15 §3.4, 13 §6.5)", () => {
  it('reads what the core edited into the open documents only, and does not send it back', async () => {
    // The core's side of note «a»: the text a rename rewrote.
    const there = new LoroDoc();
    there.getText('text').insert(0, '[[Миссия]]');
    there.commit();
    const pulled: string[] = [];
    const pushed: string[] = [];
    const core = {
      openDoc: async () => new LoroDoc().export({ mode: 'snapshot' }),
      pushDoc: async (doc: string) => {
        pushed.push(doc);
        return false;
      },
      edited: async (since: number) =>
        since < 1 ? { seq: 1, docs: ['content/a', 'content/z'] } : { seq: 1, docs: [] },
      pullDoc: async (doc: string, since: Uint8Array) => {
        pulled.push(doc);
        return there.export({ mode: 'update', from: VersionVector.decode(since) });
      },
    } as unknown as Core;
    const docs = new CoreDocs(
      core,
      () => undefined,
      (e) => {
        throw e;
      },
    );
    const a = await docs.doc('a');
    await docs.follow();
    expect(a.getText('text').toString()).toBe('[[Миссия]]');
    expect(pulled).toEqual(['content/a']);
    await docs.flush();
    expect(pushed).toEqual([]);
    // Asked again with the number it saw: nothing to read.
    await docs.follow();
    expect(pulled).toEqual(['content/a']);
    docs.destroy();
  });

  it('keeps unsent local ops after a transient push error so Loro does not drop causal history', async () => {
    // N6: a transient push error (not forbidden/too-large) must not advance `sent`.
    const there = new LoroDoc();
    let fail = true;
    const core = {
      openDoc: async () => there.export({ mode: 'snapshot' }),
      pushDoc: async (_: string, update: Uint8Array) => {
        if (fail) throw new CoreError('temporary server failure', false, 'failed');
        there.import(update);
        return false;
      },
    } as unknown as Core;
    const errors: unknown[] = [];
    const docs = new CoreDocs(
      core,
      () => undefined,
      (e) => errors.push(e),
    );
    const mine = await docs.doc('n');
    mine.getText('text').insert(0, 'Привет');
    mine.commit();
    await Promise.resolve();
    await docs.flush();
    expect(errors).toHaveLength(1);
    expect(there.getText('text').toString()).toBe('');

    // Once the transient failure clears, the next edit delivers both batches intact.
    fail = false;
    mine.getText('text').insert(6, ' мир');
    mine.commit();
    await Promise.resolve();
    await docs.flush();
    expect(there.getText('text').toString()).toBe('Привет мир');
    docs.destroy();
  });

  it('does not re-upload remote peer payloads pulled during a local debounce window', async () => {
    // N7: pulling a large remote edit while `dirty === true` advances remote peers in `sent`.
    const there = new LoroDoc();
    there.setPeerId(10n);
    const pushedSizes: number[] = [];
    const core = {
      openDoc: async () => there.export({ mode: 'snapshot' }),
      pushDoc: async (_: string, update: Uint8Array) => {
        pushedSizes.push(update.length);
        there.import(update);
        return false;
      },
      pullDoc: async (_: string, since: Uint8Array) =>
        there.export({ mode: 'update', from: VersionVector.decode(since) }),
    } as unknown as Core;
    const docs = new CoreDocs(
      core,
      () => undefined,
      (e) => {
        throw e;
      },
    );
    const mine = await docs.doc('b');
    mine.setPeerId(20n);
    // Local user types a tiny edit (dirty = true, waiting on 200ms debounce timer).
    mine.getText('text').insert(0, 'ok');
    mine.commit();
    await Promise.resolve();
    // Meanwhile a collaborator writes a 64 KiB payload on the server and we pull it.
    there.getMap('files').set('big', 'x'.repeat(64 * 1024));
    there.commit();
    await docs.pull(['content/b']);
    // Now flush the local edit: the uploaded delta must contain only the tiny local op.
    await docs.flush();
    expect(pushedSizes).toHaveLength(1);
    expect(pushedSizes[0]).toBeLessThan(1024);
    expect(there.getText('text').toString()).toBe('ok');
    docs.destroy();
  });
});
