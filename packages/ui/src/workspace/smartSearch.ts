import type { NodeKind } from '@strata/backend';
import { type Locale, type MessageKey, t } from '@strata/i18n';
import type { Ranked, SearchContext } from '@strata/search';
import { KINDS, type MenuNode, type MenuSearch } from '../proto/menu';
import {
  COMMANDS,
  type Command,
  type CommandContext,
  rankedCommands,
  titleOf,
  whyNot,
} from './commands';
import rawAliases from './smart-aliases.generated.json';

/**
 * Unified smart search rows (Q-06-26): one list over commands, workspace nodes
 * and create suggestions. With an empty query, shows contextual actions and
 * recently visited nodes; with a query, shows WASM-ranked matches in section
 * order plus at most two create rows (09 §3.5). Pure TypeScript: every
 * ranking call delegates to `MenuSearch` (`crates/strata-search` WASM).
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

/** The rows the smart search shows at most. */
export const SMART_LIMIT = 9;
/** Minimum WASM score for a non-typo command hit (substring or better, either layout). */
export const MIN_COMMAND_SCORE_STRICT = 380;
/** Minimum WASM score for a single-typo command hit on longer queries with no node matches. */
export const MIN_COMMAND_SCORE_TYPO = 180;

export type SmartSection = 'actions' | 'nodes' | 'create';

export type NodeQuickAction = 'go' | 'open' | 'link' | 'place';

export interface SmartNode extends MenuNode {
  readonly onCanvas?: boolean | undefined;
}

export type SmartRow =
  | {
      readonly section: 'actions';
      readonly id: string;
      readonly command: Command;
      readonly title: string;
      readonly key: string;
    }
  | {
      readonly section: 'nodes';
      readonly id: string;
      readonly node: SmartNode;
      readonly secondaryAction: 'link' | 'place';
    }
  | {
      readonly section: 'create';
      readonly id: string;
      readonly kind: NodeKind;
      readonly name: string;
      readonly rename: boolean;
      readonly label: string;
    };

/** The words the engine ranks commands by, and each word's command. */
export interface CommandIndex {
  readonly names: readonly string[];
  readonly of: readonly number[];
}

/** The words the engine ranks kinds by, and each word's kind. */
export interface KindIndex {
  readonly names: readonly string[];
  readonly of: readonly NodeKind[];
}

