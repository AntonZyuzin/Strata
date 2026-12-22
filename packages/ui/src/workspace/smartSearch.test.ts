import { readFileSync } from 'node:fs';
import { type Locale, type MessageKey, t } from '@strata/i18n';
import {
  type Found,
  loadSearch,
  NameIndex,
  type Ranked,
  rankByName,
  type SearchContext,
} from '@strata/search';
import { beforeAll, describe, expect, it } from 'vitest';
import { commandContext } from './commandContext.fixture';
import { type AppActions, COMMANDS, titleOf } from './commands';
import {
  COMMAND_SCORE,
  COMMAND_SCORE_TYPO,
  choiceOf,
  isFilter,
  KINDS,
  LIST_ROWS,
  type NodeActs,
  parseCreateIntent,
  pathNodeRow,
  rankSmart,
  SMART_ALIASES,
  type SmartAsk,
  type SmartEngine,
  type SmartInput,
  type SmartNode,
  type SmartRow,
  smartCommandNames,
  smartKindNames,
  smartRows,
  smartWords,
  VISITED_ROWS,
  wiredFrom,
} from './smartSearch';

beforeAll(async () => {
  const wasm = new URL('../../../search/pkg/strata_search_bg.wasm', import.meta.url);
  await loadSearch(readFileSync(wasm));
});

/** The engine as the worker answers, here on the test's thread. */
function engineOf(
  space: readonly SmartNode[],
  net: readonly SmartNode[] = space.filter((n) => n.here),
): SmartEngine {
  const all: Record<string, NameIndex> = {
    space: new NameIndex(space.map((n) => ({ id: n.id, name: n.name, kind: n.kind, parent: 'r' }))),
    net: new NameIndex(net.map((n) => ({ id: n.id, name: n.name, kind: n.kind, parent: 'r' }))),
  };
  const none: Found = { ids: [], unknown: [], text: '' };
  return {
    rank: async (q, names, limit) => rankByName(q, names, limit),
    query: async (collection, q, ctx) => all[collection]?.query(q, ctx) ?? [],
    find: async (collection, q, cased, scope) => all[collection]?.find(q, cased, scope) ?? none,
  };
}

const node = (id: string, name: string, over: Partial<SmartNode> = {}): SmartNode => ({
  id,
  name,
  kind: 'note',
  where: 'Игра',
  ...over,
});

/** `mill` and `sound` are on the canvas, the others elsewhere. */
const SPACE: readonly SmartNode[] = [
  node('mill', 'Мельница', { here: true }),
  node('sound', 'Звук 3', { here: true }),
  node('design', 'Звуковой дизайн', { kind: 'network', where: 'Игра / Аудио' }),
  node('beta', 'Бета'),
  node('river', 'Эскиз реки', { kind: 'board' }),
];

const askOf = (space: readonly SmartNode[], over: Partial<SmartAsk> = {}): SmartAsk => ({
  lead: 'nodes',
  nodes: new Map(space.map((n) => [n.id, n])),
  templates: [],
  ghosts: [],
  trash: [],
  commands: true,
  canvas: true,
  context: {},
  light: 'net',
  ...over,
});

const goes = (): NodeActs => ({ enter: 'go', shift: 'open', alt: null });

/** The tab bar's steps, for the commands that need the bar. */
const APP: AppActions = {
  open: () => undefined,
  create: () => undefined,
  home: () => undefined,
  settings: () => undefined,
  welcome: () => undefined,
  vault: () => undefined,
};

/** The window's rows for a query, after the engine's answer. */
async function rowsOf(
  query: string,
  ask: Partial<SmartAsk> = {},
  over: Partial<SmartInput> = {},
  space: readonly SmartNode[] = SPACE,
): Promise<SmartRow[]> {
  const asked = askOf(space, ask);
  return smartRows({
    ...asked,
    locale: 'ru',
    query,
    ranking: await rankSmart(engineOf(space), query, asked),
    visited: [],
    context: commandContext(),
    acts: goes,
    creates: true,
    ...over,
  });
}

const labels = (rows: readonly SmartRow[]) => rows.map((r) => r.label);
const heads = (rows: readonly SmartRow[]) =>
  rows.map((r) => r.head).filter((h, i, all) => h !== all[i - 1]);
const commandsIn = (rows: readonly SmartRow[]) =>
  rows.flatMap((r) => (r.t === 'command' ? [r.command.id] : []));

/** The commands a query finds, best first, asked for by `Ctrl+P` over an empty workspace. */
const commandsFor = async (q: string) =>
  (await rankSmart(engineOf([]), q, askOf([], { lead: 'commands' }))).commands.map(
    (c) => c.command.id,
  );

