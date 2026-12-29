import { describe, expect, it } from 'vitest';
import { assetType, linkOf, sniffMime } from './core';
import {
  canInsert,
  downstream,
  extract,
  Graph,
  type GraphNode,
  insertIntoWire,
  lookOf,
  newNode,
  shake,
  switchFlag,
  UNDO_DEPTH,
} from './graph';
import { newId } from './ids';
import { GALLERY_SIZE, seedGraph } from './seed';

const node = (id: string, x = 0, y = 0): GraphNode =>
  newNode({ id, name: id, kind: 'note', icon: 0, x, y });

/** A graph with nodes a…h and the given wires, history cleared. */
function graph(wires: string[]): Graph {
  const g = new Graph();
  g.transaction({ key: 't' }, (tx) => {
    for (const id of 'abcdefgh') tx.add(node(id));
    for (const w of wires) tx.connect(w[0] ?? '', w[1] ?? '');
  });
  g.clearHistory();
  return g;
}

const wires = (g: Graph) =>
  g
    .edges()
    .map(([a, b]) => a + b)
    .sort();

describe('wire rules (05 §8.2)', () => {
  it('forbids a self-loop', () => {
    const g = graph([]);
    g.transaction({ key: 't' }, (tx) => expect(tx.connect('a', 'a')).toBe(false));
    expect(g.edges()).toEqual([]);
  });

  it('keeps at most one wire per ordered pair, but allows both directions (cycles)', () => {
    const g = graph(['ab']);
    g.transaction({ key: 't' }, (tx) => {
      expect(tx.connect('a', 'b')).toBe(false);
      expect(tx.connect('b', 'a')).toBe(true);
    });
    expect(wires(g)).toEqual(['ab', 'ba']);
  });

  it('walks downstream through cycles', () => {
    expect([...downstream(graph(['ab', 'bc', 'ca', 'cd']), 'b')].sort()).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  });
});

describe('a network one only looks at (05 §16)', () => {
  it('takes no step, undo or redo of one, and says so each time', () => {
    const g = graph(['ab']);
    g.transaction({ key: 't' }, (tx) => tx.connect('b', 'c'));
    g.transaction({ key: 't' }, (tx) => tx.connect('c', 'd'));
    g.undo();
    let said = 0;
    g.locked = () => {
      said += 1;
    };
    const before = g.version;
    expect(g.transaction({ key: 't' }, (tx) => tx.connect('d', 'e'))).toBeNull();
    expect(g.amend((tx) => tx.connect('d', 'e'))).toBeNull();
    expect(g.undo()).toBeNull();
    expect(g.redo()).toBeNull();
    expect([said, g.version, wires(g)]).toEqual([4, before, ['ab', 'bc']]);
  });

  it('still follows what others did, and takes steps once let in', () => {
    const g = graph(['ab']);
    g.locked = () => undefined;
    g.derive({ key: 'others' }, (tx) => tx.connect('b', 'c'));
    expect(wires(g)).toEqual(['ab', 'bc']);
    g.locked = null;
    g.transaction({ key: 't' }, (tx) => tx.connect('c', 'd'));
    expect(wires(g)).toEqual(['ab', 'bc', 'cd']);
  });
});

describe('insert into a wire (05 §8.4)', () => {
  it('replaces A → B by A → X → B', () => {
    const g = graph(['ab']);
    g.transaction({ key: 't' }, (tx) => expect(insertIntoWire(g, tx, 'c', 'a', 'b')).toBe(true));
    expect(wires(g)).toEqual(['ac', 'cb']);
  });

  it('requires a node without wires', () => {
    const g = graph(['ab', 'cd']);
    expect(canInsert(g, 'c')).toBe(false);
    g.transaction({ key: 't' }, (tx) => expect(insertIntoWire(g, tx, 'c', 'a', 'b')).toBe(false));
    expect(wires(g)).toEqual(['ab', 'cd']);
  });
});