/** Lowercase, trimmed, one or more spaces: how phrases are compared. */
function normalize(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** The command's titles and aliases in both languages, each word once. */
export function smartCommandNames(commands: readonly Command[] = COMMANDS): CommandIndex {
  const names: string[] = [];
  const of: number[] = [];
  commands.forEach((c, i) => {
    const seen = new Set<string>();
    const phrases = [
      t('ru', c.title),
      t('en', c.title),
      ...c.aliases,
      ...(SMART_ALIASES.commands[c.id]?.ru ?? []),
      ...(SMART_ALIASES.commands[c.id]?.en ?? []),
    ];
    for (const word of phrases) {
      const key = word.trim().toLowerCase();
      if (key === '' || seen.has(key)) continue;
      seen.add(key);
      names.push(word);
      of.push(i);
    }
  });
  return { names, of };
}

/** The kinds' names in both languages and their aliases, each word once. */
export function smartKindNames(): KindIndex {
  const names: string[] = [];
  const of: NodeKind[] = [];
  for (const k of KINDS) {
    const seen = new Set<string>();
    const phrases = [
      t('ru', k.key),
      t('en', k.key),
      ...(SMART_ALIASES.kinds[k.kind]?.ru ?? []),
      ...(SMART_ALIASES.kinds[k.kind]?.en ?? []),
    ];
    for (const word of phrases) {
      const key = word.trim().toLowerCase();
      if (key === '' || seen.has(key)) continue;
      seen.add(key);
      names.push(word);
      of.push(k.kind);
    }
  }
  return { names, of };
}

export interface CreateIntent {
  readonly kind: NodeKind;
  readonly name: string;
  readonly rename: boolean;
}

/**
 * Parses explicit (`board: Sprint`) or colloquial prefix (`whiteboard Sprint`)
 * kind intents. An empty name leaves `rename` true so the caller names the
 * node by its localized kind and opens inline rename.
 */
export function parseCreateIntent(query: string, kindIndex: KindIndex): CreateIntent | null {
  const trimmed = query.trim();
  if (trimmed === '') return null;
  const lookup = new Map<string, NodeKind>();
  kindIndex.names.forEach((name, i) => {
    const kind = kindIndex.of[i];
    if (kind === undefined) return;
    const key = normalize(name);
    if (key === '') return;
    if (!lookup.has(key)) lookup.set(key, kind);
  });
  const colon = trimmed.indexOf(':');
  if (colon > 0) {
    const head = normalize(trimmed.slice(0, colon));
    const kind = lookup.get(head);
    if (kind !== undefined) {
      const name = trimmed.slice(colon + 1).trim();
      return { kind, name, rename: name === '' };
    }
  }
  const words = trimmed.split(/\s+/);
  const two =
    words[0] !== undefined && words[1] !== undefined ? normalize(`${words[0]} ${words[1]}`) : null;
  if (two !== null) {
    const kind = lookup.get(two);
    if (kind !== undefined) {
      const rest = words.slice(2).join(' ').trim();
      return { kind, name: rest, rename: rest === '' };
    }
  }
  const one = words[0];
  if (one !== undefined && one.length >= 3) {
    const kind = lookup.get(normalize(one));
    if (kind !== undefined) {
      const rest = words.slice(1).join(' ').trim();
      return { kind, name: rest, rename: rest === '' };
    }
  }
  return null;
}

export interface SmartRanking {
  readonly query: string;
  readonly commands: readonly Command[];
  readonly nodeIds: readonly string[];
  readonly kindHits: readonly { readonly kind: NodeKind; readonly score: number }[];
}

/** The engine's four calls for one query, all at once. */
export async function rankSmart(
  search: MenuSearch,
  query: string,
  ctx: SearchContext,
  cmdIndex: CommandIndex,
  kindIndex: KindIndex,
  commands: readonly Command[] = COMMANDS,
): Promise<SmartRanking> {
  const q = query.trim();
  if (q === '') return { query, commands: [], nodeIds: [], kindHits: [] };
  const [cmdRanked, space, net, kindRanked]: [Ranked[], string[], string[], Ranked[]] =
    await Promise.all([
      search.rank(q, cmdIndex.names, 24),
      search.query('space', q, { ...ctx, limit: 8 }),
      search.query('net', q, { ...ctx, limit: 8 }),
      search.rank(q, kindIndex.names, 6),
    ]);
  const nodeIds = [...space, ...net.filter((id) => !space.includes(id))];
  const minCmdScore =
    q.length <= 5 || nodeIds.length > 0 ? MIN_COMMAND_SCORE_STRICT : MIN_COMMAND_SCORE_TYPO;
  const filteredCmds = cmdRanked.filter((r) => r.score >= minCmdScore);
  const best = new Map<NodeKind, number>();
  for (const r of kindRanked) {
    const kind = kindIndex.of[r.index];
    if (kind === undefined) continue;
    if ((best.get(kind) ?? -1) < r.score) best.set(kind, r.score);
  }
  return {
    query,
    commands: rankedCommands(filteredCmds, cmdIndex.of, commands),
    nodeIds,
    kindHits: [...best].map(([kind, score]) => ({ kind, score })),
  };
}

export interface BuildSmartInput {
  locale: Locale;
  query: string;
  ranking: SmartRanking | null;
  context: CommandContext;
  nodes: ReadonlyMap<string, SmartNode>;
  visited: readonly SmartNode[];
  selectedId: string | null;
  kindIndex: KindIndex;
  commands?: readonly Command[] | undefined;
  allowCreate?: boolean | undefined;
}

/** Builds the unified smart search rows from the engine's ranked output. */
export function buildSmartRows(input: BuildSmartInput): SmartRow[] {
  const commands = input.commands ?? COMMANDS;
  const secondaryActionOf = (nodeId: string): 'link' | 'place' =>
    input.context.view === '2d' && input.selectedId !== null && input.selectedId !== nodeId
      ? 'link'
      : 'place';
  const kindLabel = (locale: Locale, kind: NodeKind, name: string): string => {
    const kindKey = KINDS.find((k) => k.kind === kind)?.key ?? ('kind.note' as MessageKey);
    if (!name) return t(locale, kindKey);
    if (kind === 'note') return t(locale, 'menu.noteNamed', { q: name });
    return `${t(locale, kindKey)}: ${name}`;
  };
  const q = input.query.trim();
  if (q === '') {
    const preferred: readonly string[] =
      input.selectedId !== null && input.context.view === '2d'
        ? [
            'canvas.colors',
            'canvas.icons',
            'canvas.layout',
            'canvas.wrap',
            'canvas.open',
            'canvas.duplicate',
          ]
        : input.context.view === '3d'
          ? ['map.overview', 'map.card', 'map.pin', 'nav.history', 'app.settings']
          : ['canvas.create', 'canvas.layout', 'canvas.background', 'nav.history', 'app.settings'];
    const runnable = commands.filter((c) => whyNot(c, input.context) === null);
    const byId = new Map(commands.map((c) => [c.id, c]));
    const picked: Command[] = [];
    const seen = new Set<string>();
    for (const id of preferred) {
      if (picked.length >= 4) break;
      const c = byId.get(id);
      if (!c || seen.has(c.id) || whyNot(c, input.context) !== null) continue;
      seen.add(c.id);
      picked.push(c);
    }
    for (const c of runnable) {
      if (picked.length >= 4) break;
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      picked.push(c);
    }
    const actionRows: SmartRow[] = picked.map((c) => ({
      section: 'actions',
      id: `action:${c.id}`,
      command: c,
      title: titleOf(input.locale, c),
      key: c.key ?? '',
    }));
    const room = Math.min(SMART_LIMIT - actionRows.length, 5);
    const nodeRows: SmartRow[] = input.visited.slice(0, room).map((n) => ({
      section: 'nodes',
      id: `node:${n.id}`,
      node: n,
      secondaryAction: secondaryActionOf(n.id),
    }));
    return [...actionRows, ...nodeRows];
  }
  const availCmds = (input.ranking?.commands ?? []).filter(
    (c) => whyNot(c, input.context) === null,
  );
  const matchedNodes = (input.ranking?.nodeIds ?? [])
    .map((id) => input.nodes.get(id))
    .filter((n): n is SmartNode => n !== undefined);
  const hasExactNode = matchedNodes.some((n) => n.name.trim().toLowerCase() === q.toLowerCase());
  const createRows: SmartRow[] = [];
  const kindsSeen = new Set<NodeKind>();
  if (input.allowCreate !== false && !hasExactNode) {
    const intent = parseCreateIntent(q, input.kindIndex);
    if (intent !== null) {
      kindsSeen.add(intent.kind);
      const name = intent.name || kindLabel(input.locale, intent.kind, '');
      createRows.push({
        section: 'create',
        id: `create:${intent.kind}:${intent.name}`,
        kind: intent.kind,
        name,
        rename: intent.rename,
        label: kindLabel(input.locale, intent.kind, intent.name),
      });
    } else {
      const top = input.ranking?.kindHits[0];
      if (top !== undefined && top.score >= 850 && !kindsSeen.has(top.kind)) {
        kindsSeen.add(top.kind);
        const name = kindLabel(input.locale, top.kind, '');
        createRows.push({
          section: 'create',
          id: `create:${top.kind}:`,
          kind: top.kind,
          name,
          rename: true,
          label: kindLabel(input.locale, top.kind, ''),
        });
      }
    }
    if (!kindsSeen.has('note')) {
      createRows.push({
        section: 'create',
        id: `create:note:${q}`,
        kind: 'note',
        name: q,
        rename: false,
        label: kindLabel(input.locale, 'note', q),
      });
    }
  }
  const createCap = Math.min(createRows.length, 2);
  const rem = SMART_LIMIT - createCap;
  let actionTake = 0;
  let nodeTake = 0;
  if (availCmds.length > 0 && matchedNodes.length > 0) {
    actionTake = Math.min(availCmds.length, Math.max(4, rem - matchedNodes.length));
    nodeTake = Math.min(matchedNodes.length, Math.max(0, rem - actionTake));
  } else if (availCmds.length > 0) {
    actionTake = Math.min(availCmds.length, rem);
  } else {
    nodeTake = Math.min(matchedNodes.length, rem);
  }
  const selectedActions: SmartRow[] = availCmds.slice(0, actionTake).map((c) => ({
    section: 'actions',
    id: `action:${c.id}`,
    command: c,
    title: titleOf(input.locale, c),
    key: c.key ?? '',
  }));
  const selectedNodes: SmartRow[] = matchedNodes.slice(0, nodeTake).map((n) => ({
    section: 'nodes',
    id: `node:${n.id}`,
    node: n,
    secondaryAction: secondaryActionOf(n.id),
  }));
  return [...selectedActions, ...selectedNodes, ...createRows.slice(0, createCap)];
}
