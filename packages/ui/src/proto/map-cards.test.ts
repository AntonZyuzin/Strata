import type { Linked, NodeDetails } from '@strata/backend';
import { describe, expect, it } from 'vitest';
import { type CardRow, fullRows } from './map-cards';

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
    // One neighbour: the plain label; several: the count rides in the label.
    expect(row(r, 'Входы')).toEqual({ label: 'Входы', value: 'Палитра' });
    expect(row(r, 'Выходы · 2')).toEqual({ label: 'Выходы · 2', value: 'Звук, Свет' });
    const en = rows(details({ outputs: ends('Sound'), inputs: ends('Palette') }), 'en');
    expect(row(en, 'Inputs')).toEqual({ label: 'Inputs', value: 'Palette' });
    expect(row(en, 'Outputs')).toEqual({ label: 'Outputs', value: 'Sound' });
    const en2 = rows(details({ outputs: ends('Sound', 'Light') }), 'en');
    expect(row(en2, 'Outputs · 2')).toEqual({ label: 'Outputs · 2', value: 'Sound, Light' });
    // No number of wires anywhere, «← N · → M» is gone.
    expect(r.some((x) => /[←→]/.test(x.value))).toBe(false);
  });

  it('counts every name in the label, no «+N» plate (☑ Q-08-18)', () => {
    const names = Array.from({ length: 6 }, (_, i) => `Нода ${i + 1}`);
    const all = 'Нода 1, Нода 2, Нода 3, Нода 4, Нода 5, Нода 6';
    const out = row(rows(details({ outputs: ends(...names) })), 'Выходы · 6');
    expect(out).toEqual({ label: 'Выходы · 6', value: all });
    const en = rows(details({ outputs: ends(...names) }), 'en');
    expect(row(en, 'Outputs · 6')).toEqual({ label: 'Outputs · 6', value: all });
  });

  it('keeps all forty names in the value, the count in the label', () => {
    const names = Array.from({ length: 40 }, (_, i) => `N${i + 1}`);
    const inRow = row(rows(details({ inputs: ends(...names) })), 'Входы · 40');
    expect(inRow?.value.split(', ')).toHaveLength(40);
    expect(inRow?.value.startsWith('N1, N2, ')).toBe(true);
    expect(inRow?.value.endsWith(', N40')).toBe(true);
  });

  it('says «Без имени» for a node with no name', () => {
    const one = row(rows(details({ inputs: ends('') })), 'Входы');
    expect(one).toEqual({ label: 'Входы', value: 'Без имени' });
    const en = rows(details({ inputs: ends('') }), 'en');
    expect(row(en, 'Inputs')).toEqual({ label: 'Inputs', value: 'Untitled' });
    const two = row(rows(details({ inputs: ends('', 'Палитра') })), 'Входы · 2');
    expect(two).toEqual({ label: 'Входы · 2', value: 'Без имени, Палитра' });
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
