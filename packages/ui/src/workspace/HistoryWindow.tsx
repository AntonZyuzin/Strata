import type { Fellow, Journal, JournalEntry } from '@strata/backend';
import { type Locale, type MessageKey, t } from '@strata/i18n';
import { useEffect, useId, useRef, useState } from 'react';
import { refusedText } from '../errors';
import { keepTab } from '../focusTrap';
import { type Clock, type DateFormat, formatDate, formatTime } from '../prefs';
import { changeText } from './changes';
import { displayKey } from './help';

const pad = (n: number) => String(n).padStart(2, '0');

/** A moment as its row reads (06 §1.2): `HH:MM` today, the date and the time before. */
export function whenText(ms: number, date: DateFormat, clock: Clock, now = Date.now()): string {
  const at = new Date(ms);
  const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const time = formatTime(`${pad(at.getHours())}:${pad(at.getMinutes())}`, clock);
  return day(at) === day(new Date(now)) ? time : `${formatDate(day(at), date)} ${time}`;
}

/** Who made a changeset (05 §11): you, an import, the core, an agent by its client. */
export function whoText(
  locale: Locale,
  e: JournalEntry,
  /** On a server: one's own account, and everyone's names once they have come. */
  there?: { me: string | null; people: ReadonlyMap<string, Fellow> | null },
): string {
  switch (e.origin.type) {
    case 'user':
      if (there && !e.author) return '—';
      if (there && e.author !== there.me) return there.people?.get(e.author ?? '')?.name ?? '';
      return t(locale, 'history.you');
    case 'import':
      return t(locale, 'history.import');
    case 'system':
      return t(locale, 'history.system');
    case 'ai':
      return t(locale, 'history.ai');
    default:
      return 'client' in e.origin ? e.origin.client : '';
  }
}

/** What a row says: the label, an undo's and a redo's with their arrow. */
export function whatText(locale: Locale, e: JournalEntry): string {
  const label = changeText(locale, e.label);
  if (e.kind === 'undo') return t(locale, 'history.undo', { label });
  if (e.kind === 'redo') return t(locale, 'history.redo', { label });
  return label;
}

/** The result of «Откатить», worded under the list. */
/** Whose the changes are where many write: a workspace of a server (ADR-0018). */
export interface Writers {
  /** One's own account. */
  me: string | null;
  people: () => Promise<ReadonlyMap<string, Fellow>>;
  /** Why a changeset is not one's to revert (11 §5); null — it is. */
  whyNot: (e: JournalEntry) => MessageKey | null;
}

export type RevertResult = { skipped: number; nothing: boolean } | { refused: 'depends' } | null;

/**
 * «История изменений» (06 §1.2, 10 §9.3): the workspace's changesets, the
 * newest first, 100 at a time — «Ещё» brings older ones. A row: when, who,
 * what; a changeset taken back is grey, and its time's tooltip says when.
 * «Показать» goes to the changeset's first live node; «Откатить» takes it
 * back as a new step of undo, the result on the line under the list; a
 * changeset that cannot be reverted says why in the button's tooltip. On a
 * server the row has the name of whoever made it.
 * `↑` `↓` choose, `Enter` — «Показать», `Esc` closes.
 */
