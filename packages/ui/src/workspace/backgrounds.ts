import type { Background, NetworkView } from '@strata/backend';
import {
  BACKDROP_SIDE,
  type BackgroundLook,
  fitSize,
  generatePreset,
  type Pixels,
  type PresetId,
  processBackdrop,
} from '@strata/canvas';
import type { Pane } from './panes';

/** Procedural presets are blurred anyway: half the photo's size looks the same (07 §7.1). */
const PRESET_W = BACKDROP_SIDE / 2;
const PRESET_H = Math.round((BACKDROP_SIDE / 2) * 0.625);

/** Derivatives made this session, by source and parameters: rebuilt, not stored (05 §12). */
const made = new Map<string, Promise<Pixels>>();

/** The dots' strength of a background that names none (07 §7.1): faint. */
export const DOTS_DEFAULT = 0.4;

/** A preset with the pipeline's defaults (07 §7.1), as the core fills them; its dots as given. */
export function presetBackground(id: PresetId, dots = DOTS_DEFAULT): Background {
  return {
    source: `preset:${id}`,
    blur: 8,
    desaturate: 0.8,
    maxL: 0.1,
    vignette: 0.7,
    grain: 0.67,
    fog: 0,
    animated: false,
    dots,
  };
}

/** One's own picture by its SHA-256, the pipeline's defaults; its dots as given. */
export function pictureBackground(sha: string, dots = DOTS_DEFAULT): Background {
  return { ...presetBackground('fog', dots), source: `asset:${sha}` };
}

/** The background a network shows (07 §7.4): its own, else the workspace's; none — «Туман». */
export function groundOf(
  nv: Pick<NetworkView, 'background' | 'workspace_background'> | null,
): Background | null {
  return nv?.background ?? nv?.workspace_background ?? null;
}

/** What a background lays over its picture (07 §7.2): its grain and fog; none — the defaults (07 §7.1). */
export function backgroundLook(b: Background | null): BackgroundLook {
  return { grain: b?.grain ?? 0.67, fog: b?.fog ?? 0 };
}

/** The dots over a background (07 §7.2), 0..1; none — the default. */
export function backgroundDots(b: Background | null): number {
  return b?.dots ?? DOTS_DEFAULT;
}

/** The readable mode's ceiling of one's own picture's 95th percentile of luminance (07 §11.4). */
const READABLE_MAX_L = 0.05;

/** The readable mode's plain ground (07 §11.4): #111111. */
export function plainBackdrop(): Pixels {
  const data = new Uint8ClampedArray(2 * 2 * 4);
  for (let i = 0; i < 4; i++) data.set([0x11, 0x11, 0x11, 255], i * 4);
  return { width: 2, height: 2, data };
}

/** The key a background's derivative is kept under, the readable mode's apart. */
export function backgroundKey(b: Background | null, readable = false): string {
  const key = b ? JSON.stringify(b) : 'preset:fog';
  return readable ? `readable:${key}` : key;
}

/**
 * The key of a background's picture: all of it but the dots, which lie over
 * the picture (07 §7.2) — another strength of them makes no new derivative.
 */
export function pictureKey(b: Background | null, readable = false): string {
  // None is «Туман» with the pipeline's defaults (07 §7.1): the same picture.
  const { dots: _, ...picture } = b ?? presetBackground('fog');
  return backgroundKey(picture as Background, readable);
}

/** The pipeline's numbers of a background (07 §7.1); darker in the readable mode (§11.4). */
function params(b: Background | null, readable: boolean) {
  const maxL = b?.maxL ?? 0.1;
  return {
    blur: b?.blur ?? 8,
    desaturate: b?.desaturate ?? 0.8,
    maxL: readable ? Math.min(maxL, READABLE_MAX_L) : maxL,
    vignette: b?.vignette ?? 0.7,
  };
}

/** A picture's bytes decoded and scaled so its long side is 960 px (07 §7.1). */
async function decode(bytes: Uint8Array): Promise<Pixels> {
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]), {
    imageOrientation: 'from-image',
  });
  const { w, h } = fitSize(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas is not available');
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return { width: w, height: h, data: ctx.getImageData(0, 0, w, h).data };
}

/**
 * What the canvas shows for a background (07 §7.1–7.3): a preset generated,
 * or one's own picture from its original; then blurred, desaturated,
 * normalised so the 95th percentile of luminance stays under `maxL`, the
 * vignette baked. None — «Туман». The readable mode (§11.4) shows a preset
 * as the plain #111111 and one's own picture under 0.05. Made once per
 * source and parameters.
 */
export function backgroundPixels(
  b: Background | null,
  asset: (sha: string) => Promise<Uint8Array>,
  readable = false,
): Promise<Pixels> {
  const key = pictureKey(b, readable);
  const known = made.get(key);
  if (known) return known;
  const source = b?.source ?? 'preset:fog';
  if (readable && !source.startsWith('asset:')) {
    const plain = Promise.resolve(plainBackdrop());
    made.set(key, plain);
    return plain;
  }
  const raw = source.startsWith('asset:')
    ? asset(source.slice('asset:'.length)).then(decode)
    : Promise.resolve(
        generatePreset(source.slice('preset:'.length) as PresetId, PRESET_W, PRESET_H),
      );
  const done = raw.then((px) => {
    processBackdrop(px, params(b, readable));
    return px;
  });
  // A picture that would not decode is tried again next time, not kept failed.
  done.catch(() => made.delete(key));
  made.set(key, done);
  return done;
}

/**
 * Paints the ground of canvas `p` (07 §7.4, ADR-0015): background `b` of the
 * network on it — its own, else the workspace's; none — «Туман» — with its
 * dots, readable or not (§11.4). A picture the canvas shows already is not
 * made or faded in again, so making a canvas active shows no ground of
 * before. Without the background layer (`&plain`) nothing is painted.
 */
export function paintGround(
  p: Pane,
  b: Background | null,
  readable: boolean,
  asset: (sha: string) => Promise<Uint8Array>,
): void {
  const v = p.view;
  if (!v?.background.container.visible) return;
  // The dots lie over the picture: another strength bakes nothing again (§7.2).
  v.setBackgroundDots(backgroundDots(b));
  const key = pictureKey(b, readable);
  if (p.ground === key) return;
  p.ground = key;
  backgroundPixels(b, asset, readable).then(
    (px) => {
      if (p.view === v && p.ground === key) v.setBackground(px, backgroundLook(b));
    },
    (e: unknown) => {
      // A picture that would not decode is tried again with the next paint.
      if (p.ground === key) p.ground = null;
      console.error('background', e);
    },
  );
}
