import type { NodeKind } from '@strata/backend';
import type { MenuChoice, SearchLead } from '@strata/canvas';
import { type Locale, type MessageKey, t } from '@strata/i18n';
import type { Found, Ranked, Scope, SearchContext } from '@strata/search';
import type { IconName } from '../icons/Icon';
import { COMMANDS, type Command, type CommandContext, titleOf, whyNot } from './commands';
import type { PathRow } from './pathRows';
import rawAliases from './smart-aliases.generated.json';

/**
 * The rows of the search window (✅ owner 2026-12-22, 09 §3): one list over
 * the workspace's nodes, the commands and what a query may create, whatever
 * key opened it. The engine (`crates/strata-search`, in its worker) ranks
 * every part of it: `rankSmart` asks, `smartRows` lays out what it answered.
 * No model is asked at run time: the colloquial words are a dictionary made
 * at build time (`scripts/ai/gen-smart-aliases.py`).
 */

export interface AliasEntry {
  readonly ru: readonly string[];
  readonly en: readonly string[];
}

export interface SmartAliasesData {
  readonly version: number;
  readonly generator: string;
  readonly kinds: Readonly<Record<string, AliasEntry>>;
  readonly commands: Readonly<Record<string, AliasEntry>>;
}

export const SMART_ALIASES: SmartAliasesData = rawAliases;

/** The kinds the window creates, the folder first (05 §4.2, ADR-0010). */
export const KINDS: readonly { kind: NodeKind; key: MessageKey }[] = [
  { kind: 'network', key: 'kind.network' },
  { kind: 'project', key: 'kind.project' },
  { kind: 'task', key: 'kind.task' },
  { kind: 'note', key: 'kind.note' },
  { kind: 'board', key: 'kind.board' },
  { kind: 'checklist', key: 'kind.checklist' },
  { kind: 'asset', key: 'kind.asset' },
];

/** The nodes visited last, with no query (09 §3.4). */
export const VISITED_ROWS = 6;
/** The commands for what is on the canvas, with no query. */
export const HANDY_ROWS = 4;
/** The rows of one group while it is the only one. */
export const GROUP_ROWS = 10;
/**
 * The longest list at once: a filter's matches (09 §3.3), the templates with
 * no query; «Ещё N» shows as many more.
 */
export const LIST_ROWS = 50;
/** The trash's rows (09 §3.4). */
const TRASH_ROWS = 3;
/** What a query may create, under the nodes and the commands. */
const CREATE_ROWS = 2;

/** The engine's score of a name exactly, in either keyboard layout (09 §2.3–2.4). */
const NAMED = 980;
/** An alias stands below a title, as a node's below its name (09 §2.5). */
const ALIAS = 50;
/** The least score of a command found by a part of a word or better, in either layout. */
export const COMMAND_SCORE = 370;
/** The least score of a command found with a typo: only by a longer query. */
export const COMMAND_SCORE_TYPO = 170;
/** A query of this many letters or fewer finds no command with a typo: «Бета» is not «мета». */
const SHORT_QUERY = 5;
/**
 * A dictionary's phrase is a guess: this many letters or fewer find it only
 * whole, for they begin too many of them.
 */
const FEW = 3;
/** The least score of a phrase's words begun by the query's, in any order (09 §2.3). */
const PHRASE = 500;
/** A kind before «:» is begun by this many letters at least: «а: …» is a name. */
const KIND_HEAD = 3;
/**
 * What the key asked for goes first (09 §3.1): even where it holds the query
 * inside its name (400) and the others begin with it (800), but not where it
 * is only near by a typo (≤ 200), or another is named so exactly (1000).
 */
const LEAD = 450;
/** Making a kind the query names whole: below what holds the word, above what is only near. */
const KIND_SCORE = 700;

/** What `Enter` and its modifiers do to a node (09 §3.2). */
export type NodeAct = 'go' | 'open' | 'link' | 'place';

export interface NodeActs {
  readonly enter: NodeAct;
  /** `Shift+Enter`. */
  readonly shift: 'open' | null;
  /** `Alt+Enter`. */
  readonly alt: 'link' | 'place' | null;
}

