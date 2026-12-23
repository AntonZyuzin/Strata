import type { Talker } from '@strata/backend';
import { type Locale, t } from '@strata/i18n';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { activeOptionId, activeOptionIndex, listboxId, optionId } from '../../combobox';
import { errorText } from '../../errors';
import { Glyph } from '../../TabBar';
import { calledIn } from '../page';
import { Avatar } from '../parts';
import { SignPicker } from './SignPicker';
import { encode, type Named, namingAt, whoIs } from './text';

/** Names shown at once; the rest by typing. */
const ROWS = 6;

/**
 * The field of a comment (06 §20.3): `Enter` sends, `Shift+Enter` breaks the
 * line; `@` opens the list of those who see the board (WAI-ARIA combobox) —
 * the arrows walk it, `Enter`, `Tab` or a click takes one. Refused, or with
 * no connection, it keeps what is typed and says why.
 */
export function Composer(props: {
  locale: Locale;
  /** The field's name, and what stands in it empty. */
  label: string;
  /** The button's word. */
  action: string;
  people: readonly Talker[];
  initial?: { draft: string; chosen: Named[] } | undefined;
  /** Where the text is kept while the field is away (06 §20.4). */
  kept?: { in: Map<string, string>; as: string } | undefined;
  focus?: boolean | undefined;
  onSend: (text: string) => Promise<unknown>;
  /** `Esc`, «Отмена»; none — the field has no such button. */
  onCancel?: (() => void) | undefined;
}) {
  const { locale, people, kept, onCancel } = props;
  const prefix = useId();
  const [draft, setDraft] = useState(
    () => props.initial?.draft ?? (kept ? kept.in.get(kept.as) : undefined) ?? '',
  );
  const [chosen, setChosen] = useState<Named[]>(props.initial?.chosen ?? []);
  const [caret, setCaret] = useState(0);
  const [index, setIndex] = useState(0);
  const [shut, setShut] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [signs, setSigns] = useState<DOMRect | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** Where the caret goes with the text just put in: at once, before the next key. */
  const goes = useRef<number | null>(null);
  /** What stands in the field by now, for one who types on while a comment goes. */
  const typed = useRef(draft);
  typed.current = draft;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const naming = shut ? null : namingAt(draft, caret, chosen);
  const rows = naming ? whoIs(people, naming.query).slice(0, ROWS) : [];
  const at = activeOptionIndex(rows.length, index);
  const listing = rows.length > 0;

  // The field is as tall as its text, to a limit of its style.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the text gives the height
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
    if (goes.current === null) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(goes.current, goes.current);
    goes.current = null;
  }, [draft]);
  const focus = props.focus;
  useEffect(() => {
    const el = field.current;
    if (!focus || !el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [focus]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `at` — the row moved
  useEffect(() => {
    list.current?.querySelector('.is-current')?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const write = (text: string, to: number) => {
    setDraft(text);
    setCaret(to);
    setFailed(null);
    if (kept) {
      if (text) kept.in.set(kept.as, text);
      else kept.in.delete(kept.as);
    }
  };
  /** Puts `text` instead of what stands from `from` to `to`, the caret after it. */
  const put = (text: string, from: number, to: number) => {
    goes.current = from + text.length;
    write(draft.slice(0, from) + text + draft.slice(to), goes.current);
  };
  const take = (p: Talker | undefined) => {
    if (!p || !naming) return;
    // Of two called the same the one chosen last would be the first: the login tells.
    const name = calledIn(people, p);
    setChosen((c) => [...c.filter((x) => x.id !== p.id && x.name !== name), { id: p.id, name }]);
    put(`@${name} `, naming.from, caret);
    setIndex(0);
    setShut(true);
  };
  const send = async () => {
    const everyone = people.map((p) => ({ id: p.id, name: calledIn(people, p) }));
    const text = encode(draft.trim(), chosen, everyone);
    if (!text || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await props.onSend(text);
      if (!alive.current) return;
      // Typed on while it went: those are the next words, and stay.
      const rest = typed.current.startsWith(draft)
        ? typed.current.slice(draft.length)
        : typed.current;
      if (rest && document.activeElement === field.current) goes.current = rest.length;
      write(rest, rest.length);
      if (!rest) setChosen([]);
    } catch (e) {
      if (alive.current) setFailed(errorText(locale, e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const mention = () => {
    const el = field.current;
    const from = el?.selectionStart ?? draft.length;
    const gap = from > 0 && !/\s$/u.test(draft.slice(0, from)) ? ' ' : '';
    put(`${gap}@`, from, el?.selectionEnd ?? from);
    setShut(false);
  };
  return (
    <div className="cmt-composer">
      <div className="cmt-field">
        <textarea
          ref={field}
          className="field cmt-input"
          role="combobox"
          aria-label={props.label}
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-expanded={listing}
          aria-controls={listing ? listboxId(prefix) : undefined}
          aria-activedescendant={listing ? activeOptionId(prefix, rows.length, at) : undefined}
          aria-invalid={failed !== null || undefined}
          aria-describedby={`${prefix}-why`}
          placeholder={props.label}
          rows={1}
          maxLength={10_000}
          value={draft}
          onChange={(e) => {
            write(e.currentTarget.value, e.currentTarget.selectionStart);
            setIndex(0);
            setShut(false);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onBlur={() => setShut(true)}
          onKeyDown={(e) => {
            const naming = listing && !e.nativeEvent.isComposing;
            if (naming && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
              setIndex((at + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
            } else if (naming && (e.key === 'Enter' || e.key === 'Tab')) take(rows[at]);
            else if (naming && e.key === 'Escape') setShut(true);
            else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) void send();
            else if (e.key === 'Escape' && onCancel) onCancel();
            else {
              // Letters are words here; `Esc` with nothing to cancel is the card's, `Tab` the page's.
              if (e.key !== 'Escape' && e.key !== 'Tab') e.stopPropagation();
              return;
            }
            e.preventDefault();
            e.stopPropagation();
          }}
        />
        {listing ? (
          <div
            ref={list}
            id={listboxId(prefix)}
            className="srv-people cmt-people"
            role="listbox"
            aria-label={t(locale, 'cmt.people')}
          >
            {rows.map((p, i) => (
              <div
                key={p.id}
                id={optionId(prefix, i)}
                role="option"
                tabIndex={-1}
                aria-selected={i === at}
                className={i === at ? 'srv-person is-current' : 'srv-person'}
                // The field keeps the keys: the press does not take them.
                onPointerDown={(e) => {
                  e.preventDefault();
                  take(p);
                }}
                onPointerEnter={() => setIndex(i)}
              >
                <Avatar id={p.id} name={p.name} />
                <span className="srv-person-name" title={p.name}>
                  {p.name}
                </span>
                <span className="srv-person-login" title={p.login}>
                  {p.login}
                </span>
              </div>
            ))}
          </div>
        ) : naming && people.length === 0 ? (
          <p className="srv-people cmt-people cmt-nobody" role="status">
            {t(locale, 'cmt.nobody')}
          </p>
        ) : null}
      </div>
      <div className="cmt-actions">
        <button
          type="button"
          className="icon-button"
          aria-label={t(locale, 'cmt.sign')}
          aria-haspopup="menu"
          aria-expanded={signs !== null}
          title={t(locale, 'cmt.sign')}
          onClick={(e) => setSigns(e.currentTarget.getBoundingClientRect())}
        >
          <Glyph name="smile" />
        </button>
        <button
          type="button"
          className="icon-button cmt-at"
          aria-label={t(locale, 'cmt.mention')}
          title={t(locale, 'cmt.mention')}
          // The list closes as the field loses the focus: the press leaves it there.
          onMouseDown={(e) => e.preventDefault()}
          onClick={mention}
        >
          @
        </button>
        <span
          id={`${prefix}-why`}
          className="srv-failure cmt-why"
          role="alert"
          title={failed ?? undefined}
        >
          {failed}
        </span>
        {onCancel ? (
          <button type="button" onClick={onCancel}>
            {t(locale, 'cmt.cancel')}
          </button>
        ) : null}
        <button
          type="button"
          className="is-default"
          disabled={busy || !draft.trim()}
          onClick={() => void send()}
        >
          {props.action}
        </button>
      </div>
      {signs ? (
        <SignPicker
          locale={locale}
          by={signs}
          onPick={(s) => {
            setSigns(null);
            const el = field.current;
            put(s, el?.selectionStart ?? draft.length, el?.selectionEnd ?? draft.length);
          }}
          onClose={() => {
            setSigns(null);
            field.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </div>
  );
}
