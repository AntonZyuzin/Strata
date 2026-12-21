import { type Locale, type MessageKey, t } from '@strata/i18n';
import type { SearchClient } from '@strata/search';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  activeOptionId,
  activeOptionIndex,
  handlePaletteKey,
  listboxId,
  optionId,
  optionRowClass,
  showsEmptyNote,
  showsFindAction,
} from '../combobox';
import { pointerMoved } from '../pointer';
import {
  COMMANDS,
  type Command,
  type CommandContext,
  type CommandGroup,
  commandNames,
  rankedCommands,
  titleOf,
  whyNot,
} from './commands';
import { pathQuery } from './pathRows';

const ROWS = 12;
/** Recent commands on top of an empty query (09 §3.5). */
const RECENT = 5;
const RECENT_KEY = 'strata.palette.recent';
/** «Все команды» on or off, kept on the device (05 §13). */
const ALL_KEY = 'strata.palette.all';
const GROUPS: readonly CommandGroup[] = ['node', 'canvas', 'nav', 'app'];

function loadAll(): boolean {
  try {
    return localStorage.getItem(ALL_KEY) === '1';
  } catch {
    return false;
  }
}

function saveAll(on: boolean): void {
  try {
    localStorage.setItem(ALL_KEY, on ? '1' : '0');
  } catch {
    // A convenience too: the choice lasts for the session.
  }
}

