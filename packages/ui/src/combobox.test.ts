import { t } from '@strata/i18n';
import { describe, expect, it, vi } from 'vitest';
import {
  activeOptionId,
  activeOptionIndex,
  handlePaletteKey,
  listboxId,
  optionId,
  optionRowClass,
  pageDownIndex,
  showsEmptyNote,
  showsFindAction,
} from './combobox';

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

  it('resolves activeOptionId for non-empty, fallback, and empty states', () => {
    expect(activeOptionId('p', 3, 1)).toBe('p-opt-1');
    expect(activeOptionId('p', 3, 0, 'p-find')).toBe('p-opt-0');
    expect(activeOptionId('p', 3, 9, 'p-find')).toBe('p-opt-2');
    expect(activeOptionId('p', 0, 0, 'p-find')).toBe('p-find');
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

describe('CommandPalette fallback and key handling', () => {
  it('shows find action only when nothing matched, empty note only when unavailable', () => {
    expect(showsFindAction('nothing')).toBe(true);
    expect(showsFindAction('unavailable')).toBe(false);
    expect(showsFindAction(null)).toBe(false);

    expect(showsEmptyNote('unavailable')).toBe(true);
    expect(showsEmptyNote('nothing')).toBe(false);
    expect(showsEmptyNote(null)).toBe(false);
  });

  it('formats option row classes for active and unavailable states', () => {
    expect(optionRowClass(0, 0, null)).toBe('tab-menu-row is-current');
    expect(optionRowClass(1, 0, null)).toBe('tab-menu-row');
    expect(optionRowClass(1, 0, 'cmd.why.selection')).toBe('tab-menu-row is-unavailable');
    expect(optionRowClass(2, 2, 'cmd.why.selection')).toBe(
      'tab-menu-row is-current is-unavailable',
    );
  });

  it('handles Escape, Enter, ArrowDown, ArrowUp, and ignores other keys', () => {
    let idx = 1;
    const close = vi.fn();
    const run = vi.fn();
    const setIndex = (updater: (i: number) => number) => {
      idx = updater(idx);
    };

    expect(handlePaletteKey('Escape', 3, idx, { close, run, setIndex })).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);

    expect(handlePaletteKey('Enter', 3, idx, { close, run, setIndex })).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);

    expect(handlePaletteKey('ArrowDown', 3, idx, { close, run, setIndex })).toBe(true);
    expect(idx).toBe(2);
    expect(handlePaletteKey('ArrowDown', 3, idx, { close, run, setIndex })).toBe(true);
    expect(idx).toBe(2);

    expect(handlePaletteKey('ArrowUp', 3, idx, { close, run, setIndex })).toBe(true);
    expect(idx).toBe(1);
    expect(handlePaletteKey('ArrowUp', 3, idx, { close, run, setIndex })).toBe(true);
    expect(idx).toBe(0);
    expect(handlePaletteKey('ArrowUp', 3, idx, { close, run, setIndex })).toBe(true);
    expect(idx).toBe(0);

    // Empty list: ArrowDown is handled without making index negative.
    idx = 0;
    expect(handlePaletteKey('ArrowDown', 0, idx, { close, run, setIndex })).toBe(true);
    expect(idx).toBe(0);

    // Unhandled typing key leaves default browser input behavior intact.
    expect(handlePaletteKey('a', 3, idx, { close, run, setIndex })).toBe(false);
  });

  it('localizes cmd.findNode in both RU and EN catalogs', () => {
    expect(t('ru', 'cmd.findNode', { q: 'Мельница' })).toBe('Найти ноду «Мельница»');
    expect(t('en', 'cmd.findNode', { q: 'Mill' })).toBe('Find node “Mill”');
  });
});
