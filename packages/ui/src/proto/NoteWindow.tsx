import { createNoteEditor, type EmbedSource } from '@strata/editor';
import { type Locale, t } from '@strata/i18n';
import type { LoroDoc } from 'loro-crdt';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useOnlyLooks } from '../server/context';
import {
  DockEdge,
  dockRoom,
  frameStyle,
  type ModeStep,
  modeProps,
  settleIn,
  useWindowFrame,
  type WindowMode,
  WindowTitle,
} from '../workspace/ContentWindow';

/**
 * A note's window (06 §13.1): a retro window with the editor of ADR-0007 on
 * the note's content document — beside its bubble, docked right or over the
 * canvas (06 §2.2). `Esc` the editor has no use for (no selection to drop,
 * no completion to close) is the window's: `onEscape`; × closes it. It may
 * open before its document comes (06 §13.1): the window itself has the keys
 * meanwhile, and the editor comes with the text.
 */
export function NoteWindow(props: {
  locale: Locale;
  name: string;
  /** The note's content document; none yet — the window waits for it. */
  doc: LoroDoc | null;
  /** What was pasted while it waited, taken once with the editor (06 §13.1). */
  takePaste?: (() => string | undefined) | undefined;
  /** What the text's embeds name (13 §2.5); stable for the note: the editor is made once. */
  embeds?: EmbedSource | undefined;
  /** Screen point of the bubble's side and which side the window opens on. */
  at: { x: number; y: number; side: 'left' | 'right' };
  mode?: WindowMode | undefined;
  /** The dock's width, CSS px; none — 40 % of the canvas. */
  dock?: number | null | undefined;
  /** ▭ and □; none — the window stays where it opened (the prototype's). */
  onMode?: ((step: ModeStep) => void) | undefined;
  /** ◎: to the bubble on the canvas. */
  onLocate?: (() => void) | undefined;
  onDock?: ((width: number) => void) | undefined;
  /** The properties panel is open: a floating window stays left of it. */
  panel?: boolean | undefined;
  /** Whose frame by hand it keeps on this device (05 §13); none — no frame kept. */
  frameKey?: string | undefined;
  onChange: (text: string) => void;
  onEscape: () => void;
  onClose: () => void;
}) {
  const { locale, doc, embeds, onChange } = props;
  const box = useRef<HTMLElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const change = useRef(onChange);
  change.current = onChange;
  const takePaste = useRef(props.takePaste);
  takePaste.current = props.takePaste;
  /** A viewer of a server's workspace reads: the text takes nothing typed (05 §16). */
  const readOnly = useOnlyLooks();
  /** Opened before its document: the keys may have gone on while it waited. */
  const waited = useRef(doc === null);

  useEffect(() => {
    // Waiting, the window has the keys as a board's does: `Esc` is its own,
    // and the canvas's keys are off (06 §1.1, §13.1).
    if (!doc) {
      box.current?.focus();
      return;
    }
    const el = host.current;
    if (!el) return;
    const ed = createNoteEditor({
      parent: el,
      doc,
      embeds,
      paste: takePaste.current?.(),
      readOnly,
      onChange: (text) => change.current(text),
    });
    // The keys to the editor — unless, while the window waited, they went
    // into a field or back to the canvas.
    const now = document.activeElement;
    if (!waited.current || now === null || now === document.body || now === box.current) {
      ed.view.focus();
    }
    return () => ed.destroy();
  }, [doc, embeds, readOnly]);

  // Beside the bubble, then settled inside the canvas one sees: between
  // «Ноды» and the panel, which it covered when its 80ch did not fit.
  const floating = (props.mode ?? 'float') === 'float';
  const [place, setPlace] = useState<{ left: number; top: number; max: number } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `at`, `panel` — the room or the bubble moved
  useLayoutEffect(() => {
    setPlace(null);
  }, [floating, props.at.x, props.at.y, props.at.side, props.panel]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `at` is read when the place is asked anew
  useLayoutEffect(() => {
    if (place === null && floating) setPlace(settleIn(box.current, props.at));
  }, [place, floating]);
  // Moved or sized by hand, it keeps that frame (06 §2.2).
  const { frame, onTitleGrab, grips } = useWindowFrame(box, props.frameKey, floating);
  const float = frame
    ? frameStyle(frame)
    : place
      ? { left: place.left, top: place.top, maxWidth: place.max }
      : props.at.side === 'right'
        ? { left: props.at.x, top: props.at.y }
        : { right: `calc(100% - ${props.at.x}px)`, top: props.at.y };
  const title = props.name || t(locale, 'note.untitled');
  return (
    <section
      ref={box}
      className="window note-window"
      {...modeProps(props.mode ?? 'float', props.dock ?? null, float)}
      aria-label={t(locale, 'note.label', { name: title })}
      // Its `Esc` from the title's buttons too: the canvas leaves it (06 §13.1).
      data-keys="Escape"
      // The window itself has the keys till its document comes, and after a click
      // on a button of its title where that gives a button no focus (macOS).
      tabIndex={-1}
      onKeyDown={(e) => {
        // The editor has it first: a selection dropped is `Esc` used.
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.stopPropagation();
          props.onEscape();
        }
      }}
    >
      <WindowTitle
        locale={locale}
        title={title}
        mode={props.mode ?? 'float'}
        onMode={props.onMode}
        onLocate={props.onLocate}
        closeLabel={t(locale, 'note.close')}
        onClose={props.onClose}
        onGrab={onTitleGrab}
        extra={
          readOnly ? <span className="srv-role-note">{t(locale, 'role.onlyLook')}</span> : null
        }
      />
      {grips}
      {props.mode === 'pinned' && props.onDock ? (
        <DockEdge
          locale={locale}
          width={() => box.current?.offsetWidth ?? 0}
          room={() => dockRoom(box.current)}
          onWidth={props.onDock}
        />
      ) : null}
      <div className="note-body" ref={host} />
    </section>
  );
}
