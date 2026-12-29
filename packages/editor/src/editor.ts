import { defaultKeymap, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { Annotation, EditorSelection, EditorState, type Extension, Prec } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  keymap,
  placeholder,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';
import { type Cursor, type LoroDoc, type LoroText, UndoManager } from 'loro-crdt';
import { type EmbedSource, noteEmbeds } from './embeds';
import { ofm } from './ofm';
import { livePreview } from './preview';

/**
 * The note editor of ADR-0007: CodeMirror 6 on the Markdown source in a
 * `LoroText`, live preview, OFM syntax, the Loro binding with undo of one's
 * own edits only (10 §9.2: 100 steps, merged within 1000 ms). The text is a
 * note's `content/{nodeId}` document (10 §2.4): `text` holds the Markdown.
 */

/** The note's text in its content document (10 §2.4). */
export function noteText(doc: LoroDoc): LoroText {
  return doc.getText('text');
}

export interface NoteEditorOptions {
  parent: HTMLElement;
  doc: LoroDoc;
  /** Shown in an empty note. */
  placeholder?: string;
  /** Called after each change of the text with its new value. */
  onChange?: (text: string) => void;
  /** What the text's embeds name (13 §2.5): pictures and players in the text, files dropped in. */
  embeds?: EmbedSource | undefined;
  /**
   * Text pasted into the note's window before its document came (06 §13.1):
   * it goes where the selection is — the text's start — as a paste into the
   * editor would, one step of undo.
   */
  paste?: string | undefined;
  /** To read only (05 §16): the text is selected and copied, others' edits still come in. */
  readOnly?: boolean | undefined;
}

/** Fonts and colours from the tokens (07 §3.2: Golos Text for text, JetBrains Mono for code). */
const theme = EditorView.theme(
  {
    '&': {
      height: '100%',
      color: 'var(--st-color-text)',
      backgroundColor: 'var(--st-color-surface-sunken)',
      fontFamily: 'var(--st-font-text)',
      fontSize: 'var(--st-font-text-size, 15px)',
    },
    '.cm-content': { padding: '12px 16px', caretColor: 'var(--st-color-text)', lineHeight: '1.55' },
    '.cm-scroller': { fontFamily: 'inherit', overflow: 'auto' },
    '&.cm-focused': { outline: 'none' },
    '.cm-cursor': { borderLeftColor: 'var(--st-color-text)', borderLeftWidth: '2px' },
    // The selection as in every field (07 §2.2): the accent, its text dark by
    // `::selection` of the Chrome; out of focus — quiet, under light text. The
    // selector matches the base theme's, which would win with its light colour.
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
      backgroundColor: 'var(--st-color-selection-bg)',
    },
    '.cm-selectionBackground': { backgroundColor: 'var(--st-color-selection-blur)' },
    '.cm-placeholder': { color: 'var(--st-color-text-muted)' },
    '.cm-st-h1': { fontSize: '1.6em', fontWeight: '700' },
    '.cm-st-h2': { fontSize: '1.35em', fontWeight: '700' },
    '.cm-st-h3': { fontSize: '1.15em', fontWeight: '700' },
    '.cm-st-h4, .cm-st-h5, .cm-st-h6': { fontWeight: '700' },
    '.cm-st-strong': { fontWeight: '700' },
    '.cm-st-em': { fontStyle: 'italic' },
    '.cm-st-strike': { textDecoration: 'line-through' },
    '.cm-st-code, .cm-st-codeblock': { fontFamily: 'var(--st-font-mono)', fontSize: '0.92em' },
    '.cm-st-codeblock': { backgroundColor: 'rgba(0, 0, 0, 0.25)' },
    '.cm-st-quote': { borderLeft: '3px solid var(--st-color-frame)', paddingLeft: '10px' },
    '.cm-st-wikilink, .cm-st-link': { textDecoration: 'underline', textUnderlineOffset: '3px' },
    '.cm-st-highlight': { backgroundColor: 'rgba(232, 197, 71, 0.35)' },
    '.cm-st-comment': { color: 'var(--st-color-text-muted)' },
    '.cm-st-tag': { color: 'var(--st-color-text-muted)' },
    '.cm-st-blockid': { color: 'var(--st-color-text-muted)', fontSize: '0.85em' },
    // Last: the selected text's colour over every mark of the syntax.
    '.cm-st-selected, .cm-st-selected *': { color: 'var(--st-color-selection-fg)' },
  },
  // A dark editor: the base theme takes its dark colours (cursor, selection).
  { dark: true },
);

