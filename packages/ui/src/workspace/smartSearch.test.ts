import { readFileSync } from 'node:fs';
import type { NodeKind } from '@strata/backend';
import { type Locale, t } from '@strata/i18n';
import { loadSearch, rankByName, type SearchContext } from '@strata/search';
import { beforeAll, describe, expect, it } from 'vitest';
import { KINDS, type MenuSearch } from '../proto/menu';
import {
  available,
  COMMANDS,
  type Command,
  type CommandContext,
  rankedCommands,
  titleOf,
  whyNot,
} from './commands';
import {
  buildSmartRows,
  type CommandIndex,
  type CreateIntent,
  MIN_COMMAND_SCORE_STRICT,
  MIN_COMMAND_SCORE_TYPO,
  parseCreateIntent,
  rankSmart,
  SMART_ALIASES,
  SMART_LIMIT,
  type SmartAliasesData,
  type SmartNode,
  type SmartRow,
  smartCommandNames,
  smartKindNames,
} from './smartSearch';

beforeAll(async () => {
  const wasm = new URL('../../../search/pkg/strata_search_bg.wasm', import.meta.url);
  await loadSearch(readFileSync(wasm));
});

const ctx = (over: Partial<CommandContext> = {}): CommandContext => ({
  view: '2d',
  selected: 0,
  current: null,
  canUndo: false,
  canRedo: false,
  canBack: false,
  canForward: false,
  marks: [false, false, false, false, false],
  clip: false,
  act: () => undefined,
  goTo: () => undefined,
  find: () => undefined,
  walk: () => undefined,
  setMark: () => undefined,
  goMark: () => undefined,
  mapAct: () => undefined,
  history: () => undefined,
  trash: 0,
  emptyTrash: () => undefined,
  quality: 'auto',
  setQuality: () => undefined,
  help: () => undefined,
  typePath: () => undefined,
  nextArea: () => undefined,
  copyPath: () => undefined,
  copyLink: () => undefined,
  toggleSplit: () => undefined,
  ...over,
});

/** The engine's own search context: no screen state, only the scope's limits. */
const searchCtx = (): SearchContext => ({}) as SearchContext;

const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');

const indexOfCommand = (id: string): number => {
  const i = COMMANDS.findIndex((c) => c.id === id);
  if (i < 0) throw new Error(`no command ${id}`);
  return i;
};

const commandOf = (id: string): Command => {
  const c = COMMANDS.find((x) => x.id === id);
  if (!c) throw new Error(`no command ${id}`);
  return c;
};

/** The words the engine sees for one command, lowercased. */
const wordsOf = (id: string): string[] => {
  const { names, of } = smartCommandNames();
  const i = indexOfCommand(id);
  return names.filter((_, k) => of[k] === i).map((n) => norm(n));
};

/** Real WASM ranking of the commands by the smart index. */
const rankCommandIds = (q: string, index: CommandIndex): string[] =>
  rankedCommands(rankByName(q, index.names, index.names.length), index.of).map((c) => c.id);

const kindIndex = smartKindNames();

const node = (over: Partial<SmartNode> & { id: string; name: string }): SmartNode => ({
  kind: 'note',
  onCanvas: true,
  ...over,
});

const nodeMap = (...nodes: SmartNode[]): ReadonlyMap<string, SmartNode> =>
  new Map(nodes.map((n) => [n.id, n]));

const sections = (rows: readonly SmartRow[]): string[] => rows.map((r) => r.section);

const actionIds = (rows: readonly SmartRow[]): string[] =>
  rows.flatMap((r) => (r.section === 'actions' ? [r.command.id] : []));

interface Spy {
  rank: number;
  space: number;
  net: number;
}

/**
 * A search over two spaces of the real WASM index, wrapped the way
 * `MenuSearch` is: the engine's calls are the point, not the class.
 */