describe('the dictionary of the search window (09 §3.5)', () => {
  it('has a ru and an en phrase for every command and every kind, and for nothing else', () => {
    expect(Object.keys(SMART_ALIASES.commands).sort()).toEqual(COMMANDS.map((c) => c.id).sort());
    expect(Object.keys(SMART_ALIASES.kinds).sort()).toEqual(KINDS.map((k) => k.kind).sort());
    const entries = { ...SMART_ALIASES.commands, ...SMART_ALIASES.kinds };
    for (const [id, entry] of Object.entries(entries)) {
      for (const words of [entry.ru, entry.en]) {
        expect(words.length, id).toBeGreaterThanOrEqual(3);
        for (const word of words) expect(word.trim(), id).not.toBe('');
      }
    }
  });

  it('leaves the title of a command to it: no phrase of another says the same', () => {
    // One of the canvas and one of the star map may: only one of the two can run.
    const view = (id: string) => /^(canvas|map)\./.exec(id)?.[1];
    const titles = COMMANDS.flatMap((c) =>
      (['ru', 'en'] as const).map((l) => ({ id: c.id, title: titleOf(l, c).toLowerCase() })),
    );
    for (const [id, entry] of Object.entries(SMART_ALIASES.commands)) {
      const own = titles.flatMap((x) => (x.id === id ? [x.title] : []));
      const taken = [...entry.ru, ...entry.en].filter(
        (word) =>
          !own.includes(word) &&
          titles.some(
            (x) => x.title === word && (!view(x.id) || !view(id) || view(x.id) === view(id)),
          ),
      );
      expect(taken, id).toEqual([]);
    }
  });

  it('lists each word of a command and of a kind once, its titles first', () => {
    for (const index of [smartCommandNames(), smartKindNames()]) {
      const words = index.names.map((n, i) => `${String(index.of[i])}:${n.toLowerCase()}`);
      expect(index.of).toHaveLength(index.names.length);
      expect(index.title).toHaveLength(index.names.length);
      if (typeof index.of[0] === 'string') expect(new Set(words).size).toBe(words.length);
    }
    const { names, of, title } = smartCommandNames();
    for (const c of COMMANDS) {
      const own = names.flatMap((n, i) => (of[i] === c ? [[n.toLowerCase(), title[i]]] : []));
      expect(new Set(own.map(([n]) => n)).size, c.id).toBe(own.length);
      expect(own[0], c.id).toEqual([titleOf('ru', c).toLowerCase(), true]);
    }
  });
});

describe('commands in plain words (09 §3.5)', () => {
  it.each([
    ['покрасить', 'canvas.colors'],
    ['сделать цветным', 'canvas.colors'],
    ['навести порядок', 'canvas.layout'],
    ['вычистить корзину', 'app.emptyTrash'],
    ['удалить навсегда', 'canvas.deleteEverywhere'],
    ['перенести', 'canvas.cut'],
    ['скопировать', 'canvas.copy'],
    ['добавить ноду', 'canvas.create'],
    ['раздвинуть по ширине', 'canvas.distributeX'],
    ['gjrhfcbnm', 'canvas.colors'],
    ['отменить', 'canvas.undo'],
    ['настройки', 'app.settings'],
    ['recolor', 'canvas.colors'],
    ['paint node', 'canvas.colors'],
    ['nuke it', 'canvas.deleteEverywhere'],
    ['space out evenly', 'canvas.distributeX'],
    ['copy to clipboard', 'canvas.copy'],
    ['add box', 'canvas.create'],
    ['relocate', 'canvas.cut'],
    ['trash it', 'canvas.deleteEverywhere'],
  ])('«%s» — %s first', async (q, id) => {
    expect((await commandsFor(q))[0]).toBe(id);
  });

  it('finds none for a name that is not near one', async () => {
    for (const q of ['Мельница', 'Дневник', 'Бета', 'реки', 'Вода']) {
      expect(await commandsFor(q), q).toEqual([]);
    }
  });

  it('does not guess at a phrase by three letters', async () => {
    // «get rid», «get closer»: phrases begun, none of them asked for.
    expect(await commandsFor('get')).toEqual([]);
    // «баг» in the other layout is «,fu»: no initials of «full view» (09 §2.4).
    expect(await commandsFor('баг')).toEqual([]);
    // A title begun and a whole word are no guess.
    expect(await commandsFor('мин')).toContain('canvas.minimap');
    expect((await commandsFor('fix'))[0]).toBe('map.pin');
  });

  it('lets a typo find a command only where no node has the query', async () => {
    expect(await commandsFor('покрасть')).toContain('canvas.colors');
    const space = [node('n', 'Покрасть стены')];
    const r = await rankSmart(engineOf(space), 'покрасть', askOf(space));
    expect(r.nodeIds).toEqual(['n']);
    expect(r.commands).toEqual([]);
  });

  it('keeps the floors of a score: a part of a word, or a typo of a longer query', async () => {
    const scored = (score: number): SmartEngine => ({
      rank: async () => [{ index: 0, score }],
      query: async () => [],
      find: async () => ({ ids: [], unknown: [], text: '' }),
    });
    const found = async (q: string, score: number) => {
      const r = await rankSmart(scored(score), q, askOf([], { lead: 'commands' }));
      return r.commands.length;
    };
    expect(await found('12345', COMMAND_SCORE)).toBe(1);
    expect(await found('12345', COMMAND_SCORE - 1)).toBe(0);
    expect(await found('123456', COMMAND_SCORE_TYPO)).toBe(1);
    expect(await found('123456', COMMAND_SCORE_TYPO - 1)).toBe(0);
  });
});

