import type { Fellow } from '@strata/backend';
import type { Locale } from '@strata/i18n';
import { type Ref, useEffect, useId, useRef, useState } from 'react';
import { activeOptionId, activeOptionIndex, listboxId, optionId } from '../combobox';
import { calledIn } from './page';
import { Avatar } from './parts';

/** Names shown at once; the rest by typing. */
const ROWS = 8;

const plain = (s: string) => s.normalize('NFC').toLocaleLowerCase();

/** The accounts whose name or login has every word typed, those that begin with it first. */
export function matching(people: readonly Fellow[], query: string): Fellow[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const rank = (p: Fellow) => {
    const name = plain(p.name);
    const q = words[0] ?? '';
    if (name.startsWith(q) || p.login.startsWith(q)) return 0;
    return name.split(/\s+/).some((w) => w.startsWith(q)) ? 1 : 2;
  };
  return people
    .filter((p) => words.every((w) => plain(p.name).includes(w) || p.login.includes(w)))
    .map((p, i) => ({ p, i, r: rank(p) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.p);
}

/**
 * A person of the server by name or login (WAI-ARIA combobox): the list opens
 * by typing, a click or `↓` — not by the focus alone, which a window gives the
 * field as it opens: `Esc` would close the list then, not the window. The
 * arrows walk it, `Enter` or a click takes one. Taken, the field shows their
 * name — and the login where two are called the same; typing again looks for
 * another.
 */
export function PersonPicker(props: {
  locale: Locale;
  label: string;
  placeholder: string;
  people: readonly Fellow[];
  /** Everyone, with those not to be chosen: whose names are alike. */
  everyone?: readonly Fellow[] | undefined;
  /** Said when nobody matches. */
  nobody: string;
  chosen: Fellow | null;
  onChoose: (p: Fellow | null) => void;
  /** `Enter` with someone chosen; none — the window's own form sends. */
  onSend?: (() => void) | undefined;
  inputRef?: Ref<HTMLInputElement> | undefined;
  first?: boolean | undefined;
}) {
  const { chosen } = props;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const prefix = useId();
  const list = useRef<HTMLDivElement>(null);
  const rows = matching(props.people, query).slice(0, ROWS);
  const at = activeOptionIndex(rows.length, index);
  const shown = open && !chosen;
  const taken = chosen ? calledIn(props.everyone ?? props.people, chosen) : null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `at` — the row moved
  useEffect(() => {
    list.current?.querySelector('.is-current')?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const take = (p: Fellow | undefined) => {
    if (!p) return;
    props.onChoose(p);
    // The field shows who is chosen; once they are let go of, it is empty.
    setQuery('');
    setIndex(0);
    setOpen(false);
  };

  return (
    <div className="srv-picker">
      <input
        ref={props.inputRef}
        className="field"
        role="combobox"
        aria-label={props.label}
        aria-expanded={shown}
        aria-controls={listboxId(prefix)}
        aria-autocomplete="list"
        aria-activedescendant={shown ? activeOptionId(prefix, rows.length, at) : undefined}
        placeholder={props.placeholder}
        autoComplete="off"
        spellCheck={false}
        data-first={props.first || undefined}
        value={taken ?? query}
        title={taken ?? undefined}
        onClick={() => setOpen(true)}
        onBlur={() => {
          setOpen(false);
          if (chosen) return;
          // A login or a name typed whole is that person, unless two share it.
          const q = plain(query.trim());
          const exact = props.people.filter((p) => p.login === q || plain(p.name) === q);
          if (exact.length === 1) take(exact[0]);
        }}
        onChange={(e) => {
          setQuery(e.currentTarget.value);
          setIndex(0);
          setOpen(true);
          if (chosen) props.onChoose(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            if (!shown) setOpen(true);
            else setIndex(Math.min(rows.length - 1, at + 1));
          } else if (e.key === 'ArrowUp') setIndex(Math.max(0, at - 1));
          else if (e.key === 'Enter' && shown && rows.length > 0) take(rows[at]);
          else if (e.key === 'Enter' && chosen && props.onSend) props.onSend();
          else if (e.key === 'Escape' && shown) setOpen(false);
          else return;
          // `Esc` closes the list first, the window next; `Enter` takes a name, then sends.
          e.preventDefault();
        }}
      />
      {shown ? (
        <div
          ref={list}
          id={listboxId(prefix)}
          className="srv-people"
          role="listbox"
          aria-label={props.label}
        >
          {rows.length === 0 ? (
            <p className="srv-people-none" title={props.nobody}>
              {props.nobody}
            </p>
          ) : null}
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
      ) : null}
    </div>
  );
}