/** A node as the window shows it. */
export interface SmartNode {
  readonly id: string;
  readonly name: string;
  readonly kind: NodeKind;
  /** The path of the network it lies in (09 §3.4). */
  readonly where?: string | undefined;
  /** On the canvas one sees. */
  readonly here?: boolean | undefined;
  /** An asset's picture, by what it holds (07 §6.1). */
  readonly icon?: IconName | undefined;
}

/** A ghost of the network (05 §8.5): its name and the note its `[[link]]` is in. */
export interface SmartGhost {
  readonly id: string;
  readonly name: string;
  readonly from: string;
}

interface RowBase {
  readonly id: string;
  /** Its group's name, over the group's first row. */
  readonly head: MessageKey;
  readonly label: string;
  /** Muted, after the label: where a node lies, why a command cannot run. */
  readonly detail: string;
  /** On the right edge: a command's key, `+` of what would be created. */
  readonly tail: string;
}

export type SmartRow = RowBase &
  (
    | {
        readonly t: 'node';
        readonly node: SmartNode;
        readonly acts: NodeActs;
        /** The networks a typed path went through to it (09 §4.4). */
        readonly way?: readonly string[] | undefined;
      }
    /** «Выделить на холсте»: every match there at once (09 §3.3). */
    | { readonly t: 'all'; readonly ids: readonly string[] }
    /** In the trash (05 §11): back from it, then gone to. */
    | { readonly t: 'trash'; readonly node: SmartNode }
    | { readonly t: 'command'; readonly command: Command; readonly why: MessageKey | null }
    | {
        readonly t: 'create';
        readonly kind: NodeKind;
        readonly name: string;
        /** The name is typed on the canvas: the kind's own stands there till then. */
        readonly rename: boolean;
      }
    /** A node with the flag «Шаблон»: its copy (05 §7). */
    | { readonly t: 'template'; readonly node: SmartNode }
    | { readonly t: 'ghost'; readonly ghost: SmartGhost }
    /** «Ещё N»: the rest of its group, shown when it is chosen (09 §3.2). */
    | { readonly t: 'more' }
  );

/** The words the engine ranks, whose each is, and which of them are titles. */
export interface WordIndex<T> {
  readonly names: readonly string[];
  readonly of: readonly T[];
  readonly title: readonly boolean[];
}

/** Lowercase, trimmed, one space between words: how phrases are compared. */
function plain(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

function wordIndex<T>(
  entries: readonly { of: T; titles: readonly string[]; words: readonly string[] }[],
): WordIndex<T> {
  const names: string[] = [];
  const of: T[] = [];
  const title: boolean[] = [];
  for (const e of entries) {
    const seen = new Set<string>();
    [...e.titles, ...e.words].forEach((word, i) => {
      const key = plain(word);
      if (key === '' || seen.has(key)) return;
      seen.add(key);
      names.push(word);
      of.push(e.of);
      title.push(i < e.titles.length);
    });
  }
  return { names, of, title };
}

/** A command's titles and aliases in both languages, each word once. */
export function smartCommandNames(commands: readonly Command[] = COMMANDS): WordIndex<Command> {
  return wordIndex(
    commands.map((c) => {
      const more = SMART_ALIASES.commands[c.id];
      return {
        of: c,
        titles: [t('ru', c.title), t('en', c.title)],
        words: [...c.aliases, ...(more?.ru ?? []), ...(more?.en ?? [])],
      };
    }),
  );
}

/** The kinds' names and aliases in both languages: «board: …» works in a Russian UI (☑ Q-06-20). */
export function smartKindNames(): WordIndex<NodeKind> {
  return wordIndex(
    KINDS.map((k) => {
      const more = SMART_ALIASES.kinds[k.kind];
      return {
        of: k.kind,
        titles: [t('ru', k.key), t('en', k.key)],
        words: [...(more?.ru ?? []), ...(more?.en ?? [])],
      };
    }),
  );
}

export interface SmartWords {
  readonly commands: WordIndex<Command>;
  readonly kinds: WordIndex<NodeKind>;
}

let words: SmartWords | null = null;

/** Both dictionaries, made once: they are the build's own. */
export function smartWords(): SmartWords {
  words ??= { commands: smartCommandNames(), kinds: smartKindNames() };
  return words;
}

export interface CreateIntent {
  readonly kind: NodeKind;
  /** Empty — the kind alone was named. */
  readonly name: string;
  /**
   * Written as «вид: имя» (☑ Q-06-20) with the kind's own name: that node and
   * nothing else. A colloquial word before «:» may begin a name as well.
   */
  readonly told: boolean;
}

/**
 * The kind a query names before the node's own name: «доска: Спринт», or in
 * plain words — «канбан Спринт», «tick boxes Groceries». Null — an ordinary
 * name.
 */
export function parseCreateIntent(query: string, kinds: WordIndex<NodeKind>): CreateIntent | null {
  const q = query.trim();
  if (q === '') return null;
  const of = (text: string): { kind: NodeKind; title: boolean } | null => {
    const key = plain(text);
    const i = kinds.names.findIndex((name) => plain(name) === key);
    const kind = kinds.of[i];
    return kind === undefined ? null : { kind, title: kinds.title[i] ?? false };
  };
  const colon = q.indexOf(':');
  if (colon > 0) {
    const hit = of(q.slice(0, colon));
    if (hit) return { kind: hit.kind, name: q.slice(colon + 1).trim(), told: hit.title };
  }
  const typed = q.split(/\s+/);
  for (const n of [2, 1]) {
    const head = typed.slice(0, n);
    if (head.length < n || (n === 1 && (head[0]?.length ?? 0) < 3)) continue;
    const hit = of(head.join(' '));
    if (hit) return { kind: hit.kind, name: typed.slice(n).join(' '), told: false };
  }
  return null;
}

/**
 * A query in Houdini Find's syntax (09 §3.3): a mask, a name in quotes,
 * `@вид`, `+флаг`, `-` before a word. A dash alone or inside a word is text,
 * and so is a question's own mark at its end.
 */
export function isFilter(query: string): boolean {
  return /\*|"[^"]|(^|\s)[@+-]\S|\S\?\S/.test(query.trim());
}

