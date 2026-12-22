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

/** The active option's id for `aria-activedescendant`; none when no option is rendered. */
export function activeOptionId(prefix: string, count: number, index: number): string | undefined {
  const at = activeOptionIndex(count, index);
  return at >= 0 ? optionId(prefix, at) : undefined;
}

/** Next index for `PageDown` in a combobox list; never goes negative on an empty list. */
export function pageDownIndex(count: number, index: number, step: number): number {
  if (count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, index) + step);
}
