import { afterEach, describe, expect, it, vi } from 'vitest';
import { contentId, sha256 } from './digest';

describe('a picture’s id without a secure page (11 §6.0)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is the same SHA-256, at every length around a block’s edge', async () => {
    for (const n of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 1000, 100_003]) {
      const data = Uint8Array.from({ length: n }, (_, i) => (i * 131 + n) & 255);
      const browsers = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
      expect(sha256(data), `${n} bytes`).toEqual(browsers);
    }
  });

  it('does not depend on whether the page has `crypto.subtle`', async () => {
    const file = new Blob(['a picture']);
    const secure = await contentId(file);
    vi.stubGlobal('crypto', { getRandomValues: () => undefined });
    expect(await contentId(file)).toBe(secure);
  });
});