/** The engine's calls the window needs: `SearchClient` in the app, the module itself in tests. */
export interface SmartEngine {
  rank(q: string, names: readonly string[], limit: number): Promise<Ranked[]>;
  query(collection: string, q: string, ctx?: SearchContext): Promise<string[]>;
  find(collection: string, q: string, caseSensitive: boolean, scope: Scope): Promise<Found>;
}

/** What the window looks through, as it was opened. */
export interface SmartAsk {
  /** What the key asked for (09 §3.1). */
  readonly lead: SearchLead;
  /** The workspace's nodes and the canvas's, by id. */
  readonly nodes: ReadonlyMap<string, SmartNode>;
  readonly templates: readonly SmartNode[];
  readonly ghosts: readonly SmartGhost[];
  readonly trash: readonly SmartNode[];
  /** Commands too: the prototype has none. */
  readonly commands: boolean;
  /** The canvas's own nodes too (collection `net`): one just made is not in the tree yet. */
  readonly canvas: boolean;
  /** The network on the canvas and this device's visits (09 §2.5). */
  readonly context: SearchContext;
  /** Where the matches light up (07 §4.5): on the canvas or on the star map; null — nowhere. */
  readonly light: 'net' | 'space' | null;
}

/** The engine's answers for one query. */
export interface SmartRanking {
  readonly query: string;
  /** Commands, best first, each by its best word. */
  readonly commands: readonly { readonly command: Command; readonly score: number }[];
  /** Nodes, best first; a filter's — this canvas's first. */
  readonly nodeIds: readonly string[];
  /** How well the best of them is named, on the commands' scale. */
  readonly nodeScore: number;
  /** `nodeIds` are a filter's matches, not a ranking (09 §3.3). */
  readonly filtered: boolean;
  /** Kinds, best first, each by its best word. */
  readonly kinds: readonly { readonly kind: NodeKind; readonly score: number }[];
  /** The kind named before «:», begun or with a typo too («зад: …»). */
  readonly head: NodeKind | null;
  /** Rows of the lists asked with. */
  readonly templates: readonly Ranked[];
  readonly ghosts: readonly Ranked[];
  readonly trash: readonly Ranked[];
  /** What the query finds word for word where the matches light up; null — nothing to light. */
  readonly lit: readonly string[] | null;
}

