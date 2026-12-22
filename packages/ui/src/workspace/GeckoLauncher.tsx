import type { NodeKind } from '@strata/backend';
import { glyphUrl } from '@strata/design-tokens';
import { type Locale, t } from '@strata/i18n';
import type { SearchContext } from '@strata/search';
import {
  type CSSProperties,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { activeOptionId, activeOptionIndex, listboxId, optionId } from '../combobox';
import { pointerMoved } from '../pointer';
import type { MenuSearch } from '../proto/menu';
import type { Command, CommandContext } from './commands';
import {
  buildSmartRows,
  type NodeQuickAction,
  rankSmart,
  type SmartNode,
  type SmartRanking,
  type SmartRow,
  type SmartSection,
  smartCommandNames,
  smartKindNames,
} from './smartSearch';

/** Margin (px) kept between the anchored popover and the bounds' edge. */
const EDGE = 8;
/** Delay (ms) before Gecko shows the `?` while the engine is asked. */
const THINKING_MS = 220;

/** Maps a keyboard submit intent to the concrete quick action for a row. */
const resolveNodeAction = (
  row: SmartRow | undefined,
  intent: 'go' | 'open' | 'alt',
): NodeQuickAction => {
  if (intent === 'open') return 'open';
  if (intent === 'alt') return row?.section === 'nodes' ? row.secondaryAction : 'place';
  return 'go';
};

/** The header over each group of rows. */
const sectionKey = (section: SmartSection) =>
  section === 'actions'
    ? ('gecko.search.actions' as const)
    : section === 'nodes'
      ? ('gecko.search.nodes' as const)
      : ('gecko.search.create' as const);

/**
 * Unified Gecko smart search & actions popover: opened above the Gecko button
 * or at the top of the canvas via `Ctrl+F`. One listbox over commands, nodes
 * and create suggestions (see `smartSearch`). `Enter` jumps to a node,
 * `Shift+Enter` opens its window, `Alt+Enter` links or places it; each node
 * row exposes those three clickable buttons. A key pressed before the engine
 * settles runs once the answer arrives.
 */
export function GeckoLauncher(props: {
  locale: Locale;
  search: MenuSearch;
  context: CommandContext;
  searchContext: SearchContext;
  nodes: ReadonlyMap<string, SmartNode>;
  visited: readonly SmartNode[];
  selectedId: string | null;
  initial?: string | undefined;
  allowCreate?: boolean | undefined;
  /** Screen anchor above Gecko when opened by clicking Gecko; undefined centers at top of canvas (`Ctrl+F`). */
  anchor?: { x: number; y: number } | undefined;
  /** Horizontal center in px when opened via `Ctrl+F` (supports split canvas). */
  left?: number | undefined;
  /** Viewport/canvas bounds for clamping anchored popover. */
  bounds?: { left: number; top: number; right: number; bottom: number } | undefined;
  onRunCommand: (command: Command) => void;
  onNodeAction: (node: SmartNode, action: NodeQuickAction) => void;
  onCreate: (kind: NodeKind, name: string, rename: boolean) => void;
  onFindNode?: ((query: string) => void) | undefined;
  onThinking?: (() => void) | undefined;
  onEmpty?: (() => void) | undefined;
  onClose: () => void;
}) {
  const locale = props.locale;
  const [query, setQuery] = useState(props.initial ?? '');
  const [index, setIndex] = useState(0);
  const [moved] = useState(pointerMoved);
  const [ranking, setRanking] = useState<SmartRanking | null>(null);
  const [waiting, setWaiting] = useState<'go' | 'open' | 'alt' | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const lastEmptyQuery = useRef<string | null>(null);
  const onThinkingRef = useRef(props.onThinking);
  onThinkingRef.current = props.onThinking;
  const onEmptyRef = useRef(props.onEmpty);
  onEmptyRef.current = props.onEmpty;

  const cmdIndex = useMemo(() => smartCommandNames(), []);
  const kindIndex = useMemo(() => smartKindNames(), []);

  // The popover sits right above Gecko, clamped inside its bounds.
  const anchor = props.anchor;
  const anchorX = anchor?.x;
  const anchorY = anchor?.y;
  const bLeft = props.bounds?.left;
  const bTop = props.bounds?.top;
  const bRight = props.bounds?.right;
  const bBottom = props.bounds?.bottom;

  // Live WASM search over the typed query; `?` shown while the user types.
  useEffect(() => {
    if (query.trim() === '') {
      setRanking(null);
      return;
    }
    const q = query;
    let live = true;
    const thinking = window.setTimeout(() => {
      onThinkingRef.current?.();
    }, THINKING_MS);
    void rankSmart(props.search, q, props.searchContext, cmdIndex, kindIndex).then((r) => {
      window.clearTimeout(thinking);
      if (live) setRanking(r);
    });
    return () => {
      live = false;
      window.clearTimeout(thinking);
    };
  }, [query, props.search, props.searchContext, cmdIndex, kindIndex]);

  const ready = query.trim() === '' || ranking?.query === query;
  // Keep the last settled results while the worker answers so rows do not flicker.
  const shownQuery = query.trim() === '' ? '' : (ranking?.query ?? '');
  const shownRanking = shownQuery === '' ? null : ranking;
  const rows = useMemo(
    () =>
      buildSmartRows({
        locale,
        query: shownQuery,
        ranking: shownRanking,
        context: props.context,
        nodes: props.nodes,
        visited: props.visited,
        selectedId: props.selectedId,
        kindIndex,
        allowCreate: props.allowCreate,
      }),
    [
      locale,
      shownQuery,
      shownRanking,
      props.context,
      props.nodes,
      props.visited,
      props.selectedId,
      kindIndex,
      props.allowCreate,
    ],
  );

  const showEmpty = ready && rows.length === 0 && query.trim() !== '';

  // Position once above Gecko; when height grows, nudge up only if overflowing the bottom edge.
  useLayoutEffect(() => {
    if (anchorX === undefined || anchorY === undefined) return;
    const el = box.current;
    if (el === null) return;
    const place = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const minX = (bLeft ?? 0) + EDGE;
      const minY = (bTop ?? 0) + EDGE;
      const maxX = (bRight ?? window.innerWidth) - EDGE - w;
      const maxY = (bBottom ?? window.innerHeight) - EDGE - h;
      const left = Math.min(Math.max(anchorX - w / 2, minX), Math.max(minX, maxX));
      setPos((prev) => {
        const clampedMaxY = Math.max(minY, maxY);
        if (prev === null) {
          const top = Math.min(Math.max(anchorY - h - EDGE, minY), clampedMaxY);
          return { left, top };
        }
        const nextTop = prev.top > clampedMaxY ? clampedMaxY : prev.top;
        return prev.left === left && prev.top === nextTop ? prev : { left, top: nextTop };
      });
    };
    place();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [anchorX, anchorY, bLeft, bTop, bRight, bBottom]);

  // A query with neither a command nor a node row is announced once.
  useEffect(() => {
    const q = query.trim();
    if (!ready || q === '') return;
    const found = rows.some((r) => r.section === 'actions' || r.section === 'nodes');
    if (found) return;
    if (lastEmptyQuery.current === q) return;
    lastEmptyQuery.current = q;
    onEmptyRef.current?.();
  }, [query, ready, rows]);

  // The window opens on its field, the caret at the end of the query.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    const end = el.value.length;
    el.setSelectionRange(end, end);
  }, []);

  // Escape always closes the launcher, even if focus sits outside the input.
  const onCloseRef = useRef(props.onClose);
  onCloseRef.current = props.onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // The combobox ids (WCAG 4.1.2): the input controls the listbox and its
  // `aria-activedescendant` names the active option.
  const ids = useId();
  const listId = listboxId(ids);
  const active = activeOptionIndex(rows.length, index);
  const activeId = activeOptionId(ids, rows.length, index);
  // The current row stays in view as the arrows walk a long list.
  useEffect(() => {
    if (!activeId) return;
    document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  /** Runs one row; a node row takes the action asked of it (`Alt+Enter`'s, else the second's). */
  const activate = (row: SmartRow | undefined, nodeAction: NodeQuickAction = 'go'): void => {
    if (row === undefined) return;
    if (row.section === 'actions') {
      props.onRunCommand(row.command);
      return;
    }
    if (row.section === 'nodes') {
      props.onNodeAction(row.node, nodeAction);
      return;
    }
    props.onCreate(row.kind, row.name, row.rename);
  };

  const submit = (rowIndex: number, intent: 'go' | 'open' | 'alt'): void => {
    if (!ready) {
      setWaiting(intent);
      return;
    }
    const row = rows[rowIndex];
    activate(row, resolveNodeAction(row, intent));
  };

  // An `Enter` typed before the engine's answer is taken once it comes.
  const activateRef = useRef(activate);
  activateRef.current = activate;
  useEffect(() => {
    if (waiting === null || !ready) return;
    setWaiting(null);
    const at = activeOptionIndex(rows.length, index);
    const row = at >= 0 ? rows[at] : undefined;
    activateRef.current(row, resolveNodeAction(row, waiting));
  }, [waiting, ready, rows, index]);

  const label = t(locale, 'gecko.search.title');
  const emptyText = t(locale, 'gecko.search.empty', { q: query.trim() });

  const style: CSSProperties | undefined =
    anchor === undefined
      ? props.left === undefined
        ? undefined
        : { left: props.left }
      : pos === null
        ? { left: anchor.x, top: anchor.y, opacity: 0 }
        : { left: pos.left, top: pos.top };

  return (
    <>
      <div className="menu-backdrop" onPointerDown={props.onClose} />
      <div
        ref={box}
        className={
          anchor === undefined
            ? 'tab-menu gecko-launcher is-top'
            : 'tab-menu gecko-launcher is-anchored'
        }
        role="dialog"
        aria-label={label}
        style={style}
      >
        <div className="tab-menu-prompt">
          <span aria-hidden="true">&gt;</span>
          <input
            ref={input}
            className="gecko-launcher-query"
            value={query}
            placeholder={t(locale, 'gecko.search.placeholder')}
            aria-label={label}
            title={`${label} · ${t(locale, 'gecko.search.keys')}`}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={true}
            aria-controls={listId}
            aria-activedescendant={activeId}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
              setWaiting(null);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') {
                e.preventDefault();
                props.onClose();
                return;
              }
              if (e.key === 'Tab') {
                e.preventDefault();
                return;
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (rows.length > 0) setIndex((i) => (i + 1) % rows.length);
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (rows.length > 0) setIndex((i) => (i - 1 + rows.length) % rows.length);
                return;
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                const intent: 'go' | 'open' | 'alt' = e.shiftKey ? 'open' : e.altKey ? 'alt' : 'go';
                submit(active, intent);
                return;
              }
              if ((e.ctrlKey || e.metaKey) && e.code === 'KeyF') {
                e.preventDefault();
                input.current?.select();
                return;
              }
              if ((e.ctrlKey || e.metaKey) && e.code === 'KeyO' && props.onFindNode) {
                e.preventDefault();
                props.onFindNode(query);
              }
            }}
          />
        </div>
        <div ref={list} id={listId} className="tab-menu-list" role="listbox" aria-label={label}>
          {showEmpty ? (
            <div className="tab-menu-empty" title={emptyText}>
              {emptyText}
            </div>
          ) : null}
          {rows.flatMap((row, i) => {
            const prev = rows[i - 1];
            const head =
              prev === undefined || prev.section !== row.section ? (
                <div key={`h:${row.section}`} className="tab-menu-header" role="presentation">
                  {t(locale, sectionKey(row.section))}
                </div>
              ) : null;
            const cls =
              i === active ? 'tab-menu-row gecko-row is-current' : 'tab-menu-row gecko-row';
            const node = (
              <div
                key={row.id}
                id={optionId(ids, i)}
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                className={cls}
                onPointerMove={(e) => {
                  if (moved(e)) setIndex(i);
                }}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.preventDefault();
                  activate(row);
                }}
              >
                {row.section === 'actions' ? (
                  <>
                    <span className="tab-menu-label" title={row.title}>
                      {row.title}
                    </span>
                    <span className="tab-menu-detail">{row.key}</span>
                  </>
                ) : null}
                {row.section === 'nodes' ? (
                  <>
                    <span
                      className="kind-icon"
                      style={{ '--glyph': glyphUrl(row.node.kind) } as CSSProperties}
                      aria-hidden="true"
                    />
                    <span className="tab-menu-label" title={row.node.name}>
                      {row.node.name}
                    </span>
                    {row.node.where ? (
                      <span className="gecko-row-where" title={row.node.where}>
                        {row.node.where}
                      </span>
                    ) : null}
                    <span className="gecko-row-actions">
                      <button
                        type="button"
                        tabIndex={-1}
                        className="gecko-quick-act"
                        title={`${t(locale, 'gecko.search.go')} (Enter)`}
                        aria-label={t(locale, 'gecko.search.go')}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          e.preventDefault();
                          e.stopPropagation();
                          activate(row, 'go');
                        }}
                      >
                        ↵
                      </button>
                      <button
                        type="button"
                        tabIndex={-1}
                        className="gecko-quick-act"
                        title={`${t(locale, 'gecko.search.open')} (Shift+Enter)`}
                        aria-label={t(locale, 'gecko.search.open')}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          e.preventDefault();
                          e.stopPropagation();
                          activate(row, 'open');
                        }}
                      >
                        ↗
                      </button>
                      <button
                        type="button"
                        tabIndex={-1}
                        className="gecko-quick-act"
                        title={`${t(
                          locale,
                          row.secondaryAction === 'link'
                            ? 'gecko.search.link'
                            : 'gecko.search.place',
                        )} (Alt+Enter)`}
                        aria-label={t(
                          locale,
                          row.secondaryAction === 'link'
                            ? 'gecko.search.link'
                            : 'gecko.search.place',
                        )}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          e.preventDefault();
                          e.stopPropagation();
                          activate(row, row.secondaryAction);
                        }}
                      >
                        {row.secondaryAction === 'link' ? '∞' : '+'}
                      </button>
                    </span>
                  </>
                ) : null}
                {row.section === 'create' ? (
                  <>
                    <span
                      className="kind-icon"
                      style={{ '--glyph': glyphUrl(row.kind) } as CSSProperties}
                      aria-hidden="true"
                    />
                    <span className="tab-menu-label" title={row.label}>
                      {row.label}
                    </span>
                    <span className="tab-menu-detail">+</span>
                  </>
                ) : null}
              </div>
            );
            return head === null ? [node] : [head, node];
          })}
        </div>
      </div>
    </>
  );
}