/**
 * Selected text dark on the accent, as in every field (07 §2.2): the drawn
 * selection lies under the text, and the engine's `::selection` colour does
 * not reach the text over it, so a mark colours the selected ranges while
 * the editor has the focus.
 */
const selectedText = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = selected(view);
    }
    update(u: ViewUpdate) {
      if (u.selectionSet || u.docChanged || u.focusChanged) this.decorations = selected(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

const selectedMark = Decoration.mark({ class: 'cm-st-selected' });

function selected(view: EditorView): DecorationSet {
  if (!view.hasFocus) return Decoration.none;
  const ranges = view.state.selection.ranges
    .filter((r) => !r.empty)
    .map((r) => selectedMark.range(r.from, r.to));
  return Decoration.set(ranges, true);
}

export interface NoteEditor {
  view: EditorView;
  undoManager: UndoManager;
  destroy(): void;
}

const loroOrigin = Annotation.define<'sync' | 'undo'>();

/**
 * Direct CodeMirror ↔ LoroText binding (ADR-0007): replaces loro-codemirror's
 * plugins which aborted remote/undo batches on preceding non-text diffs (e.g.
 * `meta` map updates), swallowed the first edit via an init microtask, and
 * dispatched cursor restores into destroyed views.
 */
function loroBinding(doc: LoroDoc, undoManager: UndoManager): Extension {
  return ViewPlugin.fromClass(
    class {
      private destroyed = false;
      private readonly unsub: () => void;
      private popTimer: ReturnType<typeof setTimeout> | null = null;
      private lastSelection: { anchor: Cursor | undefined; head: Cursor | undefined } = {
        anchor: undefined,
        head: undefined,
      };

      constructor(private readonly view: EditorView) {
        const targetId = noteText(doc).id;
        this.unsub = doc.subscribe((e) => {
          if (this.destroyed) return;
          if (e.by === 'checkout') {
            const next = noteText(doc).toString();
            const cur = this.view.state.doc.toString();
            if (next !== cur) {
              this.view.dispatch({
                changes: [{ from: 0, to: cur.length, insert: next }],
                annotations: [loroOrigin.of('sync')],
              });
            }
            return;
          }
          const isUndo = e.origin === 'undo';
          if (e.by !== 'import' && !isUndo) return;
          for (const { diff, target } of e.events) {
            if (diff.type !== 'text' || target !== targetId) continue;
            const changes: { from: number; to: number; insert?: string }[] = [];
            let pos = 0;
            for (const delta of diff.diff) {
              if (delta.insert !== undefined) {
                changes.push({ from: pos, to: pos, insert: delta.insert });
              } else if (delta.delete !== undefined) {
                changes.push({ from: pos, to: pos + delta.delete });
                pos += delta.delete;
              } else if (delta.retain !== undefined) {
                pos += delta.retain;
              }
            }
            if (changes.length > 0) {
              this.view.dispatch({
                changes,
                annotations: [loroOrigin.of(isUndo ? 'undo' : 'sync')],
              });
            }
          }
        });
        undoManager.setOnPush((isUndo) => {
          const cursors: Cursor[] = [];
          if (!isUndo && !this.destroyed) {
            const text = noteText(doc);
            const main = this.view.state.selection.main;
            this.lastSelection = {
              anchor: text.getCursor(main.anchor),
              head: text.getCursor(main.head),
            };
          }
          if (this.lastSelection.anchor) cursors.push(this.lastSelection.anchor);
          if (this.lastSelection.head) cursors.push(this.lastSelection.head);
          return { value: null, cursors };
        });
        undoManager.setOnPop((_isUndo, value) => {
          const anchor = value.cursors[0];
          const head = value.cursors[1];
          if (!anchor || this.destroyed) return;
          if (this.popTimer) clearTimeout(this.popTimer);
          this.popTimer = setTimeout(() => {
            this.popTimer = null;
            if (this.destroyed) return;
            const aPos = doc.getCursorPos(anchor)?.offset;
            if (aPos === undefined) return;
            const hPos = head ? (doc.getCursorPos(head)?.offset ?? aPos) : aPos;
            const max = this.view.state.doc.length;
            const selection = EditorSelection.single(Math.min(aPos, max), Math.min(hPos, max));
            const range = selection.ranges[0];
            this.view.dispatch({
              selection,
              ...(range ? { effects: [EditorView.scrollIntoView(range)] } : {}),
            });
          }, 0);
        });
      }

      update(u: ViewUpdate) {
        if (u.selectionSet) {
          const text = noteText(doc);
          const main = u.state.selection.main;
          this.lastSelection = {
            anchor: text.getCursor(main.anchor),
            head: text.getCursor(main.head),
          };
        }
        if (
          !u.docChanged ||
          u.transactions.every((tr) => tr.annotation(loroOrigin) !== undefined)
        ) {
          return;
        }
        let adj = 0;
        const text = noteText(doc);
        u.changes.iterChanges((fromA, toA, _fromB, _toB, insert) => {
          const insertText = insert.sliceString(0, insert.length, '\n');
          if (fromA !== toA) text.delete(fromA + adj, toA - fromA);
          if (insertText.length > 0) text.insert(fromA + adj, insertText);
          adj += insertText.length - (toA - fromA);
        });
        doc.commit();
      }

      destroy() {
        this.destroyed = true;
        if (this.popTimer) {
          clearTimeout(this.popTimer);
          this.popTimer = null;
        }
        this.unsub();
      }
    },
  );
}

export function noteExtensions(
  doc: LoroDoc,
  undoManager: UndoManager,
  embeds?: EmbedSource,
  readOnly = false,
): Extension[] {
  return [
    // Lines split on `\n` only: a `\r` of a file with mixed line breaks stays text (source.ts).
    EditorState.lineSeparator.of('\n'),
    markdown({ base: markdownLanguage, extensions: ofm }),
    livePreview,
    embeds ? noteEmbeds(embeds) : [],
    EditorView.lineWrapping,
    drawSelection(),
    selectedText,
    loroBinding(doc, undoManager),
    readOnly ? [] : undoKeys(undoManager),
    keymap.of([
      indentWithTab,
      ...defaultKeymap,
      ...historyKeymap.filter((k) => !/z|y/i.test(k.key ?? '')),
    ]),
    theme,
  ];
}

/**
 * `Mod-z` and redo straight on the UndoManager (10 §9.2): running undo outside
 * a CodeMirror transaction avoids re-entrant dispatch errors in CodeMirror 6.43.
 */
function undoKeys(undoManager: UndoManager): Extension {
  const step = (back: boolean) => () => {
    if (back) undoManager.undo();
    else undoManager.redo();
    return true;
  };
  return Prec.highest(
    keymap.of([
      { key: 'Mod-z', run: step(true), preventDefault: true },
      { key: 'Mod-y', mac: 'Mod-Shift-z', run: step(false), preventDefault: true },
    ]),
  );
}

export function createNoteEditor(o: NoteEditorOptions): NoteEditor {
  // Undo of one's own edits: 100 steps, merged within 1000 ms (10 §9.2).
  const undoManager = new UndoManager(o.doc, { maxUndoSteps: 100, mergeInterval: 1000 });
  const extensions = noteExtensions(o.doc, undoManager, o.embeds, o.readOnly === true);
  if (o.placeholder) extensions.push(placeholder(o.placeholder));
  if (o.readOnly) {
    extensions.push(
      EditorState.readOnly.of(true),
      EditorView.contentAttributes.of({ 'aria-readonly': 'true' }),
    );
  }
  if (o.onChange) {
    const cb = o.onChange;
    extensions.push(
      EditorView.updateListener.of((u) => u.docChanged && cb(u.state.doc.toString())),
    );
  }
  const view = new EditorView({
    parent: o.parent,
    state: EditorState.create({ doc: noteText(o.doc).toString(), extensions }),
  });
  let destroyed = false;
  const paste = o.paste;
  if (paste && !o.readOnly) {
    void Promise.resolve().then(() => {
      if (destroyed) return;
      view.dispatch(view.state.replaceSelection(paste), {
        userEvent: 'input.paste',
        scrollIntoView: true,
      });
    });
  }
  return {
    view,
    undoManager,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      view.destroy();
      undoManager.free();
    },
  };
}