/** No answer to a query: an empty one, or an engine that failed. */
export function noRanking(query: string): SmartRanking {
  return {
    query,
    commands: [],
    nodeIds: [],
    nodeScore: 0,
    filtered: false,
    kinds: [],
    head: null,
    templates: [],
    ghosts: [],
    trash: [],
    lit: null,
  };
}

/** The engine's rows as what they name, best first, each once; an alias stands below a title. */
function best<T>(ranked: readonly Ranked[], index: WordIndex<T>): { of: T; score: number }[] {
  const score = new Map<T, number>();
  for (const r of ranked) {
    const of = index.of[r.index];
    if (of === undefined) continue;
    const s = r.score - (index.title[r.index] ? 0 : ALIAS);
    if (s > (score.get(of) ?? Number.NEGATIVE_INFINITY)) score.set(of, s);
  }
  return [...score].map(([of, s]) => ({ of, score: s })).sort((a, b) => b.score - a.score);
}

/** `first`, then what only `then` has. */
function joined(first: readonly string[], then: readonly string[]): string[] {
  const seen = new Set(first);
  return [...first, ...then.filter((id) => !seen.has(id))];
}

/** The engine's answers for one query, all asked at once. */
export async function rankSmart(
  engine: SmartEngine,
  query: string,
  ask: SmartAsk,
  { commands, kinds }: SmartWords = smartWords(),
): Promise<SmartRanking> {
  const q = query.trim();
  if (q === '') return noRanking(query);
  // `Tab` types a new node's name: «- молоко» is one, not a filter (06 §5.2).
  const filter = ask.lead !== 'create' && isFilter(q);
  const none = Promise.resolve<Ranked[]>([]);
  const list = (names: readonly string[], limit: number) =>
    names.length > 0 && !filter ? engine.rank(q, names, limit) : none;
  const ranked = async (text: string): Promise<string[]> => {
    // All of them: the list says how many it does not show (09 §3.2).
    const limit = ask.nodes.size;
    const [space, net] = await Promise.all([
      engine.query('space', text, { ...ask.context, limit }),
      ask.canvas ? engine.query('net', text, { limit }) : [],
    ]);
    // A node just made is on the canvas before the workspace's index has it.
    return joined(space, net);
  };
  /** What a query matches; nothing where the engine knows none of its words: that is every node. */
  const matches = (f: Found): string[] =>
    q.split(/\s+/).every((word) => f.unknown.includes(word)) ? [] : f.ids;
  const nodes = async (): Promise<{ nodeIds: string[]; filtered: boolean }> => {
    if (!filter) return { nodeIds: await ranked(q), filtered: false };
    const [space, net] = await Promise.all([
      engine.find('space', q, false, { t: 'all' }),
      ask.canvas ? engine.find('net', q, false, { t: 'all' }) : null,
    ]);
    const all = joined(net ? matches(net) : [], matches(space));
    if (all.length > 0) return { nodeIds: all, filtered: true };
    // Nothing matched: the nearest names by the text left (☑ Q-09-4), so a typo is no dead end.
    return { nodeIds: await ranked(space.text || q), filtered: false };
  };
  const colon = q.indexOf(':');
  const titles = kinds.names.filter((_, i) => kinds.title[i]);
  /** The engine's rows worth showing: titles from `title` on, the dictionary's phrases from `phrase`. */
  const worth = <T>(rows: readonly Ranked[], of: WordIndex<T>, title: number, phrase: number) =>
    best(
      rows.filter((r) =>
        of.title[r.index] ? r.score >= title : r.score >= (q.length > FEW ? phrase : NAMED),
      ),
      of,
    );
  const { light } = ask;
  const [cmds, kindRows, heads, templates, ghosts, trash, found, lit] = await Promise.all([
    list(ask.commands ? commands.names : [], commands.names.length),
    list(kinds.names, kinds.names.length),
    colon >= KIND_HEAD && !filter ? engine.rank(q.slice(0, colon), titles, 1) : none,
    list(
      ask.templates.map((n) => n.name),
      ask.templates.length,
    ),
    list(
      ask.ghosts.map((g) => g.name),
      ask.ghosts.length,
    ),
    list(
      ask.trash.map((n) => n.name),
      ask.trash.length,
    ),
    nodes(),
    // One letter lights half the canvas: from the second on.
    light && (filter || (ask.lead === 'nodes' && q.length > 1))
      ? engine.find(light, q, false, { t: 'all' }).then(matches)
      : null,
  ]);
  const top = found.nodeIds
    .slice(0, LIST_ROWS)
    .flatMap((id) => ask.nodes.get(id)?.name ?? [])
    .slice(0, GROUP_ROWS);
  const named = found.filtered || top.length === 0 ? [] : await engine.rank(q, top, 1);
  // A command found by a typo only where nothing else was, or it was asked for.
  const floor =
    q.length <= SHORT_QUERY || (top.length > 0 && ask.lead !== 'commands')
      ? COMMAND_SCORE
      : COMMAND_SCORE_TYPO;
  const head = heads[0] ? titles[heads[0].index] : undefined;
  return {
    query,
    commands: worth(cmds, commands, floor, floor).map((c) => ({ command: c.of, score: c.score })),
    ...found,
    // Found by an alias, which this list does not know: as by a part of the name.
    nodeScore: top.length === 0 ? 0 : (named[0]?.score ?? COMMAND_SCORE),
    // A name is not a kind for a few letters inside a phrase.
    kinds: worth(kindRows, kinds, COMMAND_SCORE_TYPO, PHRASE).map((k) => ({
      kind: k.of,
      score: k.score,
    })),
    head: (head === undefined ? undefined : kinds.of[kinds.names.indexOf(head)]) ?? null,
    templates,
    ghosts,
    trash,
    lit: lit && lit.length > 0 ? lit : null,
  };
}