describe('parseCreateIntent (☑ Q-06-20)', () => {
  const intent = (q: string) => parseCreateIntent(q, smartWords().kinds);

  it('reads «вид: имя» in either language', () => {
    expect(intent('доска: Спринт')).toEqual({ kind: 'board', name: 'Спринт', told: true });
    expect(intent('task: Fix bug')).toEqual({ kind: 'task', name: 'Fix bug', told: true });
    expect(intent('доска:')).toEqual({ kind: 'board', name: '', told: true });
    // A colloquial word before «:» may as well begin a name.
    expect(intent('канбан: Спринт')).toEqual({ kind: 'board', name: 'Спринт', told: false });
  });

  it('reads a kind in plain words before the name', () => {
    expect(intent('вайтборд Архитектура')).toMatchObject({ kind: 'board', name: 'Архитектура' });
    expect(intent('туду Купить молоко')).toMatchObject({ kind: 'task', name: 'Купить молоко' });
    expect(intent('tick boxes Groceries')).toMatchObject({ kind: 'checklist', name: 'Groceries' });
    expect(intent('  канбан  Спринт  ')).toMatchObject({ kind: 'board', name: 'Спринт' });
    expect(intent('канбан')).toEqual({ kind: 'board', name: '', told: false });
  });

  it('leaves an ordinary name alone', () => {
    for (const q of ['', '   ', 'Мельница', 'ab', 'ab cd', ': Спринт']) {
      expect(intent(q), q).toBeNull();
    }
  });
});

describe('isFilter (09 §3.3)', () => {
  it('knows a mask, a whole name, a kind, a flag and an exclusion', () => {
    for (const q of ['Звук*', 'зв?к', '"Бета"', '@задача', 'звук @доска', '+ключевая', '-реки']) {
      expect(isFilter(q), q).toBe(true);
    }
  });

  it('takes a name with a dash, a mail or its own question mark for a name', () => {
    for (const q of ['Санкт-Петербург', 'план - черновик', 'a@b.ru', 'C++', 'Кто здесь?', '"']) {
      expect(isFilter(q), q).toBe(false);
    }
  });
});

