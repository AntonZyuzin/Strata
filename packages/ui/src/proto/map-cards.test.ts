import type { Linked, NodeDetails } from '@strata/backend';
import { describe, expect, it } from 'vitest';
import { CARD_NAMES, type CardRow, fullRows } from './map-cards';

/** A note with nothing to say past its kind but what a test gives it. */
function details(over: Partial<NodeDetails> = {}): NodeDetails {
  return {
    id: 'n',
    kind: 'note',
    name: 'Эскиз',
    inputs: [],
    outputs: [],
    children: [],
    subtasks: [],
    places: [],
    ...over,
  };
}

/** Notes named so, at the other ends of wires. */
const ends = (...names: string[]): Linked[] =>
  names.map((name, i) => ({ id: `e${i}`, kind: 'note', name }));

function rows(d: NodeDetails, locale: 'ru' | 'en' = 'ru'): CardRow[] {
  return fullRows(d, { locale, date: 'dmy.' }, { person: () => undefined, keys: [] });
}

const row = (all: CardRow[], label: string) => all.find((r) => r.label === label);

describe('the full card (08 §6.2, 06 §4.4)', () => {
  it('names the inputs and the outputs, each row only when there are some (☑ Q-08-18)', () => {
    const r = rows(details({ inputs: ends('Палитра'), outputs: ends('Звук', 'Свет') }));
    expect(row(r, 'Входы')).toEqual({ label: 'Входы', value: 'Палитра' });
    expect(row(r, 'Выходы')).toEqual({ label: 'Выходы', value: 'Звук, Свет' });
    const en = rows(details({ outputs: ends('Sound') }), 'en');
    expect(row(en, 'Outputs')?.value).toBe('Sound');
    expect(row(en, 'Inputs')).toBeUndefined();
    // No number of wires anywhere, «← N · → M» is gone.
    expect(r.some((x) => /[←→]/.test(x.value))).toBe(false);
  });

  it('shows at most three names; the rest are «+N», named in its tooltip', () => {
    const names = Array.from({ length: 6 }, (_, i) => `Нода ${i + 1}`);
    const out = row(rows(details({ outputs: ends(...names) })), 'Выходы');
    expect(CARD_NAMES).toBe(3);
    expect(out?.value).toBe('Нода 1, Нода 2, Нода 3');
    expect(out?.rest).toEqual({ n: 3, names: 'Нода 4, Нода 5, Нода 6' });
    // Exactly three: no plate.
    const three = row(rows(details({ inputs: ends(...names.slice(0, 3)) })), 'Входы');
    expect(three).toEqual({ label: 'Входы', value: 'Нода 1, Нода 2, Нода 3' });
  });

  it('names thirty of the rest in the tooltip, then «…»', () => {
    const names = Array.from({ length: CARD_NAMES + 40 }, (_, i) => `N${i + 1}`);
    const rest = row(rows(details({ inputs: ends(...names) })), 'Входы')?.rest;
    expect(rest?.n).toBe(40);
    expect(rest?.names.split(', ')).toHaveLength(31);
    expect(rest?.names.startsWith('N4, N5, ')).toBe(true);
    expect(rest?.names.endsWith('N33, …')).toBe(true);
  });

  it('says «Без имени» for a node with no name', () => {
    const r = rows(details({ inputs: ends('', 'Палитра') }));
    expect(row(r, 'Входы')?.value).toBe('Без имени, Палитра');
    const en = rows(details({ inputs: ends('') }), 'en');
    expect(row(en, 'Inputs')?.value).toBe('Untitled');
  });

  it('a node without wires has neither row', () => {
    const labels = rows(details()).map((x) => x.label);
    expect(labels).toEqual(['Вид']);
  });

  it('«Сеть» names the network alone; the other places are «Также в» (☑ Q-08-18)', () => {
    const r = rows(
      details({
        places: [
          {
            net: 'b',
            path: [
              ['root', 'Игра'],
              ['p', 'Проекты'],
              ['b', 'Боёвка'],
            ],
            primary: true,
          },
          {
            net: 'r',
            path: [
              ['root', 'Игра'],
              ['r', 'Референсы'],
            ],
            primary: false,
          },
        ],
      }),
    );
    expect(row(r, 'Сеть')).toEqual({
      label: 'Сеть',
      value: 'Боёвка',
      title: 'Игра / Проекты / Боёвка',
    });
    expect(row(r, 'Также в')?.value).toBe('Референсы');
  });
});
