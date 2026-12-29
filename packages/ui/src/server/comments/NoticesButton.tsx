import type { Notice, ServerHome } from '@strata/backend';
import { formatAgo, type Locale, t } from '@strata/i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { keepTab } from '../../focusTrap';
import { Glyph } from '../../TabBar';
import { Avatar } from '../parts';
import { exactly } from './ThreadCard';
import { plainText } from './text';

/**
 * The bell on the bar (06 §20.5): how many times one was named or answered
 * since one last looked; the list under it opens the comment on its board.
 */
export function NoticesButton(props: {
  locale: Locale;
  home: ServerHome;
  onOpen: (n: Notice) => void;
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const { locale, home, onOpenChange } = props;
  const [rows, setRows] = useState<readonly Notice[] | null>(null);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const fresh = rows?.filter((n) => !n.seen).length ?? 0;

  const read = useCallback(async () => {
    const list = await home.api.notices();
    setRows(list);
    if (list.some((n) => n.text.includes('<@'))) {
      const all = await home.api.everybody();
      setNames(new Map([...all].map(([id, p]) => [id, p.name])));
    }
  }, [home]);
  useEffect(() => {
    void read().catch(() => undefined);
    return home.line.subscribe((e) => {
      if (e.type === 'notices') void read().catch(() => undefined);
    });
  }, [home, read]);

  const close = useCallback(() => {
    setOpen(false);
    // Looked through: new no more. What was new keeps its mark till now.
    void home.api
      .noticesSeen()
      .then(read)
      .catch(() => undefined);
  }, [home, read]);
  useEffect(() => {
    onOpenChange?.(open);
    return () => onOpenChange?.(false);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    box.current?.focus();
    const away = (e: PointerEvent) => {
      const at = e.target as Node;
      if (!box.current?.contains(at) && !button.current?.contains(at)) close();
    };
    window.addEventListener('pointerdown', away, true);
    return () => window.removeEventListener('pointerdown', away, true);
  }, [open, close]);

  const label = fresh > 0 ? t(locale, 'notice.new', { n: fresh }) : t(locale, 'notice.title');
  return (
    <div className="ntc">
      <button
        ref={button}
        type="button"
        className="icon-button ntc-button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={label}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <Glyph name="bell" />
        {fresh > 0 ? <span className="cmt-count">{fresh > 99 ? '99+' : fresh}</span> : null}
      </button>
      {open ? (
        <div
          ref={box}
          className="ntc-list"
          role="dialog"
          aria-label={t(locale, 'notice.title')}
          tabIndex={-1}
          onKeyDown={(e) => {
            e.stopPropagation();
            keepTab(e, box.current);
            if (e.key !== 'Escape') return;
            close();
            button.current?.focus();
          }}
        >
          <h2 className="ntc-title">{t(locale, 'notice.title')}</h2>
          {rows && rows.length > 0 ? (
            <ul className="cmt-rows">
              {rows.map((n) => (
                <li key={n.comment}>
                  <button
                    type="button"
                    className="cmt-row"
                    onClick={() => {
                      close();
                      props.onOpen(n);
                    }}
                  >
                    <Avatar id={n.author} name={n.authorName} />
                    <span className="cmt-name">
                      {t(locale, n.named ? 'notice.named' : 'notice.answered', {
                        name: n.authorName,
                      })}
                    </span>
                    <span className="cmt-when" title={exactly(locale, n.ts)}>
                      {formatAgo(locale, n.ts)}
                    </span>
                    {n.seen ? null : <span className="cmt-dot" />}
                    <span className="cmt-row-text">
                      {plainText(n.text, (id) => names.get(id) ?? t(locale, 'cmt.someone'))}
                    </span>
                    <span className="cmt-row-more">{n.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="cmt-empty">
              <p>{t(locale, 'notice.none')}</p>
              <p>{t(locale, 'notice.noneHint')}</p>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
