import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { LoroDoc } from 'loro-crdt';
import { describe, expect, it, vi } from 'vitest';
import { createNoteEditor, noteText } from './editor';
import { type EmbedSource, type EmbedTarget, embedAt, embedsIn, percentDecode } from './embeds';
import { ofm } from './ofm';
import { exportMarkdown, importMarkdown } from './source';
import { vsynth } from './vsynth';

function stateOf(text: string): EditorState {
  const state = EditorState.create({
    doc: text,
    extensions: [markdown({ base: markdownLanguage, extensions: ofm })],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

function refs(text: string) {
  return embedsIn(stateOf(text), 0, text.length).map(({ from, to, ...rest }) => rest);
}

function fake(targets: Record<string, EmbedTarget | null>): EmbedSource & { tell: () => void } {
  let cb: () => void = () => {};
  const src: EmbedSource = {
    target: vi.fn((link: string) => (link in targets ? targets[link] : undefined)),
    url: vi.fn((link: string) => Promise.resolve(`blob:${link}`)),
    open: vi.fn(),
    files: vi.fn(() => Promise.resolve(['![[a.png]]', '![[b.pdf]]'])),
    subscribe: vi.fn((c: () => void) => {
      cb = c;
      return vi.fn();
    }),
  };
  return Object.assign(src, { tell: () => cb() });
}

async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

async function editorWith(text: string, source: EmbedSource) {
  const doc = new LoroDoc();
  noteText(doc).insert(0, text);
  doc.commit();
  const parent = document.createElement('div');
  document.body.append(parent);
  const ed = createNoteEditor({ parent, doc, embeds: source });
  await flush();
  return { ed, doc, parent };
}

describe('parsing embeds (ADR-0007 item 3, 13 §2.5)', () => {
  it('reads ![[link]] with a size, an alias and a #page', () => {
    expect(refs('![[x.png]]')).toEqual([{ target: 'x.png', alt: '' }]);
    expect(refs('![[x.png|300]]')).toEqual([{ target: 'x.png', alt: '', width: 300 }]);
    expect(refs('![[x.png|640x480]]')).toEqual([
      { target: 'x.png', alt: '', width: 640, height: 480 },
    ]);
    expect(refs('![[x.png|подпись]]')).toEqual([{ target: 'x.png', alt: 'подпись' }]);
    expect(refs('![[x.png#page=3]]')).toEqual([{ target: 'x.png', alt: '' }]);
  });

  it('reads ![alt](url) with a size and a percent-encoded or bracketed address', () => {
    expect(refs('![alt|300](x.png)')).toEqual([{ target: 'x.png', alt: 'alt', width: 300 }]);
    expect(refs('![](my%20file.png)')).toEqual([{ target: 'my file.png', alt: '' }]);
    expect(refs('![](<my file.png>)')).toEqual([{ target: 'my file.png', alt: '' }]);
  });

  it('leaves remote images, fragments, code and plain links alone', () => {
    expect(refs('![](https://x.org/a.png)')).toEqual([]);
    expect(refs('![](#top)')).toEqual([]);
    expect(refs('`![[x.png]]`')).toEqual([]);
    expect(refs('[[x.png]]')).toEqual([]);
  });

  it('reads an embed in a table cell', () => {
    expect(refs('| a | ![[x.png\\|300]] |\n|---|---|\n| b | c |')).toEqual([
      { target: 'x.png', alt: '', width: 300 },
    ]);
  });

  it('percentDecode keeps unknown escapes as they are', () => {
    expect(percentDecode('%D0%98%D0%B4%D0%B5%D1%8F%20%XY')).toBe('Идея %XY');
    expect(percentDecode('%FF')).toBe('%FF');
  });

  it('embedAt of a non-embed node is null', () => {
    const state = stateOf('![[x.png]]');
    expect(embedAt(state, syntaxTree(state).topNode)).toBeNull();
  });
});

describe('embed widgets', () => {
  it('draws a picture under its line and never edits the text', async () => {
    const text = 'a\n![[x.png|300]]\nb';
    const { ed, doc, parent } = await editorWith(
      text,
      fake({
        'x.png': { id: 'n1', kind: 'asset', name: 'x.png', type: 'image', file: 'sha1' },
      }),
    );
    const img = parent.querySelector('.cm-st-embed-box.cm-st-embed-image img');
    expect(img).not.toBeNull();
    expect((img as HTMLImageElement).style.width).toBe('300px');
    expect((img as HTMLImageElement).src).toBe('blob:x.png');
    expect(noteText(doc).toString()).toBe(text);
    ed.destroy();
  });

  it('draws the picture when the source answers later', async () => {
    const targets: Record<string, EmbedTarget | null> = {};
    const src = fake(targets);
    const { ed, parent } = await editorWith('a\n![[x.png|300]]\nb', src);
    expect(parent.querySelector('.cm-st-embed-image img')).toBeNull();
    targets['x.png'] = { id: 'n1', kind: 'asset', name: 'x.png', type: 'image', file: 'sha1' };
    src.tell();
    await flush();
    expect(parent.querySelector('.cm-st-embed-image img')).not.toBeNull();
    ed.destroy();
  });

  it('draws a ghost for an unknown asset', async () => {
    const { ed, parent } = await editorWith('![[x.png]]', fake({ 'x.png': null }));
    const ghost = parent.querySelector('.cm-st-embed-ghost');
    expect(ghost).not.toBeNull();
    expect(ghost?.textContent).toContain('x.png');
    expect(parent.querySelector('.cm-st-embed-box')).toBeNull();
    ed.destroy();
  });

  it('draws a chip for a PDF and opens it on a double click', async () => {
    const src = fake({
      'Doc.pdf': { id: 'n2', kind: 'asset', name: 'Doc.pdf', type: 'pdf', file: 'sha2' },
    });
    const { ed, parent } = await editorWith('x\n![[Doc.pdf]]\ny', src);
    ed.view.dispatch({ selection: { anchor: 0 } });
    ed.view.focus();
    await flush();
    const chip = parent.querySelector('.cm-st-embed-chip');
    expect(chip).not.toBeNull();
    expect(chip?.querySelector('.cm-st-embed-name')?.textContent).toBe('Doc.pdf');
    chip?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(src.open).toHaveBeenCalledWith('Doc.pdf', expect.anything());
    ed.destroy();
  });

  it('leaves a note embed as text', async () => {
    const src = fake({
      Заметка: { id: 'n3', kind: 'note', name: 'Заметка', type: null },
    });
    const { ed, parent } = await editorWith('![[Заметка]]', src);
    expect(parent.querySelector('.cm-st-embed-box')).toBeNull();
    expect(parent.querySelector('.cm-st-embed-chip')).toBeNull();
    expect(parent.querySelector('.cm-st-embed-ghost')).toBeNull();
    ed.destroy();
  });

  it('follows an edit of the target that keeps its length', async () => {
    const src = fake({
      'x.png': { id: 'n1', kind: 'asset', name: 'x.png', type: 'image', file: 'sha1' },
      'y.png': { id: 'n2', kind: 'asset', name: 'y.png', type: 'image', file: 'sha2' },
    });
    const { ed, parent } = await editorWith('a\n![[x.png]]\nb', src);
    ed.view.dispatch({ changes: { from: 5, to: 6, insert: 'y' } });
    await flush();
    const img = parent.querySelector<HTMLImageElement>('.cm-st-embed-image img');
    expect(img?.src).toBe('blob:y.png');
    ed.destroy();
  });

  it('takes a new title of the same picture: another name or language', async () => {
    const targets: Record<string, EmbedTarget | null> = {
      'x.png': { id: 'n1', kind: 'asset', name: 'x.png', type: 'image', file: 'sha1', title: 'A' },
    };
    const src = fake(targets);
    const { ed, parent } = await editorWith('a\n![[x.png]]\nb', src);
    expect(parent.querySelector<HTMLElement>('.cm-st-embed-image')?.title).toBe('A');
    targets['x.png'] = {
      id: 'n1',
      kind: 'asset',
      name: 'x.png',
      type: 'image',
      file: 'sha1',
      title: 'B',
    };
    src.tell();
    await flush();
    expect(parent.querySelector<HTMLElement>('.cm-st-embed-image')?.title).toBe('B');
    ed.destroy();
  });

  it('opens the picture on a double click whose second press lands on text', async () => {
    // The first press shows the line's source: the text may wrap anew under the pointer.
    const src = fake({
      'x.png': { id: 'n1', kind: 'asset', name: 'x.png', type: 'image', file: 'sha1' },
    });
    const { ed, parent } = await editorWith('a\n![[x.png]]\nb', src);
    const box = parent.querySelector('.cm-st-embed-image');
    const line = parent.querySelector('.cm-line');
    // No focus or selection left by the tests before: happy-dom reports them mid-update.
    (document.activeElement as HTMLElement | null)?.blur();
    document.getSelection()?.removeAllRanges();
    box?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: 1 }));
    line?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: 2 }));
    line?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
    expect(src.open).toHaveBeenCalledWith('x.png', expect.anything());
    ed.destroy();
  });

  it('opens nothing on a double click on text after a press on a picture', async () => {
    const src = fake({
      'x.png': { id: 'n1', kind: 'asset', name: 'x.png', type: 'image', file: 'sha1' },
    });
    const { ed, parent } = await editorWith('a\n![[x.png]]\nb', src);
    const box = parent.querySelector('.cm-st-embed-image');
    const line = parent.querySelector('.cm-line');
    // No focus or selection left by the tests before: happy-dom reports them mid-update.
    (document.activeElement as HTMLElement | null)?.blur();
    document.getSelection()?.removeAllRanges();
    box?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: 1 }));
    line?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: 1 }));
    line?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: 2 }));
    line?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
    expect(src.open).not.toHaveBeenCalled();
    ed.destroy();
  });

  it('opens the picture on a double click on its box', async () => {
    const src = fake({
      'x.png': { id: 'n1', kind: 'asset', name: 'x.png', type: 'image', file: 'sha1' },
    });
    const { ed, parent } = await editorWith('a\n![[x.png]]\nb', src);
    const box = parent.querySelector('.cm-st-embed-image');
    expect(box).not.toBeNull();
    box?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(src.open).toHaveBeenCalledWith('x.png', expect.anything());
    ed.destroy();
  });
});