function loadRecent(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function remember(id: string): void {
  try {
    const next = [id, ...loadRecent().filter((x) => x !== id)].slice(0, RECENT);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Recent commands are a convenience; private windows may refuse storage.
  }
}

interface Row {
  command: Command;
  header: MessageKey | null;
  /** Why it cannot run now (shown under «Все команды»): grey, the reason in its tooltip. */
  why: MessageKey | null;
}

/**
 * What the palette says when a query shows no row (09 §3.5, ☑ Q-09-11):
 * no command has it — `Enter` takes it to the nodes; only commands that
 * cannot run now — `Enter` does nothing, «Все команды» shows them.
 */
type Empty = 'nothing' | 'unavailable';

/**
 * The command palette, `Ctrl+P` (09 §3.5): the Tab menu's window, its width in
 * `ch` whatever the language. With no query — the recent five, then every
 * command that can run now by its group; with a query — the search engine's
 * ranking of the titles in both languages and the aliases. A row is the
 * title and its key; `Enter` typed before the engine's answer runs once it
 * comes. «Все команды» shows the ones that cannot run now too, grey, the
 * reason in the row's tooltip. A query that starts as a path (`/`, `./`,
 * `../`) goes on in `Ctrl+O`'s window, and so does one no command has, at
 * `Enter`; `?` opens «Клавиши».
 */
export function CommandPalette(props: {
  locale: Locale;
  search: SearchClient;
  context: CommandContext;
  left: number;
  top: number;
  onRun: (command: Command) => void;
  /**
   * `Ctrl+O`'s window takes the query on — «Найти или создать», on the star
   * map its search: a path typed, or a name no command has (☑ Q-09-11).
   */
  onFind: (query: string) => void;
  /** `?`: «Клавиши». */
  onHelp: () => void;
  onClose: () => void;
}) {
  const { locale, search, context } = props;
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(loadAll);
  const [index, setIndex] = useState(0);
  const [moved] = useState(pointerMoved);
  const [found, setFound] = useState<{ q: string; commands: Command[] } | null>(null);
  const [waiting, setWaiting] = useState(false);
  const names = useMemo(() => commandNames(), []);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const q = query.trim();
    if (q === '') return;
    let live = true;
    void search.rank(q, names.names, names.names.length).then((ranked) => {
      if (live) setFound({ q: query, commands: rankedCommands(ranked, names.of) });
    });
    return () => {
      live = false;
    };
  }, [search, query, names]);

  const rows: Row[] = useMemo(() => {
    const can = (c: Command) => whyNot(c, context) === null;
    const shown = (c: Command) => all || can(c);
    const row = (command: Command, header: MessageKey | null): Row => ({
      command,
      header,
      why: whyNot(command, context),
    });
    if (query.trim() === '') {
      // The recent ones that can run; the rest in their groups, in order.
      const recent = loadRecent()
        .flatMap((id) => COMMANDS.filter((c) => c.id === id))
        .filter(can);
      const out: Row[] = recent.map((command, i) => row(command, i === 0 ? 'cmd.recent' : null));
      for (const g of GROUPS) {
        const list = COMMANDS.filter((c) => c.group === g && shown(c) && !recent.includes(c));
        list.forEach((command, i) => {
          out.push(row(command, i === 0 ? (`cmd.group.${g}` as MessageKey) : null));
        });
      }
      return out;
    }
    if (found?.q !== query) return [];
    return found.commands
      .filter(shown)
      .slice(0, ROWS)
      .map((command) => row(command, null));
  }, [query, found, context, all]);

  const ready = query.trim() === '' || found?.q === query;
  const empty: Empty | null =
    query.trim() === '' || !ready || rows.length > 0
      ? null
      : (found?.commands.length ?? 0) > 0
        ? 'unavailable'
        : 'nothing';
  const { onRun, onFind } = props;
  /** `Enter` or a click, once the engine has answered. */
  const take = (r: Row | undefined) => {
    // No command has the query: a node may (☑ Q-09-11).
    if (empty === 'nothing') {
      onFind(query.trim());
      return;
    }
    // A grey row says why in its tooltip; it does not run.
    if (!r || r.why) return;
    remember(r.command.id);
    onRun(r.command);
  };
  const run = (i: number) => {
    if (!ready) {
      setWaiting(true);
      return;
    }
    take(rows[i]);
  };
  // An `Enter` typed before the engine's answer is taken once it comes.
  useEffect(() => {
    if (!waiting || !ready) return;
    setWaiting(false);
    take(rows[Math.min(index, rows.length - 1)]);
  });

  // The current row stays in view as the arrows walk a long list.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `index` — the row moved
  useEffect(() => {
    list.current?.querySelector('.is-current')?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const label = t(locale, 'cmd.title');
  // The combobox ids (WCAG 4.1.2): the input controls the listbox, its
  // `aria-activedescendant` names the active option — the find action's own
  // id when no command matches.
  const ids = useId();
  const listId = listboxId(ids);
  const findId = `${ids}-find`;
  const findAction = showsFindAction(empty);
  const findLabel = findAction ? t(locale, 'cmd.findNode', { q: query.trim() }) : null;
  const said = showsEmptyNote(empty) ? t(locale, 'cmd.unavailable') : null;
  const active = activeOptionIndex(rows.length, index);
  const activeId = activeOptionId(ids, rows.length, index, findAction ? findId : undefined);
  return (
    <>
      <div className="menu-backdrop" onPointerDown={props.onClose} />
      <div
        className="tab-menu node-search command-palette"
        role="dialog"
        aria-label={label}
        style={{ left: props.left, top: props.top }}
      >
        <div className="tab-menu-prompt">
          <span aria-hidden="true">&gt;</span>
          <input
            ref={field}
            className="palette-query"
            value={query}
            aria-label={label}
            title={`${label} · ${t(locale, 'cmd.keys')}`}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={true}
            aria-controls={listId}
            aria-activedescendant={activeId}
            spellCheck={false}
            autoComplete="off"
            // biome-ignore lint/a11y/noAutofocus: the palette opens on its key to be typed into
            autoFocus
            onChange={(e) => {
              const v = e.target.value;
              // The prefixes (09 §3.5): a path goes on in `Ctrl+O`, `?` — the keys.
              if (pathQuery(v)) {
                onFind(v);
                return;
              }
              if (v.trimStart().startsWith('?')) {
                props.onHelp();
                return;
              }
              setQuery(v);
              setIndex(0);
              setWaiting(false);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              const handled = handlePaletteKey(e.key, rows.length, index, {
                close: props.onClose,
                run: () => run(index),
                setIndex,
              });
              if (handled) e.preventDefault();
            }}
          />
          <label
            className="check palette-all"
            title={t(locale, 'cmd.allHint')}
            // The query keeps its caret through the press.
            onMouseDown={(e) => e.preventDefault()}
          >
            <input
              type="checkbox"
              checked={all}
              onChange={(e) => {
                const on = e.currentTarget.checked;
                setAll(on);
                saveAll(on);
                setIndex(0);
                // The palette is typed into: the keys go back to the query once
                // the click is done — an engine may focus the label's box after
                // this handler (WebKit does).
                window.setTimeout(() => field.current?.focus(), 0);
              }}
            />
            <span>{t(locale, 'cmd.all')}</span>
          </label>
        </div>
        <div ref={list} id={listId} className="tab-menu-list" role="listbox" aria-label={label}>
          {said ? (
            <div className="tab-menu-empty" title={said}>
              {said}
            </div>
          ) : null}
          {findLabel ? (
            <div
              id={findId}
              role="option"
              tabIndex={-1}
              aria-selected={true}
              className="tab-menu-row is-current"
              onPointerDown={(e) => {
                e.preventDefault();
                run(0);
              }}
            >
              <span className="tab-menu-label" title={findLabel}>
                {findLabel}
              </span>
              <span className="tab-menu-detail" />
            </div>
          ) : null}
          {rows.map((r, i) => {
            const title = titleOf(locale, r.command);
            const cls = optionRowClass(i, active, r.why);
            return [
              r.header ? (
                <div key={`h:${r.header}`} className="tab-menu-header" role="presentation">
                  {t(locale, r.header)}
                </div>
              ) : null,
              <div
                key={r.command.id}
                id={optionId(ids, i)}
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                aria-disabled={r.why ? true : undefined}
                className={cls}
                onPointerMove={(e) => {
                  if (moved(e)) setIndex(i);
                }}
                onPointerDown={(e) => {
                  e.preventDefault();
                  run(i);
                }}
              >
                <span
                  className="tab-menu-label"
                  title={r.why ? `${title} — ${t(locale, r.why)}` : title}
                >
                  {title}
                </span>
                <span className="tab-menu-detail">{r.command.key ?? ''}</span>
              </div>,
            ];
          })}
        </div>
      </div>
    </>
  );
}
