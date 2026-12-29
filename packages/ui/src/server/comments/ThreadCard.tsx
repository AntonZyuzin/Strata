import type { Comment, Thread } from '@strata/backend';
import { formatAgo, type Locale, t } from '@strata/i18n';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ContextMenu, type MenuEntry } from '../../ContextMenu';
import { copyText } from '../../clipboard';
import { errorText } from '../../errors';
import { Glyph } from '../../TabBar';
import { Avatar, Confirm, MoreButton } from '../parts';
import { Composer } from './Composer';
import { SignPicker } from './SignPicker';
import { decode, partsOf } from './text';
import type { Comments } from './useComments';

/** When, to the minute, in the words of the locale: the tooltip of «5 минут назад». */
export function exactly(locale: Locale, ts: number): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(ts);
}

/** Over everything, out of the board: its keys and its frame are not theirs. */
export function Above(props: { children: ReactNode }) {
  return createPortal(<div data-own-keys>{props.children}</div>, document.body);
}

/** A comment's words (06 §20.3): people by their names, addresses as links; all of it plain text. */
export function Words(props: { text: string; me: string; nameOf: (id: string) => string }) {
  return partsOf(props.text).map((p, i) => {
    // The parts of one text never change their order.
    const key = `${i}`;
    if (p.t === 'text') return <span key={key}>{p.text}</span>;
    if (p.t === 'link') {
      return (
        <a key={key} href={p.href} target="_blank" rel="noopener noreferrer nofollow">
          {p.href}
        </a>
      );
    }
    return (
      <b key={key} className={p.id === props.me ? 'cmt-named is-me' : 'cmt-named'}>
        @{props.nameOf(p.id)}
      </b>
    );
  });
}

/**
 * The talk of one thread by its pin (06 §20.1): what was said, the field to
 * answer in for one who may; ✓ — resolved, `⋯` — the rest. `Esc` and ×
 * close it, the focus going back to what opened it.
 */
