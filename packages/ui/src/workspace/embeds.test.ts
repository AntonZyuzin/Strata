import type { LinkTargets, TreeItem } from '@strata/backend';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assetName,
  freeName,
  NoteResolver,
  nameKey,
  pastedName,
  type ResolverDeps,
} from './embeds';

const NOW = new Date(2026, 11, 1, 9, 5, 7);
const STAMP = '20261201090507';
const rect = {} as DOMRect;

const flush = () => new Promise((r) => setTimeout(r, 0));

function asset(over: Partial<TreeItem> = {}): TreeItem {
  return {
    id: 'a1',
    kind: 'asset',
    name: 'image.png',
    asset: 'sha-abc',
    mime: 'image/png',
    ...over,
  } as unknown as TreeItem;
}

function makeDeps(over: Partial<ResolverDeps> = {}): ResolverDeps {
  const base: ResolverDeps = {
    note: 'note.md',
    linkTargets: vi.fn(async () => ({
      chosen: undefined,
      targets: [] as { id: string }[],
    })) as unknown as ResolverDeps['linkTargets'],
    item: vi.fn(() => undefined) as unknown as ResolverDeps['item'],
    urlOf: vi.fn(async () => 'blob:u') as unknown as ResolverDeps['urlOf'],
    open: vi.fn() as unknown as ResolverDeps['open'],
    files: vi.fn(async () => ['x.md']) as unknown as ResolverDeps['files'],
    ...over,
  };
  return base;
}

