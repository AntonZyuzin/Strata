import { type Locale, t } from '@strata/i18n';
import { useEffect, useRef } from 'react';
import { keepTab } from '../focusTrap';
import { Icon } from '../icons/Icon';

/**
 * «Очистить корзину?» (06 §12.4): how many nodes go for good — what went
 * inside a network with it counted too — and that it cannot be undone. The
 * safe button is the default and has the focus (07 §8.2): `Enter` on it,
 * `Esc` and «Отмена» take nothing; `Tab` goes round inside. Each line is
 * one line in both languages, cut with its whole text in the tooltip.
 */
export function EmptyTrashDialog(props: {
  locale: Locale;
  /** How many nodes go: what the core would take (`purgeTrash(true)`). */
  count: number;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { locale } = props;
  const box = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  const title = t(locale, 'ws.emptyTrashAsk');
  const count = t(locale, 'ws.emptyTrashText', { n: props.count });
  const final = t(locale, 'ws.emptyTrashFinal');
  return (
    <div className="dialog-backdrop">
      <section
        ref={box}
        className="window dialog empty-trash-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="empty-trash-title"
        aria-describedby="empty-trash-text"
        onKeyDown={(e) => {
          e.stopPropagation();
          keepTab(e, box.current);
          if (e.key === 'Escape') props.onCancel();
        }}
      >
        <header className="window-title">
          <h2 id="empty-trash-title" title={title}>
            {title}
          </h2>
        </header>
        <div className="window-body">
          <div id="empty-trash-text">
            <p className="dialog-text empty-trash-line" title={count}>
              {count}
            </p>
            <p className="dialog-text empty-trash-line" title={final}>
              {final}
            </p>
          </div>
          <div className="dialog-actions">
            <button ref={cancel} type="button" className="is-default" onClick={props.onCancel}>
              {t(locale, 'ws.emptyTrashCancel')}
            </button>
            {/* A dangerous button (07 §8.2): the operation's icon, then its verb. */}
            <button type="button" className="is-danger" onClick={props.onConfirm}>
              <Icon name="trash" />
              <span>{t(locale, 'ws.emptyTrashConfirm')}</span>
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