const searchOver = (
  space: readonly { readonly id: string; readonly name: string }[],
  net: readonly { readonly id: string; readonly name: string }[],
  spy: Spy,
): MenuSearch => {
  const spaceNames = space.map((n) => n.name);
  const netNames = net.map((n) => n.name);
  const engine = {
    rank: (q: string, names: readonly string[], limit: number) => {
      spy.rank += 1;
      expect(limit).toBeGreaterThan(0);
      return rankByName(q, names, limit);
    },
    query: (scope: string, q: string): string[] => {
      if (scope === 'space') {
        spy.space += 1;
        return rankByName(q, spaceNames, spaceNames.length)
          .map((r) => space[r.index]?.id)
          .filter((id): id is string => id !== undefined);
      }
      spy.net += 1;
      return rankByName(q, netNames, netNames.length)
        .map((r) => net[r.index]?.id)
        .filter((id): id is string => id !== undefined);
    },
  };
  const wrapped = {
    rank: async (q: string, names: readonly string[], limit: number) =>
      engine.rank(q, names, limit),
    query: async (scope: string, q: string, c: { readonly limit?: number }) => {
      expect(typeof c.limit).toBe('number');
      return engine.query(scope, q);
    },
  };
  return wrapped as unknown as MenuSearch;
};

describe('the smart dictionary (☑ Q-06-26)', () => {
  it('has a ru and an en phrase for every command and every kind', () => {
    const data: SmartAliasesData = SMART_ALIASES;
    expect(data.version).toBeGreaterThan(0);
    expect(data.generator.length).toBeGreaterThan(0);
    for (const c of COMMANDS) {
      const entry = data.commands[c.id];
      expect(entry, c.id).toBeDefined();
      if (!entry) continue;
      expect(entry.ru.length, `${c.id} ru`).toBeGreaterThanOrEqual(3);
      expect(entry.en.length, `${c.id} en`).toBeGreaterThanOrEqual(3);
      for (const word of [...entry.ru, ...entry.en]) {
        expect(word.trim().length, c.id).toBeGreaterThan(0);
      }
    }
    for (const k of KINDS) {
      const entry = data.kinds[k.kind];
      expect(entry, k.kind).toBeDefined();
      if (!entry) continue;
      expect(entry.ru.length, `${k.kind} ru`).toBeGreaterThanOrEqual(3);
      expect(entry.en.length, `${k.kind} en`).toBeGreaterThanOrEqual(3);
    }
  });

  it('indexes every command once, in both languages', () => {
    const { names, of } = smartCommandNames();
    expect(names.length).toBe(of.length);
    expect(names.length).toBeGreaterThan(0);
    for (const i of of) expect(COMMANDS[i]).toBeDefined();
    for (const n of names) expect(norm(n).length, n).toBeGreaterThan(0);
    // Each command's own words are listed once, however many phrases repeat.
    for (const c of COMMANDS) {
      const words = wordsOf(c.id);
      expect(words.length, c.id).toBeGreaterThan(0);
      expect(new Set(words).size, c.id).toBe(words.length);
    }
  });

  it('indexes the kinds of every node in both languages', () => {
    expect(kindIndex.names.length).toBe(kindIndex.of.length);
    expect(kindIndex.names.length).toBeGreaterThan(0);
    const kinds = new Set<NodeKind>(kindIndex.of);
    for (const k of KINDS) expect(kinds.has(k.kind), k.kind).toBe(true);
    for (const n of kindIndex.names) expect(norm(n).length, n).toBeGreaterThan(0);
  });
});