describe('shake (05 §8.4, ✅ D1)', () => {
  it('heals a chain through a node with one input', () => {
    const g = graph(['ax', 'xb', 'xc'].map((w) => w.replace('x', 'd')));
    const r = g.transaction({ key: 't' }, (tx) =>
      expect(shake(g, tx, 'd')).toEqual({ inputs: 1, healed: true }),
    );
    expect(r).not.toBeNull();
    expect(wires(g)).toEqual(['ab', 'ac']);
  });

  it('only disconnects a node with two inputs', () => {
    const g = graph(['ad', 'bd', 'dc']);
    g.transaction({ key: 't' }, (tx) =>
      expect(shake(g, tx, 'd')).toEqual({ inputs: 2, healed: false }),
    );
    expect(wires(g)).toEqual([]);
  });

  it('skips a loop and an existing pair when healing', () => {
    const g = graph(['ad', 'da', 'db', 'ab']);
    g.transaction({ key: 't' }, (tx) => shake(g, tx, 'd'));
    expect(wires(g)).toEqual(['ab']);
  });

  it("keeps a ghost's wire: it is the note's link (05 §8.2 rule 5, §8.5)", () => {
    const g = graph(['ad', 'db']);
    g.derive({ key: 't' }, (tx) => {
      tx.add(
        newNode({
          id: '?g',
          name: 'Идея',
          kind: 'note',
          icon: 0,
          x: 0,
          y: 0,
          ghost: true,
          ghostOf: 'd',
        }),
      );
      tx.connect('d', '?g');
    });
    g.transaction({ key: 't' }, (tx) => shake(g, tx, 'd'));
    expect(wires(g)).toEqual(['ab', 'd?g']);
  });
});

describe('extract a set (Mod+Shift+X)', () => {
  it('connects the single external source to the external targets and keeps inner wires', () => {
    const g = graph(['ab', 'bc', 'cd', 'ce']);
    g.transaction({ key: 't' }, (tx) => expect(extract(g, tx, ['b', 'c']).healed).toBe(true));
    expect(wires(g)).toEqual(['ad', 'ae', 'bc']);
  });

  it('only disconnects with two external sources', () => {
    const g = graph(['ac', 'bc', 'cd']);
    g.transaction({ key: 't' }, (tx) => expect(extract(g, tx, ['c']).inputs).toBe(2));
    expect(wires(g)).toEqual([]);
  });
});

describe('flags (05 §7, 06 §8)', () => {
  it('sets a flag on all when one lacks it, else clears it on all; one step each', () => {
    const g = graph([]);
    g.transaction({ key: 'key' }, (tx) => tx.flag('a', 'key', true));
    expect(g.nodes.get('a')).toMatchObject({ key: true, attrs: { flags: ['key'] } });
    // Mixed: a has it, b not — both get it.
    g.transaction({ key: 'key' }, (tx) => expect(switchFlag(g, tx, ['a', 'b'], 'key')).toBe(true));
    expect([g.nodes.get('a')?.key, g.nodes.get('b')?.key]).toEqual([true, true]);
    g.transaction({ key: 'key' }, (tx) => expect(switchFlag(g, tx, ['a', 'b'], 'key')).toBe(false));
    expect([g.nodes.get('a')?.key, g.nodes.get('b')?.key]).toEqual([false, false]);
    g.undo();
    expect([g.nodes.get('a')?.key, g.nodes.get('b')?.key]).toEqual([true, true]);
  });

  it('keeps the flags in their order and draws key and template from them', () => {
    const g = graph([]);
    g.transaction({ key: 'flags' }, (tx) => {
      tx.flag('a', 'template', true);
      tx.flag('a', 'key', true);
    });
    expect(g.nodes.get('a')).toMatchObject({
      key: true,
      template: true,
      attrs: { flags: ['key', 'template'] },
    });
    expect(g.transaction({ key: 'again' }, (tx) => tx.flag('a', 'key', true))).toBeNull();
  });

  it("switches a prototype node's flags from its look", () => {
    const g = new Graph();
    g.transaction({ key: 't' }, (tx) => tx.add(newNode({ ...node('p'), template: true })));
    g.transaction({ key: 'off' }, (tx) => expect(switchFlag(g, tx, ['p'], 'template')).toBe(false));
    expect(g.nodes.get('p')?.template).toBe(false);
  });

  it('draws «Приостановлено» from the status, not from a flag (ADR-0014)', () => {
    const n = newNode({ ...node('t'), kind: 'task', attrs: { status: 'paused' } });
    expect(lookOf(n, '2026-11-18', () => 0).status).toBe('paused');
    const done = newNode({ ...node('d'), kind: 'task', attrs: { status: 'done' } });
    expect(lookOf(done, '2026-11-18', () => 0).status).toBe('done');
    const doing = newNode({ ...node('w'), kind: 'task', attrs: { status: 'doing' } });
    expect(lookOf(doing, '2026-11-18', () => 0).status).toBe('open');
  });
});

