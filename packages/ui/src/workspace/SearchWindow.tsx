import type { Resolved, TreeItem } from '@strata/backend';
import type { SearchLead } from '@strata/canvas';
import { type Locale, type MessageKey, t } from '@strata/i18n';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { activeOptionId, activeOptionIndex, listboxId, optionId, pageDownIndex } from '../combobox';
import { typesInto } from '../dropGuard';
import { Icon, nodeIcon } from '../icons/Icon';
import { dropSeries, pointerMoved } from '../pointer';
import { Glyph } from '../TabBar';
import type { CommandContext } from './commands';
import { displayKey, onMac } from './help';
import { completePath, missingSpan, pathQuery, pathRows } from './pathRows';
import {
  groupRows,
  LIST_ROWS,
  type NodeAct,
  type NodeActs,
  noRanking,
  pathNodeRow,
  rankSmart,
  type SmartAsk,
  type SmartEngine,
  type SmartNode,
  type SmartRanking,
  type SmartRow,
  smartRows,
} from './smartSearch';

/** The rows of a typed path (09 §4.4). */
const PATH_ROWS = 12;
/** How long an answer takes before the gecko shows it is thinking, ms. */
const THINKING_MS = 220;
/** The commands run last on top of the others (09 §3.5), kept on the device. */
const RECENT = 5;
const RECENT_KEY = 'strata.palette.recent';

