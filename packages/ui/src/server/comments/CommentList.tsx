import { formatAgo, type Locale, t } from '@strata/i18n';
import { useEffect, useRef, useState } from 'react';
import { ContextMenu, type MenuEntry } from '../../ContextMenu';
import { Glyph } from '../../TabBar';
import { Avatar } from '../parts';
import { Above, exactly } from './ThreadCard';
import { plainText } from './text';
import { type Comments, listed, type Shown } from './useComments';

/**
 * The comments of the board in a list at its side while the comment mode is
 * on (06 §20.1): searched, sorted, filtered; a click opens the thread at its pin.
 */
export function CommentList(props: { locale: Locale; c: Comments }) {
  const { locale, c } = props;
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; from: HTMLElement } | null>(null);
  const asideRef = useRef<HTMLElement>(null);
  const hadFocus = useRef(false);
  const { threads, ready } = c.state;
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const all = listed(threads, c.shown, c.me);
  const rows = all.filter((x) => {
    if (words.length === 0) return true;
    const text = x.comments
      .map((y) => `${c.nameOf(y.author)} ${plainText(y.text, c.nameOf)}`)
      .join(' ')
      .toLocaleLowerCase();
    return words.every((w) => text.includes(w));
  });
  const flip = (s: Partial<Shown>) => c.setShown({ ...c.shown, ...s });
  const entries: MenuEntry[] = [
    {
      label: t(locale, 'cmt.byDate'),
      radio: true,
      checked: !c.shown.unreadFirst,
      onSelect: () => flip({ unreadFirst: false }),
    },
    {
      label: t(locale, 'cmt.byUnread'),
      radio: true,
      checked: c.shown.unreadFirst,
      onSelect: () => flip({ unreadFirst: true }),
    },
    {
      label: t(locale, 'cmt.mine'),
      separated: true,
      checked: c.shown.mine,
      onSelect: () => flip({ mine: !c.shown.mine }),
    },
    {
      label: t(locale, 'cmt.showResolved'),
      checked: c.shown.resolved,
      onSelect: () => flip({ resolved: !c.shown.resolved }),
    },
    {
      label: t(locale, 'cmt.onBoard'),
      hint: 'Shift+C',
      checked: !c.hidden,
      onSelect: () => c.setHidden(!c.hidden),
    },
    {
      label: t(locale, 'cmt.readAll'),
      separated: true,
      disabled: c.unread === 0,
      onSelect: () => void c.talk.mark(null, true).catch(c.fail),
    },
  ];
  const nothing =
    words.length > 0 || c.shown.mine
      ? 'cmt.nothing'
      : threads.length > 0
        ? 'cmt.noneOpen'
        : 'cmt.none';
  // Keep focus inside the comment list if a focused thread row disappears.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-check focus when visible thread count changes
  useEffect(() => {
    if (!hadFocus.current) return;
    const id = requestAnimationFrame(() => {
      if (
        hadFocus.current &&
        (!document.activeElement || document.activeElement === document.body)
      ) {
        const next =
          asideRef.current?.querySelector<HTMLElement>('.cmt-row') ??
          asideRef.current?.querySelector<HTMLElement>('.cmt-search') ??
          asideRef.current?.querySelector<HTMLElement>('.window-close');
        next?.focus();
      }
    });
    return () => cancelAnimationFrame(id);
  }, [rows.length]);
  return (
    <aside
      ref={asideRef}
      className="cmt-side"
      data-own-keys
      aria-label={t(locale, 'cmt.title')}
      onFocusCapture={() => {
        hadFocus.current = true;
      }}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hadFocus.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        c.setOn(false);
      }}
    >
      <header className="cmt-side-head">
        <input
          type="search"
          className="field cmt-search"
          aria-label={t(locale, 'cmt.search')}
          placeholder={t(locale, 'cmt.search')}
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
        <button
          type="button"
          className="icon-button"
          aria-label={t(locale, 'cmt.view')}
          aria-haspopup="menu"
          aria-expanded={menu !== null}
          title={t(locale, 'cmt.view')}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: r.right, y: r.bottom, from: e.currentTarget });
          }}
        >
          <Glyph name="eye" />
        </button>
        <button
          type="button"
          className="icon-button window-close"
          aria-label={t(locale, 'cmt.closeList')}
          title={t(locale, 'cmt.closeList')}
          onClick={() => c.setOn(false)}
        >
          ×
        </button>
      </header>
      {rows.length > 0 ? (
        <ul className="cmt-rows">
          {rows.map((x) => {
            const first = x.comments[0];
            if (!first) return null;
            const last = x.comments.at(-1) ?? first;
            const name = c.nameOf(first.author);
            const text = plainText(first.text, c.nameOf);
            return (
              <li key={x.id}>
                <button
                  type="button"
                  className={x.id === c.open ? 'cmt-row is-current' : 'cmt-row'}
                  aria-current={x.id === c.open || undefined}
                  title={text}
                  onClick={() => c.show(x.id)}
                >
                  <Avatar id={first.author} name={name} />
                  <span className="cmt-name">{name}</span>
                  <span className="cmt-when" title={exactly(locale, last.ts)}>
                    {formatAgo(locale, last.ts)}
                  </span>
                  {x.unread ? (
                    <span
                      className="cmt-dot"
                      role="img"
                      aria-label={t(locale, 'cmt.unread', { n: 1 })}
                    />
                  ) : null}
                  <span className="cmt-row-text">{text}</span>
                  {x.comments.length > 1 || x.resolved ? (
                    <span className="cmt-row-more">
                      {[
                        ...(x.comments.length > 1
                          ? [t(locale, 'cmt.replies', { n: x.comments.length - 1 })]
                          : []),
                        ...(x.resolved ? [t(locale, 'cmt.resolved')] : []),
                      ].join(' · ')}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : ready ? (
        <div className="cmt-empty">
          <p>{t(locale, nothing)}</p>
          {nothing === 'cmt.none' && c.may ? <p>{t(locale, 'cmt.noneHint')}</p> : null}
        </div>
      ) : null}
      {menu ? (
        <Above>
          <ContextMenu
            x={menu.x}
            y={menu.y}
            label={t(locale, 'cmt.view')}
            items={entries}
            width={34}
            onClose={() => {
              menu.from.focus();
              setMenu(null);
            }}
          />
        </Above>
      ) : null}
    </aside>
  );
}
