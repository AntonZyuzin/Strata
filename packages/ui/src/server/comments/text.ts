import type { Talker } from '@strata/backend';

/** A comment's text (05 §15, 06 §20.3): plain words, people named as `<@id>`, addresses. */
export type Part =
  | { t: 'text'; text: string }
  | { t: 'person'; id: string }
  | { t: 'link'; href: string };

const SPECIAL = /<@([A-Za-z0-9]{1,64})>|https?:\/\/[^\s<>"]+/g;

export function partsOf(text: string): Part[] {
  const out: Part[] = [];
  let from = 0;
  const words = (to: number) => {
    if (to > from) out.push({ t: 'text', text: text.slice(from, to) });
  };
  for (const m of text.matchAll(SPECIAL)) {
    words(m.index);
    from = m.index;
    if (m[1]) {
      out.push({ t: 'person', id: m[1] });
      from += m[0].length;
    } else {
      // The sentence's own marks after an address are not of it.
      const href = m[0].replace(/[.,;:!?)\]»”'…]+$/u, '');
      out.push({ t: 'link', href });
      from += href.length;
    }
  }
  words(text.length);
  return out;
}

/** The text as one line of words, for a list, a tooltip, a screen reader. */
export function plainText(text: string, nameOf: (id: string) => string): string {
  return partsOf(text)
    .map((p) => (p.t === 'person' ? `@${nameOf(p.id)}` : p.t === 'link' ? p.href : p.text))
    .join('')
    .replace(/\s+/g, ' ');
}

/** One named in a draft: the draft shows `@name`. */
export type Named = Pick<Talker, 'id' | 'name'>;

const LETTER = /[\p{L}\p{N}]/u;

/** The one of `people` whose name stands after the `@` at `at`; the longest name first. */
function namedAt(draft: string, at: number, people: readonly Named[]): Named | undefined {
  return people
    .filter((p) => p.name && draft.startsWith(p.name, at + 1))
    .filter((p) => !LETTER.test(draft.charAt(at + 1 + p.name.length)))
    .sort((a, b) => b.name.length - a.name.length)[0];
}

/**
 * A draft as it is kept: `@name` of the chosen, and of anyone whose name is
 * typed whole and is theirs alone, becomes `<@id>`.
 */
export function encode(
  draft: string,
  chosen: readonly Named[],
  everyone: readonly Named[],
): string {
  const alone = everyone.filter((p) => everyone.filter((q) => q.name === p.name).length === 1);
  let out = '';
  for (let i = 0; i < draft.length; ) {
    const hit =
      draft[i] === '@' && !LETTER.test(draft.charAt(i - 1))
        ? (namedAt(draft, i, chosen) ?? namedAt(draft, i, alone))
        : undefined;
    out += hit ? `<@${hit.id}>` : draft[i];
    i += hit ? 1 + hit.name.length : 1;
  }
  return out;
}

/** A kept text as a draft to edit, with those it names. */
export function decode(
  text: string,
  nameOf: (id: string) => string,
): { draft: string; chosen: Named[] } {
  const chosen: Named[] = [];
  const draft = partsOf(text)
    .map((p) => {
      if (p.t === 'text') return p.text;
      if (p.t === 'link') return p.href;
      const name = nameOf(p.id);
      chosen.push({ id: p.id, name });
      return `@${name}`;
    })
    .join('');
  return { draft, chosen };
}

/**
 * The name being typed at the caret: from its `@` on, two words at most. Null
 * — none: a mail address, a name already chosen, a sentence gone on.
 */
export function namingAt(
  draft: string,
  caret: number,
  chosen: readonly Named[],
): { from: number; query: string } | null {
  const m = /(?:^|[^\p{L}\p{N}])@([\p{L}\p{N}._-]*(?: [\p{L}\p{N}._-]+)?)$/u.exec(
    draft.slice(0, caret),
  );
  if (!m) return null;
  const query = m[1] ?? '';
  const from = caret - query.length - 1;
  return namedAt(draft, from, chosen) ? null : { from, query };
}

const plain = (s: string) => s.normalize('NFC').toLocaleLowerCase();

/** Those a query may mean: every word of it begins a word of the name, or it begins the login. */
export function whoIs(people: readonly Talker[], query: string): Talker[] {
  const q = plain(query);
  const words = q.split(' ').filter(Boolean);
  return people.filter((p) => {
    const name = plain(p.name).split(/\s+/);
    return words.every((w) => name.some((n) => n.startsWith(w))) || p.login.startsWith(q);
  });
}
