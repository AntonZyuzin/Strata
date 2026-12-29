import { describe, expect, it, vi } from 'vitest';
import { ShelfView } from './shelfview';

describe('ShelfView pick buffer (R1)', () => {
  it('allocates a full-size ids buffer before synchronous readRenderTargetPixels and never returns NaN', () => {
    const readRenderTargetPixels = vi.fn(
      (_target: unknown, _x: number, _y: number, w: number, h: number, buf: Uint8Array) => {
        expect(buf.length).toBe(w * h * 4);
        // Write pick id 7 at pixel (1, 1) -> row (h - 1 - 1) = 1 for h = 3.
        const idx = ((h - 1 - 1) * w + 1) * 4;
        buf[idx] = 7;
        buf[idx + 1] = 0;
        buf[idx + 2] = 0;
        buf[idx + 3] = 255;
      },
    );
    const stub = Object.create(ShelfView.prototype) as Record<string, unknown>;
    stub.fresh = false;
    stub.view = 1;
    stub.idsOf = -1;
    stub.lowW = 4;
    stub.lowH = 3;
    stub.dpr = 1;
    stub.k = 1;
    stub.ids = new Uint8Array(4);
    stub.target = {};
    stub.renderer = { readRenderTargetPixels };

    const picked = (stub as unknown as ShelfView).pick(1, 1);
    expect(readRenderTargetPixels).toHaveBeenCalledTimes(1);
    expect(picked).toBe(7);
    expect((stub.ids as Uint8Array).length).toBe(4 * 3 * 4);

    // Even if `ids` were somehow undersized, `idAt` must return 0 rather than NaN.
    stub.ids = new Uint8Array(4);
    stub.idsOf = 1;
    const safe = (stub as unknown as ShelfView).pick(3, 2);
    expect(Number.isNaN(safe)).toBe(false);
    expect(safe).toBe(0);
  });
});