describe('rankSmart (09 §2.7)', () => {
  it('asks the engine nothing for an empty query', async () => {
    let asked = 0;
    const count = async () => {
      asked += 1;
      return [];
    };
    const engine: SmartEngine = {
      rank: count,
      query: count,
      find: async () => {
        asked += 1;
        return { ids: [], unknown: [], text: '' };
      },
    };
    const r = await rankSmart(engine, '   ', askOf(SPACE));
    expect(r).toMatchObject({ query: '   ', commands: [], nodeIds: [], kinds: [], lit: null });
    expect(asked).toBe(0);
  });

  it('adds the nodes just made on the canvas to those of the workspace, each once', async () => {
    const fresh = node('new', 'Звук новый', { here: true });
    const net = [...SPACE.filter((n) => n.here), fresh];
    const r = await rankSmart(engineOf(SPACE, net), 'звук', askOf([...SPACE, fresh]));
    expect([...r.nodeIds].sort()).toEqual(['design', 'new', 'sound']);
    expect(r.nodeIds.at(-1)).toBe('new');
  });

  it('ranks by the network on the canvas and by the visits (09 §2.5)', async () => {
    const asked: [string, SearchContext | undefined][] = [];
    const engine: SmartEngine = {
      ...engineOf(SPACE),
      query: async (collection, _q, ctx) => {
        asked.push([collection, ctx]);
        return [];
      },
    };
    const context = { here: 'n1', visits: { a: { at: 1, count: 2 } }, now: 5 };
    await rankSmart(engine, 'звук', askOf(SPACE, { context }));
    expect(asked.map(([c]) => c).sort()).toEqual(['net', 'space']);
    expect(asked.find(([c]) => c === 'space')?.[1]).toMatchObject(context);
    // The star map has no canvas under it.
    asked.length = 0;
    await rankSmart(engine, 'звук', askOf(SPACE, { canvas: false, light: 'space' }));
    expect(asked.map(([c]) => c)).toEqual(['space']);
  });

  it('gives a filter all it matches, this canvas first, and no commands', async () => {
    const r = await rankSmart(engineOf(SPACE), 'звук*', askOf(SPACE));
    expect(r).toMatchObject({ filtered: true, nodeIds: ['sound', 'design'], commands: [] });
    expect((await rankSmart(engineOf(SPACE), '@доска', askOf(SPACE))).nodeIds).toEqual(['river']);
  });

  it('matches nothing by a word the engine does not know, not every node', async () => {
    const r = await rankSmart(engineOf(SPACE), '@вася', askOf(SPACE));
    expect(r.filtered).toBe(false);
    expect(r.nodeIds).toEqual([]);
    expect(r.lit).toBeNull();
  });

  it('falls back to the nearest names when a filter matches none (☑ Q-09-4)', async () => {
    const r = await rankSmart(engineOf(SPACE), '-реки мельнца', askOf(SPACE));
    expect(r.filtered).toBe(false);
    expect(r.nodeIds[0]).toBe('mill');
  });

  it('lights what holds the query word for word, from the second letter on (07 §4.5)', async () => {
    const lit = async (q: string, over: Partial<SmartAsk> = {}) =>
      (await rankSmart(engineOf(SPACE), q, askOf(SPACE, over))).lit;
    expect(await lit('зв')).toEqual(['sound']);
    expect(await lit('з')).toBeNull();
    expect(await lit('звук', { light: 'space' })).toEqual(['sound', 'design']);
    expect(await lit('звук', { light: null })).toBeNull();
    // A command or a new node is asked for: the canvas stays as it is.
    expect(await lit('звук', { lead: 'commands' })).toBeNull();
    expect(await lit('звук', { lead: 'create' })).toBeNull();
  });

  it('takes a new node’s name as it is typed, not as a filter (06 §5.2)', async () => {
    const r = await rankSmart(engineOf(SPACE), '- звук', askOf(SPACE, { lead: 'create' }));
    expect(r.filtered).toBe(false);
    const [first] = await rowsOf('-реки', { lead: 'create' });
    expect(first).toMatchObject({ t: 'create', kind: 'note', name: '-реки' });
  });
});