function recentCommands(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function rememberCommand(id: string): void {
  try {
    const next = [id, ...recentCommands().filter((x) => x !== id)].slice(0, RECENT);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Recent commands are a convenience; private windows may refuse storage.
  }
}

let openings = 0;

/**
 * A serial for each opening of the window, its React `key`. A choice made
 * once the engine answers closes the window in a later render, and a `Tab`
 * typed before that render opens the next one in the same batch: without a
 * key of its own the new window would be the old one, its query and all.
 */
export function searchOpening(): number {
  openings += 1;
  return openings;
}

/** What each opening asks for, said in the empty field. */
const PLACEHOLDER: Record<SearchLead, MessageKey> = {
  nodes: 'search.askNodes',
  commands: 'search.askCommands',
  create: 'search.askCreate',
};

/**
 * What the buttons of a node's row do, and the keys they stand for. `Enter`
 * has one where it does more than go: the same row wires after `Tab` (06 §5.3).
 */
const ACT: Record<Exclude<NodeAct, 'go'>, MessageKey> = {
  open: 'search.open',
  link: 'search.link',
  place: 'search.place',
};
const ACT_KEYS = [
  ['enter', 'Enter'],
  ['shift', 'Shift+Enter'],
  ['alt', 'Alt+Enter'],
] as const;

/** Nothing added to any group yet: the first rows of each. */
const NO_MORE: ReadonlyMap<MessageKey, number> = new Map();

/**
 * A press that is a choice. Not a third click of the double click the window
 * opened by, nor the second on what opened it: it lands on whatever has come
 * up under the pointer. The browser counts the clicks of a series itself.
 */
function pressed(e: React.MouseEvent): boolean {
  return e.button === 0 && e.detail <= 1;
}

/**
 * The search window (✅ owner 2026-12-22, 09 §3): one for the whole app, in
 * its middle, as Spotlight on a Mac. `Ctrl+F`, `Ctrl+O`, `Ctrl+P`, `Tab`, the
 * gecko and «Ноды» open the same window over the nodes, the commands and
 * what a query may create; the key only says what goes first (`ask.lead`).
 * A path (`/`, `./`, `../`) is resolved by the core (09 §4.4). The engine
 * answers in its worker: the rows stay those of the last answer until the
 * next one, and `Enter` waits for the query's own.
 */
export function SearchWindow(props: {
  locale: Locale;
  engine: SmartEngine;
  /** What it looks through; a new object only when that changes. */
  ask: SmartAsk;
  visited: readonly SmartNode[];
  /** The query it opens with. */
  initial?: string | undefined;
  /** A ghost's name, clicked with Shift: the kinds for it (06 §14). */
  named?: string | undefined;
  /**
   * What a choice does that its row does not show, under the field: the node
   * it is wired from (06 §5.3), in 3D where it goes too (08 §6.4).
   */
  target?: string | undefined;
  /** What the commands may do here; none — no commands. */
  context?: CommandContext | undefined;
  /** What `Enter` and its modifiers do to a node here (09 §3.2). */
  acts: (node: SmartNode) => NodeActs;
  /** A node can be made here. */
  creates: boolean;
  /** What a typed path names from the entry path (09 §4.4); none — no path mode. */
  resolve?: ((text: string) => Promise<Resolved>) | undefined;
  /** The workspace's tree: what lies in the network a path ending in `/` names. */
  tree?: readonly TreeItem[] | undefined;
  onPick: (row: SmartRow, act: NodeAct) => void;
  /** `?`: «Клавиши» (06 §17). */
  onHelp?: (() => void) | undefined;
  /** What the query finds, lit where one sees it (07 §4.5); null — as it was. */
  onLight?: ((ids: readonly string[] | null) => void) | undefined;
  /** The engine takes its time; it found nothing: the gecko's to show (07 §10.4). */
  onThinking?: (() => void) | undefined;
  onEmpty?: (() => void) | undefined;
  /** Closed with nothing chosen; `back` — what the keys were on, to go back to. */
  onClose: (back: HTMLElement | null) => void;
}) {
  const { locale, engine, resolve, tree } = props;
  const [lead, setLead] = useState(props.ask.lead);
  const ask = useMemo((): SmartAsk => ({ ...props.ask, lead }), [props.ask, lead]);
  const [query, setQuery] = useState(props.initial ?? '');
  const [index, setIndex] = useState(0);
  const [moved] = useState(pointerMoved);
  const [recent] = useState(recentCommands);
  const [ranking, setRanking] = useState<SmartRanking | null>(null);
  /** The core's answer to a path, for the query it was asked. */
  const [resolved, setResolved] = useState<{ q: string; r: Resolved } | null>(null);
  /** A choice typed before the answer, made once it comes. */
  const [waiting, setWaiting] = useState<keyof NodeActs | null>(null);
  /** The rows «Ещё N» has added to a group, until another query. */
  const [more, setMore] = useState(NO_MORE);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const calls = useRef(props);
  calls.current = props;

  const empty = query.trim() === '';
  const paths = resolve !== undefined && pathQuery(query);
  useEffect(() => {
    if (empty || paths) return;
    let live = true;
    const thinking = window.setTimeout(() => {
      if (ask.lead !== 'create') calls.current.onThinking?.();
    }, THINKING_MS);
    void rankSmart(engine, query, ask)
      .catch((e: unknown) => {
        console.error('search', e);
        return noRanking(query);
      })
      .then((r) => {
        window.clearTimeout(thinking);
        if (live) setRanking(r);
      });
    return () => {
      live = false;
      window.clearTimeout(thinking);
    };
  }, [engine, query, ask, empty, paths]);
  useEffect(() => {
    if (!paths || !resolve) return;
    let live = true;
    void resolve(query)
      .catch((e: unknown): Resolved => {
        console.error('search', e);
        return { found: [] };
      })
      .then((r) => {
        if (live) setResolved({ q: query, r });
      });
    return () => {
      live = false;
    };
  }, [paths, resolve, query]);

  /** The path mode's rows: what a typed path names, or the names its missing segment may take. */
  const walked = useMemo(
    () => (paths && resolved ? pathRows(resolved.q, resolved.r, tree ?? [], locale) : []),
    [paths, resolved, tree, locale],
  );
  const ready = paths ? resolved?.q === query : empty || ranking?.query === query;
  const shown = {
    ...ask,
    locale,
    // The rows of the last answer stay until the next one comes.
    query: empty ? '' : (ranking?.query ?? ''),
    ranking,
    visited: props.visited,
    named: props.named,
    context: props.context,
    recent,
    acts: props.acts,
    creates: props.creates,
    more,
  };
  const rows = paths
    ? groupRows(shown, 'search.nodes', walked, PATH_ROWS, (r) => pathNodeRow(r, shown))
    : smartRows(shown);

  // The matches lit where one sees them, and dark again with the window (07 §4.5).
  const lit = empty || paths ? null : (ranking?.lit ?? null);
  useEffect(() => calls.current.onLight?.(lit), [lit]);
  useEffect(() => () => calls.current.onLight?.(null), []);
  useEffect(() => {
    if (!ranking || ranking.query.trim() === '' || lead === 'create') return;
    if (ranking.nodeIds.length + ranking.commands.length + ranking.trash.length > 0) return;
    calls.current.onEmpty?.();
  }, [ranking, lead]);

  // The keys go to the field from the first frame: what is typed at once is the query's.
  // Closed, they go back to where they were: a text, a window's content, a
  // control reached by the keys (06 §1.1); a text the board has put away — to its window.
  const [back] = useState(() => {
    const at = document.activeElement;
    if (!(at instanceof HTMLElement)) return [];
    const win = at.closest<HTMLElement>('.window');
    return win || typesInto(at) || at.matches('button:focus-visible') ? [at, win] : [];
  });
  useLayoutEffect(() => {
    const el = input.current;
    el?.focus();
    // A query it opened with is typed on from its end.
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const close = () => props.onClose(back.find((el) => el?.isConnected) ?? null);
  const closeRef = useRef(close);
  closeRef.current = close;
  // `Esc` closes it wherever the focus is, and closes nothing under it.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      closeRef.current();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  // The combobox ids (WCAG 4.1.2): the field controls the listbox, its
  // `aria-activedescendant` names the active option — none when it is empty.
  const ids = useId();
  const listId = listboxId(ids);
  const active = activeOptionIndex(rows.length, index);
  const activeId = activeOptionId(ids, rows.length, index);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another answer starts from its top
  useEffect(() => {
    // The first row with its group's name over it.
    if (active <= 0 || !activeId) list.current?.scrollTo({ top: 0 });
    else document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [active, activeId, ranking]);

  const retype = (text: string) => {
    setQuery(text);
    setIndex(0);
    setMore(NO_MORE);
    // The next query starts from nothing, not from the rows of the one cleared.
    if (text.trim() === '') setRanking(null);
  };
  /** Row `i` chosen; a name offered for a path's segment that names nothing takes its place first. */
  const take = (i: number, press: keyof NodeActs) => {
    const row = rows[i];
    if (!row) return;
    if (row.t === 'more') {
      // The window stays, on the first of the rows it was in place of.
      setMore(new Map(more).set(row.head, (more.get(row.head) ?? 0) + LIST_ROWS));
      return;
    }
    const step = walked[i];
    if (paths && resolved?.r.missing && step) {
      const next = completePath(query, resolved.r, step, false);
      if (next !== null) {
        retype(next);
        setWaiting(press);
        return;
      }
    }
    if (row.t === 'command') {
      // Grey: its reason is in the row, and the window stays.
      if (row.why) return;
      rememberCommand(row.command.id);
    }
    props.onPick(row, row.t === 'node' ? (row.acts[press] ?? row.acts.enter) : 'go');
  };
  /** The row a key takes: the current one; `Alt+Enter` — a node, the best one if need be (06 §5.3). */
  const chosen = (press: keyof NodeActs) =>
    press === 'alt' && rows[active]?.t !== 'node' ? rows.findIndex((r) => r.t === 'node') : active;
  // A choice typed before the answer is made once it comes.
  useEffect(() => {
    if (!waiting || !ready) return;
    setWaiting(null);
    // A path goes only where it names one node.
    if (paths && (resolved?.r.missing || resolved?.r.found.length !== 1)) return;
    take(chosen(waiting), waiting);
  });

  const onKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    // `Enter` chose the query as it was: what is typed until the answer
    // comes would change a choice already made; only `Esc` takes it back.
    if (waiting) {
      e.preventDefault();
      return;
    }
    const n = rows.length;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && !e.shiftKey && ['KeyF', 'KeyO', 'KeyP'].includes(e.code)) {
      // The key again, or another of them: the same window, what it asks for first.
      e.preventDefault();
      setLead(e.code === 'KeyP' ? 'commands' : 'nodes');
      setIndex(0);
      setMore(NO_MORE);
      input.current?.select();
      return;
    }
    switch (e.key) {
      case 'Tab': {
        e.preventDefault();
        if (!paths) {
          if (n > 0) setIndex((active + (e.shiftKey ? n - 1 : 1)) % n);
          return;
        }
        // In a path, the row's name in its segment, as a shell completes one.
        const step = rows[active]?.t === 'node' ? walked[active] : undefined;
        const next =
          step && resolved && ready && !e.shiftKey
            ? completePath(query, resolved.r, step, true)
            : null;
        if (next !== null) retype(next);
        return;
      }
      case 'ArrowDown':
      case 'ArrowUp':
        e.preventDefault();
        if (n > 0) setIndex((active + (e.key === 'ArrowUp' ? n - 1 : 1)) % n);
        return;
      case 'PageDown':
        e.preventDefault();
        setIndex(pageDownIndex(n, active, 5));
        return;
      case 'PageUp':
        e.preventDefault();
        setIndex(Math.max(0, active - 5));
        return;
      case 'Enter': {
        e.preventDefault();
        const press = e.altKey ? 'alt' : e.shiftKey ? 'shift' : 'enter';
        if (ready) take(chosen(press), press);
        else setWaiting(press);
        return;
      }
      default:
        return;
    }
  };

  const label = t(locale, 'search.title');
  const missing = paths && resolved ? missingSpan(resolved.q, resolved.r) : undefined;
  const nothing = missing
    ? t(locale, 'path.missing', { name: query.slice(missing.start, missing.end) })
    : t(locale, 'search.nothing', { q: query.trim() });
  // One group needs no name: it would repeat what every row says.
  const grouped = new Set(rows.map((r) => r.head)).size > 1;
  return (
    <>
      <div
        className="menu-backdrop"
        aria-hidden="true"
        onMouseDown={(e) => {
          // One of the series that opened the window: the keys stay in the field.
          e.preventDefault();
          if (e.detail <= 1) close();
        }}
      />
      <div
        className="tab-menu search-window"
        role="dialog"
        aria-label={label}
        // A press beside the rows leaves the keys in the field.
        onMouseDown={(e) => {
          if (e.target !== input.current) e.preventDefault();
        }}
      >
        <div className="tab-menu-prompt">
          <Glyph name="search" />
          <input
            ref={input}
            value={query}
            placeholder={t(locale, PLACEHOLDER[lead])}
            aria-label={label}
            title={displayKey(t(locale, 'search.keys'))}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={true}
            aria-controls={listId}
            aria-activedescendant={activeId}
            spellCheck={false}
            autoComplete="off"
            readOnly={waiting !== null}
            aria-busy={waiting !== null}
            onChange={(e) => {
              // `?` alone asks for the keys (09 §3.5); after `Tab` it begins a name.
              if (e.target.value === '?' && lead !== 'create' && props.onHelp) props.onHelp();
              else retype(e.target.value);
            }}
            onKeyDown={onKey}
          />
        </div>
        {props.target ? (
          <div className="tab-menu-target" title={props.target}>
            {props.target}
          </div>
        ) : null}
        <div ref={list} id={listId} className="tab-menu-list" role="listbox" aria-label={label}>
          {ready && !empty && rows.length === 0 ? (
            <div className="tab-menu-empty" title={nothing}>
              {nothing}
            </div>
          ) : null}
          {rows.flatMap((row, i) => {
            const cls = ['tab-menu-row'];
            if (i === active) cls.push('is-current');
            if (row.t === 'command' && row.why) cls.push('is-unavailable');
            const option = (
              <div
                key={row.id}
                id={optionId(ids, i)}
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                aria-disabled={row.t === 'command' && row.why !== null}
                data-row={row.t}
                className={cls.join(' ')}
                onPointerMove={(e) => {
                  if (moved(e)) setIndex(i);
                }}
                onMouseDown={(e) => {
                  if (!pressed(e)) return;
                  dropSeries(e);
                  take(i, e.altKey ? 'alt' : e.shiftKey ? 'shift' : 'enter');
                }}
              >
                <RowIcon row={row} />
                <span className="tab-menu-label" title={row.label}>
                  {row.label}
                </span>
                {row.detail ? (
                  <span className="tab-menu-detail" title={row.detail}>
                    {row.detail}
                  </span>
                ) : null}
                {i === active && row.t === 'node'
                  ? ACT_KEYS.map(([press, keys]) => {
                      const act = row.acts[press];
                      if (!act || act === 'go') return null;
                      const name = t(locale, ACT[act]);
                      return (
                        <button
                          key={press}
                          type="button"
                          tabIndex={-1}
                          className="search-act"
                          title={`${name} · ${displayKey(keys, onMac())}`}
                          onMouseDown={(e) => {
                            // Not the row's press; the keys stay in the field.
                            e.preventDefault();
                            e.stopPropagation();
                            if (!pressed(e)) return;
                            dropSeries(e);
                            take(i, press);
                          }}
                        >
                          {name}
                        </button>
                      );
                    })
                  : null}
                {row.tail ? (
                  // A command's key is said with it; the `+` only draws what the group's name says.
                  <span className="search-tail" aria-hidden={row.t !== 'command'}>
                    {row.t === 'command' ? displayKey(row.tail, onMac()) : row.tail}
                  </span>
                ) : null}
              </div>
            );
            return grouped && rows[i - 1]?.head !== row.head
              ? [
                  <div key={`h:${row.head}`} className="tab-menu-header" role="presentation">
                    {t(locale, row.head)}
                  </div>,
                  option,
                ]
              : [option];
          })}
        </div>
      </div>
    </>
  );
}

/** A row's picture: the node's as in «Ноды», a command's prompt. */
function RowIcon(props: { row: SmartRow }) {
  const { row } = props;
  switch (row.t) {
    case 'command':
      return (
        <span className="search-mark" aria-hidden="true">
          &gt;
        </span>
      );
    case 'all':
      return <Glyph name="select" />;
    case 'more':
      return <Glyph name="unfolded" />;
    case 'create':
      return <Icon name={nodeIcon(row.kind)} />;
    case 'ghost':
      return <Icon name={nodeIcon('note')} />;
    default:
      return <Icon name={row.node.icon ?? nodeIcon(row.node.kind)} />;
  }
}
