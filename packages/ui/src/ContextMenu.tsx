import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Glyph } from './TabBar';
import { displayKey } from './workspace/help';

/**
 * A context menu (07 §8.2: `surface-raised`, 1u frame, `shadow-menu`, rows
 * ≥ 24 px, the key on the right in `text-muted`): the right button on a
 * card, a bubble or the bare canvas (06 §5). Arrows move, `Enter` chooses,
 * `Esc` or a click outside closes. It stays inside the window.
 */

export interface MenuEntry {
  label: string;
  /** A key that does the same, shown on the right. */
  hint?: string;
  disabled?: boolean | undefined;
  /** A line above this entry. */
  separated?: boolean;
  /** An entry that is on or off, as a flag (06 §8): a tick on the left. */
  checked?: boolean | undefined;
  /** One of a choice, as a wire style (06 §6.2): ticked, it is the one chosen. */
  radio?: boolean;
  /** What the entry does, in its tooltip (the Chrome explains only there). */
  title?: string;
  onSelect: () => void;
}

export function ContextMenu(props: {
  x: number;
  y: number;
  label: string;
  items: MenuEntry[];
  /**
   * A fixed width in `ch`, for a menu whose items change with the state:
   * the longest language's longest item, so the frame stays one (07 §8).
   */
  width?: number | undefined;
  onClose: () => void;
}) {
  const { items, onClose } = props;
  const ids = useId();
  const box = useRef<HTMLDivElement>(null);
  /** Who had the keys as it opened. */
  const [from] = useState(() => document.activeElement);
  const [at, setAt] = useState({ x: props.x, y: props.y });
  const [current, setCurrent] = useState(() => items.findIndex((i) => !i.disabled));
  // Ticks take a column of their own, so every label starts in one line.
  const ticks = items.some((i) => i.checked !== undefined);

  // Inside the window: flip left or up when the menu would leave it.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setAt({
      x: props.x + r.width > window.innerWidth ? Math.max(0, props.x - r.width) : props.x,
      y: props.y + r.height > window.innerHeight ? Math.max(0, props.y - r.height) : props.y,
    });
    el.focus();
  }, [props.x, props.y]);

  /**
   * The keys go back where they were, and before the row runs: a window it
   * opens then knows whom to give them back in its turn.
   */
  const close = () => {
    if (from instanceof HTMLElement && from !== document.body && from.isConnected) {
      from.focus({ preventScroll: true });
    }
    onClose();
  };
  const closeNow = useRef(close);
  closeNow.current = close;
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) closeNow.current();
    };
    window.addEventListener('pointerdown', away, true);
    return () => window.removeEventListener('pointerdown', away, true);
  }, []);

  const step = (d: number) => {
    if (items.length === 0 || items.every((item) => item.disabled)) {
      setCurrent(-1);
      return;
    }
    let i = current < 0 ? (d > 0 ? -1 : 0) : current;
    for (let k = 0; k < items.length; k++) {
      i = (i + d + items.length) % items.length;
      if (!items[i]?.disabled) {
        setCurrent(i);
        return;
      }
    }
  };

  const choose = (i: number) => {
    const item = items[i];
    if (!item || item.disabled) return;
    close();
    item.onSelect();
  };

  const activeId =
    current >= 0 && current < items.length && !items[current]?.disabled
      ? `${ids}-${current}`
      : undefined;

  return (
    <div
      ref={box}
      className="context-menu"
      role="menu"
      aria-label={props.label}
      aria-activedescendant={activeId}
      tabIndex={-1}
      data-ticks={ticks || undefined}
      style={{ left: at.x, top: at.y, ...(props.width ? { width: `${props.width}ch` } : {}) }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'ArrowDown') step(1);
        else if (e.key === 'ArrowUp') step(-1);
        else if (e.key === 'Enter' || e.key === ' ') choose(current);
        else if (e.key === 'Escape' || e.key === 'Tab') close();
        else return;
        e.preventDefault();
      }}
    >
      {items.map((item, i) => {
        const row = {
          id: `${ids}-${i}`,
          'aria-disabled': item.disabled || undefined,
          className: [
            'context-menu-row',
            i === current ? 'is-current' : '',
            item.separated ? 'is-separated' : '',
            item.disabled ? 'is-disabled' : '',
          ]
            .filter(Boolean)
            .join(' '),
          onPointerEnter: () => !item.disabled && setCurrent(i),
          onClick: () => choose(i),
          onKeyDown: () => undefined,
        };
        const body = (
          <>
            {ticks ? (
              <span className="context-menu-tick">
                {item.checked ? <Glyph name="check" /> : null}
              </span>
            ) : null}
            <span className="context-menu-label" title={item.title ?? item.label}>
              {item.label}
            </span>
            {item.hint ? <span className="context-menu-hint">{displayKey(item.hint)}</span> : null}
          </>
        );
        if (item.checked !== undefined && item.radio) {
          return (
            <div
              key={item.label}
              role="menuitemradio"
              aria-checked={item.checked}
              tabIndex={-1}
              {...row}
            >
              {body}
            </div>
          );
        }
        return item.checked === undefined ? (
          <div key={item.label} role="menuitem" tabIndex={-1} {...row}>
            {body}
          </div>
        ) : (
          <div
            key={item.label}
            role="menuitemcheckbox"
            aria-checked={item.checked}
            tabIndex={-1}
            {...row}
          >
            {body}
          </div>
        );
      })}
    </div>
  );
}