describe('the rows with no query (09 §3.4)', () => {
  const visited = Array.from({ length: 9 }, (_, i) => node(`v${i}`, `Нода ${i}`));

  it('to find: the nodes visited last, then a few commands for what is chosen', async () => {
    const rows = await rowsOf('', {}, { visited });
    expect(heads(rows)).toEqual(['search.recent', 'search.commands']);
    expect(labels(rows).slice(0, VISITED_ROWS)).toEqual(
      visited.slice(0, VISITED_ROWS).map((n) => n.name),
    );
    expect(commandsIn(rows)).toContain('canvas.create');
    expect(commandsIn(rows)).not.toContain('canvas.colors');

    const chosen = commandContext({ selected: 1, current: 'mill' });
    const withOne = commandsIn(await rowsOf('', {}, { visited, context: chosen }));
    expect(withOne).toEqual(expect.arrayContaining(['canvas.colors', 'canvas.icons']));
    const map = commandsIn(await rowsOf('', {}, { context: commandContext({ view: '3d' }) }));
    expect(map).toContain('map.overview');
    expect(map).not.toContain('canvas.create');
  });

  it('for commands: those run last, then all that can run now, by groups', async () => {
    const recent = ['canvas.layout', 'canvas.colors', 'gone'];
    const rows = await rowsOf('', { lead: 'commands' }, { recent });
    // «Цвет…» needs a node chosen: it cannot run, so it is not here.
    expect(rows[0]).toMatchObject({ head: 'search.recent', command: { id: 'canvas.layout' } });
    expect(rows[1]?.head).not.toBe('search.recent');
    const ids = commandsIn(rows);
    expect(ids).toHaveLength(rows.length);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain('canvas.colors');
    expect(rows.every((r) => r.t === 'command' && r.why === null)).toBe(true);
  });

  it('for a new node: the seven kinds, the folder first, then the templates by name', async () => {
    const templates = [
      node('t2', 'Релиз', { kind: 'network' }),
      node('t1', 'Баг', { kind: 'project' }),
    ];
    const rows = await rowsOf('', { lead: 'create', templates });
    expect(labels(rows)).toEqual([
      'Папка',
      'Проект',
      'Задача',
      'Заметка',
      'Доска',
      'Список',
      'Ассет',
      'Баг',
      'Релиз',
    ]);
    expect(rows[7]).toMatchObject({ head: 'search.templates', detail: 'Проект' });
    const many = Array.from({ length: 80 }, (_, i) => node(`t${i}`, `Шаблон ${i}`));
    const long = await rowsOf('', { lead: 'create', templates: many });
    expect(long.filter((r) => r.t === 'template')).toHaveLength(LIST_ROWS);
    expect(long.at(-1)).toMatchObject({ t: 'more', label: 'Ещё 30' });
  });

  it('for a ghost: the kinds for a node of its name (06 §14)', async () => {
    const rows = await rowsOf('', { lead: 'create' }, { named: 'Идея', locale: 'en' });
    expect(labels(rows)).toEqual(
      ['Folder', 'Project', 'Task', 'Note', 'Board', 'List', 'Asset'].map((k) => `${k}: Идея`),
    );
    expect(rows.every((r) => r.t === 'create' && r.name === 'Идея' && !r.rename)).toBe(true);
  });
});

