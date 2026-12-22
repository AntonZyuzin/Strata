import { describe, expect, it } from 'vitest';
import { activeOptionId, activeOptionIndex, listboxId, optionId, pageDownIndex } from './combobox';

describe('combobox IDs and active index', () => {
  it('builds distinct deterministic listbox and option IDs', () => {
    expect(listboxId(':r1:')).toBe(':r1:-list');
    expect(optionId(':r1:', 0)).toBe(':r1:-opt-0');
    expect(optionId(':r1:', 4)).toBe(':r1:-opt-4');
    expect(listboxId(':r1:')).not.toBe(optionId(':r1:', 0));
  });

  it('returns -1 when list is empty or negative', () => {
    expect(activeOptionIndex(0, 0)).toBe(-1);
    expect(activeOptionIndex(-3, 1)).toBe(-1);
  });

  it('clamps active index within [0, count - 1]', () => {
    expect(activeOptionIndex(5, 0)).toBe(0);
    expect(activeOptionIndex(5, 2)).toBe(2);
    expect(activeOptionIndex(5, 4)).toBe(4);
    expect(activeOptionIndex(5, -2)).toBe(0);
    expect(activeOptionIndex(5, 5)).toBe(4);
    expect(activeOptionIndex(5, 99)).toBe(4);
  });

  it('names the active option, none when the list is empty', () => {
    expect(activeOptionId('p', 3, 1)).toBe('p-opt-1');
    expect(activeOptionId('p', 3, 9)).toBe('p-opt-2');
    expect(activeOptionId('p', 0, 0)).toBeUndefined();
    expect(activeOptionId('p', -1, 0)).toBeUndefined();
  });
});

describe('pageDownIndex', () => {
  it('stays at 0 on an empty list instead of going negative', () => {
    expect(pageDownIndex(0, 0, 5)).toBe(0);
    expect(pageDownIndex(-2, 1, 5)).toBe(0);
  });

  it('advances by step and clamps to the last option', () => {
    expect(pageDownIndex(10, 0, 5)).toBe(5);
    expect(pageDownIndex(10, 7, 5)).toBe(9);
    expect(pageDownIndex(3, -1, 5)).toBe(2);
  });
});
