import { describe, expect, it } from 'vitest';
import { fileGhost, mimeOfName } from './files';

describe('a ghost named like a file (13 §2.5, 06 §14)', () => {
  it('is a file with a known extension and a name before it', () => {
    expect(fileGhost('scan.png')).toEqual({ accept: '.png,image/png' });
    expect(fileGhost('Scan.PNG')).toEqual({ accept: '.png,image/png' });
    expect(fileGhost('a.b.pdf')).toEqual({ accept: '.pdf,application/pdf' });
  });

  it('is a note otherwise: no known extension, a path, no name', () => {
    for (const name of [
      'Итоги 2026.11',
      'v1.2',
      'Заметка.md',
      'Доска.excalidraw',
      'assets/x.png',
      '.png',
      'файл.',
      'Идея',
      'x.constructor',
    ]) {
      expect(fileGhost(name), name).toBeNull();
    }
  });
});

describe('the type a name says (13 §2.5)', () => {
  it('reads the extension as the core does, any case', () => {
    expect(mimeOfName('photo.JPG')).toBe('image/jpeg');
    expect(mimeOfName('clip.mov')).toBe('video/quicktime');
    expect(mimeOfName('a.b.flac')).toBe('audio/flac');
    expect(mimeOfName('Заметка.md')).toBeNull();
    expect(mimeOfName('README')).toBeNull();
    expect(mimeOfName('x.toString')).toBeNull();
  });
});