export function ThreadCard(props: {
  locale: Locale;
  c: Comments;
  thread: Thread;
  /** The thread's own address, to copy. */
  linkOf: (thread: string) => string;
}) {
  const { locale, c, thread } = props;
  const { talk, me, may } = c;
  const box = useRef<HTMLElement>(null);
  const said = useRef<HTMLOListElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [asking, setAsking] = useState<Comment | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const first = thread.comments[0];
  const mine = first?.author === me;

  useEffect(() => {
    const from = document.activeElement;
    // With no field to answer in, the card itself has the keys.
    if (!box.current?.contains(from)) {
      (box.current?.querySelector<HTMLElement>(':scope > .cmt-composer textarea') ?? box.current)
        // The pin was brought into sight: the page is not to be scrolled.
        ?.focus({ preventScroll: true });
    }
    return () => {
      if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
    };
  }, []);
  // What was said last is in sight, also as more comes.
  const count = thread.comments.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: one more was said
  useLayoutEffect(() => {
    const el = said.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count]);

  const step = (f: () => Promise<unknown>) => void f().catch(c.fail);
  const resolve = () => step(() => talk.resolve(thread.id, thread.resolved === null));
  const copy = () => {
    const text = props.linkOf(thread.id);
    void copyText(text).then((ok) =>
      c.say(ok ? t(locale, 'cmt.copied') : t(locale, 'cmt.uncopied', { text })),
    );
  };
  const entries: MenuEntry[] = [
    { label: t(locale, 'cmt.copyLink'), onSelect: copy },
    {
      label: t(locale, 'cmt.markUnread'),
      // One's own words are never new to one.
      disabled: thread.comments.every((x) => x.author === me),
      onSelect: () => {
        c.show(null);
        step(() => talk.mark(thread.id, false));
      },
    },
    ...(may && (mine || c.role === 'editor' || c.role === 'owner')
      ? [
          {
            label: t(locale, 'cmt.move'),
            onSelect: () => {
              c.show(null);
              c.setMoving(thread.id);
            },
          },
        ]
      : []),
    ...(may && first && (mine || c.role === 'owner')
      ? [{ label: t(locale, 'cmt.delete'), separated: true, onSelect: () => setAsking(first) }]
      : []),
  ];
  const remove = async (what: Comment) => {
    setBusy(true);
    try {
      await talk.remove(what.id);
      setAsking(null);
      if (what !== first) box.current?.focus({ preventScroll: true });
    } catch (e) {
      setRefused(errorText(locale, e));
    } finally {
      setBusy(false);
    }
  };
  const whole = asking !== null && asking.id === first?.id && count > 1;

  return (
    <section
      ref={box}
      className="window cmt-card"
      role="dialog"
      data-thread={thread.id}
      aria-label={t(locale, 'cmt.by', { name: c.nameOf(first?.author ?? '') })}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        c.show(null);
      }}
    >
      <header className="window-title">
        <h2>{t(locale, thread.resolved ? 'cmt.resolved' : 'cmt.one')}</h2>
        <div className="window-tools">
          {may ? (
            <button
              type="button"
              className="cmt-resolve"
              aria-pressed={thread.resolved !== null}
              aria-label={t(locale, 'cmt.resolve')}
              title={t(locale, thread.resolved ? 'cmt.reopen' : 'cmt.resolve')}
              onClick={resolve}
            >
              <Glyph name="check" />
            </button>
          ) : null}
          <MoreButton label={t(locale, 'cmt.threadActions')} onOpen={(x, y) => setMenu({ x, y })} />
        </div>
        <button
          type="button"
          className="window-close"
          aria-label={t(locale, 'cmt.close')}
          title={t(locale, 'cmt.close')}
          onClick={() => c.show(null)}
        >
          ×
        </button>
      </header>
      {thread.resolved ? (
        <p className="cmt-resolved" title={exactly(locale, thread.resolved.ts)}>
          {t(locale, 'cmt.resolvedBy', {
            name: c.nameOf(thread.resolved.by),
            when: formatAgo(locale, thread.resolved.ts),
          })}
        </p>
      ) : null}
      <ol ref={said} className="cmt-said">
        {thread.comments.map((x) => (
          <Said
            key={x.id}
            locale={locale}
            c={c}
            comment={x}
            onDelete={() => {
              setRefused(null);
              setAsking(x);
            }}
          />
        ))}
      </ol>
      {may ? (
        <Composer
          key={thread.id}
          locale={locale}
          label={t(locale, 'cmt.answer')}
          action={t(locale, 'cmt.send')}
          people={c.people}
          kept={{ in: c.kept, as: thread.id }}
          onSend={(text) => talk.reply(thread.id, text)}
        />
      ) : null}
      {menu ? (
        <Above>
          <ContextMenu
            x={menu.x}
            y={menu.y}
            label={t(locale, 'cmt.threadActions')}
            items={entries}
            onClose={() => {
              setMenu(null);
              box.current?.querySelector<HTMLElement>('.window-title .srv-more')?.focus();
            }}
          />
        </Above>
      ) : null}
      {asking ? (
        <Above>
          <Confirm
            locale={locale}
            title={t(locale, whole ? 'cmt.deleteThreadAsk' : 'cmt.deleteAsk')}
            text={
              whole
                ? t(locale, 'cmt.deleteThreadText', { n: count - 1 })
                : t(locale, 'cmt.deleteText')
            }
            action={t(locale, 'cmt.deleteDo')}
            deletes
            error={refused}
            busy={busy}
            onConfirm={() => void remove(asking)}
            onCancel={() => setAsking(null)}
          />
        </Above>
      ) : null}
    </section>
  );
}

