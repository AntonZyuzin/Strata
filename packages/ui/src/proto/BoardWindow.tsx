import { atLeast, newId } from '@strata/backend';
import {
  BOARD_COLORS,
  BOARD_TOOL_GROUPS,
  BOARD_TOOL_KEYS,
  BOARD_TOOLS,
  BoardCanvas,
  type BoardColorName,
  type BoardHandle,
  type BoardTool,
  LOCAL,
  type PagePoint,
  WIDGET_KINDS,
  type WidgetKind,
  widgetLink,
} from '@strata/board';
import { type GlyphName, glyphUrl } from '@strata/design-tokens';
import { type Locale, t } from '@strata/i18n';
import type { LoroDoc } from 'loro-crdt';
import { type CSSProperties, Suspense, useEffect, useRef, useState } from 'react';
import { ContextMenu, type MenuEntry } from '../ContextMenu';
import { CommentLayer } from '../server/comments/CommentLayer';
import { CommentList } from '../server/comments/CommentList';
import { useComments } from '../server/comments/useComments';
import { useBoardRole, useServer } from '../server/context';
import { pathOf } from '../server/page';
import { MoreButton } from '../server/parts';
import { Glyph } from '../TabBar';
import {
  DockEdge,
  dockRoom,
  frameStyle,
  type ModeStep,
  modeProps,
  useWindowFrame,
  type WindowMode,
  WindowTitle,
} from '../workspace/ContentWindow';
import { displayKey, onMac } from '../workspace/help';
import { BoardWidget, widgetUndo } from './BoardWidgets';

/** The widgets' buttons on the toolbar (ADR-0006 item 4). */
const WIDGET_GLYPH: Record<WidgetKind, GlyphName> = { note: 'note', todo: 'checklist' };

/**
 * A picture lies in the board's document, and a server takes that in
 * messages of a limited size (11 §8.4): one over this is drawn smaller first.
 * Excalidraw keeps the same limit for the files let go on it.
 */
const SERVER_PICTURE = 4 * 1024 * 1024;

/** The toolbar's icons (07 §6.2): own 1-bit glyphs, drawn in the text colour. */
const TOOL_GLYPH: Record<BoardTool, GlyphName> = {
  selection: 'select',
  hand: 'hand',
  text: 'text',
};

/** A picture's link from a drag out of a browser: its `text/uri-list`, or an `<img>` of its HTML. */
function pictureLink(data: DataTransfer): string | null {
  const list = data
    .getData('text/uri-list')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));
  const html = data.getData('text/html');
  const img = html ? /<img[^>]+src="([^"]+)"/i.exec(html)?.[1] : undefined;
  const link = img ?? list ?? data.getData('text/plain').trim();
  return /^https?:\/\/\S+$/i.test(link) ? link : null;
}

const TOOL_BY_KEY = new Map(BOARD_TOOLS.map((k) => [BOARD_TOOL_KEYS[k], k]));
const TOOL_BY_CODE = new Map(BOARD_TOOLS.map((k) => [`Key${BOARD_TOOL_KEYS[k]}`, k]));

/** A text, a box or a radio: its keys are its own (06 §1.1). */
function editable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')
  );
}

/** A box or a radio: no text is typed there, so `Esc` and `U` still leave the board. */
function toggle(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement && (target.type === 'radio' || target.type === 'checkbox')
  );
}

/** A board's undo and redo for one who presses a button, not the keys. */
export interface BoardUndo {
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
}

/** Excalidraw's undo is its keys alone, its API only clears the history: the same press as by hand. */
function undoPress(back: boolean): KeyboardEvent {
  return new KeyboardEvent('keydown', {
    key: 'z',
    code: 'KeyZ',
    metaKey: onMac(),
    ctrlKey: !onMac(),
    shiftKey: !back,
    bubbles: true,
    cancelable: true,
  });
}

/**
 * A board's window (06 §13.1: 80 % of the canvas; ADR-0006 item 3): Strata's
 * retro window and toolbar around Excalidraw without its own UI. While the
 * focus is inside, the canvas's keys are off (the board's letters are its
 * tools, `Delete` deletes its elements). `Esc` goes to Excalidraw while it
 * has a use for it (`BoardHandle.busy`: a selection, a text being typed),
 * then out of the board — `onEscape`, as `U` does outside a field (06 §13.2).
 *
 * A board is for pictures and text (owner 2026-11-15): select, hand and
 * text, «Картинка…», the widgets; a picture also comes dropped as a file or
 * as a link out of a browser, or pasted. Tools are icons with the name and
 * Excalidraw's letter in the title; the palette is a strip along the bottom,
 * as Paint's (07 §8.4): the text's colour, for the selection and the next.
 */