/** What the rows are made of: `SmartAsk`'s lists, the answer, and what is on the screen. */
export interface SmartInput
  extends Pick<SmartAsk, 'lead' | 'nodes' | 'templates' | 'ghosts' | 'trash'> {
  readonly locale: Locale;
  readonly query: string;
  /** The engine's answer to the query; no rows for a query it has not answered. */
  readonly ranking: SmartRanking | null;
  /** The nodes visited last, last first (09 §3.4). */
  readonly visited: readonly SmartNode[];
  /** A ghost's name: with no query, the kinds for a node of that name (06 §14). */
  readonly named?: string | undefined;
  /** What the commands may do here; none — no commands. */
  readonly context?: CommandContext | undefined;
  /** The commands run last, by id, last first (09 §3.5). */
  readonly recent?: readonly string[] | undefined;
  /** What `Enter` does to a node here. */
  readonly acts: (node: SmartNode) => NodeActs;
  /** A node can be made here: on the canvas, on the star map only with its place told. */
  readonly creates: boolean;
  /** The rows «Ещё N» has added to a group, by its name. */
  readonly more?: ReadonlyMap<MessageKey, number> | undefined;
}

/**
 * The first `n` rows of a group and those «Ещё N» has added; where it has
 * more, the last row says how many (09 §3.2): a list cut in silence reads as
 * all there is. One row left is shown: «Ещё 1» would take its place.
 */
export function groupRows<T>(
  input: Pick<SmartInput, 'locale' | 'more'>,
  head: MessageKey,
  all: readonly T[],
  n: number,
  row: (x: T) => SmartRow,
): SmartRow[] {
  const shown = n + (input.more?.get(head) ?? 0);
  const left = all.length - shown;
  if (left <= 1) return all.map(row);
  return [
    ...all.slice(0, shown).map(row),
    {
      t: 'more',
      id: `more:${head}`,
      head,
      label: t(input.locale, 'search.more', { n: left }),
      detail: '',
      tail: '',
    },
  ];
}

/** Names in the line of `wiredFrom`; of more only the number. */
const WIRED_NAMES = 3;

/**
 * What a node made or chosen in the window is wired from (06 §5.3), said
 * under its field: `Enter` on the same row after `Ctrl+F` only goes to it.
 */
export function wiredFrom(locale: Locale, names: readonly string[]): string {
  const quoted = names
    .slice(0, WIRED_NAMES)
    .map((name) => t(locale, 'search.quoted', { name: name || t(locale, 'note.untitled') }))
    .join(', ');
  if (names.length === 1) return t(locale, 'search.wire', { names: quoted });
  return names.length > WIRED_NAMES
    ? t(locale, 'search.wiresMore', { names: quoted, n: names.length - WIRED_NAMES })
    : t(locale, 'search.wires', { names: quoted });
}