export function HistoryWindow(props: {
  locale: Locale;
  /** The first page, then more: the core's journal. */
  load: (before?: string) => Promise<Journal>;
  date: DateFormat;
  clock: Clock;
  /** Today, for the times of the rows. */
  now?: number;
  /** «Показать»: false — none of its nodes is alive. */
  onShow: (id: string) => Promise<boolean>;
  /** «Откатить»: done, or refused because later changes stand on it. */
  onRevert: (id: string) => Promise<RevertResult>;
  writers?: Writers | undefined;
  onClose: () => void;
}) {
  const { locale } = props;
  const [rows, setRows] = useState<JournalEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  /** The line under the list: what «Откатить» or «Показать» came to. */
  const [line, setLine] = useState<string | null>(null);
  const box = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** The rows' ids: the list names the chosen one to a screen reader (WAI-ARIA listbox). */
  const ids = useId();
  const { load, writers } = props;
  const [people, setPeople] = useState<ReadonlyMap<string, Fellow> | null>(null);
  const there = writers && { me: writers.me, people };
  useEffect(() => {
    let live = true;
    writers?.people().then(
      (all) => live && setPeople(all),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [writers]);

  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    let live = true;
    load().then((j) => {
      if (!live) return;
      setRows(j.entries);
      setMore(j.more);
    });
    list.current?.focus();
    return () => {
      live = false;
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, [load]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `index` — the row moved
  useEffect(() => {
    list.current?.querySelector('.is-current')?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  /** Another row chosen: what the last action came to was about the one before. */
  const choose = (i: number) => {
    setIndex(i);
    setLine(null);
  };

  const loadingMore = useRef(false);
  const all = rows ?? [];
  const chosen = all[Math.min(index, all.length - 1)];
  const loadMore = async () => {
    if (loadingMore.current) return;
    const last = all.at(-1);
    if (!last) return;
    loadingMore.current = true;
    try {
      const j = await load(last.id);
      setRows((prev) => [...(prev ?? all), ...j.entries]);
      setMore(j.more);
    } finally {
      loadingMore.current = false;
    }
  };
  const show = async (e: JournalEntry | undefined) => {
    if (!e) return;
    if (!(await props.onShow(e.id))) setLine(t(locale, 'history.noNodes'));
  };
  const revert = async () => {
    if (!chosen || why || busy) return;
    const keep = chosen.id;
    setBusy(true);
    try {
      const r = await props.onRevert(chosen.id);
      setLine(
        r === null
          ? null
          : 'refused' in r
            ? t(locale, 'history.depends')
            : r.nothing
              ? t(locale, 'history.nothing')
              : r.skipped === 0
                ? t(locale, 'history.done')
                : t(locale, 'history.partly', { n: r.skipped }),
      );
      // The journal anew, as deep as it was read: the revert on top, the row grey.
      const j = await load();
      const fresh = [...j.entries];
      let page = j;
      while (page.more && fresh.length < all.length + 1) {
        const last = fresh.at(-1);
        if (!last) break;
        page = await load(last.id);
        fresh.push(...page.entries);
      }
      setRows(fresh);
      setMore(page.more);
      // The same changeset stays chosen, whether a revert came on top or not.
      setIndex(
        Math.max(
          0,
          fresh.findIndex((x) => x.id === keep),
        ),
      );
    } catch (e) {
      // Anything else the core refused, said where the result goes.
      setLine(refusedText(locale, e));
    } finally {
      setBusy(false);
      // The button was disabled while it worked, and the focus left with it.
      list.current?.focus();
    }
  };
  const title = t(locale, 'history.title');
  const reason =
    (chosen && writers?.whyNot(chosen)) ??
    (chosen?.fixed ? (`history.fixed.${chosen.fixed}` as MessageKey) : null);
  const why = reason && t(locale, reason);
  return (
    <div className="dialog-backdrop">
      <section
        ref={box}
        className={writers ? 'window history-window is-shared' : 'window history-window'}
        role="dialog"
        aria-modal="true"
        aria-labelledby="history-title"
        tabIndex={-1}
        onKeyDown={(e) => {
          e.stopPropagation();
          keepTab(e, box.current);
          if (e.key === 'Escape') props.onClose();
        }}
      >
        <header className="window-title">
          <h2 id="history-title" title={title}>
            {title}
          </h2>
          <button
            type="button"
            className="window-close"
            aria-label={t(locale, 'history.close')}
            title={t(locale, 'history.close')}
            onClick={props.onClose}
          >
            ×
          </button>
        </header>
        <div className="window-body">
          <div
            ref={list}
            className="history-list"
            role="listbox"
            aria-label={t(locale, 'history.list')}
            aria-activedescendant={chosen ? `${ids}-${all.indexOf(chosen)}` : undefined}
            tabIndex={0}
            onKeyDown={(e) => {
              const at = all.length > 0 ? Math.min(index, all.length - 1) : 0;
              if (e.key === 'ArrowDown')
                choose(all.length > 0 ? Math.min(all.length - 1, at + 1) : 0);
              else if (e.key === 'ArrowUp') choose(Math.max(0, at - 1));
              else if (e.key === 'Home') choose(0);
              else if (e.key === 'End') choose(Math.max(0, all.length - 1));
              else if (e.key === 'Enter') void show(chosen);
              else return;
              e.preventDefault();
            }}
          >
            {all.map((e, i) => {
              const what = whatText(locale, e);
              const who = whoText(locale, e, there);
              // Two may have one name: the login is theirs alone.
              const fellow = e.author === writers?.me ? undefined : people?.get(e.author ?? '');
              const whose =
                who === '—'
                  ? t(locale, 'history.before')
                  : fellow
                    ? `${fellow.name} · ${fellow.login}`
                    : who;
              const when = whenText(e.ts, props.date, props.clock, props.now);
              const back = e.revertedBy
                ? t(locale, 'history.revertedAt', {
                    when: whenText(e.revertedBy.ts, props.date, props.clock, props.now),
                  })
                : null;
              const classes = ['history-row', 'tab-menu-row'];
              if (e === chosen) classes.push('is-current');
              if (e.revertedBy) classes.push('is-reverted');
              return (
                <div
                  key={e.id}
                  id={`${ids}-${i}`}
                  role="option"
                  tabIndex={-1}
                  data-id={e.id}
                  aria-selected={e === chosen}
                  className={classes.join(' ')}
                  onPointerDown={(ev) => {
                    ev.preventDefault();
                    if (i !== index) choose(i);
                    list.current?.focus();
                  }}
                  onDoubleClick={() => void show(e)}
                >
                  {/* When it was taken back, by its time: the label keeps its own tooltip. */}
                  <span className="history-when" title={back ? `${when} · ${back}` : when}>
                    {when}
                  </span>
                  <span className="history-who" title={whose}>
                    {who}
                  </span>
                  <span className="history-what" title={what}>
                    {what}
                  </span>
                  {/* Taken back: struck through and grey to the eye, said to a screen reader. */}
                  {back ? <span className="sr-only">{back}</span> : null}
                </div>
              );
            })}
          </div>
          <p className="history-result" role="status" title={line ?? undefined}>
            {line}
          </p>
          <div className="dialog-actions">
            {/* Older rows: a button of the window, not a row of the list. */}
            {more ? (
              <button type="button" className="history-more" onClick={() => void loadMore()}>
                {t(locale, 'history.more')}
              </button>
            ) : null}
            {/* `Enter` in the list shows: the default button is the one it presses. */}
            <button
              type="button"
              className="is-default"
              title={t(locale, 'history.showHint')}
              disabled={!chosen}
              onClick={() => void show(chosen)}
            >
              {t(locale, 'history.show')}
            </button>
            <button
              type="button"
              title={why ?? displayKey(t(locale, 'history.revertHint'))}
              aria-disabled={Boolean(why) || busy}
              disabled={!chosen || busy}
              data-fixed={chosen?.fixed ?? ''}
              onClick={() => void revert()}
            >
              {t(locale, 'history.revert')}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
