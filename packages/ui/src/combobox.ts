/**
 * Shared ARIA combobox helpers (`role="combobox"` + `aria-controls` +
 * `aria-activedescendant`) paired with a `role="listbox"` (WCAG 4.1.2,
 * matching the option ID pattern in `ColorPalette.tsx`).
 */

/** Listbox element id referenced by `aria-controls` on the combobox input. */
export function listboxId(prefix: string): string {
  return `${prefix}-list`;
}

/** Unique option element id for an option at flat index `index`. */
export function optionId(prefix: string, index: number): string {
  return `${prefix}-opt-${index}`;
}

/** Clamped active option index, or `-1` when the list has no options. */
export function activeOptionIndex(count: number, index: number): number {
  if (count <= 0) return -1;
  return Math.max(0, Math.min(count - 1, index));
}

/**
 * Active descendant id for `aria-activedescendant`: points to the clamped
 * current option, an explicit fallback option id (such as CommandPalette's
 * find-node action), or `undefined` when no option is rendered.
 */
export function activeOptionId(
  prefix: string,
  count: number,
  index: number,
  fallbackId?: string,
): string | undefined {
  const at = activeOptionIndex(count, index);
  if (at >= 0) return optionId(prefix, at);
  return fallbackId;
}

/** Next index for `PageDown` in a combobox list; never goes negative on an empty list. */
export function pageDownIndex(count: number, index: number, step: number): number {
  if (count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, index) + step);
}

/** Whether `CommandPalette` shows the selectable find-node option row. */
export function showsFindAction(empty: 'nothing' | 'unavailable' | null): boolean {
  return empty === 'nothing';
}

/** Whether `CommandPalette` shows the passive unavailable-commands notice. */
export function showsEmptyNote(empty: 'nothing' | 'unavailable' | null): boolean {
  return empty === 'unavailable';
}

/** CSS classes for a `CommandPalette` option row. */
export function optionRowClass(index: number, active: number, why: string | null): string {
  const cls = ['tab-menu-row'];
  if (index === active) cls.push('is-current');
  if (why) cls.push('is-unavailable');
  return cls.join(' ');
}

/** Keyboard navigation handler for `CommandPalette`'s combobox input. */
export function handlePaletteKey(
  key: string,
  rowCount: number,
  _index: number,
  handlers: {
    close: () => void;
    run: () => void;
    setIndex: (updater: (i: number) => number) => void;
  },
): boolean {
  if (key === 'Escape') {
    handlers.close();
    return true;
  }
  if (key === 'Enter') {
    handlers.run();
    return true;
  }
  if (key === 'ArrowDown') {
    if (rowCount > 0) handlers.setIndex((i) => Math.min(rowCount - 1, i + 1));
    return true;
  }
  if (key === 'ArrowUp') {
    handlers.setIndex((i) => Math.max(0, i - 1));
    return true;
  }
  return false;
}