function nodeRow(input: SmartInput, n: SmartNode, head: MessageKey): SmartRow {
  return {
    t: 'node',
    id: `node:${n.id}`,
    head,
    label: n.name || t(input.locale, 'note.untitled'),
    detail: n.here ? t(input.locale, 'search.here') : (n.where ?? ''),
    tail: '',
    node: n,
    acts: input.acts(n),
  };
}

/** A typed path's row (09 §4.4): what it names, or a name for the segment that names nothing. */
export function pathNodeRow(
  r: PathRow,
  input: Pick<SmartInput, 'locale' | 'nodes' | 'acts'>,
): SmartRow {
  const way = r.hit.path.map(([id]) => id);
  const node: SmartNode = input.nodes.get(r.id) ?? { id: r.id, name: r.name, kind: r.kind };
  return {
    t: 'node',
    id: `path:${way.join('/')}`,
    head: 'search.nodes',
    label: r.name || t(input.locale, 'note.untitled'),
    detail: r.path,
    tail: '',
    node,
    acts: input.acts(node),
    way,
  };
}

function commandRow(
  input: SmartInput,
  command: Command,
  head: MessageKey,
  why: MessageKey | null = null,
): SmartRow {
  return {
    t: 'command',
    id: `command:${command.id}`,
    head,
    label: titleOf(input.locale, command),
    detail: why ? t(input.locale, why) : '',
    // The key would do nothing either while the command cannot run.
    tail: why ? '' : (command.key ?? ''),
    command,
    why,
  };
}

/** `name` null — the kind alone: its name stands on the node till one is typed. */
function createRow(locale: Locale, kind: NodeKind, name: string | null): SmartRow {
  const word = t(locale, `kind.${kind}` as const);
  return {
    t: 'create',
    id: `create:${kind}:${name ?? ''}`,
    head: 'search.create',
    label: name === null ? word : `${word}: ${name}`,
    detail: '',
    tail: '+',
    kind,
    name: name ?? word,
    rename: name === null,
  };
}

function templateRow(locale: Locale, n: SmartNode): SmartRow {
  return {
    t: 'template',
    id: `template:${n.id}`,
    head: 'search.templates',
    label: n.name,
    detail: t(locale, `kind.${n.kind}` as const),
    tail: '+',
    node: n,
  };
}

function ghostRow(g: SmartGhost): SmartRow {
  return {
    t: 'ghost',
    id: `ghost:${g.id}`,
    head: 'search.ghosts',
    label: g.name,
    detail: g.from,
    tail: '+',
    ghost: g,
  };
}

/** The commands for what is on the screen now: shown before a query is typed. */
const HANDY: Record<'chosen' | 'canvas' | 'map', readonly string[]> = {
  chosen: [
    'canvas.colors',
    'canvas.icons',
    'canvas.layout',
    'canvas.wrap',
    'canvas.open',
    'canvas.duplicate',
  ],
  canvas: ['canvas.create', 'canvas.layout', 'canvas.background', 'nav.history', 'app.settings'],
  map: ['map.create', 'map.overview', 'map.up', 'nav.history', 'app.settings'],
};

const GROUPS = ['node', 'canvas', 'nav', 'app'] as const;

