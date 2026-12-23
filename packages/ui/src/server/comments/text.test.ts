import type { Talker } from '@strata/backend';
import { describe, expect, it } from 'vitest';
import { decode, encode, namingAt, partsOf, plainText, whoIs } from './text';

const who = (id: string, name: string, login = id): Talker => ({ id, name, login, sees: true });
const anna = who('A1', 'Анна');
const annaP = who('A2', 'Анна Петрова');
const boris = who('B1', 'Борис', 'bob');
const everyone = [anna, annaP, boris];
const nameOf = (id: string) => everyone.find((p) => p.id === id)?.name ?? '?';

describe('the text of a comment (06 §20.3)', () => {
  it('is words, people and addresses without the marks of the sentence', () => {
    expect(partsOf('<@B1>, см. https://ya.ru/a?b=1. (http://x.y)')).toEqual([
      { t: 'person', id: 'B1' },
      { t: 'text', text: ', см. ' },
      { t: 'link', href: 'https://ya.ru/a?b=1' },
      { t: 'text', text: '. (' },
      { t: 'link', href: 'http://x.y' },
      { t: 'text', text: ')' },
    ]);
    expect(partsOf('javascript:alert(1) <b>')).toEqual([
      { t: 'text', text: 'javascript:alert(1) <b>' },
    ]);
    expect(plainText('<@B1>\n  да', nameOf)).toBe('@Борис да');
  });

  it('keeps people by their ids: the chosen, and a name typed whole that is one person’s', () => {
    expect(encode('@Борис глянь', [], everyone)).toBe('<@B1> глянь');
    // The longest name that stands there; a longer word is not a name.
    expect(encode('@Анна Петрова и @Анна', [annaP, anna], everyone)).toBe('<@A2> и <@A1>');
    expect(encode('@Борисыч, mail@Борис', [boris], everyone)).toBe('@Борисыч, mail@Борис');
    // Two of one name: only the one chosen from the list.
    const twins = [who('T1', 'Аня'), who('T2', 'Аня')];
    expect(encode('@Аня', [], twins)).toBe('@Аня');
    expect(encode('@Аня', [who('T2', 'Аня')], twins)).toBe('<@T2>');
    // Told apart by their logins, both may be named.
    const told = [who('T1', 'Аня (ann)'), who('T2', 'Аня (ann2)')];
    expect(encode('@Аня (ann2), @Аня (ann)', told, told)).toBe('<@T2>, <@T1>');
  });

  it('comes back to be edited as it was typed', () => {
    const { draft, chosen } = decode('<@A2>, это <@B1>?', nameOf);
    expect(draft).toBe('@Анна Петрова, это @Борис?');
    expect(encode(draft, chosen, [])).toBe('<@A2>, это <@B1>?');
  });

  it('sees the name being typed at the caret', () => {
    expect(namingAt('Привет @', 8, [])).toEqual({ from: 7, query: '' });
    expect(namingAt('@анна п', 7, [])).toEqual({ from: 0, query: 'анна п' });
    expect(namingAt('me@ya', 5, [])).toBeNull();
    // Chosen already: the sentence goes on.
    expect(namingAt('@Анна а', 7, [anna])).toBeNull();
    expect(namingAt('@раз два три', 12, [])).toBeNull();
  });

  it('finds people by the beginnings of their names and by the login', () => {
    const found = (q: string) => whoIs(everyone, q).map((p) => p.id);
    expect(found('')).toEqual(['A1', 'A2', 'B1']);
    expect(found('анна пет')).toEqual(['A2']);
    expect(found('bo')).toEqual(['B1']);
    expect(found('нна')).toEqual([]);
  });
});