describe('the rows of a query (09 §3.2)', () => {
  it('to find: the nodes, then the commands, then a note so named', async () => {
    const rows = await rowsOf('звук');
    expect(labels(rows)).toEqual(['Звук 3', 'Звуковой дизайн', 'Заметка «звук»']);
    // On this canvas it says so, elsewhere — where it lies.
    expect(rows.map((r) => r.detail)).toEqual(['на этом холсте', 'Игра / Аудио', '']);
    expect(heads(rows)).toEqual(['search.nodes', 'search.create']);
  });

  it('has no rows for a query the engine has not answered yet', async () => {
    const ranking = await rankSmart(engineOf(SPACE), 'зву', askOf(SPACE));
    expect(await rowsOf('звук', {}, { ranking })).toEqual([]);
    expect(await rowsOf('звук', {}, { ranking: null })).toEqual([]);
  });

  it('puts what the key asked for first, but not over what is named exactly', async () => {
    const space = [node('undo', 'Отменить встречу', { here: true }), node('x', 'Не отменить')];
    // Begun by the query, both of them: the key decides.
    expect((await rowsOf('отмен', {}, {}, space))[0]?.t).toBe('node');
    const context = commandContext({ canUndo: true });
    expect((await rowsOf('отмен', { lead: 'commands' }, { context }, space))[0]).toMatchObject({
      t: 'command',
      command: { id: 'canvas.undo' },
    });
    // Named exactly: a command by `Ctrl+F`, a node by `Ctrl+P`.
    const near = [node('s', 'Настройка звука', { here: true })];
    const app = { context: commandContext({ app: APP }) };
    expect((await rowsOf('настройки', {}, app, near))[0]).toMatchObject({
      t: 'command',
      command: { id: 'app.settings' },
    });
    expect((await rowsOf('мельница', { lead: 'commands' }))[0]).toMatchObject({
      t: 'node',
      node: { id: 'mill' },
    });
  });

  it('says how many a group does not show, and shows them when asked (09 §3.2)', async () => {
    const rain = (n: number, over: Partial<SmartNode> = {}) =>
      Array.from({ length: n }, (_, i) => node(`r${i}`, `Дождь ${i + 1}`, over));
    const shown = async (q: string, n: number, added = 0) => {
      const more = new Map<MessageKey, number>([['search.nodes', added]]);
      const rows = await rowsOf(q, {}, { more }, rain(n));
      return [rows.filter((r) => r.t === 'node').length, rows.find((r) => r.t === 'more')?.label];
    };
    expect(await shown('дождь', 10)).toEqual([10, undefined]);
    // One left is shown: «Ещё 1» would only take its place.
    expect(await shown('дождь', 11)).toEqual([11, undefined]);
    expect(await shown('дождь', 13)).toEqual([10, 'Ещё 3']);
    expect(await shown('дождь', 13, LIST_ROWS)).toEqual([13, undefined]);
    expect(await shown('дождь', 200)).toEqual([10, 'Ещё 190']);
    expect(await shown('дождь', 200, LIST_ROWS)).toEqual([60, 'Ещё 140']);
    // A filter's too, and it is the last row of its group.
    expect(await shown('дождь*', 80)).toEqual([LIST_ROWS, 'Ещё 30']);
    const here = await rowsOf('дождь', {}, {}, rain(13, { here: true }));
    expect(labels(here).slice(9)).toEqual([
      expect.stringContaining('Дождь'),
      'Ещё 3',
      'Выделить на холсте 13 нод',
      'Заметка «дождь»',
    ]);
    // The other groups by the same rule: the trash, the templates, the ghosts.
    const trash = await rowsOf('дождь', { trash: rain(5) }, {}, []);
    expect(labels(trash.filter((r) => r.head === 'search.trash')).at(-1)).toBe('Ещё 2');
    const copies = await rowsOf('дождь', { templates: rain(5) }, {}, []);
    expect(labels(copies.filter((r) => r.head === 'search.templates')).at(-1)).toBe('Ещё 3');
    const ghosts = rain(5).map((n) => ({ id: `?${n.id}`, name: n.name, from: 'План' }));
    const named = await rowsOf('дождь', { ghosts }, { locale: 'en' }, []);
    expect(labels(named.filter((r) => r.head === 'search.ghosts')).at(-1)).toBe('3 more');
  });

  it('puts a command named by its title first though it cannot run: Enter runs no other for it', async () => {
    // «верни назад» is «Отменить»: with nowhere to go it was run by «назад».
    const nowhere = { context: commandContext({ canBack: false }) };
    const [grey, ...rest] = await rowsOf('назад', {}, nowhere);
    expect(grey).toMatchObject({
      t: 'command',
      command: { id: 'nav.back' },
      why: 'cmd.why.back',
      detail: t('ru', 'cmd.why.back'),
    });
    expect(rest.every((r) => r.t !== 'command' || r.why === null)).toBe(true);
    expect((await rowsOf('back', {}, { ...nowhere, locale: 'en' }))[0]).toMatchObject({
      command: { id: 'nav.back' },
      why: 'cmd.why.back',
    });
    // It runs where there is somewhere to go; a node so named is still found first.
    const back = { context: commandContext({ canBack: true }) };
    expect((await rowsOf('назад', {}, back))[0]).toMatchObject({
      command: { id: 'nav.back' },
      why: null,
    });
    const space = [node('n', 'Шаг назад')];
    expect((await rowsOf('назад', {}, nowhere, space))[0]).toMatchObject({ id: 'node:n' });
    // A word several commands share is no title: the one that can run stays first.
    expect(commandsIn(await rowsOf('история', {}, nowhere))[0]).toBe('nav.history');
    // Nor after `Tab`: the note so named, as for any word.
    const made = await rowsOf('назад', { lead: 'create' }, nowhere);
    expect(made[0]).toMatchObject({ t: 'create', kind: 'note', name: 'назад' });
    expect(made.some((r) => r.t === 'command' && r.why !== null)).toBe(false);
  });

  it('shows a command that cannot run grey with the reason when no other can', async () => {
    const rows = await rowsOf('покрасить');
    expect(rows[0]).toMatchObject({
      t: 'command',
      command: { id: 'canvas.colors' },
      why: 'cmd.why.selection',
      detail: t('ru', 'cmd.why.selection'),
      tail: '',
    });
    const context = commandContext({ selected: 1, current: 'mill' });
    const [first] = await rowsOf('покрасить', {}, { context });
    expect(first).toMatchObject({ why: null, detail: '', tail: 'C' });
  });

  it('offers what lies in the trash after the nodes, not where a node is made', async () => {
    const trash = [node('g', 'Звуки старые')];
    const rows = await rowsOf('звук', { trash });
    expect(heads(rows)).toEqual(['search.nodes', 'search.trash', 'search.create']);
    expect(rows.find((r) => r.t === 'trash')).toMatchObject({ label: 'Звуки старые' });
    const made = await rowsOf('звук', { trash, lead: 'create' });
    expect(made.some((r) => r.t === 'trash')).toBe(false);
  });

  it('offers to choose all it lit on the canvas; a filter — before its rows (09 §3.3)', async () => {
    const space = [
      node('a', 'Звук 1', { here: true }),
      node('b', 'Звук 2', { here: true }),
      node('c', 'Звук 4'),
    ];
    const typed = await rowsOf('звук', {}, {}, space);
    const all = typed.find((r) => r.t === 'all');
    expect(all).toMatchObject({ label: 'Выделить на холсте 2 ноды', ids: ['a', 'b'] });
    expect(typed.indexOf(all as SmartRow)).toBe(3);
    const mask = await rowsOf('звук*', {}, {}, space);
    expect(mask.map((r) => r.id)).toEqual(['all', 'node:a', 'node:b', 'node:c']);
    // One node needs no «all»; the star map chooses none.
    expect((await rowsOf('мельница')).some((r) => r.t === 'all')).toBe(false);
    const map = { context: commandContext({ view: '3d' }) };
    const lit = { light: 'space', canvas: false } as const;
    expect((await rowsOf('звук', lit, map, space)).some((r) => r.t === 'all')).toBe(false);
  });

  it('makes nothing where a node cannot go: the star map (08 §6.4)', async () => {
    expect(await rowsOf('Нет такой', {}, { creates: false })).toEqual([]);
  });
});