describe('the colloquial benchmark (real WASM ranking)', () => {
  const RU: readonly { readonly q: string; readonly ids: readonly string[] }[] = [
    { q: 'покрасить', ids: ['canvas.colors'] },
    { q: 'сделать цветным', ids: ['canvas.colors'] },
    { q: 'навести порядок', ids: ['canvas.layout'] },
    { q: 'вычистить корзину', ids: ['app.emptyTrash'] },
    { q: 'удалить навсегда', ids: ['canvas.deleteEverywhere', 'app.emptyTrash'] },
    { q: 'перенести', ids: ['canvas.cut'] },
    { q: 'скопировать', ids: ['canvas.copy'] },
    { q: 'добавить ноду', ids: ['canvas.create'] },
    { q: 'раздвинуть по ширине', ids: ['canvas.distributeX'] },
    { q: 'gjrhfcbnm', ids: ['canvas.colors'] },
    { q: 'отменить', ids: ['canvas.undo'] },
    { q: 'настройки', ids: ['app.settings'] },
  ];
  const EN: readonly { readonly q: string; readonly ids: readonly string[] }[] = [
    { q: 'recolor', ids: ['canvas.colors'] },
    { q: 'paint node', ids: ['canvas.colors'] },
    { q: 'nuke it', ids: ['canvas.deleteEverywhere'] },
    { q: 'space out evenly', ids: ['canvas.distributeX'] },
    { q: 'copy to clipboard', ids: ['canvas.copy'] },
    { q: 'add box', ids: ['canvas.create'] },
    { q: 'relocate', ids: ['canvas.cut'] },
    { q: 'trash it', ids: ['canvas.deleteEverywhere'] },
  ];

  it('answers a dumb ru query with the right command in its top three', () => {
    const index = smartCommandNames();
    let hits = 0;
    for (const { q, ids } of RU) {
      const top = rankCommandIds(q, index).slice(0, 3);
      expect(top.length, q).toBeGreaterThan(0);
      expect(new Set(top).size, q).toBe(top.length);
      for (const id of top) indexOfCommand(id);
      if (ids.some((id) => top.includes(id))) hits += 1;
    }
    expect(hits / RU.length).toBeGreaterThanOrEqual(0.95);
  });

  it('answers a dumb en query with the right command in its top three', () => {
    const index = smartCommandNames();
    let hits = 0;
    for (const { q, ids } of EN) {
      const top = rankCommandIds(q, index).slice(0, 3);
      expect(top.length, q).toBeGreaterThan(0);
      expect(new Set(top).size, q).toBe(top.length);
      for (const id of top) indexOfCommand(id);
      if (ids.some((id) => top.includes(id))) hits += 1;
    }
    expect(hits / EN.length).toBeGreaterThanOrEqual(0.95);
  });

  it('answers the unambiguous queries exactly, first place and all', () => {
    const index = smartCommandNames();
    for (const { q, ids } of [...RU, ...EN]) {
      const top = rankCommandIds(q, index);
      expect(top[0], q).toBe(ids[0]);
    }
  });
});

describe('parseCreateIntent', () => {
  const intent = (q: string): CreateIntent | null => parseCreateIntent(q, kindIndex);

  it('reads nothing from an empty query', () => {
    expect(intent('')).toBeNull();
    expect(intent('   ')).toBeNull();
    expect(intent('\t\n ')).toBeNull();
  });

  it('reads the «kind: name» syntax in both languages', () => {
    expect(intent('доска: Спринт')).toEqual({ kind: 'board', name: 'Спринт', rename: false });
    expect(intent('task: Fix bug')).toEqual({ kind: 'task', name: 'Fix bug', rename: false });
    expect(intent('доска:')).toEqual({ kind: 'board', name: '', rename: true });
    expect(intent('task :  ')).toEqual({ kind: 'task', name: '', rename: true });
  });

  it('reads the colloquial prefix syntax in one and two words', () => {
    expect(intent('вайтборд Архитектура')).toEqual({
      kind: 'board',
      name: 'Архитектура',
      rename: false,
    });
    expect(intent('туду Купить молоко')).toEqual({
      kind: 'task',
      name: 'Купить молоко',
      rename: false,
    });
    expect(intent('whiteboard Architecture')).toEqual({
      kind: 'board',
      name: 'Architecture',
      rename: false,
    });
    expect(intent('tick boxes Groceries')).toEqual({
      kind: 'checklist',
      name: 'Groceries',
      rename: false,
    });
    expect(intent('канбан')).toEqual({ kind: 'board', name: '', rename: true });
    expect(intent('  канбан  Спринт  ')).toEqual({ kind: 'board', name: 'Спринт', rename: false });
  });

  it('leaves an ordinary node name alone', () => {
    expect(intent('Мельница')).toBeNull();
    expect(intent('Дневник')).toBeNull();
    expect(intent('ab')).toBeNull();
    expect(intent('ab cd')).toBeNull();
    expect(intent(': Спринт')).toBeNull();
  });

  it('ignores an empty index', () => {
    expect(parseCreateIntent('канбан Спринт', { names: [], of: [] })).toBeNull();
  });
});

