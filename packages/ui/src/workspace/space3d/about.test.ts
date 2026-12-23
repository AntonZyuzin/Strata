import { Checklist } from '@strata/checklist';
import { LoroDoc } from 'loro-crdt';
import { describe, expect, it } from 'vitest';
import { aboutOf, beginning } from './about';

describe('beginning', () => {
  it('is the text without the marks of Markdown', () => {
    const source =
      '---\ntags: [лор]\n---\n# Мельница\n\n> Стоит **у реки**, см. [[Кузница|кузницу]] и [план](plan.pdf).\n\n- [ ] ![[вид.png]] проверить `ветер`\n';
    expect(beginning(source)).toBe('Мельница Стоит у реки, см. кузницу и план. проверить ветер');
  });

  it('keeps what only looks like a mark', () => {
    expect(beginning('2 * 3 и snake_case_name, 5-10')).toBe('2 3 и snake_case_name, 5-10');
  });

  it('is cut at a word', () => {
    const cut = beginning('слово '.repeat(80));
    expect(cut.endsWith('слово…')).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(221);
  });
});

describe('aboutOf', () => {
  it('is null where nothing is written, and for a board', () => {
    expect(aboutOf('note', new LoroDoc())).toBeNull();
    expect(aboutOf('checklist', new LoroDoc())).toBeNull();
    const doc = new LoroDoc();
    doc.getText('text').insert(0, 'слова');
    expect(aboutOf('board', doc)).toBeNull();
    expect(aboutOf('note', doc)).toBe('слова');
  });

  it('is a list’s first six items that say something, ticked or not', () => {
    const doc = new LoroDoc();
    const list = new Checklist(doc);
    for (const text of ['', 'раз', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь']) list.add(text);
    const first = list.items().find((i) => i.text === 'раз');
    if (first) list.setDone(first.id, true);
    const about = aboutOf('checklist', doc);
    expect(about).toHaveLength(6);
    expect((about as { text: string; done: boolean }[])[0]).toEqual({ text: 'раз', done: true });
  });
});