describe('what a query creates (06 §5.2)', () => {
  const create = (rows: readonly SmartRow[]) =>
    rows.flatMap((r) => (r.t === 'create' ? [`${r.kind}:${r.rename ? '' : r.name}`] : []));

  it('after `Tab`: a note so named first (✅ D1), then what there is', async () => {
    const rows = await rowsOf('звук', { lead: 'create' });
    expect(labels(rows)).toEqual(['Заметка «звук»', 'Звук 3', 'Звуковой дизайн']);
    expect(rows[0]).toMatchObject({ t: 'create', kind: 'note', name: 'звук', rename: false });
  });

  it('«вид: имя» in either language: that node, first in every window', async () => {
    for (const lead of ['create', 'nodes', 'commands'] as const) {
      const [ru] = await rowsOf('доска: Мудборд', { lead }, { locale: 'en' });
      expect(ru).toMatchObject({ kind: 'board', name: 'Мудборд', rename: false });
      const [en] = await rowsOf('task: Fix', { lead });
      expect(en).toMatchObject({ kind: 'task', name: 'Fix' });
      expect(create(await rowsOf('task: Fix', { lead }))).toEqual(['task:Fix']);
    }
    // Begun or with a typo too; a letter before «:» begins a name.
    expect(create(await rowsOf('зад: Полив', { lead: 'create' }))).toEqual(['task:Полив']);
    expect(create(await rowsOf('а: Полив', { lead: 'create' }))[0]).toBe('note:а: Полив');
  });

  it('a kind named whole is asked for, not a note so named', async () => {
    const [first, ...rest] = await rowsOf('доска', { lead: 'create' });
    expect(first).toMatchObject({ t: 'create', kind: 'board', rename: true });
    expect(create(rest)).not.toContain('note:доска');
    // A typo and the other layout find it, under the note (09 §2.4).
    expect(create(await rowsOf('дска', { lead: 'create' }))).toEqual(['note:дска', 'board:']);
    expect(create(await rowsOf('ljcrf', { lead: 'create' }))[0]).toBe('board:');
    // «План» is no «запланировать дело», «Идея» no «доска идей».
    expect(create(await rowsOf('План', { lead: 'create' }))).toEqual(['note:План']);
    expect(create(await rowsOf('Идея', { lead: 'create' }))).toEqual(['note:Идея']);
  });

  it('a kind in plain words: after the note by `Tab`, before it elsewhere', async () => {
    expect(create(await rowsOf('канбан Спринт', { lead: 'create' })).slice(0, 2)).toEqual([
      'note:канбан Спринт',
      'board:Спринт',
    ]);
    expect(create(await rowsOf('канбан Спринт')).slice(0, 2)).toEqual([
      'board:Спринт',
      'note:канбан Спринт',
    ]);
  });

  it('nothing of a name a node has exactly, unless a new one is asked for', async () => {
    expect(create(await rowsOf(' Мельница '))).toEqual([]);
    expect(create(await rowsOf('Мельница', { lead: 'create' }))[0]).toBe('note:Мельница');
  });

  it('a copy of a template, first when the query names it (05 §7)', async () => {
    const templates = [node('t1', 'Баг', { kind: 'project' }), node('t2', 'Релиз')];
    const [first] = await rowsOf('баг', { lead: 'create', templates });
    expect(first && choiceOf(first, 'go')).toEqual({
      t: 'template',
      id: 't1',
      kind: 'project',
      name: 'Баг',
    });
    expect(heads(await rowsOf('рел', { lead: 'create', templates }))).toEqual([
      'search.create',
      'search.templates',
    ]);
  });

  it('a ghost’s node, before the nodes there are (05 §8.5)', async () => {
    const ghosts = [
      { id: '?1', name: 'Звуковая карта', from: 'Заметка' },
      { id: '?2', name: 'Идея', from: 'Дневник' },
    ];
    const rows = await rowsOf('звуковая', { lead: 'create', ghosts });
    expect(heads(rows).slice(0, 3)).toEqual(['search.create', 'search.ghosts', 'search.nodes']);
    expect(rows.find((r) => r.t === 'ghost')).toMatchObject({
      label: 'Звуковая карта',
      detail: 'Заметка',
    });
    // The query names a ghost: no second note of that name.
    const exact = await rowsOf('Идея', { lead: 'create', ghosts });
    expect(exact[0]?.t).toBe('ghost');
    expect(create(exact)).not.toContain('note:Идея');
  });
});