describe('rankSmart', () => {
  it('says nothing about an empty query and calls the engine not at all', async () => {
    const spy: Spy = { rank: 0, space: 0, net: 0 };
    const search = searchOver([{ id: 'a', name: 'Спринт' }], [{ id: 'b', name: 'Board' }], spy);
    const index = smartCommandNames();
    const empty = await rankSmart(search, '   ', searchCtx(), index, kindIndex);
    expect(empty).toEqual({ query: '   ', commands: [], nodeIds: [], kindHits: [] });
    expect(spy.rank).toBe(0);
    expect(spy.space).toBe(0);
    expect(spy.net).toBe(0);
    const trimmed = await rankSmart(search, '', searchCtx(), index, kindIndex);
    expect(trimmed.query).toBe('');
    expect(trimmed.commands).toEqual([]);
    expect(trimmed.nodeIds).toEqual([]);
    expect(trimmed.kindHits).toEqual([]);
  });

  it('merges the spaces, keeps the order and the best kind score', async () => {
    const spy: Spy = { rank: 0, space: 0, net: 0 };
    const space = [
      { id: 'a', name: 'Спринт' },
      { id: 'b', name: 'Спринт 2' },
    ];
    const net = [
      { id: 'b', name: 'Спринт' },
      { id: 'c', name: 'Спринт план' },
    ];
    const search = searchOver(space, net, spy);
    const ranking = await rankSmart(search, 'Спринт', searchCtx(), smartCommandNames(), kindIndex);
    expect(spy.space).toBe(1);
    expect(spy.net).toBe(1);
    expect(ranking.nodeIds).toEqual(['a', 'b', 'c']);
    expect(ranking.query).toBe('Спринт');
    expect(new Set(ranking.nodeIds).size).toBe(ranking.nodeIds.length);
    const kinds = new Set(ranking.kindHits.map((k) => k.kind));
    expect(kinds.size).toBe(ranking.kindHits.length);
  });

  it('drops short-query typo command noise so exact nodes like Бета and реки win', async () => {
    const spy: Spy = { rank: 0, space: 0, net: 0 };
    const search = searchOver(
      [
        { id: 'b', name: 'Бета' },
        { id: 'r', name: 'Эскиз реки' },
      ],
      [],
      spy,
    );
    const cmdIndex = smartCommandNames();
    const beta = await rankSmart(search, 'Бета', searchCtx(), cmdIndex, kindIndex);
    expect(beta.commands).toEqual([]);
    expect(beta.nodeIds).toEqual(['b']);
    const river = await rankSmart(search, 'реки', searchCtx(), cmdIndex, kindIndex);
    expect(river.commands).toEqual([]);
    expect(river.nodeIds).toEqual(['r']);
    // Even with no matching nodes, short 4-letter words must not surface typo-only commands.
    const water = await rankSmart(search, 'Вода', searchCtx(), cmdIndex, kindIndex);
    expect(water.commands).toEqual([]);
  });

  it('keeps single-typo commands on longer queries when no nodes match, and enforces score floors', async () => {
    const spy: Spy = { rank: 0, space: 0, net: 0 };
    const cmdIndex = smartCommandNames();
    const emptySearch = searchOver([], [], spy);
    const typo = await rankSmart(emptySearch, 'покрасть', searchCtx(), cmdIndex, kindIndex);
    expect(typo.commands.map((c) => c.id)).toContain('canvas.colors');

    // When a node matches, typo-only command hits (<380) step aside for the node.
    const nodeSearch = searchOver([{ id: 'n', name: 'Покрасть стены' }], [], spy);
    const withNode = await rankSmart(nodeSearch, 'покрасть', searchCtx(), cmdIndex, kindIndex);
    expect(withNode.nodeIds).toEqual(['n']);
    expect(withNode.commands).toEqual([]);

    // Exact boundary scores: 5-char query uses strict floor (380), 6-char without nodes uses typo floor (180).
    const fixedRank = (score: number, nodeHits: string[]): MenuSearch =>
      ({
        rank: async () => [{ index: 0, score }],
        query: async (scope: string) => (scope === 'space' ? nodeHits : []),
      }) as unknown as MenuSearch;
    const oneCmd: CommandIndex = { names: ['x'], of: [0] };
    expect(
      (
        await rankSmart(
          fixedRank(MIN_COMMAND_SCORE_STRICT, []),
          '12345',
          searchCtx(),
          oneCmd,
          kindIndex,
        )
      ).commands.length,
    ).toBe(1);
    expect(
      (
        await rankSmart(
          fixedRank(MIN_COMMAND_SCORE_STRICT - 1, []),
          '12345',
          searchCtx(),
          oneCmd,
          kindIndex,
        )
      ).commands.length,
    ).toBe(0);
    expect(
      (
        await rankSmart(
          fixedRank(MIN_COMMAND_SCORE_TYPO, []),
          '123456',
          searchCtx(),
          oneCmd,
          kindIndex,
        )
      ).commands.length,
    ).toBe(1);
    expect(
      (
        await rankSmart(
          fixedRank(MIN_COMMAND_SCORE_TYPO - 1, []),
          '123456',
          searchCtx(),
          oneCmd,
          kindIndex,
        )
      ).commands.length,
    ).toBe(0);
  });
});