/** The rows with no query: what the key that opened the window asked for. */
function openingRows(input: SmartInput): SmartRow[] {
  const { locale, lead, context, named } = input;
  if (lead === 'create') {
    if (named !== undefined) return KINDS.map((k) => createRow(locale, k.kind, named));
    // The templates by name, so the same one keeps its row.
    const ours = [...input.templates].sort((a, b) => a.name.localeCompare(b.name, locale));
    return [
      ...KINDS.map((k) => createRow(locale, k.kind, null)),
      ...groupRows(input, 'search.templates', ours, LIST_ROWS, (n) => templateRow(locale, n)),
    ];
  }
  const can = context ? COMMANDS.filter((c) => whyNot(c, context) === null) : [];
  const byId = (ids: readonly string[]) => ids.flatMap((id) => can.filter((c) => c.id === id));
  if (lead === 'commands') {
    const recent = byId(input.recent ?? []);
    return [
      ...recent.map((c) => commandRow(input, c, 'search.recent')),
      ...GROUPS.flatMap((g) =>
        can
          .filter((c) => c.group === g && !recent.includes(c))
          .map((c) => commandRow(input, c, `cmd.group.${g}` as const)),
      ),
    ];
  }
  const on = context?.view === '3d' ? 'map' : (context?.selected ?? 0) > 0 ? 'chosen' : 'canvas';
  return [
    ...input.visited.slice(0, VISITED_ROWS).map((n) => nodeRow(input, n, 'search.recent')),
    ...byId(HANDY[on])
      .slice(0, HANDY_ROWS)
      .map((c) => commandRow(input, c, 'search.commands')),
  ];
}

/** What a query may create (06 §5.2), and whether it names that and nothing else. */
function createRows(
  input: SmartInput,
  r: SmartRanking,
  q: string,
): { rows: SmartRow[]; told: boolean } {
  const { locale, lead } = input;
  if (!input.creates) return { rows: [], told: false };
  const asked = lead === 'create';
  const intent = parseCreateIntent(q, smartWords().kinds);
  const colon = q.indexOf(':');
  if (colon > 0) {
    // «вид: имя» (☑ Q-06-20) is that node and nothing else.
    const kind = intent?.told ? intent.kind : r.head;
    const name = q.slice(colon + 1).trim();
    if (kind && (intent?.told || name !== '')) {
      return { rows: [createRow(locale, kind, name || null)], told: true };
    }
  }
  const named = (x: { readonly score: number } | undefined) => (x?.score ?? 0) >= NAMED;
  // One that names a node asks for the node, but where a new one was asked for.
  const there = !asked && r.nodeScore >= NAMED;
  // A query that names a kind, a template or a ghost asks for it, not for a note so named.
  const exact = [r.kinds[0], r.templates[0], r.ghosts[0]].findIndex(named);
  const another = there || exact >= 0;
  const note = another
    ? []
    : [{ ...createRow(locale, 'note', q), label: t(locale, 'search.noteNamed', { q }) }];
  const spoken =
    intent && intent.name !== '' && !there ? [createRow(locale, intent.kind, intent.name)] : [];
  // Under the nodes a kind only where the query is its whole word.
  const kinds = r.kinds
    .filter((k) => asked || k.score >= NAMED - ALIAS)
    .map((k) => createRow(locale, k.kind, null));
  const limit = asked ? GROUP_ROWS : CREATE_ROWS;
  // «Список покупок» is a name as often as a kind and a name: after `Tab` the
  // note so named stays first (✅ D1), elsewhere the kind told in words.
  const made = (asked ? [...note, ...spoken, ...kinds] : [...spoken, ...note, ...kinds]).slice(
    0,
    limit,
  );
  const templates = groupRows(
    input,
    'search.templates',
    r.templates.flatMap((x) => input.templates[x.index] ?? []),
    limit,
    (n) => templateRow(locale, n),
  );
  const ghosts = groupRows(
    input,
    'search.ghosts',
    r.ghosts.flatMap((x) => input.ghosts[x.index] ?? []),
    limit,
    ghostRow,
  );
  // Named exactly, a template or a ghost goes before a kind only guessed at.
  const groups = [made, templates, ghosts];
  const first = groups[Math.max(0, exact)] ?? made;
  return { rows: [first, ...groups.filter((g) => g !== first)].flat(), told: false };
}

