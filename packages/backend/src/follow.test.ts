import { readFileSync } from 'node:fs';
import { LoroDoc } from 'loro-crdt';
import { beforeAll, describe, expect, it } from 'vitest';
import { browserHome, loadCore, memoryShelf } from './browser';
import type { NetworkView } from './core';
import { type Graph, type NodeKind, newNode, type Tx } from './graph';
import { newId } from './ids';
import { CoreSync, followNetwork, graphOf } from './sync';

/**
 * Two canvases on one core (ADR-0018): one is worked on, the other follows
 * by `followNetwork`. Whatever was done, following comes to the same canvas
 * as reading the network anew.
 */

beforeAll(async () => {
  await loadCore(readFileSync(new URL('../pkg/strata_core_bg.wasm', import.meta.url)));
});

const icon = (k: NodeKind) => k.length;
const day = () => '2026-12-23';

/** All a canvas shows of a graph. */
function shown(g: Graph) {
  const nodes = [...g.nodes.values()].map((n) => ({
    ...n,
    // The order of a set is nobody's.
    attrs: { ...n.attrs, flags: [...(n.attrs.flags ?? [])].sort() },
  }));
  return {
    nodes: nodes.sort((a, b) => a.id.localeCompare(b.id)),
    wires: g
      .edges()
      .map(([a, b]) => `${a}→${b}: ${g.route(a, b).join(',')}`)
      .sort(),
    dots: [...g.dots.values()].sort((a, b) => a.id.localeCompare(b.id)),
    shape: g.wireShape,
    rollups: g.rollups,
  };
}

/** Numbers from a seed: a failure is repeated by its seed. */
function dice(seed: number) {
  let s = seed;
  const next = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  return {
    of: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T,
    under: (n: number) => Math.floor(next() * n),
  };
}

const KINDS: NodeKind[] = ['note', 'board', 'task', 'project', 'network', 'checklist', 'asset'];

async function two() {
  const home = await browserHome(memoryShelf());
  const { root } = await home.create('Тест');
  const read = async () => {
    const g = graphOf(await home.core.view(root), icon, () => 0, day);
    return g;
  };
  const mine = await read();
  const theirs = await read();
  const errors: unknown[] = [];
  const sync = new CoreSync(home.core, mine, root, (e) => errors.push(e));
  /** `theirs` follows; as it is then, and as the network read anew. */
  const follow = async (view?: NetworkView) => {
    await sync.settled();
    followNetwork(theirs, view ?? (await home.core.view(root)), icon);
    return { followed: shown(theirs), anew: shown(await read()) };
  };
  return { home, root, mine, theirs, sync, errors, follow };
}

