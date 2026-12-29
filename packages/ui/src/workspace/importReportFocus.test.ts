import type { ImportItem } from '@strata/backend';
import { describe, expect, it } from 'vitest';
import { nextReportFocus } from './ImportReportWindow';
import { keepsFocusFromCanvas, keepsOverlayKeys, overlayOpenOf } from './WorkspaceScreen';

/** What the screen holds while nothing of it covers the canvas. */
type ScreenState = Parameters<typeof overlayOpenOf>[0];

/** One line of the report; only what a line's action reads is set. */
function line(
  code: ImportItem['code'],
  node: string | undefined,
  link: string | undefined,
  target?: string,
): ImportItem {
  return { code, node, link, target } as ImportItem;
}

/** A ghost of a file: it is fixed by the file the user picks. */
const ghost = (): ImportItem => line('ghost', 'note-1', 'photo.png');

/** A ghost bound to the owner of the alias it matches. */
const ghostAlias = (): ImportItem => line('ghostAlias', 'note-1', 'photo.png', 'note-2');

/** An ambiguous link: it is fixed by the node the user chooses. */
const ambiguous = (): ImportItem => line('ambiguous', 'note-1', 'photo.png');

/** A line no action can touch — unsupported syntax, a changed name. */
const skipped = (): ImportItem => line('unsupported', undefined, undefined);

/** Lines of a report, written one per line. */
function report(...items: ImportItem[]): readonly ImportItem[] {
  return items;
}

const closedScreen: ScreenState = {
  search: null,
  iconPick: null,
  colorPick: null,
  bgPick: null,
  help: false,
  name: null,
  modal: false,
  view3d: '2d',
  boardFocus: false,
  viewerFocus: false,
  noteWaits: false,
  covered: false,
};

/** What the screen holds while only what `showIn` clears over the canvas is open (Д3). */
const clearingScreen: Parameters<typeof keepsFocusFromCanvas>[0] = {
  iconPick: null,
  colorPick: null,
  bgPick: null,
  help: false,
  journal: false,
  search: null,
  removal: null,
  emptying: null,
  sending: null,
  interrupted: null,
  importReport: null,
  ownPick: null,
  boardFocus: false,
  viewerFocus: false,
  noteWaits: false,
  covered: false,
};

describe('nextReportFocus', () => {
  it('moves to the next unfixed actionable line after the one fixed', () => {
    const items = report(skipped(), ghost(), skipped(), ghost(), ghostAlias(), ambiguous());
    expect(nextReportFocus(items, new Set([1]), 1)).toBe(3);
    // An earlier line already fixed is skipped (Д2).
    expect(nextReportFocus(items, new Set([1, 3]), 1)).toBe(4);
  });

  it('moves back to the nearest earlier line at the last one fixed', () => {
    // Two earlier actionable lines: the nearest one (2), not the first (0).
    const items = report(ghost(), skipped(), ghost(), skipped(), ghost());
    expect(nextReportFocus(items, new Set([4]), 4)).toBe(2);
    expect(nextReportFocus(items, new Set([2, 4]), 4)).toBe(0);
  });

  it('asks for the close when nothing actionable is left', () => {
    const items = report(ghost(), skipped(), ambiguous());
    expect(nextReportFocus(items, new Set([0, 2]), 0)).toBe('close');
  });

  it('asks for the close on an empty report', () => {
    expect(nextReportFocus([], new Set(), 0)).toBe('close');
  });

  it('asks for the close when no line can be fixed', () => {
    const items = report(skipped(), skipped(), skipped());
    expect(nextReportFocus(items, new Set(), 1)).toBe('close');
  });

  it('leaves a refused fix a target', () => {
    const items = report(ghost(), ghost(), ghost());
    // The fix at 0 was refused, so it was never ticked: it stays actionable.
    expect(nextReportFocus(items, new Set(), -1)).toBe(0);
    expect(nextReportFocus(items, new Set(), 1)).toBe(2);
  });
});

describe('overlayOpenOf', () => {
  it('is false while nothing covers the canvas', () => {
    expect(overlayOpenOf(closedScreen)).toBe(false);
  });

  it('is true while the import report is open', () => {
    expect(overlayOpenOf({ ...closedScreen, modal: true })).toBe(true);
  });

  it('is true for the search window', () => {
    expect(overlayOpenOf({ ...closedScreen, search: {} })).toBe(true);
  });

  it('is true for the 3d view', () => {
    expect(overlayOpenOf({ ...closedScreen, view3d: '3d' })).toBe(true);
  });

  it('is true while another window covers it', () => {
    expect(overlayOpenOf({ ...closedScreen, covered: true })).toBe(true);
  });
});

describe('keepsOverlayKeys', () => {
  it('drops the keys once the overlay closes', () => {
    expect(keepsOverlayKeys(true, false)).toBe(false);
  });

  it('keeps them while the overlay is open', () => {
    expect(keepsOverlayKeys(true, true)).toBe(true);
  });

  it('keeps them off an inactive canvas even without an overlay', () => {
    expect(keepsOverlayKeys(false, false)).toBe(true);
    expect(keepsOverlayKeys(false, true)).toBe(true);
  });
});

describe('keepsFocusFromCanvas', () => {
  it('is false while only what showIn clears is open', () => {
    expect(keepsFocusFromCanvas(clearingScreen)).toBe(false);
  });

  it('is true while the import report is open', () => {
    expect(keepsFocusFromCanvas({ ...clearingScreen, importReport: {} })).toBe(true);
  });

  it('is true while a search opened to find is there', () => {
    expect(keepsFocusFromCanvas({ ...clearingScreen, search: {} })).toBe(true);
  });

  it('is true while the trash is being emptied', () => {
    expect(keepsFocusFromCanvas({ ...clearingScreen, emptying: {} })).toBe(true);
  });

  it('is true while HistoryWindow (journal) is open', () => {
    expect(keepsFocusFromCanvas({ ...clearingScreen, journal: true })).toBe(true);
  });
});
