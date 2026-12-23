import type { NodeKind } from '@strata/backend';
import { Checklist } from '@strata/checklist';
import type { LoroDoc } from 'loro-crdt';

/** What a card tells of a node's own content: how a text begins, or a list's first items. */
export type About = string | { text: string; done: boolean }[];

/** So much of it is read at a glance: the rest is a press away. */
const LETTERS = 220;
const ITEMS = 6;

/** A text's beginning with no marks of Markdown: a card is not an editor (08 §6.2). */
export function beginning(source: string): string {
  const plain = source
    .replace(/^\uFEFF/, '')
    // Properties at the head are not its text (13 §2.3).
    .replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, '')
    .replace(/^```.*$/gm, '')
    .replace(/!\[\[[^\]\n]*\]\]/g, ' ')
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, ' ')
    .replace(/\[\[([^\]|#\n]*)[^\]|\n]*(?:\|([^\]\n]*))?\]\]/g, (_, name, shown) => shown ?? name)
    .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, '$1')
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[.\][ \t]+)?)/gm, '')
    .replace(/[*_~`=]{2,}|(?<![\p{L}\p{N}])[*_`]|[*_`](?![\p{L}\p{N}])/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= LETTERS) return plain;
  const cut = plain.slice(0, LETTERS);
  const word = cut.lastIndexOf(' ');
  return `${cut.slice(0, word > LETTERS * 0.7 ? word : LETTERS).trimEnd()}…`;
}

/** What node content `doc` says of itself; null — nothing yet. A board is seen in its window. */
export function aboutOf(kind: NodeKind, doc: LoroDoc): About | null {
  if (kind === 'board') return null;
  if (kind === 'checklist') {
    const items = new Checklist(doc).items();
    const flat: { text: string; done: boolean }[] = [];
    for (const i of items) {
      if (flat.length === ITEMS) break;
      if (i.text.trim()) flat.push({ text: i.text, done: i.done });
    }
    return flat.length > 0 ? flat : null;
  }
  return beginning(doc.getText('text').toString()) || null;
}