describe("another's changes on the canvas (ADR-0018)", () => {
  it('nodes, names, places, sizes, fields, wires, dots and styles come one by one', async () => {
    const { mine, theirs, follow, errors } = await two();
    const [a, b, c] = [newId(), newId(), newId()];
    const node = (id: string, kind: NodeKind, x: number) =>
      newNode({ id, name: kind, kind, icon: 0, x, y: 0 });
    const step = async (build: (tx: Tx) => void) => {
      mine.transaction({ key: 't' }, build);
      const { followed, anew } = await follow();
      expect(followed).toEqual(anew);
    };
    await step((tx) => {
      tx.add(node(a, 'task', 0));
      tx.add(node(b, 'project', 300));
      tx.add(node(c, 'note', 600));
      tx.connect(a, b);
      tx.connect(a, c);
    });
    // The objects others' steps do not touch stay as they were: what holds
    // on to them — a selection, a drag — goes on.
    const kept = theirs.nodes.get(b);
    await step((tx) => tx.rename(a, 'Вёрстка'));
    await step((tx) => tx.move(a, 40, -20.5));
    await step((tx) => tx.size(a, 'xl'));
    await step((tx) => tx.attr(a, 'status', 'done'));
    await step((tx) => tx.attr(a, 'deadline', '2026-12-20'));
    await step((tx) => tx.attr(a, 'deadline', null));
    await step((tx) => tx.flag(a, 'key', true));
    const d = newId();
    await step((tx) => {
      tx.putDot({ id: d, x: 150, y: 80, pinned: false });
      tx.route(a, b, [d]);
      tx.route(a, c, [d]);
    });
    await step((tx) => tx.putDot({ id: d, x: 170, y: 90, pinned: true }));
    await step((tx) => tx.wireShape('straight'));
    expect(theirs.nodes.get(b)?.name).toBe(kept?.name);
    await step((tx) => tx.disconnect(a, c));
    await step((tx) => tx.removeDot(d));
    await step((tx) => tx.remove(c, true));
    await step((tx) => tx.remove(a, true));
    expect(errors).toEqual([]);
    // Nothing of it is a step of one's own undo.
    expect(theirs.canUndo).toBe(false);
  });

  it('a link typed in a note, its ghost and what resolves it come too', async () => {
    const { home, mine, sync, follow } = await two();
    const [a, b] = [newId(), newId()];
    mine.transaction({ key: 't' }, (tx) => {
      tx.add(newNode({ id: a, name: 'Мысли', kind: 'note', icon: 0, x: 0, y: 0 }));
    });
    await sync.settled();
    const doc = new LoroDoc();
    doc.import(await home.core.openDoc(`content/${a}`));
    const from = doc.oplogVersion();
    doc.getText('text').insert(0, 'См. [[Дракон]]');
    doc.commit();
    await home.core.pushDoc(`content/${a}`, doc.export({ mode: 'update', from }));
    const ghost = await follow();
    expect(ghost.followed).toEqual(ghost.anew);
    expect(ghost.followed.nodes).toHaveLength(2);
    mine.transaction({ key: 't' }, (tx) => {
      tx.add(newNode({ id: b, name: 'Дракон', kind: 'note', icon: 0, x: 300, y: 0 }));
    });
    const found = await follow();
    expect(found.followed).toEqual(found.anew);
    expect(found.followed.wires).toEqual([`${a}→${b}: `]);
  });

  it('whatever was done, following is reading anew', async () => {
    for (let seed = 1; seed <= 12; seed++) {
      const { mine, follow, errors } = await two();
      const roll = dice(seed);
      const ids = () => [...mine.nodes.keys()];
      for (let i = 0; i < 60; i++) {
        // Several steps between two looks, as another's window makes them.
        const n = 1 + roll.under(3);
        for (let k = 0; k < n; k++) {
          mine.transaction({ key: 't' }, (tx) => {
            const what = ids().length < 4 ? 0 : roll.under(12);
            const x = ids().length > 0 ? roll.of(ids()) : '';
            const y = ids().length > 0 ? roll.of(ids()) : '';
            const wires = mine.edges();
            if (what <= 1) {
              const kind = roll.of(KINDS);
              const at = { x: roll.under(900), y: roll.under(900) };
              tx.add(newNode({ id: newId(), name: `${kind} ${i}`, kind, icon: 0, ...at }));
            } else if (what === 2) tx.remove(x, true);
            else if (what === 3) tx.rename(x, `Имя ${i}`);
            else if (what === 4) tx.move(x, roll.under(900), roll.under(900));
            else if (what === 5) tx.size(x, roll.of(['s', 'm', 'l', 'xl', null] as const));
            else if (what <= 7) tx.connect(x, y);
            else if (what === 8 && wires.length > 0) tx.disconnect(...roll.of(wires));
            else if (what === 9 && wires.length > 0) {
              const [from, to] = roll.of(wires);
              const id = newId();
              tx.putDot({ id, x: roll.under(900), y: roll.under(900), pinned: roll.under(2) > 0 });
              tx.route(from, to, [...mine.route(from, to), id]);
            } else if (what === 10 && mine.dots.size > 0)
              tx.removeDot(roll.of([...mine.dots.keys()]));
            else if (what === 11)
              tx.flag(x, roll.of(['key', 'template'] as const), roll.under(2) > 0);
          });
          if (roll.under(6) === 0) mine.undo();
          if (roll.under(12) === 0) mine.redo();
        }
        const { followed, anew } = await follow();
        expect(followed, `seed ${seed}, step ${i}`).toEqual(anew);
      }
      expect(errors, `seed ${seed}`).toEqual([]);
    }
  }, 60_000);
});
