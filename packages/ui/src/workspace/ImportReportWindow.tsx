import {
  fileGhost,
  IMPORT_SECTIONS,
  type ImportCounts,
  type ImportItem,
  type ImportReport,
  type LinkTargets,
} from '@strata/backend';
import type { GlyphName } from '@strata/design-tokens';
import { type Locale, type MessageKey, t } from '@strata/i18n';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ContextMenu, type MenuEntry } from '../ContextMenu';
import { keepTab } from '../focusTrap';
import { Icon, type IconName } from '../icons/Icon';
import { Glyph } from '../TabBar';

/**
 * What came in, in this order: an icon and a number, the words in the
 * tooltip. Ghosts and skipped files are counted by their sections below:
 * one fact once (owner, 2026-10-24).
 */
const COUNTS: readonly [keyof ImportCounts, { icon: IconName } | { glyph: GlyphName }][] = [
  ['notes', { icon: 'note' }],
  ['tasks', { icon: 'task' }],
  ['lists', { icon: 'checklist' }],
  ['boards', { icon: 'board' }],
  ['folders', { icon: 'network' }],
  ['canvases', { icon: 'networkOpen' }],
  ['assets', { icon: 'filetype-image' }],
  ['wires', { glyph: 'line' }],
];

/** Seriousness as icons, never red: red is for overdue only (07, 13 §3.6). */
const SEVERITY: Record<ImportItem['severity'], GlyphName> = {
  info: 'dash',
  warn: 'bang',
  error: 'cross',
};

/** A line of the report in the UI's language. */
export function itemText(locale: Locale, item: ImportItem): string {
  return t(locale, `import.item.${item.code}` as MessageKey, { detail: item.detail ?? '' });
}

/**
 * What a line of the report can fix (13 §3.6), each one step of undo: a
 * ghost's note made beside the note that links to it; a file's ghost the
 * asset of the file the user picks (13 §2.5); a ghost bound to the owner of
 * the alias it matches; an ambiguous link pinned to the node the user
 * chooses (S1 step 8).
 */
export interface ReportActions {
  create(item: ImportItem): Promise<void>;
  /**
   * The picker opens in the click itself — WebKit opens it only in a
   * gesture; the promise settles once the asset stands where the ghost
   * stood, and a cancelled pick leaves it waiting: no step, no tick.
   */
  pick(item: ImportItem): Promise<void>;
  bind(item: ImportItem): Promise<void>;
  targets(item: ImportItem): Promise<LinkTargets>;
  choose(item: ImportItem, target: string): Promise<void>;
}

/** What a line can do, by its message. */
type Act = 'create' | 'pick' | 'bind' | 'choose';

function actOf(item: ImportItem): Act | null {
  if (!item.node || !item.link) return null;
  if (item.code === 'ghost') return fileGhost(item.link) ? 'pick' : 'create';
  if (item.code === 'ghostAlias' && item.target) return 'bind';
  if (item.code === 'ambiguous') return 'choose';
  return null;
}

/**
 * Where focus goes once a line is fixed (Д2, 2026-12-14 review): the next
 * unfixed actionable line after it, else the nearest earlier one, else
 * `'close'` for the window's `×` — focus never drops to the document's body.
 */
export function nextReportFocus(
  items: readonly ImportItem[],
  done: ReadonlySet<number>,
  fixedIndex: number,
): number | 'close' {
  const actionable = items.flatMap((item, idx) =>
    actOf(item) !== null && !done.has(idx) ? [idx] : [],
  );
  return (
    actionable.find((idx) => idx > fixedIndex) ??
    actionable.findLast((idx) => idx < fixedIndex) ??
    'close'
  );
}

/**
 * The report of an import (13 §3.6, S1 step 7): what came in, then the
 * sections — ghosts, ambiguous links, unsupported syntax, changed names,
 * properties, canvases, skipped files. A line with a node goes to it (09
 * §3.4); a ghost's or an ambiguous link's line has its fix beside it, a
 * fixed line a tick. Opens over the canvas once the vault is in; `Ctrl+P`
 * «Отчёт импорта» opens it again. A window of fixed width in `ch`.
 */
