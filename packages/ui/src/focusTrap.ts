import type { KeyboardEvent } from 'react';

/** What takes the focus inside a window, in the order `Tab` walks it. */
const FOCUSABLE = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled]):not([type="hidden"]):not([aria-hidden="true"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const isRadio = (el: HTMLElement): el is HTMLInputElement =>
  el instanceof HTMLInputElement && el.type === 'radio';

/** Where `Tab` stops in a window: what is not drawn is no stop, a group of radio buttons is one. */
function stopsOf(root: HTMLElement): HTMLElement[] {
  const all = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => el.tabIndex >= 0 && el.getClientRects().length > 0,
  );
  return all.filter((el) => {
    if (!isRadio(el) || el.checked) return true;
    const group = all.filter((x) => isRadio(x) && x.name === el.name) as HTMLInputElement[];
    return group[0] === el && !group.some((x) => x.checked);
  });
}

const isAfter = (el: Node, other: Node): boolean =>
  (other.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

/**
 * `Tab` and `Shift+Tab` go round inside a modal window (WAI-ARIA APG, the
 * dialog pattern): past the last control to the first, before the first to
 * the last — the screen behind its backdrop takes no focus. The window walks
 * them itself: WebKit on macOS passes the buttons by, and the browser's own
 * `Tab` would leave a window for the next field of the screen. Nor does a
 * click there give a button the focus: the window's root takes it
 * (`tabIndex={-1}`), or its keys, `Esc` too, would go to the page.
 */
export function keepTab(e: KeyboardEvent, root: HTMLElement | null): void {
  if (e.key !== 'Tab' || !root || e.defaultPrevented) return;
  const stops = stopsOf(root);
  e.preventDefault();
  if (stops.length === 0) {
    root.focus();
    return;
  }
  const at = document.activeElement;
  const from = at && root.contains(at) ? at : null;
  const next = e.shiftKey
    ? (stops.filter((el) => from && isAfter(from, el)).at(-1) ?? stops.at(-1))
    : (stops.find((el) => from && isAfter(el, from)) ?? stops[0]);
  next?.focus();
  // As the browser's own `Tab` does: what a field holds is chosen.
  if (next instanceof HTMLInputElement) next.select();
}
