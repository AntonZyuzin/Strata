/**
 * File names and their types (13 §2.5). A ghost named like a file — what a
 * note embeds or links and the space has no asset for — is a file to pick,
 * not a note to write (06 §14).
 */

/**
 * Extension → type: the same table as `mime_of` in
 * `crates/strata-core/src/workspace/import.rs`, what the importer makes an
 * asset of. Keep the two in step. A `Map`, so that «constructor» and other
 * names of `Object.prototype` are not extensions.
 */
const MIMES: ReadonlyMap<string, string> = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['svg', 'image/svg+xml'],
  ['bmp', 'image/bmp'],
  ['avif', 'image/avif'],
  ['heic', 'image/heic'],
  ['mp3', 'audio/mpeg'],
  ['wav', 'audio/wav'],
  ['ogg', 'audio/ogg'],
  ['m4a', 'audio/mp4'],
  ['flac', 'audio/flac'],
  ['mp4', 'video/mp4'],
  ['webm', 'video/webm'],
  ['mov', 'video/quicktime'],
  ['pdf', 'application/pdf'],
  ['txt', 'text/plain'],
  ['json', 'application/json'],
  ['csv', 'text/csv'],
]);

/** The extension after the last dot, lowercased, as `mime_of` takes it. */
function extOf(name: string): string | null {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? null : name.slice(dot + 1).toLowerCase();
}

/**
 * The type a file's name says, for a file whose bytes and system say
 * nothing (05 §4.4); `null` for an extension the core does not know.
 */
export function mimeOfName(name: string): string | null {
  const ext = extOf(name);
  return ext === null ? null : (MIMES.get(ext) ?? null);
}

/**
 * Whether a ghost is a missing file (13 §2.5, 06 §14) and what the file
 * picker offers for it: `.ext,type`. Only a bare name — a path is the
 * business of links by path — with a known extension and a name before it:
 * «scan.png» and «Scan.PNG» are files, «Итоги 2026.11», «.png» and
 * «Заметка.md» are not (a note's own extension makes a note).
 */
export function fileGhost(name: string): { accept: string } | null {
  if (name.includes('/')) return null;
  const dot = name.lastIndexOf('.');
  if (dot < 0 || name.slice(0, dot).trim() === '') return null;
  const ext = name.slice(dot + 1).toLowerCase();
  const mime = MIMES.get(ext);
  return mime === undefined ? null : { accept: `.${ext},${mime}` };
}