export function ImportReportWindow(props: {
  locale: Locale;
  report: ImportReport;
  onGo: (node: string) => void;
  onClose: () => void;
  actions?: ReportActions | undefined;
  /** The lines fixed this session, by their place in the report. */
  done?: ReadonlySet<number> | undefined;
  onDone?: ((index: number) => void) | undefined;
  /** A fix the core refused: the Chrome says so, as for its other refusals. */
  onFailed?: ((e: unknown) => void) | undefined;
}) {
  const { locale, report, actions } = props;
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);
  const box = useRef<HTMLElement>(null);
  /** The line fixed last: focus moves on from its place (Д2). */
  const lastFixed = useRef<number | null>(null);
  const prevDoneSize = useRef(props.done?.size ?? 0);
  /** The targets of an ambiguous link, in a menu at its button. */
  const [menu, setMenu] = useState<{
    index: number;
    x: number;
    y: number;
    items: MenuEntry[];
    name: string;
  } | null>(null);
  const inFlight = useRef(new Set<number>());
  const act = (index: number, item: ImportItem, at: DOMRect) => {
    if (!actions || inFlight.current.has(index)) return;
    const failed = (e: unknown) => props.onFailed?.(e);
    // A line is ticked once its fix is in; a refusal leaves it as it was.
    // The line fixed last is where focus moves on from (Д2).
    const fix = (p: Promise<void>) => {
      inFlight.current.add(index);
      void p
        .then(() => {
          lastFixed.current = index;
          props.onDone?.(index);
        }, failed)
        .finally(() => {
          inFlight.current.delete(index);
        });
    };
    const kind = actOf(item);
    if (kind === 'create') fix(actions.create(item));
    if (kind === 'pick') fix(actions.pick(item));
    if (kind === 'bind') fix(actions.bind(item));
    if (kind === 'choose') {
      inFlight.current.add(index);
      void actions
        .targets(item)
        .then(
          (t) =>
            setMenu({
              index,
              x: at.left,
              y: at.bottom,
              name: item.link ?? '',
              items: t.targets.map((target) => ({
                label: target.path,
                checked: target.id === t.chosen,
                onSelect: () => fix(actions.choose(item, target.id)),
              })),
            }),
          failed,
        )
        .finally(() => {
          inFlight.current.delete(index);
        });
    }
  };
  // A fixed line leaves focus on the next unfixed actionable line after it,
  // else on the nearest earlier one, else on the close `×` (Д2): focus never
  // drops to the document's body while the report is open.
  useEffect(() => {
    const size = props.done?.size ?? 0;
    if (size > prevDoneSize.current) {
      const target = nextReportFocus(
        report.items,
        props.done ?? new Set<number>(),
        lastFixed.current ?? -1,
      );
      const button =
        target === 'close'
          ? undefined
          : box.current?.querySelector<HTMLButtonElement>(`button[data-import-act="${target}"]`);
      if (button) button.focus();
      else close.current?.focus();
    }
    prevDoneSize.current = size;
  }, [props.done, report.items]);
  const title = t(locale, 'import.title');
  const counts = COUNTS.filter(([k]) => report.counts[k] > 0);
  return (
    <div className="dialog-backdrop">
      <section
        ref={box}
        className="window import-report"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-title"
        tabIndex={-1}
        onKeyDown={(e) => {
          e.stopPropagation();
          keepTab(e, box.current);
          if (e.key === 'Escape') props.onClose();
        }}
      >
        <header className="window-title">
          <h2 id="import-title" title={title}>
            {title}
          </h2>
          <button
            ref={close}
            type="button"
            className="window-close"
            aria-label={t(locale, 'import.close')}
            title={t(locale, 'import.close')}
            onClick={props.onClose}
          >
            ×
          </button>
        </header>
        <div className="window-body import-body">
          <ul className="import-counts">
            {counts.map(([k, look]) => {
              const words = t(locale, `import.count.${k}` as MessageKey, { n: report.counts[k] });
              return (
                <li key={k} title={words} aria-label={words}>
                  {'icon' in look ? <Icon name={look.icon} /> : <Glyph name={look.glyph} />}
                  <span aria-hidden="true">{report.counts[k]}</span>
                </li>
              );
            })}
          </ul>
          {report.items.length === 0 ? (
            <p className="dialog-text import-none">{t(locale, 'import.none')}</p>
          ) : null}
          {IMPORT_SECTIONS.map((section) => {
            const items = report.items.filter((i) => i.section === section);
            if (items.length === 0) return null;
            return (
              <Section
                key={section}
                title={t(locale, `import.section.${section}` as MessageKey)}
                n={items.length}
              >
                {items.map((item) => {
                  const index = report.items.indexOf(item);
                  const text = itemText(locale, item);
                  const severity = t(locale, `import.severity.${item.severity}` as MessageKey);
                  const node = item.node;
                  const kind = actions ? actOf(item) : null;
                  const fixed = props.done?.has(index) ?? false;
                  return (
                    <li key={index} className="import-line">
                      <button
                        type="button"
                        className="import-row"
                        disabled={!node}
                        onClick={() => node && props.onGo(node)}
                      >
                        <span
                          className="import-severity"
                          title={severity}
                          role="img"
                          aria-label={severity}
                        >
                          <Glyph name={SEVERITY[item.severity]} />
                        </span>
                        <span className="import-text" title={text}>
                          {text}
                        </span>
                        <span className="import-path" title={item.path}>
                          {item.path}
                        </span>
                      </button>
                      {kind && fixed ? (
                        <span
                          className="import-fixed"
                          title={t(locale, 'import.act.done')}
                          role="img"
                          aria-label={t(locale, 'import.act.done')}
                        >
                          <Glyph name="check" />
                        </span>
                      ) : null}
                      {kind && !fixed ? (
                        <button
                          type="button"
                          className="import-act"
                          data-import-act={index}
                          title={t(locale, `import.act.${kind}Hint` as MessageKey, {
                            name: item.link ?? '',
                          })}
                          onClick={(e) => act(index, item, e.currentTarget.getBoundingClientRect())}
                        >
                          {t(locale, `import.act.${kind}` as MessageKey)}
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </Section>
            );
          })}
        </div>
      </section>
      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={t(locale, 'import.act.targets', { name: menu.name })}
          items={menu.items}
          // A closed menu gives the focus back to the line's button (Д3): it
          // never drops to the document's body, and a refused or skipped pick
          // leaves it where the user was.
          onClose={() => {
            const idx = menu.index;
            setMenu(null);
            const btn = box.current?.querySelector<HTMLButtonElement>(
              `button[data-import-act="${idx}"]`,
            );
            (btn ?? close.current)?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

function Section(props: { title: string; n: number; children: ReactNode }) {
  return (
    <section className="import-section">
      <h3 title={props.title}>
        {props.title}
        <span className="import-n">{props.n}</span>
      </h3>
      <ul className="import-list">{props.children}</ul>
    </section>
  );
}