/** One comment: whose, when, its words, its reactions; what may be done with it — under the pointer. */
function Said(props: { locale: Locale; c: Comments; comment: Comment; onDelete: () => void }) {
  const { locale, c, comment: x } = props;
  const { talk, me, may } = c;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [signs, setSigns] = useState<DOMRect | null>(null);
  const [editing, setEditing] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const keepFocusOut = useRef(false);
  const name = c.nameOf(x.author);
  const own = x.author === me && may;
  const deletes = own || (may && c.role === 'owner');
  const react = (sign: string, on: boolean) => void talk.react(x.id, sign, on).catch(c.fail);
  const back = (where: string) =>
    requestAnimationFrame(() => row.current?.querySelector<HTMLElement>(where)?.focus());
  const entries: MenuEntry[] = [
    ...(own
      ? [
          {
            label: t(locale, 'cmt.edit'),
            onSelect: () => {
              keepFocusOut.current = true;
              setEditing(true);
            },
          },
        ]
      : []),
    {
      label: t(locale, 'cmt.delete'),
      onSelect: () => {
        keepFocusOut.current = true;
        props.onDelete();
      },
    },
  ];
  return (
    <li ref={row} className="cmt-one" data-comment={x.id}>
      <Avatar id={x.author} name={name} />
      <div className="cmt-head">
        <b className="cmt-name" title={name}>
          {name}
        </b>
        <time
          className="cmt-when"
          dateTime={new Date(x.ts).toISOString()}
          title={exactly(locale, x.ts)}
        >
          {formatAgo(locale, x.ts)}
        </time>
        {x.editedAt !== null ? (
          <span
            className="cmt-when"
            title={t(locale, 'cmt.editedAt', { when: exactly(locale, x.editedAt) })}
          >
            {t(locale, 'cmt.edited')}
          </span>
        ) : null}
      </div>
      {may && !editing ? (
        <div className="cmt-tools">
          <button
            type="button"
            className="icon-button cmt-react"
            aria-label={t(locale, 'cmt.react')}
            aria-haspopup="menu"
            aria-expanded={signs !== null}
            title={t(locale, 'cmt.react')}
            onClick={(e) => setSigns(e.currentTarget.getBoundingClientRect())}
          >
            <Glyph name="smile" />
          </button>
          {deletes ? (
            <MoreButton
              label={t(locale, 'cmt.actions')}
              onOpen={(px, py) => setMenu({ x: px, y: py })}
            />
          ) : null}
        </div>
      ) : null}
      {editing ? (
        <Composer
          locale={locale}
          label={t(locale, 'cmt.edit')}
          action={t(locale, 'cmt.save')}
          people={c.people}
          initial={decode(x.text, c.nameOf)}
          focus
          onSend={async (text) => {
            await talk.edit(x.id, text);
            setEditing(false);
            back('.srv-more');
          }}
          onCancel={() => {
            setEditing(false);
            back('.srv-more');
          }}
        />
      ) : (
        <p className="cmt-text">
          <Words text={x.text} me={me} nameOf={c.nameOf} />
        </p>
      )}
      {x.reactions.length > 0 ? (
        <div className="cmt-given">
          {x.reactions.map((r) => {
            const on = r.people.includes(me);
            const names = r.people.map(c.nameOf).join(', ');
            const label = t(locale, 'cmt.reacted', { sign: r.sign, names });
            return (
              <button
                key={r.sign}
                type="button"
                className={on ? 'cmt-chip is-mine' : 'cmt-chip'}
                aria-pressed={on}
                aria-label={label}
                title={label}
                disabled={!may}
                onClick={() => react(r.sign, !on)}
              >
                <span className="cmt-chip-sign">{r.sign}</span>
                {r.people.length}
              </button>
            );
          })}
        </div>
      ) : null}
      {signs ? (
        <SignPicker
          locale={locale}
          by={signs}
          onPick={(sign) => {
            setSigns(null);
            back('.cmt-react');
            react(sign, !x.reactions.some((r) => r.sign === sign && r.people.includes(me)));
          }}
          onClose={() => {
            setSigns(null);
            back('.cmt-react');
          }}
        />
      ) : null}
      {menu ? (
        <Above>
          <ContextMenu
            x={menu.x}
            y={menu.y}
            label={t(locale, 'cmt.actions')}
            items={entries}
            onClose={() => {
              setMenu(null);
              if (keepFocusOut.current) {
                keepFocusOut.current = false;
                return;
              }
              back('.srv-more');
            }}
          />
        </Above>
      ) : null}
    </li>
  );
}
