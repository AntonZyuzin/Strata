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

  it('redraw schedules one clean follow-up frame after async pick readback settles (NFR-80)', async () => {
    let resolveRead!: () => void;
    const readRenderTargetPixelsAsync = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRead = resolve;
        }),
    );
    const invalidate = vi.fn();
    const onRest = vi.fn();
    const stub = Object.create(ShelfView.prototype) as Record<string, unknown>;
    stub.dead = false;
    stub.sleeps = false;
    stub.scheduled = 0;
    stub.fresh = false;
    stub.view = 1;
    stub.idsOf = 1;
    stub.reading = false;
    stub.restoring = false;
    stub.lowW = 2;
    stub.lowH = 2;
    stub.ids = new Uint8Array(16);
    stub.target = {};
    stub.renderer = { readRenderTargetPixelsAsync };
    stub.invalidate = invalidate;
    stub.onRest = onRest;

    (stub as unknown as ShelfView).redraw();
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(stub.view).toBe(2);

    // First frame runs settle(), starting async PBO readback.
    (stub as unknown as { settle(): void }).settle();
    expect(readRenderTargetPixelsAsync).toHaveBeenCalledTimes(1);
    resolveRead();
    await Promise.resolve();
    await Promise.resolve();

    // After readback completes, one clean follow-up frame is scheduled and ids are known.
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(onRest).toHaveBeenCalledTimes(1);
    expect(stub.idsOf).toBe(2);

    // Second frame's settle() sees known=true and does not read back or schedule again.
    (stub as unknown as { settle(): void }).settle();
    expect(readRenderTargetPixelsAsync).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(onRest).toHaveBeenCalledTimes(2);
  });
});
