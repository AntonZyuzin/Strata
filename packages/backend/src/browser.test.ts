import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { browserHome, loadCore, memoryShelf, type Shelf } from './browser';
import { newId } from './ids';

beforeAll(async () => {
  await loadCore(readFileSync(new URL('../pkg/strata_core_bg.wasm', import.meta.url)));
});

/** The workspace as a browser opened anew would find it on the shelf. */
async function reread(shelf: Shelf, id: string) {
  const again = await browserHome(shelf);
  await again.open(id);
  return again.core;
}

describe('the browser keeps what a call wrote (10 §3.3)', () => {
  it('a revert, a copy and an asset are on the shelf as soon as they are made', async () => {
    // Each of them alone, nothing after: the page may close right then.
    const shelf = memoryShelf();
    const home = await browserHome(shelf);
    const { workspace, root } = await home.create('Полка');
    const note = newId();
    await home.core.apply(
      [{ op: 'createNode', id: note, kind: 'note', name: 'Первая', net: root, x: 0, y: 0 }],
      { key: 'proto.change.create', params: { name: 'Первая' } },
    );
    await home.core.apply([{ op: 'setAttr', id: note, key: 'color', value: 2 }], {
      key: 'change.color',
      params: { n: 1 },
    });
    expect((await (await reread(shelf, workspace.id)).node(note)).color).toBe(2);

    // «Откатить» in «История изменений» (10 §9.3).
    const colour = (await home.core.journal()).entries.find((e) => e.label.key === 'change.color');
    if (!colour) throw new Error('no colour changeset');
    await home.core.revertChangeset(colour.id);
    expect((await (await reread(shelf, workspace.id)).node(note)).color).toBeUndefined();

    // A copy (06 §12.1).
    await home.core.copyNode(note, { net: root, x: 200, y: 0 }, [], { key: 'core.change.copy' });
    const tree = await (await reread(shelf, workspace.id)).tree();
    expect(tree.filter((n) => n.name === 'Первая')).toHaveLength(2);

    // An asset (10 §11).
    const bytes = new Uint8Array([1, 2, 3]);
    const sha = await home.core.putAsset(bytes);
    expect(await (await reread(shelf, workspace.id)).asset(sha)).toEqual(bytes);
  });

  it('the trash emptied is on the shelf at once, and its count alone writes nothing', async () => {
    // 06 §12.4: «Очистить корзину» alone, nothing after it; `dry` only counts.
    const shelf = memoryShelf();
    const writes: string[] = [];
    const watched: Shelf = {
      ...shelf,
      set: async (k, v) => {
        writes.push(k);
        await shelf.set(k, v);
      },
      batch: async (w) => {
        writes.push(...w.map(([k]) => k));
        await shelf.batch(w);
      },
    };
    const home = await browserHome(watched);
    const { workspace, root } = await home.create('Корзина');
    const note = newId();
    await home.core.apply(
      [{ op: 'createNode', id: note, kind: 'note', name: 'Ушла', net: root, x: 0, y: 0 }],
      { key: 'proto.change.create', params: { name: 'Ушла' } },
    );
    await home.core.apply([{ op: 'trash', ids: [note] }], { key: 'ws.change.trash' });
    writes.length = 0;
    expect((await home.core.purgeTrash(true)).gone).toEqual([note]);
    expect(writes.filter((k) => k === `ws:${workspace.id}`)).toEqual([]);
    expect(await (await reread(shelf, workspace.id)).trash()).toHaveLength(1);

    const { gone, history } = await home.core.purgeTrash();
    expect(gone).toEqual([note]);
    expect(history).toEqual({ undo: null, redo: null });
    const again = await reread(shelf, workspace.id);
    expect(await again.trash()).toEqual([]);
    expect((await again.tree()).map((n) => n.id)).not.toContain(note);
  });

  it('a board copied from a server comes into a workspace, open or not, or with a new one', async () => {
    // 05 §17, 06 §21.2: the shelf has it at once, and no tab opens or closes.
    const shelf = memoryShelf();
    const home = await browserHome(shelf);
    const from = await home.create('Откуда');
    const board = newId();
    await home.core.apply(
      [{ op: 'createNode', id: board, kind: 'board', name: 'Эскиз', net: from.root, x: 0, y: 0 }],
      { key: 'proto.change.create', params: { name: 'Эскиз' } },
    );
    expect(await home.core.boardFacts(board)).toMatchObject({
      name: 'Эскиз',
      wires: 0,
      locked: false,
    });
    const zip = await home.core.boardArchive(board);
    const names = async (id: string) =>
      (await (await reread(shelf, id)).tree()).flatMap((n) => (n.parent ? [n.name] : []));

    const open = await home.create('Открытое');
    const into = await home.takeBoard(zip, { id: open.workspace.id });
    expect(into.workspace.name).toBe('Открытое');
    expect(into.board).not.toBe(board);
    expect(await names(open.workspace.id)).toEqual(['Эскиз']);
    // It is a step of the undo of the tab it came into.
    expect((await home.core.history()).undo?.key).toBe('core.change.board');
    await home.core.undo();
    expect(await names(open.workspace.id)).toEqual([]);

    await home.release(from.workspace.id);
    await home.takeBoard(zip, { id: from.workspace.id });
    expect(await names(from.workspace.id)).toEqual(['Эскиз', 'Эскиз']);
    expect((await home.home()).current).toBe(open.workspace.id);

    const made = await home.takeBoard(zip, { name: ' Эскиз ' });
    expect(made.workspace.name).toBe('Эскиз');
    expect(await names(made.workspace.id)).toEqual(['Эскиз']);
    const list = (await browserHome(shelf)).home();
    expect((await list).workspaces.map((w) => w.name).sort()).toEqual([
      'Открытое',
      'Откуда',
      'Эскиз',
    ]);

    // What is no board leaves no workspace.
    const whole = await home.exportArchive(from.workspace.id);
    await expect(
      home.takeBoard(whole ?? new Uint8Array(), { name: 'Пусто' }),
    ).rejects.toMatchObject({ code: 'not-a-board' });
    expect((await home.home()).workspaces).toHaveLength(3);
  });

  it('a call that reads leaves the shelf as it was', async () => {
    const shelf = memoryShelf();
    const writes: string[] = [];
    const watched: Shelf = {
      ...shelf,
      set: async (k, v) => {
        writes.push(k);
        await shelf.set(k, v);
      },
      batch: async (w) => {
        writes.push(...w.map(([k]) => k));
        await shelf.batch(w);
      },
    };
    const home = await browserHome(watched);
    const { workspace, root } = await home.create('Чтение');
    writes.length = 0;
    await home.core.tree();
    await home.core.view(root);
    await home.core.journal();
    await home.core.trash();
    expect(writes.filter((k) => k === `ws:${workspace.id}`)).toEqual([]);
  });
});
