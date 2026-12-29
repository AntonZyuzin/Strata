import { hasCanvas, isFinal, type Placeable, type TrashItem, type TreeItem } from '@strata/backend';
import type { OpenAs } from '@strata/canvas';
import { people } from '@strata/design-tokens';
import { type Locale, type MessageKey, t } from '@strata/i18n';
import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { ContextMenu, type MenuEntry } from '../ContextMenu';
import { Icon, nodeIcon } from '../icons/Icon';
import { useFixed, useOnlyLooks, useOwns } from '../server/context';
import { Glyph, IconButton } from '../TabBar';
import { dueWord, nearDue } from './due';
import { displayKey } from './help';

/** A press moves this far before it is a drag of rows, CSS px (06 §1.3). */
const DRAG_PX = 4;

/** Rows being dragged (05 §5 «Перенести») and the network under the cursor. */
interface RowDrag {
  ids: string[];
  /** The row grabbed: its name goes with the cursor. */
  name: string;
  /** Where the network under the cursor last changed, page px; the name then follows by its ref. */
  x: number;
  y: number;
  /** The folder or project that would take them; null — none here. */
  to: string | null;
}

/**
 * «Слои» (owner, 2026-10-24: like Figma's layers): the whole workspace as a
 * tree along the left edge, every node under its network; the workspace
 * itself is not a row — it is the whole board. A click selects
 * the node on the canvas (going into its network when needed), a double
 * click on its name renames it there, as in Figma (owner 2026-11-15), one
 * on its icon opens it; the triangle folds a branch. A row's own keys (06
 * §17): `Enter` opens as on the canvas, `F2` renames, `C` colours. «Поиск»
 * on top opens the app's one search window (09 §3.1), its way in for the
 * mouse. The trash is the panel's foot: «Корзина (N)» folds its rows,
 * «Очистить корзину» stands on its line (06 §12.4).
 */