export function BoardWindow(props: {
  locale: Locale;
  name: string;
  /** The board's content document; none yet — the window waits for it (06 §13.1). */
  doc: LoroDoc | null;
  /**
   * What was pasted while the window waited: text or pictures, taken once
   * the scene is ready, each paste one step of the scene's undo (06 §13.1).
   */
  takePaste?: (() => readonly { text: string; files: readonly File[] }[]) | undefined;
  /**
   * The workspace and the board's node: a widget's link names them (05
   * §9.4); none — the prototype's board, which takes no widgets.
   */
  ids?: { workspace: string; board: string } | undefined;
  /** At 80 % of the canvas, docked right or over the canvas (06 §2.2). */
  mode?: WindowMode | undefined;
  /** The dock's width, CSS px; none — 40 % of the canvas. */
  dock?: number | null | undefined;
  /** ▭ and □; none — the window stays where it opened (the prototype's). */
  onMode?: ((step: ModeStep) => void) | undefined;
  /** ◎: to the bubble on the canvas. */
  onLocate?: (() => void) | undefined;
  onDock?: ((width: number) => void) | undefined;
  /** Whose frame by hand it keeps on this device (05 §13); none — no frame kept. */
  frameKey?: string | undefined;
  /** A picture's link let go on the board: its file, fetched; null — none had (it says why). */
  onPictureLink?: ((url: string) => Promise<File | null>) | undefined;
  /** A file chosen, pasted or let go here that the board does not take. */
  onNotTaken?: (() => void) | undefined;
  onChange: () => void;
  onFocus: (inside: boolean) => void;
  /** `Esc` Excalidraw has no use for, or `U`: out of the board (06 §13.1). */
  onEscape: () => void;
  onClose: () => void;
  /** «Перенести на сервер…» of a board of the device (06 §21.1); none — there is no way to one. */
  onSend?: (() => void) | undefined;
  onReady?: (handle: BoardHandle) => void;
  /**
   * The board is the whole screen (06 §16, ADR-0018), its name on the tab: a
   * strip instead of the title plate, with the way to its workspace for one
   * who is in it.
   */
  alone?:
    | {
        onSpace?: (() => void) | undefined;
        /** What was refused, said in the strip; `copy` — of the text one typed, lost with it. */
        refusal: { said: string; copy?: (() => void) | undefined } | null;
        /** The board's undo for the bar, once something was changed here; null — none any more. */
        onUndo?: ((undo: BoardUndo | null) => void) | undefined;
      }
    | undefined;
  /** The thread to open: named in the address, in a notice (06 §20); a new object asks anew. */
  thread?: { id: string } | undefined;
}) {
  const { locale, alone } = props;
  const [tool, setTool] = useState<BoardTool>('selection');
  // On a server a board has its owner, and one's role on it says what one may
  // here (05 §16); a board of the device is one's own.
  const server = useServer();
  const role = useBoardRole(props.ids);
  const viewOnly = !atLeast(role, 'editor');
  // Excalidraw's start as BoardCanvas sets it: paper text.
  const [ink, setInk] = useState<BoardColorName>('paper');
  const board = useRef<BoardHandle | null>(null);
  const box = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLInputElement>(null);
  /** The pointer over the board, page px: `Tab` puts things there (06 §5.1). */
  const pointer = useRef<PagePoint | null>(null);
  /** The `Tab` menu (06 §5.1) at a page point; a picture chosen goes there too. */
  const [inserting, setInserting] = useState<PagePoint | null>(null);
  const pictureAt = useRef<PagePoint | null>(null);
  // Opened, the board has the keys, as a note's editor has (06 §1.1): the
  // window at once, its scene once loaded (`onReady`).
  useEffect(() => box.current?.focus(), []);
  // On a server a board has its comments (05 §15), once its scene is in.
  const [scene, setScene] = useState<BoardHandle | null>(null);
  const comments = useComments({
    locale,
    ids: props.ids,
    role: server ? role : null,
    handle: scene,
    stage,
    thread: props.thread,
  });
  /** `C` and the button: the mode on, the keys away from the scene's own. */
  const comment = (on: boolean) => {
    comments?.setOn(on);
    if (on) box.current?.focus();
  };
  const pick = (k: BoardTool) => {
    comments?.setOn(false);
    setTool(k);
  };
  // The widgets' own undo, as long as the window is open (10 §9.2).
  // Owned by an effect (not useMemo) so React StrictMode never reuses a freed WASM UndoManager.
  const doc = props.doc;
  const [undoEntry, setUndoEntry] = useState<{
    doc: NonNullable<typeof doc>;
    mgr: ReturnType<typeof widgetUndo>;
  } | null>(null);
  useEffect(() => {
    if (!doc) {
      setUndoEntry(null);
      return;
    }
    const mgr = widgetUndo(doc);
    setUndoEntry({ doc, mgr });
    return () => {
      setUndoEntry((cur) => (cur?.mgr === mgr ? null : cur));
      mgr.free();
    };
  }, [doc]);
  const undo = undoEntry && undoEntry.doc === doc ? undoEntry.mgr : null;
  // The bar's buttons undo as the keys do: what was changed last says whose
  // undo it is — the scene's own or the widgets'.
  const undoing = useRef(alone?.onUndo);
  undoing.current = alone?.onUndo;
  useEffect(() => {
    if (!doc || !undo || viewOnly) {
      undoing.current?.(null);
      return;
    }
    let widgets = false;
    let sceneUndo = false;
    let sceneRedo = false;
    const publish = () => {
      const canUndo = undo.canUndo() || sceneUndo;
      const canRedo = undo.canRedo() || sceneRedo;
      undoing.current?.(
        canUndo || canRedo
          ? { undo: () => turn(true), redo: () => turn(false), canUndo, canRedo }
          : null,
      );
    };
    const turn = (back: boolean) => {
      if (widgets && (back ? undo.canUndo() : undo.canRedo())) {
        if (back) undo.undo();
        else undo.redo();
        publish();
        return;
      }
      if (!back && !sceneRedo && undo.canRedo()) {
        undo.redo();
        publish();
        return;
      }
      if (back && !sceneUndo && undo.canUndo()) {
        undo.undo();
        publish();
        return;
      }
      const scene = stage.current?.querySelector<HTMLElement>('.excalidraw');
      scene?.focus({ preventScroll: true });
      scene?.dispatchEvent(undoPress(back));
      if (back) sceneRedo = true;
      publish();
    };
    const off = doc.subscribe((e) => {
      if (e.by !== 'local') return;
      widgets = e.origin !== LOCAL;
      if (!widgets) sceneUndo = true;
      publish();
    });
    return () => {
      off();
      undoing.current?.(null);
    };
  }, [doc, undo, viewOnly]);
  const ids = props.ids;
  const insert = (kind: WidgetKind, at?: PagePoint) => {
    if (!ids || viewOnly) return;
    const id = newId();
    board.current?.insertWidget(kind, id, widgetLink(ids.workspace, ids.board, id), at);
  };
  /** `Tab` on the board (06 §5.1): what to put under the pointer, or in the middle. */
  const openInsert = () => {
    const r = stage.current?.getBoundingClientRect();
    const p = pointer.current;
    const inside = p && r && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
    setInserting(
      inside
        ? p
        : { x: (r?.left ?? 0) + (r?.width ?? 0) / 2, y: (r?.top ?? 0) + (r?.height ?? 0) / 2 },
    );
  };
  const insertItems = (at: PagePoint): MenuEntry[] => [
    ...(ids
      ? WIDGET_KINDS.map(
          (kind): MenuEntry => ({
            label: t(locale, `board.widget.${kind}` as const),
            onSelect: () => insert(kind, at),
          }),
        )
      : []),
    { label: t(locale, 'board.insertPicture'), onSelect: () => choosePicture(at) },
  ];
  // Moved or sized by hand, it keeps that frame (06 §2.2).
  const { frame, onTitleGrab, grips } = useWindowFrame(
    box,
    props.frameKey,
    (props.mode ?? 'float') === 'float',
  );
  const title = props.name || t(locale, 'note.untitled');
  const colorOf = (name: BoardColorName) =>
    BOARD_COLORS.find((c) => c.name === name)?.color ?? 'transparent';
  const paint = (name: BoardColorName) => {
    setInk(name);
    board.current?.paint(colorOf(name));
  };
  const named = (name: BoardColorName) => t(locale, `board.color.${name}` as const);
  /** «Картинка…»: the chooser; the picture goes to `at`, else the middle of the view. */
  const choosePicture = (at?: PagePoint) => {
    pictureAt.current = at ?? null;
    picture.current?.click();
  };
  // A guest is told so once, in the bar over the board.
  const guest = server !== null && server.home.me === null;
  const roleText =
    viewOnly && !guest
      ? t(locale, role === 'commenter' ? 'role.onlyComment' : 'role.onlyLook')
      : null;
  const share =
    server?.home.me && ids ? (
      <button
        type="button"
        className="srv-share"
        onClick={() => server.share(ids.workspace, ids.board)}
      >
        {t(locale, 'share.open')}
      </button>
    ) : null;
  // What is done with the whole board: its way between the computer and a server (06 §21).
  const { onSend } = props;
  const copyBoard = server?.copy;
  const whole: MenuEntry[] =
    copyBoard && ids
      ? [
          {
            label: t(locale, 'copy.open'),
            onSelect: () => copyBoard(ids.workspace, ids.board),
          },
        ]
      : onSend
        ? [{ label: t(locale, 'send.open'), onSelect: onSend }]
        : [];
  const [more, setMore] = useState<{ x: number; y: number } | null>(null);
  const moreButton =
    whole.length > 0 ? (
      <MoreButton
        label={t(locale, 'home.actions', { name: title })}
        className={alone ? undefined : 'window-tool'}
        onOpen={(x, y) => setMore({ x, y })}
      />
    ) : null;
  const talking = comments ? (
    <button
      type="button"
      className={comments.on ? 'cmt-button is-active' : 'cmt-button'}
      aria-pressed={comments.on}
      aria-label={t(locale, 'cmt.title')}
      title={t(locale, 'cmt.button')}
      onClick={() => comment(!comments.on)}
    >
      <Glyph name="comment" />
      <span className="cmt-button-word">{t(locale, 'cmt.title')}</span>
      {comments.unread > 0 ? (
        <span
          className="cmt-count"
          role="img"
          aria-label={t(locale, 'cmt.unread', { n: comments.unread })}
          title={t(locale, 'cmt.unread', { n: comments.unread })}
        >
          {comments.unread}
        </span>
      ) : null}
    </button>
  ) : null;
  return (
    <section
      ref={box}
      className={alone ? 'window board-window is-alone' : 'window board-window'}
      {...modeProps(
        props.mode ?? 'float',
        props.dock ?? null,
        frame ? frameStyle(frame) : undefined,
      )}
      // `F6` brings the focus here (06 §1.1): the board's keys are its own then.
      tabIndex={-1}
      // Its `Esc` too, from the title's buttons: the canvas leaves it (06 §13.1).
      data-keys="Escape"
      aria-label={t(locale, 'board.label', { name: title })}
      onFocusCapture={() => props.onFocus(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) props.onFocus(false);
      }}
      onKeyDownCapture={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        // The comments, a menu and a question over the board take their own keys.
        const theirs = e.target instanceof Element && e.target.closest('[data-own-keys]');
        if (theirs && e.code !== 'KeyC') return;
        const esc = e.key === 'Escape';
        if (comments && !editable(e.target) && e.code === 'KeyC') {
          e.preventDefault();
          e.stopPropagation();
          if (e.shiftKey) comments.setHidden(!comments.hidden);
          else comment(!comments.on);
          return;
        }
        if (theirs) return;
        if (comments?.on || comments?.moving) {
          if (esc) {
            e.preventDefault();
            e.stopPropagation();
            comments.setOn(false);
            return;
          }
          // From the keys a thread begins in the middle of what is seen.
          if (e.key === 'Enter' && comments.may && e.target === box.current) {
            const r = stage.current?.getBoundingClientRect();
            if (!r) return;
            e.preventDefault();
            e.stopPropagation();
            comments.setDraft(
              comments.spotAt({ x: r.left + r.width / 2, y: r.top + r.height / 2 }),
            );
            return;
          }
        }
        // Alone on the screen there is nowhere to leave to: `Esc` is the scene's.
        const leave = !alone && (esc || (e.code === 'KeyU' && !e.shiftKey));
        // A text keeps its keys, a box or a radio all but `Esc` and `U`:
        // from a to-do's box `Tab` goes on, not to the board's menu.
        if (editable(e.target) && !(leave && toggle(e.target))) return;
        // The `Tab` menu over the board takes its own keys.
        if (e.target instanceof Element && e.target.closest('[role="menu"]')) return;
        // Excalidraw has the key only from inside its scene.
        const inScene = e.target instanceof Element && e.target.closest('.excalidraw') !== null;
        if (leave && !(esc && inScene && board.current?.busy())) {
          e.preventDefault();
          e.stopPropagation();
          props.onEscape();
          return;
        }
        const onBoard =
          e.target === box.current ||
          (e.target instanceof Node && stage.current?.contains(e.target) === true);
        if (e.key === 'Tab' && !e.shiftKey && onBoard && !viewOnly) {
          // On the board `Tab` puts something there, as on the canvas (06 §5.1);
          // on the toolbar it walks the buttons.
          e.preventDefault();
          e.stopPropagation();
          openInsert();
          return;
        }
        const k = TOOL_BY_CODE.get(e.code) ?? TOOL_BY_KEY.get(e.key.toUpperCase());
        if (!k || viewOnly) return;
        // Excalidraw would refuse the switch itself: the tool is the host's.
        e.preventDefault();
        e.stopPropagation();
        pick(k);
      }}
    >
      {alone ? (
        <header className="srv-strip">
          {alone.onSpace ? (
            <button type="button" onClick={alone.onSpace}>
              {t(locale, 'boardTab.back')}
            </button>
          ) : null}
          {roleText ? <span className="srv-role-note">{roleText}</span> : null}
          <div className="srv-refused">
            <span className="srv-refusal" role="alert" title={alone.refusal?.said}>
              {alone.refusal?.said}
            </span>
            {alone.refusal?.copy ? (
              <button type="button" onClick={alone.refusal.copy}>
                {t(locale, 'server.toast.copyMine')}
              </button>
            ) : null}
          </div>
          {talking}
          {share}
          {moreButton}
        </header>
      ) : (
        <WindowTitle
          locale={locale}
          title={title}
          mode={props.mode ?? 'float'}
          onMode={props.onMode}
          onLocate={props.onLocate}
          closeLabel={t(locale, 'board.close')}
          onClose={props.onClose}
          onGrab={onTitleGrab}
          extra={
            roleText || share || talking || moreButton ? (
              <>
                {roleText ? <span className="srv-role-note">{roleText}</span> : null}
                {talking}
                {share}
                {moreButton}
              </>
            ) : null
          }
        />
      )}
      {grips}
      {props.mode === 'pinned' && props.onDock ? (
        <DockEdge
          locale={locale}
          width={() => box.current?.offsetWidth ?? 0}
          room={() => dockRoom(box.current)}
          onWidth={props.onDock}
        />
      ) : null}
      <div className="board-main">
        {viewOnly ? null : (
          <fieldset className="board-tools">
            <legend className="sr-only">{t(locale, 'board.tools')}</legend>
            {BOARD_TOOL_GROUPS.map((group) => (
              <div key={group[0]} className="board-tool-group">
                {group.map((k) => {
                  const name = t(locale, `board.tool.${k}` as const);
                  return (
                    <label
                      key={k}
                      className={
                        tool === k && !comments?.on ? 'board-tool is-active' : 'board-tool'
                      }
                      title={t(locale, 'board.toolKey', { name, key: BOARD_TOOL_KEYS[k] })}
                    >
                      <input
                        type="radio"
                        name="board-tool"
                        value={k}
                        aria-label={name}
                        checked={tool === k && !comments?.on}
                        onChange={() => pick(k)}
                      />
                      <span
                        className="kind-icon"
                        style={{ '--glyph': glyphUrl(TOOL_GLYPH[k]) } as CSSProperties}
                        aria-hidden="true"
                      />
                    </label>
                  );
                })}
                {group.includes('text') ? (
                  <button
                    type="button"
                    className="board-tool board-picture"
                    aria-label={t(locale, 'board.insertPicture')}
                    title={displayKey(t(locale, 'board.pictureHint'))}
                    onClick={() => choosePicture()}
                  >
                    <span
                      className="kind-icon"
                      style={{ '--glyph': glyphUrl('picture') } as CSSProperties}
                      aria-hidden="true"
                    />
                  </button>
                ) : null}
              </div>
            ))}
            {ids ? (
              <div className="board-tool-group">
                {WIDGET_KINDS.map((kind) => {
                  const name = t(locale, `board.widget.${kind}` as const);
                  return (
                    <button
                      key={kind}
                      type="button"
                      className="board-tool board-widget-add"
                      data-widget={kind}
                      aria-label={name}
                      title={t(locale, `board.widget.${kind}Hint` as const)}
                      onClick={() => insert(kind)}
                    >
                      <span
                        className="kind-icon"
                        style={{ '--glyph': glyphUrl(WIDGET_GLYPH[kind]) } as CSSProperties}
                        aria-hidden="true"
                      />
                    </button>
                  );
                })}
              </div>
            ) : null}
          </fieldset>
        )}
        <div
          ref={stage}
          className="board-stage"
          onPointerMove={(e) => {
            pointer.current = { x: e.clientX, y: e.clientY };
          }}
          // A picture dragged out of a browser is a link, not a file: fetched
          // and put where it was let go (Excalidraw takes the files itself).
          onDropCapture={(e) => {
            if (viewOnly) {
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            if (e.dataTransfer.files.length > 0 || !props.onPictureLink) return;
            const link = pictureLink(e.dataTransfer);
            if (!link) return;
            e.preventDefault();
            e.stopPropagation();
            const at = { x: e.clientX, y: e.clientY };
            void props.onPictureLink(link).then((file) => {
              if (file) void board.current?.insertPicture(file, at);
            });
          }}
        >
          <Suspense fallback={null}>
            {doc && undo ? (
              <BoardCanvas
                doc={doc}
                tool={viewOnly ? 'hand' : tool}
                viewOnly={viewOnly}
                pictureMax={server ? SERVER_PICTURE : undefined}
                onNotTaken={props.onNotTaken}
                onChange={props.onChange}
                onReady={(h) => {
                  board.current = h;
                  // Unless the focus went elsewhere while the scene loaded.
                  if (document.activeElement === box.current) {
                    stage.current?.querySelector<HTMLElement>('.excalidraw')?.focus();
                  }
                  props.onReady?.(h);
                }}
                onLoaded={(h) => {
                  setScene(h);
                  // Pasted while the window waited for the document: into the scene now.
                  for (const p of props.takePaste?.() ?? []) {
                    if (p.files.length === 0) h.insertText(p.text, pointer.current ?? undefined);
                    for (const f of p.files) void h.insertPicture(f, pointer.current ?? undefined);
                  }
                }}
                renderWidget={(w) => (
                  <BoardWidget
                    locale={locale}
                    doc={doc}
                    id={w.id}
                    kind={w.kind}
                    undo={undo}
                    viewOnly={viewOnly}
                  />
                )}
              />
            ) : null}
          </Suspense>
          <input
            ref={picture}
            className="sr-only"
            type="file"
            accept="image/*"
            tabIndex={-1}
            // The menu's «Картинка…» is the control; this one only opens the chooser.
            aria-hidden="true"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (f) void board.current?.insertPicture(f, pictureAt.current ?? undefined);
            }}
          />
          {comments && scene ? (
            <CommentLayer
              locale={locale}
              c={comments}
              stage={stage}
              linkOf={(thread) =>
                `${server?.origin ?? location.origin}${pathOf({ t: 'board', space: ids?.workspace ?? '', board: ids?.board ?? '', thread })}`
              }
            />
          ) : null}
        </div>
        {comments?.on ? <CommentList locale={locale} c={comments} /> : null}
      </div>
      {inserting ? (
        <ContextMenu
          x={inserting.x}
          y={inserting.y}
          label={t(locale, 'board.insert')}
          items={insertItems(inserting)}
          onClose={() => setInserting(null)}
        />
      ) : null}
      {more ? (
        <ContextMenu
          x={more.x}
          y={more.y}
          label={t(locale, 'home.actions', { name: title })}
          items={whole}
          onClose={() => setMore(null)}
        />
      ) : null}
      {viewOnly ? null : (
        <fieldset className="board-colors">
          <legend className="sr-only">{t(locale, 'board.colors')}</legend>
          {BOARD_COLORS.map((c) => (
            <button
              key={c.name}
              type="button"
              className={
                c.name === ink ? 'ins-swatch board-swatch is-active' : 'ins-swatch board-swatch'
              }
              data-color={c.name}
              style={{ background: c.color }}
              aria-label={named(c.name)}
              aria-pressed={c.name === ink}
              title={t(locale, 'board.swatch', { name: named(c.name) })}
              // The text being typed keeps its focus and takes the colour.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => paint(c.name)}
            />
          ))}
        </fieldset>
      )}
    </section>
  );
}