describe('what a row does (06 §5.3)', () => {
  const only = async (q: string, act: 'go' | 'link' | 'place') => {
    const [row] = await rowsOf(q);
    return row ? choiceOf(row, act) : null;
  };

  it('goes to a node, wires it or places it here', async () => {
    expect(await only('мельница', 'go')).toEqual({ t: 'existing', id: 'mill', kind: 'note' });
    expect(await only('бета', 'link')).toMatchObject({ id: 'beta', link: true });
    expect(await only('бета', 'place')).toMatchObject({ id: 'beta', place: true });
  });

  it('leaves commands, the trash and «Выделить» to the screen', async () => {
    const [command] = await rowsOf('настройки');
    expect(command?.t).toBe('command');
    expect(command && choiceOf(command, 'go')).toBeNull();
  });

  it('says what it is wired from: the names, of more than three their number (06 §5.3)', () => {
    expect(wiredFrom('ru', ['Мельница'])).toBe('Нить от «Мельница»');
    expect(wiredFrom('ru', ['А', '', 'В'])).toBe('Нити от «А», «Без имени», «В»');
    expect(wiredFrom('ru', ['А', 'Б', 'В', 'Г', 'Д'])).toBe('Нити от «А», «Б», «В» и ещё 2');
    expect(wiredFrom('en', ['Mill'])).toBe('Wire from “Mill”');
    expect(wiredFrom('en', ['A', 'B', 'C', 'D'])).toBe('Wires from “A”, “B”, “C” and 1 more');
  });

  it('goes by the networks a typed path names (09 §4.4)', () => {
    const row = pathNodeRow(
      {
        id: 'mill',
        name: 'Мельница',
        kind: 'note',
        path: 'Река',
        hit: {
          kind: 'note',
          primary: true,
          path: [
            ['r', 'Игра'],
            ['river', 'Река'],
            ['mill', 'Мельница'],
          ],
        },
      },
      { locale: 'ru', nodes: new Map(SPACE.map((n) => [n.id, n])), acts: goes },
    );
    expect(row).toMatchObject({ label: 'Мельница', detail: 'Река', head: 'search.nodes' });
    expect(choiceOf(row, 'go')).toEqual({
      t: 'existing',
      id: 'mill',
      kind: 'note',
      way: ['r', 'river', 'mill'],
    });
  });
});

describe('the rows as the window needs them', () => {
  it('have an id each, whatever the query and the language', async () => {
    const templates = [node('t1', 'Звук', { kind: 'project' })];
    const trash = [node('g', 'Звук старый')];
    for (const lead of ['nodes', 'commands', 'create'] as const) {
      for (const locale of ['ru', 'en'] as const satisfies readonly Locale[]) {
        for (const q of ['', 'звук', 'о', 'доска', 'канбан Спринт', 'удалить', 'delete', '@note']) {
          const context = commandContext({ selected: 2, canUndo: true, trash: 1 });
          const rows = await rowsOf(q, { lead, templates, trash }, { locale, context });
          const ids = rows.map((r) => r.id);
          expect(new Set(ids).size, `${lead} ${locale} «${q}»`).toBe(ids.length);
          // A group's rows stand together: its name is over them once.
          expect(new Set(heads(rows)).size, `${lead} ${locale} «${q}»`).toBe(heads(rows).length);
        }
      }
    }
  });

  it('take the engine’s answers in any order without losing one', async () => {
    const ranked: Ranked[] = [];
    const engine: SmartEngine = { ...engineOf([]), rank: async () => ranked };
    const r = await rankSmart(engine, 'что угодно', askOf([]));
    expect(r).toMatchObject({ commands: [], kinds: [], nodeScore: 0, head: null });
  });
});