describe('buildSmartRows', () => {
  const kindLabelOf = (locale: Locale, kind: NodeKind): string =>
    t(locale, KINDS.find((k) => k.kind === kind)?.key ?? ('kind.note' as const));

  it('offers the canvas and the visited nodes for an empty query', () => {
    const rows = buildSmartRows({
      locale: 'ru',
      query: '',
      ranking: null,
      context: ctx({ selected: 0, view: '2d' }),
      nodes: nodeMap(),
      visited: [node({ id: 'a', name: 'Мельница' }), node({ id: 'b', name: 'Дневник' })],
      selectedId: null,
      kindIndex,
    });
    expect(rows.length).toBeLessThanOrEqual(SMART_LIMIT);
    expect(sections(rows)).not.toContain('create');
    const ids = actionIds(rows);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toContain('canvas.create');
    expect(ids).not.toContain('canvas.colors');
    const nodes = rows.filter((r) => r.section === 'nodes');
    expect(nodes.length).toBe(2);
    for (const n of nodes) expect(n.section === 'nodes' && n.secondaryAction).toBe('place');
  });

  it('offers the selection actions and link/place for an empty query with a choice', () => {
    const rows = buildSmartRows({
      locale: 'ru',
      query: '',
      ranking: null,
      context: ctx({ selected: 1, view: '2d' }),
      nodes: nodeMap(),
      visited: [node({ id: 'a', name: 'Мельница' }), node({ id: 'sel', name: 'Спринт' })],
      selectedId: 'sel',
      kindIndex,
    });
    expect(rows.length).toBeLessThanOrEqual(SMART_LIMIT);
    expect(sections(rows)).not.toContain('create');
    const ids = actionIds(rows);
    expect(ids).toContain('canvas.colors');
    expect(ids).toContain('canvas.icons');
    for (const r of rows) {
      if (r.section !== 'nodes') continue;
      expect(r.secondaryAction, r.node.id).toBe(r.node.id === 'sel' ? 'place' : 'link');
    }
  });

  it('offers the map commands on the star map', () => {
    const rows = buildSmartRows({
      locale: 'ru',
      query: '',
      ranking: null,
      context: ctx({ view: '3d', selected: 0 }),
      nodes: nodeMap(),
      visited: [node({ id: 'a', name: 'Архитектура' })],
      selectedId: 'a',
      kindIndex,
    });
    expect(rows.length).toBeLessThanOrEqual(SMART_LIMIT);
    const ids = actionIds(rows);
    expect(ids).toContain('map.overview');
    expect(ids).not.toContain('canvas.create');
    const nodeRows = rows.filter((r) => r.section === 'nodes');
    expect(nodeRows.length).toBe(1);
    for (const r of nodeRows) expect(r.section === 'nodes' && r.secondaryAction).toBe('place');
  });

  it('lays a query out as actions, nodes and a created note', () => {
    const nodes = nodeMap(
      node({ id: 'a', name: 'Спринт план' }),
      node({ id: 'b', name: 'Спринты' }),
    );
    const rows = buildSmartRows({
      locale: 'ru',
      query: '  спринт  ',
      ranking: {
        query: 'спринт',
        commands: [commandOf('canvas.cut'), commandOf('canvas.copy')],
        nodeIds: ['a', 'b', 'missing'],
        kindHits: [],
      },
      context: ctx({ selected: 2 }),
      nodes,
      visited: [],
      selectedId: null,
      kindIndex,
    });
    expect(rows.length).toBeLessThanOrEqual(SMART_LIMIT);
    expect(sections(rows)).toEqual(['actions', 'actions', 'nodes', 'nodes', 'create']);
    expect(actionIds(rows)).toEqual(['canvas.cut', 'canvas.copy']);
    const last = rows[rows.length - 1];
    if (last?.section !== 'create') throw new Error('no create row');
    expect(last.kind).toBe('note');
    expect(last.name).toBe('спринт');
    expect(last.rename).toBe(false);
    expect(last.label).toBe(t('ru', 'menu.noteNamed', { q: 'спринт' }));
  });

  it('hides «Создать» for an exact node name', () => {
    const rows = buildSmartRows({
      locale: 'ru',
      query: '  Мельница ',
      ranking: { query: 'мельница', commands: [], nodeIds: ['a'], kindHits: [] },
      context: ctx({ selected: 0 }),
      nodes: nodeMap(node({ id: 'a', name: 'Мельница' })),
      visited: [],
      selectedId: null,
      kindIndex,
    });
    expect(sections(rows)).toEqual(['nodes']);
    expect(rows.length).toBe(1);
  });

  it('hides «Создать» when the caller forbids it', () => {
    const rows = buildSmartRows({
      locale: 'ru',
      query: 'канбан Спринт',
      ranking: { query: 'канбан Спринт', commands: [], nodeIds: [], kindHits: [] },
      context: ctx({ selected: 0 }),
      nodes: nodeMap(),
      visited: [],
      selectedId: null,
      kindIndex,
      allowCreate: false,
    });
    expect(rows).toEqual([]);
  });

  it('creates the kind it read and a note beside it', () => {
    const rows = buildSmartRows({
      locale: 'ru',
      query: 'канбан Спринт',
      ranking: { query: 'канбан Спринт', commands: [], nodeIds: [], kindHits: [] },
      context: ctx({ selected: 0 }),
      nodes: nodeMap(),
      visited: [],
      selectedId: null,
      kindIndex,
    });
    expect(rows.length).toBe(2);
    expect(sections(rows)).toEqual(['create', 'create']);
    const first = rows[0];
    const second = rows[1];
    if (first?.section !== 'create' || second?.section !== 'create')
      throw new Error('no create rows');
    expect(first.kind).toBe('board');
    expect(first.name).toBe('Спринт');
    expect(first.rename).toBe(false);
    expect(first.label).toBe(`${kindLabelOf('ru', 'board')}: Спринт`);
    expect(second.kind).toBe('note');
    expect(second.name).toBe('канбан Спринт');
  });

  it('creates the top kind for a strong kind hit', () => {
    const rows = buildSmartRows({
      locale: 'en',
      query: 'checklist',
      ranking: {
        query: 'checklist',
        commands: [],
        nodeIds: [],
        kindHits: [{ kind: 'checklist', score: 900 }],
      },
      context: ctx({ selected: 0 }),
      nodes: nodeMap(),
      visited: [],
      selectedId: null,
      kindIndex,
    });
    expect(rows.length).toBe(2);
    const first = rows[0];
    if (first?.section !== 'create') throw new Error('no create row');
    expect(first.kind).toBe('checklist');
    expect(first.rename).toBe(true);
    expect(first.name).toBe(kindLabelOf('en', 'checklist'));
  });

  it('gives the commands the room when only they match', () => {
    const wanted = [
      commandOf('canvas.cut'),
      commandOf('canvas.layout'),
      commandOf('canvas.copy'),
      commandOf('canvas.undo'),
      commandOf('canvas.redo'),
    ];
    for (const c of wanted) {
      expect(available(c, ctx({ selected: 2, canUndo: true, canRedo: true })), c.id).toBe(true);
    }
    const rows = buildSmartRows({
      locale: 'ru',
      query: 'вырезать',
      ranking: {
        query: 'вырезать',
        commands: wanted,
        nodeIds: [],
        kindHits: [],
      },
      context: ctx({ selected: 2, canUndo: true, canRedo: true, view: '2d' }),
      nodes: nodeMap(),
      visited: [],
      selectedId: null,
      kindIndex,
      allowCreate: false,
    });
    expect(sections(rows)).toEqual(['actions', 'actions', 'actions', 'actions', 'actions']);
    expect(rows.length).toBeLessThanOrEqual(SMART_LIMIT);
  });

  it('gives the nodes the room when only they match', () => {
    const nodes = nodeMap(
      node({ id: 'n1', name: 'Спринт' }),
      node({ id: 'n2', name: 'Спринт 2' }),
      node({ id: 'n3', name: 'Спринт 3' }),
      node({ id: 'n4', name: 'Спринт 4' }),
      node({ id: 'n5', name: 'Спринт 5' }),
      node({ id: 'n6', name: 'Спринт 6' }),
    );
    const rows = buildSmartRows({
      locale: 'ru',
      query: 'спринт',
      ranking: {
        query: 'спринт',
        commands: [],
        nodeIds: ['n1', 'n2', 'n3', 'n4', 'n5', 'n6'],
        kindHits: [],
      },
      context: ctx({ selected: 0 }),
      nodes,
      visited: [],
      selectedId: null,
      kindIndex,
      allowCreate: false,
    });
    expect(sections(rows)).toEqual(['nodes', 'nodes', 'nodes', 'nodes', 'nodes', 'nodes']);
    expect(rows.length).toBeLessThanOrEqual(SMART_LIMIT);
  });

  it('never shows more than the limit and never a row twice', () => {
    const nodes = nodeMap(
      node({ id: 'a', name: 'Спринт план' }),
      node({ id: 'b', name: 'Спринты' }),
    );
    const rows = buildSmartRows({
      locale: 'ru',
      query: 'спринт',
      ranking: {
        query: 'спринт',
        commands: [commandOf('canvas.cut'), commandOf('canvas.copy')],
        nodeIds: ['a', 'b'],
        kindHits: [],
      },
      context: ctx({ view: '2d', selected: 2 }),
      nodes,
      visited: [node({ id: 'a', name: 'Спринт план' })],
      selectedId: null,
      kindIndex,
      allowCreate: false,
    });
    expect(rows.length).toBeLessThanOrEqual(SMART_LIMIT);
    expect(rows.map((r) => r.id)).toEqual([...new Set(rows.map((r) => r.id))]);
    const locale: Locale = 'en';
    expect(t(locale, 'menu.noteNamed', { q: 'a' }).length).toBeGreaterThan(0);
    expect(titleOf('ru', commandOf('canvas.cut')).length).toBeGreaterThan(0);
  });
});