export function Layers(props: {
  locale: Locale;
  items: TreeItem[];
  /** The network on the canvas. */
  current: string;
  selected: ReadonlySet<string>;
  trash: TrashItem[];
  onSelect: (id: string) => void;
  /** Opened, as `Enter` on the canvas opens it (06 §13.1): beside, docked or over the canvas. */
  onOpen: (id: string, as: OpenAs) => void;
  /**
   * «Открыть во втором холсте» of a folder's or project's row (B6.1): its
   * item as the canvases are now, and the opening, the way by the tree.
   */
  beside: { label: MessageKey; open: (id: string) => void };
  /** «Поиск» on top: the search window (09 §3.1). */
  onSearch: () => void;
  /** A name typed in the row: the node's new name, one step (05 §4.1). */
  onRename: (id: string, name: string) => void;
  /** «Цвет…» of a row, or `C` on it: the colour palette at (x, y), page px (06 §17). */
  onColor: (id: string, x: number, y: number) => void;
  onRestore: (item: TrashItem) => void;
  /** «Очистить корзину» (06 §12.4): the dialog that asks first. */
  onEmptyTrash: () => void;
  /**
   * Rows dropped on a folder or project (05 §5 «Перенести», idea 4): their
   * primary placements move into `to`, the workspace's root included.
   */
  onMove: (ids: string[], to: string) => void;
  /** A key asked to change a node that is not one's to change (05 §16): it is said. */
  onFixed: () => void;
  /** What a network may take (05 §5 rules 3–4); null until the core answers. */
  placeable: (net: string, ids: readonly string[]) => Placeable | null;
  /** What else may be done with a node, at the end of its menu: a board's way to a server (06 §21). */
  more?: ((item: TreeItem) => MenuEntry[]) | undefined;
  /** Its inner edge, which sizes it (06 §2.1, 07 §8.2). */
  edge?: ReactNode;
}) {
  const { locale, items, current, selected } = props;
  const looks = useOnlyLooks();
  const fixed = useFixed();
  const owns = useOwns();
  const [drag, setDrag] = useState<RowDrag | null>(null);
  /** The row whose name is being typed (a double click on it). */
  const [renaming, setRenaming] = useState<string | null>(null);
  /** A row's menu by the right button, at page px. */
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  /** A folder or a project: a network of its own (05 §4.2). */
  const hasNet = (id: string) => {
    const kind = items.find((i) => i.id === id)?.kind;
    return kind === 'network' || kind === 'project';
  };
  /** The trash row's menu by the right button, at page px. */
  const [trashMenu, setTrashMenu] = useState<{ x: number; y: number } | null>(null);
  /** A drag just ended on its own row: the click that follows is not a choice. */
  const dragged = useRef(false);
  const label = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const hadFocus = useRef(false);
  const children = useMemo(() => {
    const m = new Map<string, TreeItem[]>();
    for (const it of items) {
      const key = it.parent ?? '';
      const list = m.get(key) ?? [];
      list.push(it);
      m.set(key, list);
    }
    return m;
  }, [items]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const root = items.find((i) => !i.parent);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  /**
   * The network a drop at (x, y) goes into: a folder's or project's row —
   * inside it; another row — beside it, in its network; the list's empty
   * room — the root.
   */
  const targetAt = (x: number, y: number): string | null => {
    const el = document.elementFromPoint(x, y);
    const row = el?.closest<HTMLElement>('[data-layer]');
    const item = row ? byId.get(row.dataset.layer ?? '') : undefined;
    if (item) return hasCanvas(item.kind) ? item.id : (item.parent ?? item.id);
    return el?.closest('.layers-list') && root ? root.id : null;
  };

  /** What the network under a drag says (05 §5): «⊘» — it may not hold them. */
  const verdict = (d: RowDrag): 'ok' | 'refused' | 'none' => {
    if (!d.to) return 'none';
    const to = d.to;
    // Already where they lie: nothing to do.
    if (d.ids.every((id) => byId.get(id)?.parent === to)) return 'none';
    const p = props.placeable(to, d.ids);
    return p && d.ids.some((id) => p.cycle.includes(id)) ? 'refused' : 'ok';
  };

  const cancelDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelDrag.current?.(), []);

  // Keep keyboard focus inside the panel if the focused row or trash button disappears.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-check focus when tree or trash list changes
  useEffect(() => {
    if (!hadFocus.current) return;
    const id = requestAnimationFrame(() => {
      if (
        hadFocus.current &&
        (!document.activeElement || document.activeElement === document.body)
      ) {
        const next =
          navRef.current?.querySelector<HTMLElement>('.layer-name') ??
          navRef.current?.querySelector<HTMLElement>('.layers-search');
        next?.focus();
      }
    });
    return () => cancelAnimationFrame(id);
  }, [items, props.trash.length]);

  /** A press on a row: past 4 px it drags the row, the selection with it when it is chosen. */
  const press = (e: { button: number; clientX: number; clientY: number }, it: TreeItem) => {
    if (e.button !== 0 || !it.parent || looks) return;
    cancelDrag.current?.();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const ids = selected.has(it.id)
      ? [...selected].filter((id) => byId.get(id)?.parent !== undefined)
      : [it.id];
    let live: RowDrag | null = null;
    // A render when the network under the cursor changes; the name follows by its ref.
    const move = (ev: PointerEvent) => {
      if (!live && Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_PX) return;
      if (label.current) {
        label.current.style.left = `${ev.clientX}px`;
        label.current.style.top = `${ev.clientY}px`;
      }
      const to = targetAt(ev.clientX, ev.clientY);
      if (live?.to === to) return;
      live = { ids, name: it.name, x: ev.clientX, y: ev.clientY, to };
      setDrag(live);
    };
    const detach = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      if (cancelDrag.current === abort) cancelDrag.current = null;
    };
    const abort = () => {
      detach();
      live = null;
      setDrag(null);
    };
    const end = (drop: boolean) => {
      detach();
      if (!live) return;
      const done = live;
      live = null;
      dragged.current = true;
      setTimeout(() => {
        dragged.current = false;
      });
      setDrag(null);
      if (drop && done.to && verdict(done) === 'ok') props.onMove(done.ids, done.to);
    };
    const up = () => end(true);
    const cancel = () => end(false);
    // `Esc` puts the rows back (06 §1.2).
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !live) return;
      ev.preventDefault();
      ev.stopPropagation();
      end(false);
    };
    cancelDrag.current = abort;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
  };
  const dropVerdict = drag ? verdict(drag) : 'none';
  // The way to the network on the canvas stays open.
  useEffect(() => {
    const parentOf = new Map(items.map((i) => [i.id, i.parent ?? null]));
    setOpen((o) => {
      const next = new Set(o);
      for (let at: string | null = current; at; at = parentOf.get(at) ?? null) next.add(at);
      return next;
    });
  }, [current, items]);

  const toggle = (id: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const branch = (parent: string, depth: number) =>
    (children.get(parent) ?? []).map((it) => {
      const kids = children.has(it.id);
      const unfolded = open.has(it.id);
      const due = isFinal(it.status) ? null : nearDue(it.deadline);
      const cls = ['layer-row'];
      if (selected.has(it.id)) cls.push('is-selected');
      if (it.id === current) cls.push('is-here');
      // The network a drag would go into (05 §5): the accent, or «⊘».
      if (drag?.to === it.id && dropVerdict !== 'none') {
        cls.push(dropVerdict === 'refused' ? 'is-refused' : 'is-drop');
      }
      if (drag?.ids.includes(it.id)) cls.push('is-dragged');
      return (
        <li key={it.id}>
          <div
            className={cls.join(' ')}
            data-layer={it.id}
            // Like Figma's: a level is 16u, a child's triangle under its parent's icon.
            style={{ paddingLeft: `calc(${10 + depth * 16} * var(--u))` }}
          >
            {kids ? (
              <button
                type="button"
                className="layer-fold"
                aria-label={it.name}
                aria-expanded={unfolded}
                tabIndex={-1}
                onClick={() => toggle(it.id)}
              >
                <Glyph name={unfolded ? 'unfolded' : 'folded'} />
              </button>
            ) : (
              <span className="layer-fold" aria-hidden="true" />
            )}
            {renaming === it.id ? (
              <div className="layer-name">
                <LayerIcon item={it} open={kids && unfolded} />
                <RowName
                  initial={it.name}
                  label={t(locale, 'proto.name.placeholder')}
                  onDone={(name) => {
                    setRenaming(null);
                    const typed = name?.trim();
                    if (typed && typed !== it.name) props.onRename(it.id, typed);
                    requestAnimationFrame(() => {
                      if (!document.activeElement || document.activeElement === document.body) {
                        navRef.current
                          ?.querySelector<HTMLElement>(`[data-layer="${it.id}"] .layer-name`)
                          ?.focus();
                      }
                    });
                  }}
                />
              </div>
            ) : (
              <button
                type="button"
                className={isFinal(it.status) ? 'layer-name is-done' : 'layer-name'}
                aria-current={it.id === current ? 'location' : undefined}
                onPointerDown={(e) => press(e, it)}
                onClick={() => {
                  if (!dragged.current) props.onSelect(it.id);
                }}
                // On the name — renames it in place; elsewhere on the row — opens.
                onDoubleClick={(e) => {
                  const onName = (e.target as Element).closest('.layer-label') !== null;
                  if (onName && !fixed(it)) setRenaming(it.id);
                  else props.onOpen(it.id, 'float');
                }}
                // The canvas leaves plain `F2` and `C` to the row (`takenByFocus`);
                // `Enter` is a button's.
                data-keys="F2 KeyC"
                onKeyDown={(e) => {
                  const mod = e.ctrlKey || e.metaKey;
                  const plain = !mod && !e.altKey && !e.shiftKey;
                  if (e.key === 'Enter' && !e.altKey) {
                    // As on the canvas (06 §13.1): `Shift` — over it, `Ctrl` — docked right.
                    props.onOpen(it.id, e.shiftKey ? 'full' : mod ? 'pinned' : 'float');
                  } else if (plain && (e.key === 'F2' || e.code === 'KeyC') && fixed(it)) {
                    props.onFixed();
                  } else if (e.key === 'F2' && plain) setRenaming(it.id);
                  else if (e.code === 'KeyC' && plain) {
                    const r = e.currentTarget.getBoundingClientRect();
                    props.onColor(it.id, r.left + r.width / 2, r.bottom);
                  } else return;
                  e.preventDefault();
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ id: it.id, x: e.clientX, y: e.clientY });
                }}
              >
                <LayerIcon item={it} open={kids && unfolded} />
                {/* A cut name shows whole in its tooltip. */}
                <span className="layer-label" title={it.name || t(locale, 'note.untitled')}>
                  {it.name || t(locale, 'note.untitled')}
                </span>
                {/* A near or past deadline's state (Q-07-22), its word in the tooltip. */}
                {due ? (
                  <span
                    className="layer-due"
                    data-due={due}
                    role="img"
                    aria-label={dueWord(it.deadline, locale) ?? ''}
                    title={dueWord(it.deadline, locale) ?? ''}
                  />
                ) : null}
                {drag?.to === it.id && dropVerdict === 'refused' ? (
                  <span className="layer-forbid">
                    <Glyph name="forbid" />
                  </span>
                ) : null}
              </button>
            )}
          </div>
          {kids && unfolded ? <ul>{branch(it.id, depth + 1)}</ul> : null}
        </li>
      );
    });

  const menuItem = menu ? byId.get(menu.id) : undefined;
  const menuFixed = menuItem !== undefined && fixed(menuItem);
  return (
    <nav
      ref={navRef}
      className={drag ? 'ws-layers is-dragging' : 'ws-layers'}
      aria-labelledby="layers-title"
      onFocusCapture={() => {
        hadFocus.current = true;
      }}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hadFocus.current = false;
      }}
    >
      <h2 className="layers-title" id="layers-title">
        {t(locale, 'tree.label')}
      </h2>
      {/* Drawn as the field it opens, as a sidebar's search on a Mac. */}
      <button
        type="button"
        className="tab-menu-prompt layers-search"
        title={displayKey(`${t(locale, 'search.title')} · Ctrl+F`)}
        onClick={props.onSearch}
      >
        <Glyph name="search" />
        {t(locale, 'search.title')}
      </button>
      <ul
        className={
          drag?.to && drag.to === root?.id && dropVerdict === 'ok'
            ? 'layers-list is-drop'
            : 'layers-list'
        }
      >
        {root ? branch(root.id, 0) : null}
      </ul>
      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={items.find((i) => i.id === menu.id)?.name || t(locale, 'note.untitled')}
          items={[
            {
              label: t(locale, 'ctx.open'),
              hint: 'Enter',
              onSelect: () => props.onOpen(menu.id, 'float'),
            },
            // A folder's or project's network on the other canvas (B6.1).
            ...(hasNet(menu.id)
              ? [
                  {
                    label: t(locale, props.beside.label),
                    onSelect: () => props.beside.open(menu.id),
                  },
                ]
              : []),
            ...(menuFixed
              ? []
              : [
                  {
                    label: t(locale, 'ctx.rename'),
                    hint: 'F2',
                    onSelect: () => setRenaming(menu.id),
                  },
                  {
                    label: t(locale, 'ctx.color'),
                    hint: 'C',
                    onSelect: () => props.onColor(menu.id, menu.x, menu.y),
                  },
                ]),
            ...(menuItem ? (props.more?.(menuItem) ?? []) : []),
          ]}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {drag ? (
        <div
          ref={label}
          className="layer-drag"
          style={{ left: drag.x, top: drag.y }}
          aria-hidden="true"
        >
          {drag.name || t(locale, 'note.untitled')}
          {drag.ids.length > 1 ? ` +${drag.ids.length - 1}` : ''}
        </div>
      ) : null}
      {props.trash.length > 0 ? (
        // The button beside the summary, not in it: no control inside a control.
        <div className="layers-foot">
          <details className="layers-trash">
            {/* biome-ignore lint/a11y/noStaticElementInteractions: the disclosure's own control; the keyboard has the button beside it and the palette */}
            <summary
              onContextMenu={(e) => {
                e.preventDefault();
                if (owns) setTrashMenu({ x: e.clientX, y: e.clientY });
              }}
            >
              {t(locale, 'ws.trash', { n: props.trash.length })}
            </summary>
            <ul>
              {props.trash.map((item, idx) => (
                <li key={item.id}>
                  <span className="trash-name" title={item.name}>
                    {item.name || t(locale, 'note.untitled')}
                  </span>
                  <IconButton
                    icon="undo"
                    className="layers-trash-restore"
                    label={t(locale, 'ws.restore')}
                    onClick={() => {
                      props.onRestore(item);
                      requestAnimationFrame(() => {
                        if (!document.activeElement || document.activeElement === document.body) {
                          const buttons =
                            navRef.current?.querySelectorAll<HTMLElement>('.layers-trash-restore');
                          const target =
                            buttons?.[Math.min(idx, (buttons?.length ?? 1) - 1)] ??
                            navRef.current?.querySelector<HTMLElement>('.layers-trash > summary') ??
                            navRef.current?.querySelector<HTMLElement>('.layers-search');
                          target?.focus();
                        }
                      });
                    }}
                  />
                </li>
              ))}
            </ul>
          </details>
          {/* On a server the workspace's owner empties it (11 §5). */}
          {owns ? (
            <IconButton
              icon="trash"
              className="layers-trash-empty"
              label={t(locale, 'ws.emptyTrash')}
              onClick={props.onEmptyTrash}
            />
          ) : null}
        </div>
      ) : null}
      {trashMenu && props.trash.length > 0 ? (
        <ContextMenu
          x={trashMenu.x}
          y={trashMenu.y}
          label={t(locale, 'ws.trashTitle')}
          items={[{ label: t(locale, 'ctx.emptyTrash'), onSelect: props.onEmptyTrash }]}
          onClose={() => setTrashMenu(null)}
        />
      ) : null}
      {props.edge}
    </nav>
  );
}

/**
 * A row's name typed in place: `Enter` or leaving it keeps the text, `Esc`
 * keeps the old name (null).
 */
function RowName(props: { initial: string; label: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(props.initial);
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    props.onDone(name);
  };
  return (
    <input
      ref={field}
      className="layer-edit"
      value={value}
      aria-label={props.label}
      spellCheck={false}
      autoComplete="off"
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') finish(value);
        else if (e.key === 'Escape') finish(null);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onBlur={() => finish(value)}
    />
  );
}

/**
 * A row's icon (07 §6.1) in its node's colour, as the bubble's rim on the
 * canvas (07 §4.5; owner 2026-11-15: the panel's icons were not tied to the
 * canvas); without a colour of its own, no frame.
 */
function LayerIcon(props: { item: TreeItem; open: boolean }) {
  const { item } = props;
  const colour = item.color === undefined ? undefined : people[item.color];
  return (
    <span
      className="layer-icon"
      data-color={item.color}
      style={colour ? ({ '--node-color': colour } as CSSProperties) : undefined}
    >
      <Icon name={nodeIcon(item.kind, item, props.open)} />
    </span>
  );
}