describe('changesets and undo (06 §1.2)', () => {
  it('undoes and redoes a whole gesture in one step', () => {
    const g = graph(['ab']);
    g.transaction({ key: 'insert' }, (tx) => {
      tx.move('c', 10, 20);
      insertIntoWire(g, tx, 'c', 'a', 'b');
    });
    expect(g.undoLabel).toEqual({ key: 'insert' });
    g.undo();
    expect(wires(g)).toEqual(['ab']);
    expect(g.nodes.get('c')).toMatchObject({ x: 0, y: 0 });
    g.redo();
    expect(wires(g)).toEqual(['ac', 'cb']);
    expect(g.nodes.get('c')).toMatchObject({ x: 10, y: 20 });
  });

  it('restores a removed node with its wires', () => {
    const g = graph(['ab', 'bc']);
    g.transaction({ key: 'remove' }, (tx) => tx.remove('b'));
    expect(g.nodes.has('b')).toBe(false);
    g.undo();
    expect(wires(g)).toEqual(['ab', 'bc']);
  });

  it('records no step for a gesture that changed nothing', () => {
    const g = graph(['ab']);
    expect(g.transaction({ key: 't' }, (tx) => tx.connect('a', 'b'))).toBeNull();
    expect(g.canUndo).toBe(false);
  });

  it('rolls back a gesture that throws', () => {
    const g = graph([]);
    expect(() =>
      g.transaction({ key: 't' }, (tx) => {
        tx.connect('a', 'b');
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(g.edges()).toEqual([]);
  });

  it('keeps at most 200 steps', () => {
    const g = graph([]);
    for (let i = 0; i < UNDO_DEPTH + 5; i++)
      g.transaction({ key: 't' }, (tx) => tx.move('a', i + 1, 0));
    let steps = 0;
    while (g.undo()) steps++;
    expect(steps).toBe(UNDO_DEPTH);
  });
});

describe("a bubble's size (06 §4.2)", () => {
  it('is set by hand and back to the rules, one step each; a ghost has none', () => {
    const g = new Graph();
    g.transaction({ key: 't' }, (tx) => {
      tx.add(node('a'));
      tx.add({ ...node('?k'), ghost: true, ghostOf: 'a' });
    });
    expect(g.transaction({ key: 't.size' }, (tx) => tx.size('?k', 'l'))).toBeNull();
    const before = g.nodes.get('a');
    g.transaction({ key: 't.size' }, (tx) => tx.size('a', 'xl'));
    // A new object: the view remakes a bubble whose radius changed.
    expect(g.nodes.get('a')).not.toBe(before);
    expect(g.nodes.get('a')?.size).toBe('xl');
    expect(g.transaction({ key: 't.same' }, (tx) => tx.size('a', 'xl'))).toBeNull();
    g.undo();
    expect(g.nodes.get('a')?.size).toBeNull();
  });

  it('a copy starts a step: it is not amended into one', () => {
    const g = new Graph();
    const a = node('a');
    g.transaction({ key: 't' }, (tx) => tx.add(a));
    expect(() => g.amend((tx) => tx.copy({ ...a, id: 'b' }, 'a'))).toThrow();
    expect(g.nodes.has('b')).toBe(false);
    g.transaction({ key: 't.copy' }, (tx) => tx.copy({ ...a, id: 'b' }, 'a'));
    expect(g.nodes.has('b')).toBe(true);
  });
});

describe('ids and seed', () => {
  it('makes time-ordered 26-character ids', () => {
    const a = newId(1_760_000_000_000);
    const b = newId(1_760_000_000_000);
    const c = newId(1_760_000_000_001);
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect([a, b, c].sort()).toEqual([a, b, c]);
  });

  it('seeds about 200 nodes and 1.5 wires per node, without history', () => {
    const g = seedGraph();
    expect(g.nodes.size).toBe(200 + GALLERY_SIZE);
    expect(g.edges().length).toBeGreaterThan(200);
    expect(g.canUndo).toBe(false);
    expect([...g.nodes.keys()].some((id) => g.inputs(id).length >= 2)).toBe(true);
  });

  it('gives the seed the same ids on every load and in both locales', () => {
    const a = [...seedGraph({ locale: 'ru' }).nodes.keys()];
    const b = [...seedGraph({ locale: 'en' }).nodes.keys()];
    expect(b).toEqual(a);
    expect(new Set(a).size).toBe(a.length);
    expect(a.every((id) => /^[0-9A-HJKMNP-TV-Z]{26}$/.test(id))).toBe(true);
  });
});

describe('derived changes (05 §11, source system)', () => {
  it('applies wires from text without a step of undo', () => {
    const g = new Graph();
    g.transaction({ key: 't' }, (tx) => {
      tx.add(node('a', 0, 0));
      tx.add(node('b', 0, 100));
    });
    const cs = g.derive({ key: 'link' }, (tx) => tx.connect('a', 'b'));
    expect(cs?.source).toBe('system');
    expect(g.hasEdge('a', 'b')).toBe(true);
    expect(g.undoLabel).toEqual({ key: 't' });
    g.undo();
    expect(g.nodes.size).toBe(0);
  });
});

describe('looks (05 §6.4)', () => {
  it('shows a list’s ticks with no step and tells the canvas once', () => {
    const g = new Graph();
    g.transaction({ key: 't' }, (tx) =>
      tx.add(newNode({ id: 'l', name: 'l', kind: 'checklist', icon: 0, x: 0, y: 0 })),
    );
    const seen: string[] = [];
    g.subscribe((e) => seen.push(e.type));
    g.setFold('l', { done: 1, total: 2, burning: null });
    g.setFold('l', { done: 1, total: 2, burning: null });
    expect(g.nodes.get('l')?.fold).toEqual({ done: 1, total: 2, burning: null });
    expect(seen).toEqual(['look']);
    expect(g.undoLabel).toEqual({ key: 't' });
  });
});

describe('an asset (05 §4.4)', () => {
  const bytes = (...b: (number | string)[]) =>
    new Uint8Array(
      b.flatMap((x) => (typeof x === 'string' ? [...x].map((c) => c.charCodeAt(0)) : [x])),
    );

  it('knows a file the system gave no type by its first bytes', () => {
    expect(sniffMime(bytes(0x89, 'PNG', 0x0d, 0x0a))).toBe('image/png');
    expect(sniffMime(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(sniffMime(bytes('RIFF', 0, 0, 0, 0, 'WEBP'))).toBe('image/webp');
    expect(sniffMime(bytes('%PDF-1.7'))).toBe('application/pdf');
    expect(sniffMime(bytes(0, 0, 0, 0x20, 'ftypisom'))).toBe('video/mp4');
    expect(sniffMime(bytes(0, 0, 0, 0x20, 'ftypM4A '))).toBe('audio/mp4');
    expect(sniffMime(bytes('# Заметка'))).toBeNull();
    expect(sniffMime(new Uint8Array())).toBeNull();
    // The canvas and the panel read one type: no type is a file, not a picture.
    expect(assetType({ asset: 'a'.repeat(64) })).toBe('file');
  });

  it('takes a link typed with no scheme as the address bar does', () => {
    expect(linkOf('example.com/page')).toBe('https://example.com/page');
    expect(linkOf('  https://example.com ')).toBe('https://example.com');
    expect(linkOf('mailto:a@b.c')).toBe('mailto:a@b.c');
    expect(linkOf('mailto:123@example.com')).toBe('mailto:123@example.com');
    expect(linkOf('tel:123456')).toBe('tel:123456');
    expect(linkOf('localhost:8080/x')).toBe('https://localhost:8080/x');
    expect(linkOf('javascript:alert(1)')).toBe('');
    expect(linkOf('data:text/html,<h1>x</h1>')).toBe('');
    expect(linkOf('')).toBe('');
  });
});

describe('dots on wires (05 §9.2, 06 §6.6)', () => {
  const dot = (id: string, pinned = false) => ({ id, x: 1, y: 2, pinned });
  /** A → B and a branch A → C through dot d: one step (06 §6.5 «б»). */
  function branched(): Graph {
    const g = graph(['ab']);
    g.transaction({ key: 't' }, (tx) => {
      tx.putDot(dot('d'));
      expect(tx.route('a', 'b', ['d'])).toBe(true);
      tx.connect('a', 'c');
      expect(tx.route('a', 'c', ['d'])).toBe(true);
    });
    return g;
  }

  it('routes wires through a dot in one step of undo', () => {
    const g = branched();
    expect(g.route('a', 'b')).toEqual(['d']);
    expect(g.route('a', 'c')).toEqual(['d']);
    expect(g.sourceOf('d')).toBe('a');
    g.undo();
    expect(wires(g)).toEqual(['ab']);
    expect(g.route('a', 'b')).toEqual([]);
    expect(g.dots.size).toBe(0);
    g.redo();
    expect(g.wiresThrough('d').length).toBe(2);
  });

  it('gives a dot one source', () => {
    const g = branched();
    g.transaction({ key: 't' }, (tx) => {
      tx.connect('b', 'c');
      expect(tx.route('b', 'c', ['d'])).toBe(false);
    });
    expect(g.route('b', 'c')).toEqual([]);
  });

  it('routes only a wire that is, through dots that are, each once', () => {
    const g = branched();
    g.transaction({ key: 't' }, (tx) => {
      expect(tx.route('a', 'e', ['d'])).toBe(false);
      expect(tx.route('a', 'b', ['x'])).toBe(false);
      expect(tx.route('a', 'b', ['d', 'd'])).toBe(false);
    });
    expect(g.route('a', 'b')).toEqual(['d']);
  });

  it('lets an unpinned dot go with the last wire through it, and undo bring both', () => {
    const g = branched();
    g.transaction({ key: 't' }, (tx) => tx.disconnect('a', 'b'));
    expect(g.dots.has('d')).toBe(true);
    g.transaction({ key: 't' }, (tx) => tx.disconnect('a', 'c'));
    expect(g.dots.has('d')).toBe(false);
    g.undo();
    expect(g.dots.has('d')).toBe(true);
    expect(g.route('a', 'c')).toEqual(['d']);
    // A node that goes takes its wires and the dot no wire goes through.
    g.transaction({ key: 't' }, (tx) => tx.remove('a'));
    expect(g.dots.size).toBe(0);
    g.undo();
    expect(g.route('a', 'c')).toEqual(['d']);
  });

  it('keeps a pinned dot with no wire', () => {
    const g = graph(['ab']);
    g.transaction({ key: 't' }, (tx) => {
      tx.putDot(dot('p', true));
      tx.route('a', 'b', ['p']);
    });
    g.transaction({ key: 't' }, (tx) => tx.disconnect('a', 'b'));
    expect(g.dots.get('p')?.pinned).toBe(true);
    // Unpinned with no wire through it, it goes in the same step.
    g.transaction({ key: 't' }, (tx) => tx.putDot(dot('p')));
    expect(g.dots.has('p')).toBe(false);
  });

  it('straightens the wires through a dot taken away and keeps the links', () => {
    const g = branched();
    g.transaction({ key: 't' }, (tx) => tx.removeDot('d'));
    expect(wires(g)).toEqual(['ab', 'ac']);
    expect(g.route('a', 'b')).toEqual([]);
    expect(g.dots.size).toBe(0);
    g.undo();
    expect(g.route('a', 'b')).toEqual(['d']);
  });

  it('sends the core what the gesture did, not the sweep the core makes itself', () => {
    const g = branched();
    const cs = g.transaction({ key: 't' }, (tx) => {
      tx.disconnect('a', 'b');
      tx.disconnect('a', 'c');
    });
    const swept = cs?.ops.filter((op) => op.t === 'dot');
    expect(swept).toEqual([{ t: 'dot', id: 'd', dot: null, swept: true }]);
  });
});

describe('insert into a wire through dots (05 §8.4, §9.2)', () => {
  it('keeps the dots before the piece on A → H and those after on H → B', () => {
    const g = graph(['ab']);
    g.transaction({ key: 't' }, (tx) => {
      tx.putDot({ id: 'd', x: 0, y: 0, pinned: false });
      tx.putDot({ id: 'e', x: 0, y: 0, pinned: false });
      tx.route('a', 'b', ['d', 'e']);
    });
    // Piece 1 runs from d to e.
    g.transaction({ key: 't' }, (tx) => expect(insertIntoWire(g, tx, 'h', 'a', 'b', 1)).toBe(true));
    expect(wires(g)).toEqual(['ah', 'hb']);
    expect(g.route('a', 'h')).toEqual(['d']);
    expect(g.route('h', 'b')).toEqual(['e']);
  });

  it('takes H into every branch after a dot when dropped before it', () => {
    const g = graph(['ab', 'ac']);
    g.transaction({ key: 't' }, (tx) => {
      tx.putDot({ id: 'd', x: 0, y: 0, pinned: false });
      tx.route('a', 'b', ['d']);
      tx.route('a', 'c', ['d']);
    });
    // Piece 0 runs from A to d: both wires share it.
    g.transaction({ key: 't' }, (tx) => expect(insertIntoWire(g, tx, 'h', 'a', 'b', 0)).toBe(true));
    expect(wires(g)).toEqual(['ah', 'hb', 'hc']);
    expect(g.route('a', 'h')).toEqual([]);
    expect(g.route('h', 'b')).toEqual(['d']);
    expect(g.route('h', 'c')).toEqual(['d']);
    expect(g.sourceOf('d')).toBe('h');
  });

  it('keeps unshared downstream dots when a later dot is shared with another wire from A', () => {
    const g = graph(['ab', 'ac']);
    g.transaction({ key: 't' }, (tx) => {
      tx.putDot({ id: 'd1', x: 0, y: 0, pinned: false });
      tx.putDot({ id: 'd2', x: 1, y: 0, pinned: false });
      tx.route('a', 'b', ['d1', 'd2']);
      tx.route('a', 'c', ['d2']);
    });
    // Drop H onto A -> d1: d2 stays owned by A -> C, but d1 must stay on H -> B.
    g.transaction({ key: 't' }, (tx) => expect(insertIntoWire(g, tx, 'h', 'a', 'b', 0)).toBe(true));
    expect(g.route('a', 'c')).toEqual(['d2']);
    expect(g.route('h', 'b')).toEqual(['d1']);
    expect(g.dots.has('d1')).toBe(true);
  });
});