describe('paste and drop of files', () => {
  function filesEvent(name: string, files: File[], data: string) {
    const e = new Event(name, { bubbles: true, cancelable: true }) as Event & {
      clipboardData?: unknown;
      dataTransfer?: unknown;
    };
    const value = { files, getData: () => data };
    if (name === 'paste') {
      Object.defineProperty(e, 'clipboardData', { value });
    } else {
      Object.defineProperty(e, 'dataTransfer', { value });
    }
    return e;
  }

  it('pastes files as links in one undo step', async () => {
    const src = fake({});
    const { ed, doc } = await editorWith('start', src);
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    ed.view.dispatch({ selection: { anchor: ed.view.state.doc.length } });
    const event = filesEvent('paste', [file], '');
    ed.view.contentDOM.dispatchEvent(event);
    await flush();
    expect(src.files).toHaveBeenCalledWith([file], 'paste');
    expect(noteText(doc).toString()).toBe('start![[a.png]]\n![[b.pdf]]');
    expect(event.defaultPrevented).toBe(true);
    ed.undoManager.undo();
    await flush();
    expect(noteText(doc).toString()).toBe('start');
    ed.destroy();
  });

  it('drops files as links', async () => {
    const src = fake({});
    const { ed, doc } = await editorWith('start', src);
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    ed.view.dispatch({ selection: { anchor: ed.view.state.doc.length } });
    const e = filesEvent('drop', [file], '');
    Object.defineProperty(e, 'clientX', { value: 0 });
    Object.defineProperty(e, 'clientY', { value: 0 });
    ed.view.contentDOM.dispatchEvent(e);
    await flush();
    expect(src.files).toHaveBeenCalledWith([file], 'drop');
    // No layout here: the point of the drop is the start of the text.
    expect(noteText(doc).toString()).toBe('![[a.png]]\n![[b.pdf]]start');
    expect(e.defaultPrevented).toBe(true);
    ed.destroy();
  });

  it('lands where it was pasted though the text changed while the files were put', async () => {
    const src = fake({});
    let put: (links: string[]) => void = () => {};
    vi.mocked(src.files).mockImplementation(
      () =>
        new Promise<string[]>((resolve) => {
          put = resolve;
        }),
    );
    const { ed, doc } = await editorWith('one two', src);
    ed.view.dispatch({ selection: { anchor: 4 } });
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    ed.view.contentDOM.dispatchEvent(filesEvent('paste', [file], ''));
    // Typed while the asset is put: before the place, then at it.
    ed.view.dispatch({ changes: { from: 0, insert: 'zero ' } });
    ed.view.dispatch({ changes: { from: 9, insert: 'and ' } });
    put(['![[a.png]]']);
    await flush();
    expect(noteText(doc).toString()).toBe('zero one ![[a.png]]and two');
    ed.destroy();
  });

  it('leaves a paste without files alone', async () => {
    const src = fake({});
    const { ed, doc } = await editorWith('start', src);
    const e = filesEvent('paste', [], 'plain');
    ed.view.contentDOM.dispatchEvent(e);
    await flush();
    expect(src.files).not.toHaveBeenCalled();
    // CodeMirror's own paste took the text.
    expect(noteText(doc).toString()).toBe('plainstart');
    ed.destroy();
  });
});