/** The rows of a query the engine has answered: the groups by their best match. */
function queryRows(input: SmartInput, r: SmartRanking, q: string): SmartRow[] {
  const { locale, lead, context } = input;
  const nodes = r.nodeIds.flatMap((id) => input.nodes.get(id) ?? []);
  const nodeRows = (n: number) =>
    groupRows(input, 'search.nodes', nodes, n, (x) => nodeRow(input, x, 'search.nodes'));
  // Many nodes are chosen at once on the canvas, not on the star map.
  const lit = context?.view === '3d' ? [] : (r.lit ?? []);
  const all: SmartRow[] =
    lit.length > 1
      ? [
          {
            t: 'all',
            id: 'all',
            head: 'search.nodes',
            label: t(locale, 'search.selectAll', { n: lit.length }),
            detail: '',
            tail: '',
            ids: lit,
          },
        ]
      : [];
  // A filter is typed to take what it finds: all of it first (09 §3.3).
  if (r.filtered) return [...all, ...nodeRows(LIST_ROWS)];

  const can = context ? r.commands.filter((c) => whyNot(c.command, context) === null) : [];
  // One that cannot run now is grey, with the reason, not a dead end: where no
  // other can — one begun by the query's words, if another thing was asked for —
  // and, before those that can, the one the query is the title of: «назад» with
  // nowhere to go must not run «Отменить» for a word of its phrase.
  const sure = lead === 'commands' ? COMMAND_SCORE : PHRASE;
  const least = can.length > 0 ? NAMED : sure - ALIAS;
  const cannot =
    context && lead !== 'create'
      ? r.commands.filter((c) => c.score >= least && whyNot(c.command, context) !== null)
      : [];
  const told = (cannot[0]?.score ?? 0) >= NAMED ? cannot[0] : undefined;
  const create = createRows(input, r, q);
  const first = (own: number, leads: boolean) => (own === 0 ? 0 : own + (leads ? LEAD : 0));
  const nodeScore = first(nodes.length === 0 ? 0 : r.nodeScore, lead !== 'commands');
  const commandScore = first((told ?? can[0])?.score ?? 0, lead === 'commands');
  /** How many rows a group takes: all it may alone, fewer beside another, fewest below it. */
  const room = (own: number, other: number) => (other === 0 ? GROUP_ROWS : own >= other ? 6 : 4);
  const trash = lead === 'create' ? [] : r.trash.flatMap((x) => input.trash[x.index] ?? []);
  const groups: { score: number; rows: SmartRow[] }[] = [
    { score: nodeScore, rows: [...nodeRows(room(nodeScore, commandScore)), ...all] },
    {
      score: commandScore,
      rows: [
        ...cannot
          .slice(0, HANDY_ROWS)
          .map((c) =>
            commandRow(input, c.command, 'search.commands', context && whyNot(c.command, context)),
          ),
        ...groupRows(input, 'search.commands', can, room(commandScore, nodeScore), (c) =>
          commandRow(input, c.command, 'search.commands'),
        ),
      ],
    },
    {
      score: 0,
      rows: groupRows(input, 'search.trash', trash, TRASH_ROWS, (n) => ({
        t: 'trash',
        id: `trash:${n.id}`,
        head: 'search.trash',
        label: n.name || t(locale, 'note.untitled'),
        detail: '',
        tail: '',
        node: n,
      })),
    },
    {
      score:
        lead === 'create' || create.told
          ? Number.POSITIVE_INFINITY
          : (r.kinds[0]?.score ?? 0) >= NAMED
            ? KIND_SCORE
            : 0,
      rows: create.rows,
    },
  ];
  // The order above where they are equal: the sort is stable.
  return groups
    .sort((a, b) => (a.score === b.score ? 0 : b.score - a.score))
    .flatMap((g) => g.rows);
}

/** The window's rows for `query`, in their groups. */
export function smartRows(input: SmartInput): SmartRow[] {
  const q = input.query.trim();
  if (q === '') return openingRows(input);
  const r = input.ranking;
  return r && r.query.trim() === q ? queryRows(input, r, q) : [];
}

/** What the canvas or the star map does with a row (06 §5.3); null — not theirs to do. */
export function choiceOf(row: SmartRow, act: NodeAct): MenuChoice | null {
  switch (row.t) {
    case 'node':
      return {
        t: 'existing',
        id: row.node.id,
        kind: row.node.kind,
        ...(act === 'place' ? { place: true } : {}),
        ...(act === 'link' ? { link: true } : {}),
        ...(row.way ? { way: row.way } : {}),
      };
    case 'create':
      return { t: 'create', kind: row.kind, name: row.name, rename: row.rename };
    case 'template':
      return { t: 'template', id: row.node.id, kind: row.node.kind, name: row.node.name };
    case 'ghost':
      return { t: 'ghost', id: row.ghost.id };
    default:
      return null;
  }
}