function deferred(): {
  promise: Promise<LinkTargets>;
  resolve: (v: LinkTargets) => void;
  reject: (e: unknown) => void;
} {
  let resolve!: (v: LinkTargets) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<LinkTargets>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const answer = (id: string, chosen?: string): LinkTargets => ({
  targets: [{ id, path: id }],
  ...(chosen === undefined ? {} : { chosen }),
});

afterEach(() => {
  vi.useRealTimers();
});

describe('pastedName', () => {
  it('names known picture types', () => {
    expect(pastedName(NOW, 'image/png')).toBe(`Pasted image ${STAMP}.png`);
    expect(pastedName(NOW, 'image/jpeg')).toBe(`Pasted image ${STAMP}.jpg`);
    expect(pastedName(NOW, 'image/gif')).toBe(`Pasted image ${STAMP}.gif`);
    expect(pastedName(NOW, 'image/svg+xml')).toBe(`Pasted image ${STAMP}.svg`);
  });

  it('falls back to png for an unknown image', () => {
    expect(pastedName(NOW, 'image/bmp')).toBe(`Pasted image ${STAMP}.png`);
  });

  it('names anything else a pasted file', () => {
    expect(pastedName(NOW, 'application/zip')).toBe(`Pasted file ${STAMP}`);
    expect(pastedName(NOW, 'application/pdf')).toBe(`Pasted file ${STAMP}.pdf`);
    expect(pastedName(NOW, 'text/plain')).toBe(`Pasted file ${STAMP}`);
  });
});

describe('assetName', () => {
  it('replaces a clipboard picture name when pasted', () => {
    const f = new File([], 'image.png', { type: 'image/png' });
    expect(assetName(f, 'paste', NOW)).toBe(`Pasted image ${STAMP}.png`);
  });

  it('keeps the file name when dropped', () => {
    const f = new File([], 'image.png', { type: 'image/png' });
    expect(assetName(f, 'drop', NOW)).toBe('image.png');
  });

  it('keeps a real pasted name', () => {
    const f = new File([], 'Скетч.png', { type: 'image/png' });
    expect(assetName(f, 'paste', NOW)).toBe('Скетч.png');
  });

  it('makes a link-safe name', () => {
    const f = new File([], 'a#b|c.png', { type: 'image/png' });
    expect(assetName(f, 'drop', NOW)).toBe('a b c.png');
    expect(assetName(new File([], '[[x]].md', { type: '' }), 'drop', NOW)).toBe('x .md');
  });

  it('falls back to a pasted name for an unusable name', () => {
    expect(assetName(new File([], '', { type: 'application/zip' }), 'paste', NOW)).toBe(
      `Pasted file ${STAMP}`,
    );
    expect(assetName(new File([], '  ', { type: '' }), 'drop', NOW)).toBe(`Pasted file ${STAMP}`);
  });
});

describe('freeName', () => {
  const takenOf = (taken: string[]) => (key: string) => taken.includes(key);

  it('gives the name back when free', () => {
    expect(freeName('Скетч.png', takenOf(['other.md']))).toBe('Скетч.png');
    expect(freeName('README', takenOf([]))).toBe('README');
  });

  it('numbers the next free name', () => {
    expect(freeName('Скетч.png', takenOf([nameKey('скетч.png')]))).toBe('Скетч (2).png');
    expect(freeName('Скетч.png', takenOf([nameKey('скетч.png'), nameKey('Скетч (2).png')]))).toBe(
      'Скетч (3).png',
    );
    expect(freeName('README', takenOf([nameKey('readme')]))).toBe('README (2)');
  });

  it('collides NFD with NFC', () => {
    const nfd = 'Скетч.png'.normalize('NFD');
    expect(nameKey(nfd)).toBe(nameKey('Скетч.png'));
    const free = freeName(nfd, takenOf([nameKey('Скетч.png')]));
    expect(free).not.toBe(nfd);
    expect(free.normalize('NFC')).toBe('Скетч (2).png');
  });
});

describe('NoteResolver', () => {
  it('asks once, then answers from the cache', async () => {
    const deps = makeDeps({
      linkTargets: vi.fn(async () => ({
        targets: [{ id: 'a1', path: 'a1' }],
      })),
      item: vi.fn((id: string) =>
        id === 'a1' ? asset() : undefined,
      ) as unknown as ResolverDeps['item'],
    });
    const r = new NoteResolver(deps);
    const sub = vi.fn();
    r.subscribe(sub);

    expect(r.target('x.png')).toBeUndefined();
    expect(deps.linkTargets).toHaveBeenCalledTimes(1);
    expect(deps.linkTargets).toHaveBeenCalledWith('note.md', 'x.png');
    expect(sub).not.toHaveBeenCalled();

    await flush();
    expect(sub).toHaveBeenCalledTimes(1);
    expect(r.target('x.png')).toEqual({
      id: 'a1',
      kind: 'asset',
      name: 'image.png',
      type: 'image',
      file: 'sha-abc',
    });
    expect(r.target('x.png')).toBeTruthy();
    expect(deps.linkTargets).toHaveBeenCalledTimes(1);
  });

  it('prefers chosen over the first target', async () => {
    const deps = makeDeps({
      linkTargets: vi.fn(async () => ({
        chosen: 'b',
        targets: [
          { id: 'a', path: 'a' },
          { id: 'b', path: 'b' },
        ],
      })),
      item: vi.fn((id: string) =>
        id === 'b' ? asset({ id: 'b', name: 'b.png' }) : asset({ id: 'a' }),
      ) as unknown as ResolverDeps['item'],
    });
    const r = new NoteResolver(deps);
    r.target('x.png');
    await flush();
    expect(r.target('x.png')).toMatchObject({ id: 'b', name: 'b.png' });
  });

  it('answers null when there are no targets', async () => {
    const deps = makeDeps();
    const item = deps.item as unknown as ReturnType<typeof vi.fn>;
    const r = new NoteResolver(deps);
    r.target('x.png');
    await flush();
    expect(r.target('x.png')).toBeNull();
    expect(item).not.toHaveBeenCalled();
  });

  it('answers null on a rejection', async () => {
    const deps = makeDeps({
      linkTargets: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    const r = new NoteResolver(deps);
    const sub = vi.fn();
    r.subscribe(sub);
    r.target('x.png');
    await flush();
    expect(r.target('x.png')).toBeNull();
    expect(sub).toHaveBeenCalledTimes(1);
  });

  it('drops a late answer after reset', async () => {
    const d = deferred();
    const deps = makeDeps({
      // The ask after the reset gets an answer of its own that never comes.
      linkTargets: vi
        .fn<ResolverDeps['linkTargets']>()
        .mockReturnValueOnce(d.promise)
        .mockReturnValue(new Promise(() => {})),
      item: vi.fn(() => asset()) as unknown as ResolverDeps['item'],
    });
    const r = new NoteResolver(deps);
    const sub = vi.fn();
    r.subscribe(sub);

    expect(r.target('x.png')).toBeUndefined();
    r.reset();
    await flush();
    expect(sub).toHaveBeenCalledTimes(1);
    expect(r.target('x.png')).toBeUndefined();
    expect(deps.linkTargets).toHaveBeenCalledTimes(2);

    d.resolve(answer('a1'));
    await flush();
    expect(r.target('x.png')).toBeUndefined();
  });

  it('gives the file url of the node', async () => {
    const deps = makeDeps({
      linkTargets: vi.fn(async () => answer('a1', 'a1')),
      item: vi.fn(() => asset()) as unknown as ResolverDeps['item'],
    });
    const r = new NoteResolver(deps);
    r.target('x.png');
    await flush();
    await expect(r.url('x.png')).resolves.toBe('blob:u');
    expect(deps.urlOf).toHaveBeenCalledWith('sha-abc', 'image/png');
  });

  it('rejects the url of a ghost', async () => {
    const r = new NoteResolver(makeDeps());
    r.target('x.png');
    await flush();
    await expect(r.url('x.png')).rejects.toThrow(/no file/);
  });

  it('opens the node', async () => {
    const deps = makeDeps({
      linkTargets: vi.fn(async () => answer('a1')),
      item: vi.fn(() => asset()) as unknown as ResolverDeps['item'],
    });
    const r = new NoteResolver(deps);
    r.open('x.png', rect);
    expect(deps.open).not.toHaveBeenCalled();
    r.target('x.png');
    await flush();
    r.open('x.png', rect);
    expect(deps.open).toHaveBeenCalledTimes(1);
    expect(deps.open).toHaveBeenCalledWith('a1', rect);
  });

  it('notices once for two answers in one tick', async () => {
    const a = deferred();
    const b = deferred();
    let n = 0;
    const deps = makeDeps({
      linkTargets: vi.fn(() =>
        n++ === 0 ? a.promise : b.promise,
      ) as unknown as ResolverDeps['linkTargets'],
      item: vi.fn(() => asset()) as unknown as ResolverDeps['item'],
    });
    const r = new NoteResolver(deps);
    const sub = vi.fn();
    r.subscribe(sub);
    r.target('a.png');
    r.target('b.png');
    a.resolve(answer('a1'));
    b.resolve(answer('a1'));
    await flush();
    expect(sub).toHaveBeenCalledTimes(1);
  });

  it('resets ms after the last edit', async () => {
    const deps = makeDeps({
      linkTargets: vi.fn(async () => ({ chosen: 'a1', targets: [] })),
      item: vi.fn(() => asset()) as unknown as ResolverDeps['item'],
    });
    const r = new NoteResolver(deps);
    r.target('x.png');
    await flush();
    expect(r.target('x.png')).toBeTruthy();

    vi.useFakeTimers();
    r.edited(10);
    vi.advanceTimersByTime(5);
    r.edited(10);
    r.target('x.png');
    expect(deps.linkTargets).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10);
    // Asked again; the old answer stays until the new one comes.
    expect(r.target('x.png')).toBeTruthy();
    expect(deps.linkTargets).toHaveBeenCalledTimes(2);
  });

  it('keeps the old answer until a new one comes', async () => {
    const next = deferred();
    const deps = makeDeps({
      linkTargets: vi
        .fn<ResolverDeps['linkTargets']>()
        .mockResolvedValueOnce(answer('a1'))
        .mockReturnValueOnce(next.promise),
      item: vi.fn((id: string) => asset({ id })) as unknown as ResolverDeps['item'],
    });
    const r = new NoteResolver(deps);
    r.target('x.png');
    await flush();
    r.reset();
    // A picture does not blink while its link is asked again.
    expect(r.target('x.png')).toMatchObject({ id: 'a1' });
    next.resolve(answer('a2'));
    await flush();
    expect(r.target('x.png')).toMatchObject({ id: 'a2' });
  });

  it('does not notice an answer that did not change', async () => {
    const deps = makeDeps({
      linkTargets: vi.fn(async () => answer('a1')),
      item: vi.fn(() => asset()) as unknown as ResolverDeps['item'],
    });
    const r = new NoteResolver(deps);
    r.target('x.png');
    await flush();
    r.reset();
    await flush();
    const sub = vi.fn();
    r.subscribe(sub);
    r.target('x.png');
    await flush();
    expect(deps.linkTargets).toHaveBeenCalledTimes(2);
    expect(sub).not.toHaveBeenCalled();
  });

  it('stops after dispose', async () => {
    const deps = makeDeps({
      linkTargets: vi.fn(async () => ({ chosen: 'a1', targets: [] })),
      item: vi.fn(() => asset()) as unknown as ResolverDeps['item'],
    });
    const r = new NoteResolver(deps);
    const sub = vi.fn();
    const un = r.subscribe(sub);
    r.target('x.png');
    await flush();
    expect(sub).toHaveBeenCalledTimes(1);
    r.dispose();
    un();
    r.reset();
    await flush();
    expect(sub).toHaveBeenCalledTimes(1);
  });

  it('hands the files to the deps', async () => {
    const deps = makeDeps();
    const r = new NoteResolver(deps);
    const f = new File([], 'a.png', { type: 'image/png' });
    await expect(r.files([f], 'paste')).resolves.toEqual(['x.md']);
    expect(deps.files).toHaveBeenCalledWith('note.md', [f], 'paste');
  });
});