describe('V-synth round trip with embeds on', () => {
  it.each(vsynth().map((f) => [f.name, f.bytes] as const))('%s', async (_, bytes) => {
    const { text, meta } = importMarkdown(bytes);
    // Every embed names a picture: its widgets are drawn.
    const src = fake({});
    src.target = vi.fn((link: string) => ({
      id: link,
      kind: 'asset',
      name: link,
      type: 'image' as const,
    }));
    const { ed, doc } = await editorWith(text, src);
    const out = exportMarkdown(noteText(doc).toString(), meta);
    expect(Array.from(out)).toEqual(Array.from(bytes));
    ed.destroy();
  });

  it('parses alt text and size past inline emphasis or escapes in Markdown images', async () => {
    const src = fake({
      'pic.png': { id: '1', kind: 'asset', name: 'pic.png', type: 'image' },
    });
    const { ed } = await editorWith('![cover *v2* \\!|240x120](pic.png)\n\nend', src);
    const img = ed.view.dom.querySelector<HTMLImageElement>('.cm-st-embed-box img');
    expect(img).not.toBeNull();
    expect(img?.alt).toBe('cover *v2* \\!');
    expect(img?.style.width).toBe('240px');
    expect(img?.style.height).toBe('120px');
    ed.destroy();
  });
});