describe('the smart search keeps to the same rules as the palette', () => {
  it('drops a command that cannot run now', () => {
    const c = commandOf('canvas.colors');
    expect(available(c, ctx({ selected: 0 }))).toBe(false);
    expect(whyNot(c, ctx({ selected: 0 }))).toBe('cmd.why.selection');
    const rows = buildSmartRows({
      locale: 'ru',
      query: 'покрасить',
      ranking: { query: 'покрасить', commands: [c], nodeIds: [], kindHits: [] },
      context: ctx({ selected: 0 }),
      nodes: nodeMap(),
      visited: [],
      selectedId: null,
      kindIndex,
      allowCreate: false,
    });
    expect(rows.filter((r) => r.section === 'actions')).toEqual([]);
    expect(rows.length).toBeLessThanOrEqual(SMART_LIMIT);
  });

  it('titles the action rows in the caller’s language', () => {
    const rows = buildSmartRows({
      locale: 'en',
      query: '',
      ranking: null,
      context: ctx({ selected: 0 }),
      nodes: nodeMap(),
      visited: [],
      selectedId: null,
      kindIndex,
    });
    for (const r of rows) {
      if (r.section !== 'actions') continue;
      expect(r.title).toBe(titleOf('en', r.command));
      expect(r.id).toBe(`action:${r.command.id}`);
      expect(typeof r.key).toBe('string');
    }
    expect(rows.length).toBeGreaterThan(0);
  });
});
